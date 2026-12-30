package vms

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

const gceRegionalPath = "/regions/us-west1/disks/web-data"

func gceManagedVM(vm string) string {
	return strings.Replace(vm, `"key":"secret","value":"never-return"`, `"key":"instance-template"},{"key":"created-by"`, 1)
}

// The fake server deliberately includes metadata values on ordinary VMs.
// Assert the projection independently of decoding and redaction.
func gceCheckInstanceFields(t *testing.T, r *http.Request) {
	t.Helper()
	fields := r.URL.Query().Get("fields")
	if strings.Count(fields, "metadata") != 1 || !strings.Contains(fields, "metadata/items/key") ||
		strings.Contains(fields, "value") || strings.Contains(fields, "initializeParams") ||
		!strings.Contains(fields, "source") || strings.Contains(fields, "rawKey") {
		t.Fatalf("unsafe or incomplete instance projection %q", fields)
	}
}

type gceDiskFixture struct {
	vm, finalVM, disk, regional string
	finalDisk                   string
	denyImages, allowDelete     bool
	reads                       []string
	writes                      int
}

func gceResources() *gceDiskFixture {
	return &gceDiskFixture{vm: gceTestVM, disk: gceTestDisk}
}

func (f *gceDiskFixture) client(t *testing.T) cloudClient {
	t.Helper()
	return gceResponseClient(t, func(r *http.Request, path string) *http.Response {
		if r.Method != "GET" {
			f.writes++
			if f.allowDelete {
				if r.Method != "DELETE" || path != gceTestPath {
					t.Fatalf("unexpected deletion %s %s", r.Method, path)
				}
			} else if r.Method != "POST" || path != "/global/machineImages" {
				t.Fatalf("unexpected mutation %s %s", r.Method, path)
			}
			return gceReply(`{"name":"op","status":"DONE"}`)
		}
		var body string
		switch path {
		case "/aggregated/instances":
			gceCheckInstanceFields(t, r)
			body = `{"items":{"zones/us-west1-b":{"instances":[` + f.vm + `]}}}`
		case gceTestPath:
			gceCheckInstanceFields(t, r)
			body = f.vm
			if f.finalVM != "" && slices.Contains(f.reads, gceTestPath) {
				body = f.finalVM
			}
		case "/zones/us-west1-b/machineTypes/n2-standard-2", "/zones/us-west1-b/machineTypes/c3d-standard-4":
			kind := gceResource(path)
			body = `{"name":"` + kind + `","guestCpus":2,"memoryMb":8192}`
		case "/global/machineImages":
			if !f.denyImages {
				body = `{"items":[` + gceTestImage + `]}`
			}
		case gceTestDiskPath, gceRegionalPath:
			fields := r.URL.Query().Get("fields")
			if !strings.Contains(fields, "type") || !strings.Contains(fields, "selfLink") || !strings.Contains(fields, "users") ||
				strings.Contains(fields, "rawKey") || strings.Contains(fields, "rsaEncryptedKey") {
				t.Fatal("incorrect disk field selection")
			}
			body = f.disk
			if path == gceRegionalPath {
				body = f.regional
			} else if f.finalDisk != "" && slices.Contains(f.reads, path) {
				body = f.finalDisk
			}
		default:
			t.Fatalf("unexpected Google lookup %s", path)
		}
		f.reads = append(f.reads, path)
		if body == "" {
			resp := gceReply(`{"error":{"message":"private-disk-error"}}`)
			resp.StatusCode = http.StatusForbidden
			return resp
		}
		return gceReply(body)
	})
}

func (f *gceDiskFixture) detail(t *testing.T) Machine {
	t.Helper()
	m, err := (gceDriver{}).detail(t.Context(), f.client(t), gceTestMachine(t, f.vm))
	if err != nil {
		t.Fatalf("unavailable detail: %v", err)
	}
	return m
}

