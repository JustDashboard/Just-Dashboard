package vms

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestAzureLifecycle(t *testing.T) {
	for _, tc := range []struct {
		action, state, verb, query string
	}{
		{"start", "stopped", "start", ""},
		{"shutdown", "running", "powerOff", "skipShutdown=false"},
		{"force-stop", "running", "powerOff", "skipShutdown=true"},
		{"restart", "running", "restart", ""},
		{"pause", "running", "deallocate", "hibernate=true"},
		{"resume", "hibernated", "start", ""},
		{"delete", "deallocated", "", ""},
		{"resize", "deallocated", "", ""},
	} {
		t.Run(tc.action, func(t *testing.T) {
			m := azureTestMachine(t, tc.state)
			change := Change{Action: tc.action}
			if tc.action == "resize" {
				change.CPUs, change.MemoryMiB = 4, 16384
				m.Actions = append(m.Actions, "resize")
			}
			writes := 0
			c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
				if r.Method == "GET" {
					switch path {
					case azureTestVM:
						return azureReply(200, azureTestInstance(tc.state))
					case azureTestVM + "/vmSizes":
						return azureReply(200, azureTestSizes)
					}
					t.Fatal("unexpected Azure read")
				}
				writes++
				switch tc.action {
				case "delete":
					if path != azureTestVM || r.Method != "DELETE" || r.URL.Query().Has("forceDeletion") {
						t.Error("unsafe delete")
					}
					return azureReply(204, "")
				case "resize":
					var body struct {
						Properties struct{ HardwareProfile struct{ VMSize string } }
					}
					if path != azureTestVM || r.Method != "PATCH" || r.Header.Get("If-Match") != `"v1"` ||
						json.NewDecoder(r.Body).Decode(&body) != nil || body.Properties.HardwareProfile.VMSize != "Standard_D4s_v5" {
						t.Error("unsafe resize")
					}
					return azureReply(200, `{"properties":{"provisioningState":"Updating"}}`)
				default:
					params := r.URL.Query()
					params.Del("api-version")
					if path != azureTestVM+"/"+tc.verb || r.Method != "POST" || params.Encode() != tc.query {
						t.Errorf("incorrect power request %s %s", path, params.Encode())
					}
					return azureReply(202, "")
				}
			})
			if err := (azureDriver{}).change(t.Context(), c, m, change); err != nil || writes != 1 {
				t.Errorf("writes %d error %v", writes, err)
			}
		})
	}
}

func TestAzureMutationRefusals(t *testing.T) {
	m := azureTestMachine(t, "running")
	for _, state := range []string{
		azureTestInstance("stopping"),
		strings.Replace(azureTestInstance("running"), "test-nic", "new-nic", 1),
		strings.Replace(azureTestInstance("running"), azureTestID, azureTestApp, 1),
		strings.Replace(azureTestInstance("running"), "Succeeded", "Updating", 1),
		strings.Replace(azureTestInstance("running"), `"vmId":`, `"virtualMachineScaleSet":{"id":"group"},"vmId":`, 1),
	} {
		c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
			if r.Method != "GET" {
				t.Fatal("mutated replacement, managed or transitional VM")
			}
			return azureReply(200, state)
		})
		if err := (azureDriver{}).change(t.Context(), c, m, Change{Action: "shutdown"}); err == nil {
			t.Error("accepted stale VM state")
		}
	}
	missingIdentity := m
	missingIdentity.identity = ""
	noWrite := azureTestClient(t, func(r *http.Request, path string) *http.Response {
		if r.Method != http.MethodGet {
			t.Fatal("sent a mutation without a reviewed identity")
		}
		return azureReply(200, azureTestInstance("running"))
	})
	if err := (azureDriver{}).change(t.Context(), noWrite, missingIdentity, Change{Action: "restart"}); err == nil {
		t.Fatal("accepted missing immutable identity")
	}
	if actions := azureTestMachine(t, "hibernated").Actions; !slices.Equal(actions, []string{"resume"}) {
		t.Errorf("bad hibernation controls %v", actions)
	}
	c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
		if r.Method == "GET" {
			return azureReply(200, azureTestInstance("running"))
		}
		return azureReply(200, `{"error":{"message":"private provider data"}}`)
	})
	if err := (azureDriver{}).change(t.Context(), c, m, Change{Action: "shutdown"}); err == nil || strings.Contains(err.Error(), "private provider data") {
		t.Error("API error leaked or ignored")
	}
}

func TestAzureRestorePointLimits(t *testing.T) {
	raw := azureTestInstance("running")
	for _, replacement := range []string{
		strings.Replace(raw, `"osDisk":`, `"diskControllerType":"NVMe","osDisk":`, 1),
		strings.Replace(raw, `"osType":`, `"writeAcceleratorEnabled":true,"osType":`, 1),
		strings.Replace(raw, `"osType":`, `"diffDiskSettings":{"option":"Local"},"osType":`, 1),
		strings.Replace(raw, `"managedDisk":{`, `"managedDisk":{"additionalDiskProperties":{"managedDiskProperties":{"maxShares":2}},`, 1),
		strings.Replace(raw, "Microsoft.Compute/disks", "other/disks", 1),
	} {
		var vm azureVM
		if err := json.Unmarshal([]byte(replacement), &vm); err != nil {
			t.Fatal(err)
		}
		m, err := (azureAPI{root: azureTestRoot}).machine(vm)
		if err != nil || slices.Contains(m.Actions, "snapshot") {
			t.Errorf("offered an unsupported restore point or lost VM detail: %v", err)
		}
	}
}

