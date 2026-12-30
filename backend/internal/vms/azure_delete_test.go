package vms

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

const (
	azureDeleteConfig = azureTestRoot + azureTestNIC + "/ipConfigurations/primary"
	azureDeleteNIC    = `{"id":"` + azureTestRoot + azureTestNIC + `","name":"test-nic","etag":"nic-v1","properties":{
		"virtualMachine":{"id":"` + azureTestRoot + azureTestVM + `"},"provisioningState":"Succeeded",
		"ipConfigurations":[{"id":"` + azureDeleteConfig + `","properties":{"privateIPAddress":"1.2.3.4",
		"publicIPAddress":{"id":"` + azureTestRoot + azureTestIP + `"}}}]}}`
	azureDeleteIP = `{"id":"` + azureTestRoot + azureTestIP + `","name":"test-ip","etag":"ip-v1",
		"properties":{"deleteOption":"Delete","provisioningState":"Succeeded","ipAddress":"8.8.4.4",
		"ipConfiguration":{"id":"` + azureDeleteConfig + `"}}}`
)

func azureDeleteInstance() string {
	return strings.Replace(azureTestInstance("deallocated"), azureTestNIC+`"}`,
		azureTestNIC+`","properties":{"deleteOption":"Delete"}}`, 1)
}

type azureDeleteFixture struct {
	vm, nic, ip, finalVM string
	reads                []string
	writes               int
}

func azureDeleteResources() *azureDeleteFixture {
	return &azureDeleteFixture{vm: azureDeleteInstance(), nic: azureDeleteNIC, ip: azureDeleteIP}
}

func (f *azureDeleteFixture) client(t *testing.T) cloudClient {
	t.Helper()
	return azureTestClient(t, func(r *http.Request, path string) *http.Response {
		if r.Method != http.MethodGet {
			f.writes++
			if r.Method != http.MethodDelete || path != azureTestVM || len(r.URL.Query()) != 1 {
				t.Fatal("deletion must target only the reviewed VM")
			}
			return azureReply(http.StatusAccepted, "")
		}
		var body string
		switch path {
		case azureTestVM:
			body = f.vm
			if f.finalVM != "" && slices.Contains(f.reads, path) {
				body = f.finalVM
			}
		case azureTestNIC:
			body = f.nic
		case azureTestIP:
			body = f.ip
		case azureTestVM + "/vmSizes":
			body = azureTestSizes
		case azureCollections:
			body = `{"value":[]}`
		default:
			t.Fatalf("followed an untrusted resource %s", path)
		}
		f.reads = append(f.reads, path)
		if body == "" {
			return azureReply(403, `{"error":{"message":"secret-provider-data"}}`)
		}
		return azureReply(200, body)
	})
}

func (f *azureDeleteFixture) detail(t *testing.T) Machine {
	t.Helper()
	m, err := (azureDriver{}).detail(t.Context(), f.client(t), azureTestMachine(t, "deallocated"))
	if err != nil {
		t.Fatalf("missing VM detail: %v", err)
	}
	return m
}

func TestAzureChecksCascadingDelete(t *testing.T) {
	var vm azureVM
	if err := json.Unmarshal([]byte(azureDeleteInstance()), &vm); err != nil {
		t.Fatal(err)
	}
	listed, err := (azureAPI{root: azureTestRoot}).machine(vm)
	if err != nil || slices.Contains(listed.Actions, "delete") {
		t.Fatal("offered a cascading delete before checking the network")
	}
	for _, withIP := range []bool{true, false} {
		f := azureDeleteResources()
		reads := []string{azureTestVM, azureTestNIC}
		if withIP {
			reads = append(reads, azureTestIP)
		} else {
			f.nic = strings.Replace(f.nic, `"publicIPAddress"`, `"noPublicIPAddress"`, 1)
		}
		m := f.detail(t)
		if !slices.Contains(m.Actions, "delete") || m.dependencyRevision == listed.dependencyRevision || !strings.Contains(m.Note, "automatic deletion") {
			t.Fatalf("verified deletion missing, with public IP %t: %+v", withIP, m)
		}
		m.Cloud = true
		if len(m.Networks) != 1 || !slices.Contains(m.Networks[0].Addresses, "1.2.3.4") ||
			slices.Contains(m.Addresses, "1.2.3.4") || slices.Contains(sshAddresses(m), "1.2.3.4") ||
			slices.Contains(sshAddresses(m), "8.8.4.4") != withIP {
			t.Fatalf("private or unverified address offered for SSH: %+v", m)
		}
		f.reads = nil
		if err := (azureDriver{}).change(t.Context(), f.client(t), m, Change{Action: "delete"}); err != nil ||
			f.writes != 1 || !slices.Equal(f.reads, append(reads, azureTestVM)) {
			t.Fatalf("unexpected preflight for delete, reads %v, writes %d, err %v", f.reads, f.writes, err)
		}
	}
}

