package vms

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

const (
	ociTestAttachment = `{"instanceId":"ocid1.instance.oc1.iad.test","compartmentId":"ocid1.compartment.oc1..team","availabilityDomain":"BxYz:US-ASHBURN-AD-1",
		"lifecycleState":"ATTACHED","vnicId":"ocid1.vnic.oc1.iad.nic"}`
	ociTestNIC = `{"id":"ocid1.vnic.oc1.iad.nic","compartmentId":"ocid1.compartment.oc1..team","availabilityDomain":"BxYz:US-ASHBURN-AD-1","lifecycleState":"AVAILABLE",
		"macAddress":"02:00:00:00:00:04","subnetId":"ocid1.subnet.oc1.us-ashburn-1.subnet","publicIp":"8.8.8.8","privateIp":"1.2.3.4",
		"ipv6Addresses":["2606:4700:4700::1111","fe80::1%eth0","not-an-ip","::ffff:8.8.4.4"]}`
)

func TestOCIDetail(t *testing.T) {
	for _, mode := range []string{"ok", "missing-access", "wrong-attachment", "wrong-vnic", "wrong-instance", "no-version"} {
		t.Run(mode, func(t *testing.T) {
			fetched := 0
			c := ociTestClient(t, func(r *http.Request, path string, _ []byte) *http.Response {
				if r.Method != "GET" {
					t.Fatal("unexpected mutation")
				}
				switch path {
				case "/instances/" + ociTestInstance:
					if mode == "wrong-instance" {
						return ociReply(strings.Replace(ociTestVM, ociTestInstance, "ocid1.instance.oc1.iad.other", 1))
					}
					if mode == "no-version" {
						return ociReply(ociTestVM)
					}
					return ociReply(ociTestVM, "etag", `"version"`)
				case "/images/" + ociTestImage:
					return ociReply(ociTestLinux)
				case "/vnicAttachments":
					query := r.URL.Query()
					if query.Get("instanceId") != ociTestInstance || query.Get("compartmentId") != ociTestCompartment {
						t.Fatal("unscoped VNIC lookup")
					}
					if mode == "missing-access" {
						resp := ociReply("private-error")
						resp.StatusCode = http.StatusForbidden
						return resp
					}
					if mode == "wrong-attachment" {
						return ociReply("[" + strings.Replace(ociTestAttachment, ociTestInstance, "ocid1.instance.oc1.iad.other", 1) + "]")
					}
					if !query.Has("page") {
						return ociReply(`[{"lifecycleState":"DETACHED","vnicId":"https://example.org"}]`, "opc-next-page", "page-two")
					}
					return ociReply("[" + ociTestAttachment + "]")
				case "/vnics/ocid1.vnic.oc1.iad.nic":
					fetched++
					if mode == "wrong-vnic" {
						return ociReply(strings.Replace(ociTestNIC, ".iad.nic", ".iad.other", 1))
					}
					return ociReply(ociTestNIC)
				}
				t.Fatal("unexpected detail request")
				return nil
			})
			m, err := (ociDriver{}).detail(t.Context(), c, Machine{ID: ociTestInstance, Addresses: []string{"1.1.1.1"}})
			if mode == "wrong-instance" {
				if err != errConflict || fetched != 0 {
					t.Fatal("wrong instance accepted")
				}
				return
			}
			if err != nil || m.OS != "Oracle Linux 9" || (len(m.Actions) == 0) != (mode == "no-version") {
				t.Fatalf("failed reading instance: %+v, %v", m, err)
			}
			m.Cloud = true
			if mode == "ok" || mode == "no-version" {
				if fetched != 1 || len(m.Networks) != 1 || m.Networks[0].Network != ociTestSubnet ||
					!slices.Contains(m.Networks[0].Addresses, "1.2.3.4") || !slices.Equal(sshAddresses(m), []string{"8.8.8.8", "2606:4700:4700::1111"}) {
					t.Fatalf("wrong VNIC or SSH destinations: %+v", m)
				}
			} else if len(m.Addresses) != 0 || len(m.Networks) != 0 || strings.Contains(m.Note, "private-error") || (mode == "wrong-attachment" && fetched != 0) {
				t.Fatal("unconfirmed VNIC or private error was used")
			}
		})
	}
}