func TestAzureRechecksVMAfterLookup(t *testing.T) {
	for _, change := range []Change{
		{Action: "resize", CPUs: 4, MemoryMiB: 16384},
		{Action: "snapshot", Snapshot: "before"},
	} {
		t.Run(change.Action, func(t *testing.T) {
			m := azureTestMachine(t, "deallocated")
			m.Actions = append(m.Actions, "resize")
			for _, replacement := range []string{
				strings.Replace(azureTestInstance("deallocated"), azureTestID, azureTestApp, 1),
				strings.Replace(azureTestInstance("deallocated"), "os-disk", "replacement", 1),
				strings.Replace(azureTestInstance("deallocated"), "D2s", "D8s", 1),
				azureTestInstance("running"),
			} {
				lookedUp, rechecked := false, false
				c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
					if r.Method != http.MethodGet {
						t.Fatal("mutated a stale VM after lookup")
					}
					switch path {
					case azureTestVM:
						if lookedUp {
							rechecked = true
							return azureReply(200, replacement)
						}
						return azureReply(200, azureTestInstance("deallocated"))
					case azureTestVM + "/vmSizes":
						lookedUp = true
						return azureReply(200, azureTestSizes)
					case azureCollections:
						lookedUp = true
						return azureReply(200, `{"value":[]}`)
					}
					t.Fatalf("unexpected read %s", path)
					return nil
				})
				if err := (azureDriver{}).change(t.Context(), c, m, change); err == nil || !rechecked {
					t.Fatalf("missing final VM check: %v", err)
				}
			}
		})
	}
}

func TestAzureRestorePoints(t *testing.T) {
	const path = azureCollections + "/jd-" + azureTestID
	const point = path + "/restorePoints/before"
	const date = "2026-08-11T15:30:00Z"
	const info = `{"id":"` + azureTestRoot + path + `","name":"jd-` + azureTestID + `","location":"westus","properties":{"provisioningState":"Succeeded",
		"source":{"id":"` + azureTestRoot + azureTestVM + `"},"restorePoints":[{"id":"` + azureTestRoot + point + `","name":"before",
		"properties":{"timeCreated":"` + date + `","sourceMetadata":{"vmId":"` + azureTestID + `"},"provisioningState":"Succeeded"}}]}}`
	created, deleted, collection, stale := false, false, false, false
	wrongSource := true
	c := azureTestClient(t, func(r *http.Request, p string) *http.Response {
		switch r.Method + " " + p {
		case "GET " + azureTestVM:
			return azureReply(200, azureTestInstance("running"))
		case "GET " + azureCollections:
			if !collection {
				return azureReply(200, `{"value":[]}`)
			}
			return azureReply(200, `{"value":[`+info+`]}`)
		case "GET " + path:
			if r.URL.Query().Get("$expand") != "restorePoints" {
				t.Error("missing expanded collection")
			}
			if wrongSource {
				return azureReply(200, strings.Replace(info, azureTestVM, azureVMs+"/other", 1))
			}
			if !created {
				return azureReply(200, strings.Split(info, `"restorePoints":`)[0]+`"restorePoints":[]}}`)
			}
			if stale {
				return azureReply(200, strings.Replace(info, date, "2026-08-12T15:30:00Z", 1))
			}
			return azureReply(200, info)
		case "PUT " + path:
			raw, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(raw), azureTestRoot+azureTestVM) || r.Header.Get("If-None-Match") != "*" {
				t.Error("unscoped collection")
			}
			collection = true
		case "PUT " + point:
			raw, _ := io.ReadAll(r.Body)
			if !collection || !strings.Contains(string(raw), "CrashConsistent") || r.Header.Get("If-None-Match") != "*" {
				t.Error("unexpected restore point request")
			}
			created = true
		case "DELETE " + point:
			deleted = true
		default:
			t.Fatalf("unexpected request %s %s", r.Method, p)
		}
		return azureReply(201, `{}`)
	})
	d := azureDriver{}
	m := azureTestMachine(t, "running")
	if err := d.change(t.Context(), c, m, Change{Action: "snapshot", Snapshot: "before"}); err == nil || created {
		t.Fatal("used a newly created collection with the wrong source")
	}
	wrongSource, collection = false, false
	if err := d.change(t.Context(), c, m, Change{Action: "snapshot", Snapshot: "before"}); err != nil || !created {
		t.Fatalf("create snapshot: %v", err)
	}
	api, err := azureOpen(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	_, snaps, err := api.restorePoints(t.Context(), m)
	if err != nil || len(snaps) != 1 || snaps[0].Name != "before" {
		t.Fatalf("snapshots %v %v", snaps, err)
	}
	m.Actions = append(m.Actions, "delete-snapshot")
	m.Snapshots = snaps
	change := Change{Action: "delete-snapshot", Snapshot: snaps[0].ID}
	stale = true
	if err := d.change(t.Context(), c, m, change); err == nil || deleted {
		t.Fatal("deleted a different point under the old name")
	}
	stale = false
	if err := d.change(t.Context(), c, m, change); err != nil || !deleted {
		t.Fatalf("delete snapshot: %v", err)
	}
}
