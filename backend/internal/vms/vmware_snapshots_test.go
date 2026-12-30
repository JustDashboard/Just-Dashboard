package vms

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVMwareRejectsReplacedStorageAtReviewAndDispatch(t *testing.T) {
	for _, action := range []string{"start", "restore", "delete-snapshot"} {
		phases := []string{"review", "dispatch"}
		if action != "start" {
			phases = append(phases, "snapshot")
		}
		for _, phase := range phases {
			t.Run(action+"/"+phase, func(t *testing.T) {
				files := map[string]string{
					vmwareLive:      vmwareConfig,
					vmwareInventory: `vmlist1.config = "` + vmwareLive + `"`,
					vmwareLedger:    vmwareTestLedger("Before"),
				}
				d := vmwareWithFiles(files)
				list := vmrunCall("Total running VMs: 0", "list")
				snapshots := vmrunCall("Total snapshots: 1\nBefore", "listSnapshots", vmwareLive)
				change := Change{Action: action, Snapshot: "Before"}
				if action == "start" {
					snapshots.out = "Total snapshots: 0"
					change.Snapshot = ""
				}
				calls := []hvCall{list, snapshots}
				if phase == "review" {
					calls = append(calls, list, snapshots)
				} else {
					calls = append(calls, list)
				}
				r := hvScript(t, calls...)
				s := newService(r, d)
				defer s.Close()
				id := vmwareID(vmwareLive, vmwareFields([]byte(vmwareConfig)))
				m, err := s.Detail(t.Context(), "vmware", id)
				if err != nil || m.TargetToken == "" {
					t.Fatalf("guest detail: %+v, %v", m, err)
				}
				hvCheckActions(t, m, []string{action}, nil)
				change.TargetToken = m.TargetToken
				replaced := strings.Replace(vmwareConfig, "sensitive.vmdk", "other.vmdk", 1)
				if phase == "snapshot" {
					// The last inventory still saw the reviewed disk, but
					// the snapshot check opens the VMX once more.
					read := d.read
					d.read = func(path string) ([]byte, error) {
						data, err := read(path)
						if path == vmwareLive {
							files[path] = replaced
						}
						return data, err
					}
				} else {
					files[vmwareLive] = replaced
				}
				if phase == "review" {
					err = s.Change(t.Context(), "vmware", id, change)
				} else {
					err = d.change(t.Context(), r, m, change)
				}
				if err != errConflict {
					t.Fatalf("replaced disk accepted: %v", err)
				}
			})
		}
	}
}

func TestVMwareSnapshotReusedNameInvalidatesReviewAndDispatch(t *testing.T) {
	for _, action := range []string{"restore", "delete-snapshot"} {
		t.Run(action, func(t *testing.T) {
			files := map[string]string{
				vmwareLive:      vmwareConfig,
				vmwareInventory: `vmlist1.config = "` + vmwareLive + `"`,
				vmwareLedger:    vmwareTestLedger("Before"),
			}
			d := vmwareWithFiles(files)
			stopped := vmrunCall("Total running VMs: 0", "list")
			snapshots := vmrunCall("Total snapshots: 1\nBefore", "listSnapshots", vmwareLive)
			s := newService(hvScript(t, stopped, snapshots, stopped, snapshots), d)
			defer s.Close()
			id := vmwareID(vmwareLive, vmwareFields([]byte(vmwareConfig)))
			m, err := s.Detail(t.Context(), "vmware", id)
			if err != nil || len(m.Snapshots) != 1 || m.dependencyRevision == "" {
				t.Fatalf("snapshot detail: %+v, %v", m, err)
			}
			hvCheckActions(t, m, []string{"restore", "delete-snapshot"}, nil)
			if data, err := json.Marshal(m); err != nil || strings.Contains(string(data), m.dependencyRevision) {
				t.Fatal("private snapshot digest was exposed")
			}
			change := Change{Action: action, TargetToken: m.TargetToken, Snapshot: "Before"}
			files[vmwareLedger] = strings.Replace(vmwareTestLedger("Before"), "-1123646450", "-1123646449", 1)
			if err := s.Change(t.Context(), "vmware", id, change); err != errConflict {
				t.Fatalf("accepted a replaced recovery point: %v", err)
			}
			// Keep the reviewed VMX and name, but change the metadata after
			// the fresh read and before the vmrun command.
			for _, ledger := range []string{
				files[vmwareLedger],
				strings.Replace(vmwareTestLedger("Before"), `uid = "1"`, `uid = "2"`, 1),
				"",
			} {
				files[vmwareLedger] = ledger
				if err := d.change(t.Context(), hvScript(t, stopped), m, change); err != errConflict {
					t.Fatalf("late snapshot replacement accepted: %v", err)
				}
			}
		})
	}
}

func TestVMwareSnapshotsRemainVisibleWithoutReliableMetadata(t *testing.T) {
	base := vmwareTestLedger("Before")
	for _, tc := range []struct{ name, config, ledger string }{
		{"missing", vmwareConfig, ""},
		{"redirected", vmwareConfig + `workingDir = "/root/elsewhere"`, base},
		{"renamed", vmwareConfig, vmwareTestLedger("Other")},
		{"wrong count", vmwareConfig, strings.Replace(base, `numSnapshots = "1"`, `numSnapshots = "2"`, 1)},
		{"missing UID", vmwareConfig, strings.Replace(base, ".uid", ".other", 1)},
		{"missing time", vmwareConfig, strings.Replace(base, ".createTimeHigh", ".other", 1)},
		{"out of range", vmwareConfig, strings.Replace(base, "-1123646450", "-9999999999", 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := map[string]string{vmwareLive: tc.config}
			if tc.ledger != "" {
				files[vmwareLedger] = tc.ledger
			}
			d := vmwareWithFiles(files)
			m := vmwareMachine(vmwareLive, vmwareFields([]byte(tc.config)), false)
			m, err := d.detail(t.Context(), hvScript(t, vmrunCall("Total snapshots: 1\nBefore", "listSnapshots", vmwareLive)), m)
			if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].Name != "Before" || m.Note == "" || m.dependencyRevision != "" {
				t.Fatalf("unverified snapshots: %+v %v", m, err)
			}
			hvCheckActions(t, m, []string{"start", "snapshot"}, []string{"restore", "delete-snapshot"})
		})
	}
}

func TestVMwareSnapshotDatabaseRequiresTrustedFile(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, vmwareLedger)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(vmwareTestLedger("Before")), 0600); err != nil {
		t.Fatal(err)
	}
	uid := uint32(os.Geteuid())
	d := vmwareDriver{read: func(name string) ([]byte, error) { return readVMwareOwned(root, name, uid) }}
	config := vmwareFields([]byte(vmwareConfig))
	m := vmwareMachine(vmwareLive, config, false)
	m.Snapshots = []Snapshot{{Name: "Before", ID: "Before"}}
	if vmwareConfigPath(vmwareLedger) || d.snapshotRevision(m, config) == "" {
		t.Fatal("trusted sibling metadata was not recognized separately from a VMX")
	}
	if _, err := readVMwareOwned(root, vmwareLedger, uid+1); err == nil {
		t.Fatal("accepted snapshot metadata from another account")
	}
	if err := os.Chmod(path, 0666); err != nil {
		t.Fatal(err)
	}
	if d.snapshotRevision(m, config) != "" {
		t.Fatal("accepted writable snapshot metadata")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".old", path); err != nil {
		t.Fatal(err)
	}
	if d.snapshotRevision(m, config) != "" {
		t.Fatal("followed a snapshot metadata symlink")
	}
}