func TestGCEManagedGroupWorkersHaveNoDirectControls(t *testing.T) {
	d := gceDriver{}
	for _, state := range []string{"RUNNING", "TERMINATED", "SUSPENDED"} {
		t.Run(state, func(t *testing.T) {
			f := gceResources()
			f.vm = strings.Replace(f.vm, "RUNNING", state, 1)
			f.vm = strings.Replace(f.vm, "192.0.2.5", "8.8.4.4", 1)
			reviewed := f.detail(t)
			reviewed.Cloud = true
			if !slices.Equal(sshAddresses(reviewed), []string{"8.8.4.4"}) {
				t.Fatal("missing public address in unmanaged fixture")
			}
			f.vm = gceManagedVM(f.vm)
			f.reads = nil
			ms, err := d.list(t.Context(), f.client(t))
			if err != nil || len(ms) != 1 || len(ms[0].Actions) != 0 || !ms[0].ConsoleDisabled {
				t.Fatalf("managed fleet controls %+v %v", ms, err)
			}
			m := f.detail(t)
			m.Cloud = true
			if m.State != reviewed.State || len(m.Actions) != 0 || !m.noGuestAccess || !m.ConsoleDisabled ||
				len(sshAddresses(m)) != 0 || !strings.Contains(m.Note, "instance group") ||
				slices.Contains(f.reads, "/global/machineImages") || slices.Contains(f.reads, gceTestDiskPath) {
				t.Fatalf("managed controls or image reads: %+v, %v", m, f.reads)
			}
			data, _ := json.Marshal(m)
			if strings.Contains(string(data), "created-by") || strings.Contains(string(data), "instance-template") {
				t.Fatal("metadata leaked into response")
			}
			for _, action := range reviewed.Actions {
				ch := Change{Action: action}
				switch action {
				case "resize":
					ch.CPUs, ch.MemoryMiB = 4, 16384
				case "snapshot":
					ch.Snapshot = "before"
				case "delete-snapshot":
					ch.Snapshot = "234"
				}
				if err := validateChange(reviewed, ch); err != nil {
					t.Fatalf("invalid control fixture for %s: %v", action, err)
				}
				f.reads = nil
				if err := d.change(t.Context(), f.client(t), reviewed, ch); err == nil || f.writes != 0 || !slices.Equal(f.reads, []string{gceTestPath}) {
					t.Errorf("allowed stale %s on a managed worker: %v, %v", action, f.reads, err)
				}
			}
		})
	}
}

func TestGCETemplateAloneAllowsPowerButNoRestart(t *testing.T) {
	f := gceResources()
	f.vm = strings.Replace(f.vm, `"key":"secret"`, `"key":"instance-template"`, 1)
	f.vm = strings.Replace(f.vm, "192.0.2.5", "8.8.4.4", 1)
	m := f.detail(t)
	m.Cloud = true
	if !slices.Contains(m.Actions, "shutdown") || slices.Contains(m.Actions, "restart") ||
		!slices.Equal(sshAddresses(m), []string{"8.8.4.4"}) || !slices.Contains(m.Networks[0].Addresses, "1.2.3.4") {
		t.Fatalf("bad template power or SSH controls: %+v", m)
	}
	m.Actions = append(m.Actions, "restart")
	if err := (gceDriver{}).change(t.Context(), f.client(t), m, Change{Action: "restart"}); err == nil || f.writes != 0 {
		t.Fatal("stale restart would send an unsafe reset or stop")
	}
}

func TestGCEImageVerifiesZonalAndRegionalDisks(t *testing.T) {
	f := gceResources()
	f.vm = strings.Replace(f.vm, `"disks":[`, `"disks":[{"type":"PERSISTENT","deviceName":"data","diskSizeGb":"64","source":"projects/demo-project`+gceRegionalPath+`"},`, 1)
	f.regional = strings.NewReplacer("web-root", "web-data", "123", "124", `"32"`, `"64"`, "zones/us-west1-b/disks", "regions/us-west1/disks",
		"zones/us-west1-b/diskTypes", "regions/us-west1/diskTypes", "pd-balanced", "pd-ssd").Replace(gceTestDisk)
	m := f.detail(t)
	if !slices.Contains(m.Actions, "snapshot") || m.DiskGiB != 96 || !slices.Contains(f.reads, gceRegionalPath) || !slices.Contains(f.reads, gceTestDiskPath) {
		t.Fatalf("verified regional disk unavailable: %+v, %v", m, f.reads)
	}
	f.reads = nil
	ch := Change{Action: "snapshot", Snapshot: "before"}
	if err := (gceDriver{}).change(t.Context(), f.client(t), m, ch); err != nil || f.writes != 1 ||
		!slices.Equal(f.reads, []string{gceTestPath, gceRegionalPath, gceTestDiskPath, gceTestPath}) {
		t.Fatalf("did not recheck each disk and VM: %v, %v", f.reads, err)
	}
	f.regional = strings.Replace(f.regional, "pd-ssd", "hyperdisk-balanced-high-availability", 1)
	f.writes = 0
	if err := (gceDriver{}).change(t.Context(), f.client(t), m, ch); err == nil || f.writes != 0 || slices.Contains(f.detail(t).Actions, "snapshot") {
		t.Fatal("accepted a regional Hyperdisk")
	}
}