func TestOCIConditionalActions(t *testing.T) {
	for _, tc := range []struct {
		change                     Change
		state, method, query, body string
	}{
		{Change{Action: "start"}, "STOPPED", "POST", "action=START", ""},
		{Change{Action: "force-stop"}, "RUNNING", "POST", "action=STOP", ""},
		{Change{Action: "delete"}, "STOPPED", "DELETE", "preserveBootVolume=true&preserveDataVolumesCreatedAtLaunch=true", ""},
		{Change{Action: "resize", CPUs: 6, MemoryMiB: 24576}, "STOPPED", "PUT", "", `{"shapeConfig":{"memoryInGBs":24,"ocpus":3}}`},
	} {
		t.Run(tc.change.Action, func(t *testing.T) {
			vm := strings.Replace(ociTestVM, "RUNNING", tc.state, 1)
			reads, writes := 0, 0
			c := ociTestClient(t, func(r *http.Request, path string, body []byte) *http.Response {
				if path == "/shapes" && r.Method == "GET" && tc.change.Action == "resize" {
					q := r.URL.Query()
					if q.Get("compartmentId") != ociTestCompartment || q.Get("availabilityDomain") != ociTestDomain || q.Get("imageId") != ociTestImage || q.Get("shape") != "VM.Standard.E5.Flex" {
						t.Fatal("unscoped resize check")
					}
					return ociReply("[" + ociTestShape + "]")
				}
				if path != "/instances/"+ociTestInstance {
					t.Fatal("incorrect target")
				}
				if r.Method == "GET" {
					reads++
					return ociReply(vm, "etag", `"version-2"`)
				}
				writes++
				if reads != 1 || r.Header.Get("If-Match") != `"version-2"` || r.Method != tc.method || r.URL.RawQuery != tc.query || string(body) != tc.body {
					t.Fatalf("wrong conditional mutation %s %s body %s", r.Method, r.URL.RawQuery, body)
				}
				if r.Method == "DELETE" {
					resp := ociReply("")
					resp.StatusCode = http.StatusNoContent
					return resp
				}
				return ociReply(vm)
			})
			var instance ociInstance
			if json.Unmarshal([]byte(vm), &instance) != nil {
				t.Fatal("invalid fixture")
			}
			api, err := ociOpen(c)
			if err != nil {
				t.Fatal(err)
			}
			if err := (ociDriver{}).change(t.Context(), c, api.machine(instance), tc.change); err != nil || writes != 1 {
				t.Fatalf("action failed: %v, %d writes", err, writes)
			}
		})
	}
}

