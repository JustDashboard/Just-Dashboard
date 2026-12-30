package vms

import (
	"slices"
	"strings"
	"testing"
)

func TestProxmoxRejectsReplacedStorageBeforeDeleteOrClone(t *testing.T) {
	read := func(config string) []hvCall {
		return []hvCall{
			pveListCall(`[{"vmid":101,"name":"web","status":"stopped","maxdisk":8589934592}]`),
			pveConfigCall(config),
			pveSnapshotCall(pveColdSnapshots),
		}
	}
	for _, key := range []string{"scsi0", "virtio1", "sata2", "ide1", "unused2", "efidisk0", "tpmstate0", "vmstate"} {
		t.Run(key, func(t *testing.T) {
			config := pveGuestConfig + "name: web\n" + key + ": sensitive:vm-101-disk-0,size=8G\n"
			replaced := strings.Replace(config, "disk-0", "disk-1", 1)
			hvCheckReplacedStorage(t, proxmoxDriver{}, "101", read(config), read(replaced), pveConfigCall(replaced))
		})
	}
}

func TestProxmoxUnverifiedSnapshotTimesDoNotHideVerifiedEntries(t *testing.T) {
	for _, timestamp := range []string{
		"", `,"snaptime":0`, `,"snaptime":-1`, `,"snaptime":null`, `,"snaptime":"bad"`,
		`,"snaptime":true`, `,"snaptime":1.5`, `,"snaptime":253402300800`,
	} {
		ledger := strings.TrimSuffix(pveColdSnapshots, "]") + `,{"name":"unverified","vmstate":0` + timestamp + "}]"
		r := hvScript(t, pveConfigCall(pveGuestConfig), pveSnapshotCall(ledger))
		m, err := (proxmoxDriver{}).detail(t.Context(), r, Machine{ID: "101", State: "stopped"})
		if err != nil || len(m.Snapshots) != 2 || m.Snapshots[0].Created != "2024-01-01T00:00:00Z" ||
			m.Snapshots[1].Created != "" || !m.Snapshots[1].NoDelete || !m.Snapshots[1].NoRestore {
			t.Fatalf("timestamp %q: %+v %v", timestamp, m, err)
		}
		for _, action := range []string{"restore", "delete-snapshot"} {
			if err := validateChange(m, Change{Action: action, Snapshot: "before"}); err != nil {
				t.Fatalf("verified snapshot blocked: %v", err)
			}
			change := Change{Action: action, Snapshot: "unverified"}
			if err := validateChange(m, change); err != errConflict {
				t.Fatalf("unverified snapshot authorized: %v", err)
			}
			if err := (proxmoxDriver{}).change(t.Context(), hvScript(t), m, change); err != errConflict {
				t.Fatalf("unverified snapshot accepted: %v", err)
			}
		}
	}
	ledger := `[{"name":"current","running":0},{"name":"only","vmstate":0}]`
	m, err := (proxmoxDriver{}).detail(t.Context(), hvScript(t, pveConfigCall(pveGuestConfig), pveSnapshotCall(ledger)), Machine{ID: "101", State: "stopped"})
	if err != nil || len(m.Snapshots) != 1 || slices.Contains(m.Actions, "restore") || slices.Contains(m.Actions, "delete-snapshot") || m.Note == "" {
		t.Fatalf("offered a name-only operation: %+v %v", m, err)
	}
}

func TestProxmoxFinalSnapshotReadRejectsReusedName(t *testing.T) {
	for _, action := range []string{"restore", "delete-snapshot"} {
		for _, timestamp := range []string{"1704067201", "0", "null", `"not-a-time"`} {
			changed := strings.Replace(pveColdSnapshots, "1704067200", timestamp, 1)
			r := hvScript(t, pveSnapshotCall(changed))
			if err := (proxmoxDriver{}).change(t.Context(), r, pveTestTarget(), Change{Action: action, Snapshot: "before"}); err != errConflict {
				t.Fatalf("%s accepted changed snapshot time %s: %v", action, timestamp, err)
			}
		}
	}
}