func TestGCEImageRejectsUnverifiedAttachments(t *testing.T) {
	reviewed := gceResources().detail(t)
	for _, tc := range []struct {
		name string
		disk string
	}{
		{"missing read permission", ""},
		{"empty response", `{}`},
		{"missing type", strings.Replace(gceTestDisk, `"type"`, `"other"`, 1)},
		{"Hyperdisk", strings.Replace(gceTestDisk, "pd-balanced", "hyperdisk-balanced", 1)},
		{"unknown type", strings.Replace(gceTestDisk, "pd-balanced", "future-type", 1)},
		{"wrong type location", strings.Replace(gceTestDisk, "us-west1-b/diskTypes", "us-east1-a/diskTypes", 1)},
		{"wrong project", strings.Replace(gceTestDisk, "demo-project", "other-project", 1)},
		{"wrong disk", strings.Replace(gceTestDisk, "/disks/web-root", "/disks/other", 1)},
		{"wrong user", strings.Replace(gceTestDisk, "/instances/web", "/instances/other", 1)},
		{"no users", strings.Replace(gceTestDisk, "users", "other", 1)},
		{"missing identity", strings.Replace(gceTestDisk, "123", "", 1)},
		{"provisioning", strings.Replace(gceTestDisk, "READY", "CREATING", 1)},
		{"stale size", strings.Replace(gceTestDisk, `"32"`, `"33"`, 1)},
		{"unverified size", strings.Replace(gceTestDisk, `"32"`, `"0"`, 1)},
		{"customer key", strings.Replace(gceTestDisk, `"users":`, `"diskEncryptionKey":{"sha256":"customer-secret"},"users":`, 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := gceResources()
			f.disk = tc.disk
			m := f.detail(t)
			if slices.Contains(m.Actions, "snapshot") || !slices.Contains(m.Actions, "shutdown") || !slices.Contains(m.Actions, "delete-snapshot") ||
				len(m.Snapshots) != 1 || !slices.Contains(f.reads, gceTestDiskPath) || strings.Contains(m.Note, "private-disk-error") ||
				strings.Contains(m.Note, "customer-secret") || !strings.Contains(m.Note, "disk") {
				t.Fatalf("incomplete or unsafe detail: %+v", m)
			}
			f.reads = nil
			err := (gceDriver{}).change(t.Context(), f.client(t), reviewed, Change{Action: "snapshot", Snapshot: "before"})
			if err == nil || f.writes != 0 || strings.Contains(err.Error(), "private-disk-error") || !slices.Contains(f.reads, gceTestDiskPath) {
				t.Fatalf("created an unverified image: %v, %v", f.reads, err)
			}
		})
	}
}

func TestGCEImageRejectsOutOfScopeSourceBeforeRead(t *testing.T) {
	original := "https://www.googleapis.com" + gceTestRoot + gceTestDiskPath
	reviewed := gceResources().detail(t)
	for _, source := range []string{"", "https://other.example" + gceTestRoot + gceTestDiskPath,
		"projects/other-project" + gceTestDiskPath, "projects/demo-project/zones/us-west1-a/disks/web-root",
		"projects/demo-project/regions/us-east1/disks/web-root", original + "/../web-root", original + "?fields=metadata",
		original + "#fragment", original + "/malformed", "projects/demo-project/global/disks/web-root"} {
		f := gceResources()
		f.vm = strings.Replace(f.vm, original, source, 1)
		m := f.detail(t)
		if slices.Contains(m.Actions, "snapshot") || slices.Contains(f.reads, gceTestDiskPath) || !slices.Contains(m.Actions, "shutdown") {
			t.Fatalf("bad source %q: %v, %v", source, m.Actions, f.reads)
		}
		stopped := gceTestMachine(t, strings.Replace(f.vm, "RUNNING", "TERMINATED", 1))
		if slices.Contains(stopped.Actions, "delete") || !slices.Contains(stopped.Actions, "start") {
			t.Fatalf("unsafe controls for auto-deleting disk %q: %v", source, stopped.Actions)
		}
		f.reads = nil
		if err := (gceDriver{}).change(t.Context(), f.client(t), reviewed, Change{Action: "snapshot", Snapshot: "before"}); err == nil || f.writes != 0 ||
			!slices.Equal(f.reads, []string{gceTestPath}) {
			t.Fatalf("followed out-of-scope source %q", source)
		}
	}
}

