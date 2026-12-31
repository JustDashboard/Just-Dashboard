package vms

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestScalewayRechecksStorageAndProtectionAfterLookups(t *testing.T) {
	d := scalewayDriver{}
	read := scwRead(scwServerURL, -1, scwOne)
	query := scwBlock + "?project_id=" + scwProject + "&volume_id=" + scwDisk + "&include_deleted=false&page_size=100&page=1"
	rows := scwRead(query, -1, `{"total_count":1,"snapshots":[`+scwSnapshot+`]}`)
	for name, change := range map[string]func(*scalewayServer){
		"added data disk": func(s *scalewayServer) {
			s.Volumes["1"] = scalewayVolume{scalewayResource: scalewayResource{ID: scwOther}, Size: 10 << 30, Type: "l_ssd"}
		},
		"same size replacement": func(s *scalewayServer) {
			v := s.Volumes["0"]
			v.ID = scwOther
			s.Volumes["0"] = v
		},
		"moved disk": func(s *scalewayServer) {
			s.Volumes["1"] = s.Volumes["0"]
			delete(s.Volumes, "0")
		},
		"changed type": func(s *scalewayServer) {
			v := s.Volumes["0"]
			v.Type = "l_ssd"
			s.Volumes["0"] = v
		},
		"resized disk": func(s *scalewayServer) {
			v := s.Volumes["0"]
			v.Size++
			s.Volumes["0"] = v
		},
		"enabled protection": func(s *scalewayServer) { s.Protected = new(true) },
		"missing protection": func(s *scalewayServer) { s.Protected = nil },
		"stopped in place":   func(s *scalewayServer) { s.State = "stopped in place" },
	} {
		t.Run(name, func(t *testing.T) {
			current := scwFixture(t)
			change(&current)
			latest := scwReadFixture(t, current)
			client := scalewayTestClient(t, read, scwProducts(), rows, latest)
			reviewed, err := d.detail(t.Context(), client, Machine{ID: scwVM})
			if err != nil || !slices.Contains(reviewed.Actions, "delete") {
				t.Fatalf("missing delete action %v %v", reviewed.Actions, err)
			}
			if err := d.change(t.Context(), client, reviewed, Change{Action: "delete"}); err != errConflict {
				t.Fatalf("termination after change: %v", err)
			}
			// Hold the visible details constant to check that reviewing
			// the same VM with different attachments changes its token.
			replaced := reviewed
			replaced.dependencyRevision = current.revision()
			if targetToken("scaleway", "account", reviewed) == targetToken("scaleway", "account", replaced) {
				t.Fatal("review failed to bind the affected volumes or protection")
			}
		})
	}
}

func TestScalewayRechecksBeforeSnapshotAndResizeWrites(t *testing.T) {
	d := scalewayDriver{}
	server := scwFixture(t)
	m := server.machine(scalewayPlan{Arch: server.Arch, CPUs: 2, RAM: 2 << 30})
	m.Snapshots = []Snapshot{{ID: scwSnap, Name: "before"}}
	m.Actions = append(m.Actions, "snapshot", "delete-snapshot")
	replacement := scwRead(scwServerURL, -1, strings.ReplaceAll(scwOne, scwDisk, scwOther))
	create := Change{Action: "snapshot", Snapshot: "next"}
	if err := d.change(t.Context(), scalewayTestClient(t, replacement), m, create); err != errConflict {
		t.Fatalf("snapshotting a replacement: %v", err)
	}
	// The volume can be swapped again during the separate Block Storage GET.
	read := scwReadFixture(t, server)
	snapshot := scwRead(scwBlock+"/"+scwSnap, -1, scwSnapshot)
	remove := Change{Action: "delete-snapshot", Snapshot: scwSnap}
	for _, latest := range []scalewayStep{replacement, scwRead(scwServerURL, -1, strings.ReplaceAll(scwOne, `"protected":false`, `"protected":true`))} {
		if err := d.change(t.Context(), scalewayTestClient(t, read, snapshot, latest), m, remove); err != errConflict {
			t.Fatalf("deleting a snapshot after its Instance changed: %v", err)
		}
	}
	compatible := scwRead(scwServerURL+"/compatible-types", -1, `{"compatible_types":["DEV1-M"]}`)
	c := scalewayTestClient(t, scwProducts(), scwAvailability(), compatible, replacement)
	if err := d.change(t.Context(), c, m, Change{Action: "resize", CPUs: 3, MemoryMiB: 4096}); err != errConflict {
		t.Fatalf("resizing with replaced storage: %v", err)
	}
}