func TestOCIRejectsUnsafeChanges(t *testing.T) {
	stopped := strings.Replace(ociTestVM, "RUNNING", "STOPPED", 1)
	var original ociInstance
	if err := json.Unmarshal([]byte(stopped), &original); err != nil {
		t.Fatal(err)
	}
	api := ociAPI{region: ociLookup("us-ashburn-1")}
	m := api.machine(original)
	reimaged := strings.Replace(stopped, ociTestImage, "ocid1.image.oc1.iad.other", 1)
	replacement := original
	replacement.ImageID = "ocid1.image.oc1.iad.other"
	if targetToken("oci", "", m) == targetToken("oci", "", api.machine(replacement)) {
		t.Error("a changed boot image kept the reviewed token")
	}
	for _, tc := range []struct {
		vm, tag string
		change  Change
	}{
		{ociTestVM, "version", Change{Action: "delete"}},
		{stopped, "*", Change{Action: "delete"}},
		{stopped, "", Change{Action: "start"}},
		{strings.Replace(stopped, ociTestCompartment, "ocid1.compartment.oc1..other", 1), "version", Change{Action: "delete"}},
		{strings.Replace(stopped, `"metadata":`, `"preemptibleInstanceConfig":{},"metadata":`, 1), "version", Change{Action: "start"}},
		{strings.Replace(stopped, `"localDisks":0`, `"localDisks":1`, 1), "version", Change{Action: "delete"}},
		{strings.Replace(stopped, "VM.Standard.E5.Flex", "VM.Standard.A1.Flex", 1), "version", Change{Action: "delete"}},
		{reimaged, "version", Change{Action: "delete"}},
		{strings.Replace(stopped, `"web"`, `"production"`, 1), "version", Change{Action: "start"}},
		{strings.Replace(stopped, `"memoryInGBs":12`, `"memoryInGBs":24`, 1), "version", Change{Action: "delete"}},
		{stopped, "version", Change{Action: "resize", CPUs: 3, MemoryMiB: 4096}},
		{stopped, "version", Change{Action: "resize", CPUs: 4, MemoryMiB: 4100}},
		{stopped, "version", Change{Action: "resize", CPUs: 2, MemoryMiB: 130 * 1024}},
	} {
		c := ociTestClient(t, func(r *http.Request, path string, _ []byte) *http.Response {
			if r.Method != "GET" {
				t.Fatal("unsafe mutation")
			}
			if path == "/shapes" {
				return ociReply("[" + ociTestShape + "]")
			}
			return ociReply(tc.vm, "etag", tc.tag)
		})
		if err := (ociDriver{}).change(t.Context(), c, m, tc.change); err == nil {
			t.Fatal("accepted unsafe change")
		}
	}
}

func TestOCIDeletionRequiresVerifiedBlockOnlyStorage(t *testing.T) {
	stopped := strings.Replace(ociTestVM, "RUNNING", "STOPPED", 1)
	var before ociInstance
	if err := json.Unmarshal([]byte(stopped), &before); err != nil {
		t.Fatal(err)
	}
	api := ociAPI{region: ociLookup("us-ashburn-1")}
	reviewed := api.machine(before)
	if !slices.Contains(reviewed.Actions, "delete") {
		t.Fatal("missing delete for a standard VM with zero local disks")
	}
	for _, shape := range []string{"VM.Standard.A1.Flex", "VM.Standard.E2.1.Micro", "VM.Optimized3.Flex"} {
		vm := before
		vm.Shape = shape
		if !slices.Contains(api.machine(vm).Actions, "delete") {
			t.Fatalf("missing delete for verified block-only shape %q", shape)
		}
	}
	for _, test := range []struct{ name, from, to string }{
		{"missing count", `"localDisks":0,`, ""},
		{"null count", `"localDisks":0`, `"localDisks":null`},
		{"negative count", `"localDisks":0`, `"localDisks":-1`},
		{"NVMe description", `"localDiskDescription":null`, `"localDiskDescription":"1 x 6.8 TB NVMe SSD"`},
		{"aggregate capacity", `"localDisksTotalSizeInGBs":null`, `"localDisksTotalSizeInGBs":6800.0`},
		{"DenseLV capacity", `"localVolumeSizeInGBs":null`, `"localVolumeSizeInGBs":1024`},
		{"DenseLV shape", "VM.Standard.E5.Flex", "VM.DenseLV.E5.Flex"},
		{"DenseIO shape", "VM.Standard.E5.Flex", "VM.DenseIO.E4.Flex"},
		{"missing config", `"shapeConfig"`, `"absent"`},
	} {
		t.Run(test.name, func(t *testing.T) {
			body := strings.Replace(stopped, test.from, test.to, 1)
			var vm ociInstance
			if err := json.Unmarshal([]byte(body), &vm); err != nil {
				t.Fatal(err)
			}
			m := api.machine(vm)
			if slices.Contains(m.Actions, "delete") || !slices.Contains(m.Actions, "start") || !strings.Contains(m.Note, "local storage") {
				t.Fatalf("wrong stopped VM actions or warning: %+v", m)
			}
			// The reviewed guest was safe, but its final conditional read is not.
			reads := 0
			c := ociTestClient(t, func(r *http.Request, path string, _ []byte) *http.Response {
				if r.Method != http.MethodGet || path != "/instances/"+ociTestInstance {
					t.Fatal("attempted to terminate a VM without verifying its storage")
				}
				reads++
				return ociReply(body, "etag", "latest")
			})
			if err := (ociDriver{}).change(t.Context(), c, reviewed, Change{Action: "delete"}); err != errConflict || reads != 1 {
				t.Fatalf("final storage check made %d reads, got %v", reads, err)
			}
		})
	}
}