func TestGCEImageRechecksIdentityAndGroupAfterDiskRead(t *testing.T) {
	d := gceDriver{}
	m := gceResources().detail(t)
	ch := Change{Action: "snapshot", Snapshot: "before"}
	for _, final := range []string{
		gceManagedVM(gceTestVM),
		strings.Replace(gceTestVM, "18446744073709551615", "14", 1),
		strings.Replace(gceTestVM, "RUNNING", "TERMINATED", 1),
		strings.Replace(gceTestVM, "web-root", "replacement", 1),
		strings.Replace(gceTestVM, "PERSISTENT", "SCRATCH", 1),
	} {
		f := gceResources()
		f.finalVM = final
		if err := d.change(t.Context(), f.client(t), m, ch); err == nil || f.writes != 0 ||
			!slices.Equal(f.reads, []string{gceTestPath, gceTestDiskPath, gceTestPath}) {
			t.Fatalf("unsafe final read: %v, %v", f.reads, err)
		}
	}
	f := gceResources()
	f.finalVM = gceManagedVM(gceTestVM)
	if err := d.change(t.Context(), f.client(t), m, Change{Action: "delete-snapshot", Snapshot: "234"}); err == nil || f.writes != 0 ||
		!slices.Equal(f.reads, []string{gceTestPath, "/global/machineImages", gceTestPath}) {
		t.Fatalf("ignored managed marker before deleting image: %v, %v", f.reads, err)
	}
	for _, action := range []string{"snapshot", "delete"} {
		f := gceResources()
		change := ch
		if action == "delete" {
			f.vm = strings.Replace(f.vm, "RUNNING", "TERMINATED", 1)
			change = Change{Action: "delete"}
		}
		before := f.detail(t)
		f.disk = strings.Replace(gceTestDisk, "123", "987", 1)
		after := f.detail(t)
		f.reads = nil
		if targetToken("gce", "rev", before) == targetToken("gce", "rev", after) || !slices.Contains(after.Actions, action) {
			t.Fatalf("disk replacement invisible to %s", action)
		}
		if err := d.change(t.Context(), f.client(t), before, change); err == nil || f.writes != 0 || !slices.Contains(f.reads, gceTestDiskPath) {
			t.Fatalf("accepted replaced same-name disk for %s", action)
		}
	}
}