func TestScalewayScratchCannotBePoweredOff(t *testing.T) {
	d := scalewayDriver{}
	s := scwFixture(t)
	s.State = "running"
	s.Allowed = []string{"poweroff"}
	before := s.machine(scalewayPlan{})
	if !slices.Contains(before.Actions, "force-stop") {
		t.Fatal("safe Instance lacks poweroff")
	}
	s.Volumes["1"] = scalewayVolume{scalewayResource: scalewayResource{ID: scwOther}, Size: 50 << 30, Type: "scratch"}
	after := s.machine(scalewayPlan{})
	if slices.Contains(after.Actions, "force-stop") || !strings.Contains(after.Note, "standby") {
		t.Fatalf("unsafe scratch poweroff: %v %q", after.Actions, after.Note)
	}
	if err := d.change(t.Context(), scalewayTestClient(t, scwReadFixture(t, s)), before, Change{Action: "force-stop"}); err != errConflict {
		t.Fatalf("powered off after attaching scratch storage: %v", err)
	}
	if err := d.change(t.Context(), scalewayTestClient(t), after, Change{Action: "force-stop"}); err != errConflict {
		t.Fatalf("powered off scratch storage: %v", err)
	}
	s.Volumes = nil
	if slices.Contains(s.machine(scalewayPlan{}).Actions, "force-stop") {
		t.Fatal("powered off without a volume inventory")
	}
	s.State = "stopped"
	s.Allowed = []string{"terminate"}
	if slices.Contains(s.machine(scalewayPlan{}).Actions, "delete") {
		t.Fatal("terminated without a volume inventory")
	}
}

func TestScalewayPrivateAddressIsOnlyNetworkMetadata(t *testing.T) {
	s := scwFixture(t)
	s.State = "running"
	s.Private = "1.2.3.4"
	s.Public = []scalewayIP{{Address: "8.8.8.8", State: "attached"}}
	m := s.machine(scalewayPlan{})
	m.Cloud = true
	if !slices.Equal(m.Addresses, []string{"8.8.8.8"}) || !slices.Equal(sshAddresses(m), []string{"8.8.8.8"}) || len(m.Networks) < 2 ||
		m.Networks[1].Name != "Private" || !slices.Equal(m.Networks[1].Addresses, []string{s.Private}) {
		t.Fatalf("private address leaked or hidden: %+v", m)
	}
}

func TestScalewayEveryBlockSnapshotPageExcludesDeleted(t *testing.T) {
	server := scwFixture(t)
	v, _ := server.snapshotVolume()
	var entries []string
	for i := range 101 {
		id := fmt.Sprintf("30000000-0000-4000-8000-%012x", i)
		entries = append(entries, strings.ReplaceAll(scwSnapshot, scwSnap, id))
	}
	base := scwBlock + "?project_id=" + scwProject + "&volume_id=" + scwDisk + "&include_deleted=false&page_size=100&page="
	first := scwRead(base+"1", -1, `{"total_count":101,"snapshots":[`+strings.Join(entries[:100], ",")+`]}`)
	last := scwRead(base+"2", -1, `{"total_count":101,"snapshots":[`+entries[100]+`]}`)
	var m Machine
	if err := scalewaySnapshots(t.Context(), scalewayTestClient(t, first, last), &m, v); err != nil || len(m.Snapshots) != 101 {
		t.Fatalf("paged snapshots: %d %v", len(m.Snapshots), err)
	}
}