func TestAzureRefusesUnverifiedDeleteDependencies(t *testing.T) {
	reviewed := azureDeleteResources().detail(t)
	for _, tc := range []struct {
		name   string
		change func(*azureDeleteFixture)
	}{
		{"unreadable NIC", func(f *azureDeleteFixture) { f.nic = "" }},
		{"unreadable public IP", func(f *azureDeleteFixture) { f.ip = "" }},
		{"missing network profile", func(f *azureDeleteFixture) { f.vm = strings.Replace(f.vm, "networkProfile", "other", 1) }},
		{"missing storage profile", func(f *azureDeleteFixture) { f.vm = strings.Replace(f.vm, "storageProfile", "other", 1) }},
		{"unknown deletion policy", func(f *azureDeleteFixture) { f.vm = strings.Replace(f.vm, "Delete", "Unknown", 1) }},
		{"different VM", func(f *azureDeleteFixture) { f.nic = strings.Replace(f.nic, azureTestVM, azureVMs+"/other", 1) }},
		{"missing configurations", func(f *azureDeleteFixture) { f.nic = strings.Replace(f.nic, "ipConfigurations\"", "other\"", 1) }},
		{"missing IP reference", func(f *azureDeleteFixture) {
			f.nic = strings.Replace(f.nic, `"publicIPAddress":{"id"`, `"publicIPAddress":{"other"`, 1)
		}},
		{"unrelated configuration", func(f *azureDeleteFixture) { f.ip = strings.Replace(f.ip, "/primary", "/secondary", 1) }},
		{"unversioned IP", func(f *azureDeleteFixture) { f.ip = strings.Replace(f.ip, "ip-v1", "", 1) }},
		{"unstable NIC", func(f *azureDeleteFixture) { f.nic = strings.Replace(f.nic, "Succeeded", "Updating", 1) }},
		{"unrelated resource group", func(f *azureDeleteFixture) {
			f.nic = strings.Replace(f.nic, azureTestRoot+azureTestIP, strings.Replace(azureTestRoot, "rg-lab", "rg-other", 1)+azureTestIP, 1)
		}},
		{"unrelated subscription", func(f *azureDeleteFixture) {
			f.nic = strings.Replace(f.nic, azureTestRoot+azureTestIP, strings.Replace(azureTestRoot, azureTestSub, azureTestApp, 1)+azureTestIP, 1)
		}},
		{"foreign NIC", func(f *azureDeleteFixture) {
			f.vm = strings.Replace(f.vm, azureTestRoot+azureTestNIC, strings.Replace(azureTestRoot, "rg-lab", "rg-other", 1)+azureTestNIC, 1)
		}},
		{"foreign automatic disk", func(f *azureDeleteFixture) {
			f.vm = strings.Replace(f.vm, `"managedDisk":{"id":"`+azureTestRoot, `"deleteOption":"Delete","managedDisk":{"id":"`+strings.Replace(azureTestRoot, "rg-lab", "rg-other", 1), 1)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := azureDeleteResources()
			tc.change(f)
			m := f.detail(t)
			if slices.Contains(m.Actions, "delete") || !slices.Contains(m.Actions, "start") || strings.Contains(m.Note, "secret-provider-data") {
				t.Fatalf("unsafe actions or exposed provider error: %+v", m)
			}
			f.reads = nil
			err := (azureDriver{}).change(t.Context(), f.client(t), reviewed, Change{Action: "delete"})
			if err == nil || f.writes != 0 || strings.Contains(err.Error(), "secret-provider-data") {
				t.Fatalf("stale deletion accepted, writes %d, err %v", f.writes, err)
			}
		})
	}
}

func TestAzureDeleteRejectsReplacedDependencies(t *testing.T) {
	reviewed := azureDeleteResources().detail(t)
	for _, change := range []func(*azureDeleteFixture){
		func(f *azureDeleteFixture) { f.nic = strings.Replace(f.nic, "nic-v1", "nic-v2", 1) },
		func(f *azureDeleteFixture) { f.ip = strings.Replace(f.ip, "ip-v1", "ip-v2", 1) },
		func(f *azureDeleteFixture) { f.ip = strings.Replace(f.ip, "Delete", "Detach", 1) },
		func(f *azureDeleteFixture) { f.vm = strings.Replace(f.vm, "Delete", "Detach", 1) },
		func(f *azureDeleteFixture) { f.vm = strings.ReplaceAll(f.vm, "os-disk", "replacement") },
	} {
		f := azureDeleteResources()
		change(f)
		latest := f.detail(t)
		if !slices.Contains(latest.Actions, "delete") || targetToken("azure", "rev", reviewed) == targetToken("azure", "rev", latest) {
			t.Fatalf("review token did not bind replacement: %+v", latest)
		}
		f.reads = nil
		if err := (azureDriver{}).change(t.Context(), f.client(t), reviewed, Change{Action: "delete"}); err == nil || f.writes != 0 {
			t.Fatal("deleted changed dependencies under an old approval")
		}
	}
	for _, final := range []string{
		strings.Replace(azureDeleteInstance(), azureTestID, azureTestTenant, 1),
		strings.Replace(azureDeleteInstance(), "deallocated", "running", 1),
		strings.Replace(azureDeleteInstance(), "test-nic", "new-nic", 1),
		strings.Replace(azureDeleteInstance(), "Delete", "Detach", 1),
		strings.Replace(azureDeleteInstance(), "Succeeded", "Updating", 1),
		`{}`,
	} {
		f := azureDeleteResources()
		f.finalVM = final
		if err := (azureDriver{}).change(t.Context(), f.client(t), reviewed, Change{Action: "delete"}); err == nil || f.writes != 0 || !slices.Equal(f.reads, []string{azureTestVM, azureTestNIC, azureTestIP, azureTestVM}) {
			t.Fatalf("failed to guard the final VM read: %v, %v", f.reads, err)
		}
	}
}
