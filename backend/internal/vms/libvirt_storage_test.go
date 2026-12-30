package vms

import (
	"encoding/xml"
	"slices"
	"strings"
	"testing"
)

func TestLibvirtStorageBindsTargetsIndependentlyOfXMLOrder(t *testing.T) {
	var d libvirtDomain
	if err := xml.Unmarshal([]byte(libvirtXML), &d); err != nil {
		t.Fatal(err)
	}
	reviewed := d.storageRevision()
	slices.Reverse(d.Disks)
	if d.storageRevision() != reviewed || d.Disks[0].Target.Dev != "sda" {
		t.Fatal("provider order changed the storage review or was mutated")
	}
	d.Disks[1].Target.Dev = "vdb"
	if d.storageRevision() == reviewed {
		t.Fatal("moving the disk left the storage review unchanged")
	}
}

func TestLibvirtStorageBindsNonFileSourcesAndDependencies(t *testing.T) {
	for _, tc := range []struct{ kind, source string }{
		{"block", "<source dev='/dev/sensitive/old'/>"},
		{"volume", "<source pool='sensitive' volume='old'/>"},
		{"network", "<source protocol='rbd' name='sensitive/image'><host name='old'/></source>"},
		{"file", "<source file='/sensitive/base'/><backingStore type='file'><source file='/sensitive/old'/></backingStore>"},
		{"file", "<source file='/sensitive/base'><dataStore type='file'><source file='/sensitive/old'/></dataStore></source>"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			read := func(source string) []hvCall {
				calls := libvirtSnapshotRead(libvirtSnapshotTable)
				domain := strings.Replace(libvirtXML, "<disk type='file'", "<disk type='"+tc.kind+"'", 1)
				calls[3].out = strings.Replace(domain, "<source file='/sensitive/image.qcow2'/>", source, 1)
				return calls
			}
			calls := append(read(tc.source), read(strings.Replace(tc.source, "old", "new", 1))...)
			s := newService(hvScript(t, calls...), libvirtDriver{})
			defer s.Close()
			m, err := s.Detail(t.Context(), "libvirt", hvUUID)
			if err != nil || m.TargetToken == "" {
				t.Fatalf("storage review: %v", err)
			}
			hvCheckActions(t, m, []string{"start"}, []string{"clone"})
			if err := s.Change(t.Context(), "libvirt", hvUUID, Change{Action: "start", TargetToken: m.TargetToken}); err != errConflict {
				t.Fatalf("accepted changed disk source: %v", err)
			}
		})
	}
}

func TestLibvirtImageWithSeparateDataFile(t *testing.T) {
	for _, tc := range []struct {
		source      string
		independent bool
	}{
		{"<source file='/image'/><backingStore/>", true},
		{"<source file='/image'><dataStore type='file'><source file='/data'/></dataStore></source>", false},
	} {
		var d libvirtDomain
		domain := strings.Replace(libvirtXML, "<source file='/sensitive/image.qcow2'/>", tc.source, 1)
		if err := xml.Unmarshal([]byte(domain), &d); err != nil {
			t.Fatal(err)
		}
		if d.cloneable() != tc.independent || d.canSnapshot() != tc.independent {
			t.Errorf("wrong clone or snapshot availability for %s", tc.source)
		}
	}
}

// Each manager reads detail when the request reaches its queue, then checks
// storage immediately before mutation. A swap at either point must fail.
// The script ends at the read, so any mutation is also a test failure.
func hvCheckReplacedStorage(t *testing.T, d driver, id string, before, after []hvCall, final hvCall) {
	t.Helper()
	provider := d.info().ID
	operations := []string{"clone"}
	if provider != "libvirt" {
		operations = append(operations, "delete")
	}
	for _, operation := range operations {
		for _, stage := range []string{"refresh", "dispatch"} {
			t.Run(operation+"/"+stage, func(t *testing.T) {
				calls := append([]hvCall(nil), before...)
				if stage == "refresh" {
					calls = append(calls, after...)
				} else {
					calls = append(calls, before...)
					calls = append(calls, final)
				}
				s := newService(hvScript(t, calls...), d)
				defer s.Close()
				m, err := s.Detail(t.Context(), provider, id)
				if err != nil || m.TargetToken == "" || m.dependencyRevision == "" {
					t.Fatalf("unbound storage review: %+v, %v", m, err)
				}
				hvCheckActions(t, m, operations, nil)
				if operation == "delete" {
					err = s.Change(t.Context(), provider, id, Change{Action: "delete", TargetToken: m.TargetToken})
				} else {
					req := CreateRequest{Source: id, SourceToken: m.TargetToken, Name: "copy"}
					if provider == "proxmox" {
						req.VMID = 102
					}
					err = s.Create(t.Context(), provider, req)
				}
				if err != errConflict {
					t.Fatalf("replacement accepted: %v", err)
				}
			})
		}
	}
}

func TestLibvirtCloneRejectsSameSizeDiskWithDifferentSourceFile(t *testing.T) {
	read := func(xml string) []hvCall {
		return []hvCall{
			virshCall(hvUUID+" web\n", "list", "--all", "--uuid", "--name"),
			virshCall("Domain: 'web'\n state.state=5\n", "domstats", "--state", "--vcpu", "--balloon", "--raw", "--nowait"),
			virshCall(strings.Replace(libvirtInfo, "running", "shut off", 1), "dominfo", hvUUID),
			virshCall(xml, "dumpxml", hvUUID),
			virshCall("vda 8589934592 0 0\n", "domblkinfo", hvUUID, "--all"),
			virshCall("", "snapshot-list", hvUUID, "--name"),
		}
	}
	changed := strings.Replace(libvirtXML, "/sensitive/image.qcow2", "/sensitive/different.qcow2", 1)
	hvCheckReplacedStorage(t, libvirtDriver{}, hvUUID, read(libvirtXML), read(changed), virshCall(changed, "dumpxml", hvUUID))
}