func TestGCEDeletePinsDiskEvenWithoutMachineImageAccess(t *testing.T) {
	f := gceResources()
	f.vm = strings.Replace(f.vm, "RUNNING", "TERMINATED", 1)
	f.denyImages = true
	ctx := t.Context()
	st := vmAccountsFixture(t)
	accounts := NewAccounts(st.Store, st.Sealer)
	c := f.client(t)
	revision, err := accounts.Save(ctx, 1, "gce", c.credentials, "")
	if err != nil {
		t.Fatal(err)
	}
	local := newService(testRunner{})
	t.Cleanup(local.Close)
	cloud := newCloud(accounts, local, gceDriver{})
	cloud.client = c.client
	t.Cleanup(cloud.Close)
	view := cloud.For(1)
	id := cloudID(revision, gceTestMachine(t, f.vm).ID)
	inventory := view.Inventory(ctx, "gce")
	if len(inventory.Machines) != 1 || slices.Contains(inventory.Machines[0].Actions, "delete") {
		t.Fatal("offered deletion before verifying the auto-delete disk")
	}
	m, err := view.Detail(ctx, "gce", id)
	if err != nil || !slices.Contains(m.Actions, "delete") || slices.Contains(m.Actions, "snapshot") ||
		!slices.Contains(f.reads, "/global/machineImages") || !slices.Contains(f.reads, gceTestDiskPath) {
		t.Fatalf("expected disk verification without machine images: %v, %v, %v", m.Actions, f.reads, err)
	}
	change := Change{Action: "delete", TargetToken: m.TargetToken}
	replaced := strings.Replace(gceTestDisk, "123", "456", 1)
	for _, tc := range []struct {
		name, disk, final string
	}{
		{"replacement before submit", replaced, ""},
		{"replacement before dispatch", gceTestDisk, replaced},
		{"unknown identity before dispatch", gceTestDisk, strings.Replace(gceTestDisk, "123", "", 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.reads, f.disk, f.finalDisk = nil, tc.disk, tc.final
			err := view.Change(ctx, "gce", id, change)
			if err == nil || f.writes != 0 || !slices.Contains(f.reads, gceTestDiskPath) {
				t.Fatalf("unsafe deletion: %v, %v", f.reads, err)
			}
			if tc.final == "" && (err != errConflict || slices.Index(f.reads, gceTestDiskPath) != len(f.reads)-1) {
				t.Fatalf("changed disk passed the original confirmation: %v, %v", f.reads, err)
			}
		})
	}
	f.reads, f.disk, f.finalDisk, f.allowDelete = nil, gceTestDisk, "", true
	if err := view.Change(ctx, "gce", id, change); err != nil || f.writes != 1 || len(f.reads) < 3 ||
		!slices.Equal(f.reads[len(f.reads)-3:], []string{gceTestPath, gceTestDiskPath, gceTestPath}) {
		t.Fatalf("verified deletion did not recheck the attachment and instance: %v, %v", f.reads, err)
	}
}

func TestGCEDeleteRequiresVerifiedAutoDeleteDisks(t *testing.T) {
	stopped := strings.Replace(gceTestVM, "RUNNING", "TERMINATED", 1)
	for _, tc := range []struct {
		name, disk string
	}{
		{"unreadable", ""},
		{"missing ID", strings.Replace(gceTestDisk, "123", "", 1)},
		{"wrong resource", strings.Replace(gceTestDisk, "demo-project", "other-project", 1)},
		{"wrong attachment", strings.Replace(gceTestDisk, "/instances/web", "/instances/other", 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := gceResources()
			f.vm, f.disk = stopped, tc.disk
			m := f.detail(t)
			if slices.Contains(m.Actions, "delete") || !slices.Contains(m.Actions, "start") ||
				!slices.Contains(m.Actions, "delete-snapshot") || strings.Contains(m.Note, "private-disk-error") {
				t.Fatalf("unsafe actions or message: %v, %v", m.Actions, m.Note)
			}
			if err := (gceDriver{}).change(t.Context(), f.client(t), m, Change{Action: "delete"}); err != errConflict || f.writes != 0 {
				t.Fatalf("accepted unverifiable deletion: %v", err)
			}
		})
	}
}

func TestGCEDeleteIndependentOfMachineImageEligibility(t *testing.T) {
	stopped := strings.Replace(gceTestVM, "RUNNING", "TERMINATED", 1)
	for _, tc := range []struct {
		name, vm, disk string
	}{
		{"unsupported series", strings.Replace(stopped, "n2-standard-2", "c3d-standard-4", 1), gceTestDisk},
		{"Hyperdisk", stopped, strings.Replace(gceTestDisk, "pd-balanced", "hyperdisk-balanced", 1)},
		{"unreadable retained disk", strings.Replace(stopped, `"disks":[`, `"disks":[{"type":"PERSISTENT","source":"projects/demo-project`+gceRegionalPath+`"},`, 1), gceTestDisk},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := gceResources()
			f.vm, f.disk = tc.vm, tc.disk
			m := f.detail(t)
			if !slices.Contains(m.Actions, "delete") || slices.Contains(m.Actions, "snapshot") || !slices.Contains(f.reads, gceTestDiskPath) {
				t.Fatalf("deletion depended on imaging support: %v, %v", m.Actions, f.reads)
			}
			f.reads = nil
			f.disk = strings.Replace(f.disk, "123", "456", 1)
			err := (gceDriver{}).change(t.Context(), f.client(t), m, Change{Action: "delete"})
			if err != errConflict || f.writes != 0 || !slices.Equal(f.reads, []string{gceTestPath, gceTestDiskPath}) {
				t.Fatalf("did not recheck only auto-delete disks: %v, %v", f.reads, err)
			}
		})
	}
}