func TestOCIFlexibleSizing(t *testing.T) {
	api := ociAPI{region: ociLookup("us-ashburn-1")}
	var vm ociInstance
	if err := json.Unmarshal([]byte(ociTestVM), &vm); err != nil {
		t.Fatal(err)
	}
	vm.LifecycleState = "STOPPED"
	for _, row := range []struct {
		shape          string
		reported, want int
		resize         bool
	}{
		{"VM.Standard.A1.Flex", 0, 2, true}, {"VM.Standard.A2.Flex", 0, 4, true},
		{"VM.Standard.E5.Flex", 0, 4, true}, {"VM.Standard.E5.Flex", 2, 2, false},
		{"VM.DenseIO.E5.Flex", 0, 0, false},
	} {
		vm.Shape, vm.ShapeConfig.VCPUs = row.shape, row.reported
		m := api.machine(vm)
		if m.CPUs != row.want || slices.Contains(m.Actions, "resize") != row.resize {
			t.Fatalf("unexpected vCPU count or resize policy for %s: %+v", row.shape, m)
		}
	}
}

func TestOCIConnectionToConditionalDelete(t *testing.T) {
	ctx := t.Context()
	fixture := vmAccountsFixture(t)
	accounts := NewAccounts(fixture.Store, fixture.Sealer)
	local := newService(testRunner{})
	t.Cleanup(local.Close)
	cloud := newCloud(accounts, local, ociDriver{})
	t.Cleanup(cloud.Close)
	vm := strings.Replace(ociTestVM, "RUNNING", "STOPPED", 1)
	lists, reads, writes := 0, 0, 0
	c := ociTestClient(t, func(r *http.Request, path string, body []byte) *http.Response {
		switch {
		case path == "/instances" && r.Method == "GET":
			lists++
			return ociReply("[" + vm + "]")
		case path == "/instances/"+ociTestInstance && r.Method == "GET":
			reads++
			tag := "before"
			if reads > 1 {
				tag = "after"
			}
			return ociReply(vm, "etag", tag)
		case path == "/images/"+ociTestImage && r.Method == "GET":
			return ociReply(ociTestLinux)
		case path == "/vnicAttachments" && r.Method == "GET":
			return ociReply("[]")
		case path == "/instances/"+ociTestInstance && r.Method == "DELETE":
			writes++
			if r.Header.Get("If-Match") != "after" || len(body) != 0 {
				t.Fatal("delete used a stale version")
			}
			resp := ociReply("private error")
			resp.StatusCode = http.StatusPreconditionFailed
			return resp
		}
		t.Fatal("unexpected request")
		return nil
	})
	cloud.client = c.client
	view := cloud.For(1)
	if err := view.Save(ctx, "oci", "", c.credentials); err != nil {
		t.Fatal(err)
	}
	_, rev, err := accounts.Get(ctx, 1, "oci")
	if err != nil || rev == "" {
		t.Fatal("connection was not saved")
	}
	id := cloudID(rev, ociTestInstance)
	if err := cloud.For(2).Change(ctx, "oci", id, Change{Action: "delete"}); err != errMissing {
		t.Fatal("another account could select this VM")
	}
	reviewed, err := view.Detail(ctx, "oci", id)
	if err != nil {
		t.Fatal(err)
	}
	if err := view.Change(ctx, "oci", id, Change{Action: "delete", TargetToken: reviewed.TargetToken}); err != errConflict || lists != 3 || reads != 3 || writes != 1 {
		t.Fatalf("incorrect conditional delete: %v, lists %d, reads %d, writes %d", err, lists, reads, writes)
	}
}
