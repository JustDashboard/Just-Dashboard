package vms

import (
	"slices"
	"strings"
	"testing"
)

const pveGuestConfig = "smbios1: serial=sensitive,uuid=" + hvUUID + "\nvmgenid: " + hvSecondUUID + "\nmeta: creation-qemu=8.1.2,ctime=1680000100\n"
const pveGuestIdentity = hvUUID + "|" + hvSecondUUID + "|1680000100"
const pveColdSnapshots = `[{"name":"current","running":0},{"name":"before","vmstate":0,"snaptime":1704067200}]`

func pveTestTarget() Machine {
	return Machine{ID: "101", State: "stopped", identity: pveGuestIdentity, dependencyRevision: pveStorageRevision(nil),
		Snapshots: []Snapshot{{ID: "before", Name: "before", Created: "2024-01-01T00:00:00Z"}}}
}

func pveListCall(out string) hvCall {
	return hvCall{[]string{"pvesh", "--noproxy", "get", "/nodes/localhost/qemu", "--output-format", "json", "--full", "1"}, out}
}
func pveConfigCall(out string) hvCall {
	return hvCall{[]string{"qm", "config", "101", "--current", "1"}, out}
}
func pveSnapshotCall(out string) hvCall {
	return hvCall{[]string{"pvesh", "--noproxy", "get", "/nodes/localhost/qemu/101/snapshot", "--output-format", "json"}, out}
}

func TestProxmoxLocalNodeInventory(t *testing.T) {
	r := hvScript(t, pveListCall(`[
		{"vmid":103,"name":"blueprint","template":1,"status":"stopped","maxmem":536870912},
		{"vmid":101,"name":"web","status":"running","qmpstatus":"running","maxmem":2147483648,"cpus":4,"maxdisk":34359738368},
		{"vmid":102,"status":"running","qmpstatus":"paused"},
		{"vmid":"104","status":"stopped","lock":"suspended"},
		{"vmid":105,"status":"stopped","lock":"backup"},
		{"vmid":106,"status":"stopped"}]`))
	d := proxmoxDriver{}
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 6 || list[0].ID != "101" || list[0].CPUs != 4 || list[0].MemoryMiB != 2048 || list[0].DiskGiB != 32 || list[1].Name != "VM 102" {
		t.Fatalf("list: %+v %v", list, err)
	}
	for i, want := range []string{"running", "paused", "template", "suspended", "stopped", "stopped"} {
		if list[i].State != want || (slices.Contains(list[i].Actions, "clone") != (i == 2 || i == 5)) {
			t.Errorf("unexpected VM at %d: %+v", i, list[i])
		}
	}
	for _, bad := range []string{"null", "", `{"error":"sensitive"}`, `[{"vmid":2}]`, `[{"vmid":"--help"}]`} {
		if _, err := d.list(t.Context(), hvScript(t, pveListCall(bad))); err == nil {
			t.Errorf("invalid inventory accepted: %s", bad)
		}
	}
}

func TestProxmoxDetailLimitsAgentOutputAndHostConfig(t *testing.T) {
	r := hvScript(t, pveConfigCall(pveGuestConfig+`name: web
agent: enabled=1,freeze-fs-on-backup=1
ostype: l26
net0: virtio=52:54:00:AA:BB:CC,bridge=vmbr1,firewall=1
onboot: 1
serial1: socket
ide2: local:iso/sensitive.iso,media=cdrom,size=4G
scsi1: local:sensitive.qcow2,format=qcow2,size=32G
scsi2: local:sensitive.raw,format=raw,size=1024M
ciuser: sensitive
cipassword: sensitive
sshkeys: sensitive
args: sensitive
`), hvCall{[]string{"qm", "guest", "cmd", "101", "network-get-interfaces"}, `[
		{"hardware-address":"52:54:00:aa:bb:cc","ip-addresses":[{"ip-address":"10.0.0.2"},{"ip-address":"10.0.0.2"},{"ip-address":"fe80::1"},{"ip-address":"127.0.0.1"},{"ip-address":"sensitive"}]},
		{"hardware-address":"52:54:00:aa:bb:cd","ip-addresses":[{"ip-address":"10.0.0.3"}]}]`},
		pveSnapshotCall(`[{"name":"current"},{"name":"before","description":"sensitive","snaptime":1704067200},
			{"name":"saving","snapstate":"prepare"},{"name":"--force"}]`))
	d := proxmoxDriver{}
	m, err := d.detail(t.Context(), r, Machine{ID: "101", Name: "web", State: "running"})
	if err != nil || m.Autostart == nil || !*m.Autostart || m.DiskGiB != 33 || len(m.Disks) != 2 || m.Disks[1].Format != "raw" ||
		len(m.Networks) != 1 || m.Networks[0].Network != "vmbr1" || !slices.Equal(m.Addresses, []string{"10.0.0.2"}) ||
		len(m.Snapshots) != 1 || m.Snapshots[0].Created != "2024-01-01T00:00:00Z" {
		t.Fatalf("got %+v, %v", m, err)
	}
	hvCheckActions(t, m, []string{"shutdown", "restart", "pause", "force-stop", "snapshot", "delete-snapshot", "disable-autostart"}, []string{"resize", "delete", "restore"})
	if argv, err := d.console(m); err != nil || !slices.Equal(argv, []string{"qm", "terminal", "101"}) {
		t.Fatalf("console: %v, %v", argv, err)
	}
}

func TestProxmoxRespectsTemplatesLocksProtectionAndTopology(t *testing.T) {
	for _, tc := range []struct {
		config       string
		snapshots    bool
		want, denied []string
	}{
		{"template: 1", false, []string{"clone"}, []string{"start", "delete", "resize", "snapshot"}},
		{"lock: suspended", false, []string{"resume"}, []string{"start", "delete", "resize", "clone"}},
		{"lock: migrate", false, nil, []string{"start", "delete", "resize", "clone"}},
		{"protection: 1\nsockets: 2", true, []string{"start", "restore"}, []string{"delete", "resize"}},
		{"sockets: 1\ncores: 2", true, []string{"start", "clone", "resize", "delete", "restore", "enable-autostart"}, []string{"pause", "restart"}},
	} {
		calls := []hvCall{pveConfigCall(pveGuestConfig + tc.config)}
		if tc.snapshots {
			calls = append(calls, pveSnapshotCall(pveColdSnapshots))
		}
		m, err := (proxmoxDriver{}).detail(t.Context(), hvScript(t, calls...), Machine{ID: "101", Name: "web", State: "stopped", Actions: []string{"clone"}})
		if err != nil {
			t.Fatal(err)
		}
		hvCheckActions(t, m, tc.want, tc.denied)
	}
}

func TestProxmoxNeverBypassesLocksOrForcesShutdown(t *testing.T) {
	d, m := proxmoxDriver{}, pveTestTarget()
	r := hvScript(t,
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "clone", "101", "102", "--name", "copy", "--full", "1"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "shutdown", "101"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "stop", "101"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "set", "101", "--cores", "4", "--memory", "2048"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "set", "101", "--onboot", "1"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "snapshot", "101", "before"}, ""},
		pveSnapshotCall(pveColdSnapshots),
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "rollback", "101", "before"}, ""},
		pveSnapshotCall(pveColdSnapshots),
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "delsnapshot", "101", "before"}, ""},
		pveConfigCall(pveGuestConfig),
		hvCall{[]string{"qm", "destroy", "101"}, ""},
	)
	if err := d.create(t.Context(), r, CreateRequest{Source: m.ID, sourceIdentity: m.identity, sourceDependencyRevision: m.dependencyRevision, Name: "copy", VMID: 102}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []Change{{Action: "shutdown"}, {Action: "force-stop"}, {Action: "resize", CPUs: 4, MemoryMiB: 2048},
		{Action: "enable-autostart"}, {Action: "snapshot", Snapshot: "before"}, {Action: "restore", Snapshot: "before"}, {Action: "delete-snapshot", Snapshot: "before"}, {Action: "delete"}} {
		if err := d.change(t.Context(), r, m, c); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"--help", "current", "a", strings.Repeat("a", 41), "vm/other"} {
		if err := d.change(t.Context(), r, m, Change{Action: "snapshot", Snapshot: name}); err == nil {
			t.Fatalf("accepted invalid snapshot name %q", name)
		}
	}
	if err := d.create(t.Context(), r, CreateRequest{Source: m.ID, Name: "copy", VMID: 99}); err == nil {
		t.Fatal("accepted invalid destination VMID")
	}
	if err := d.change(t.Context(), r, Machine{ID: "101 --skiplock"}, Change{Action: "start"}); err == nil {
		t.Fatal("accepted invalid VMID")
	}
}

func TestProxmoxLockedMachineDoesNotOfferAConsole(t *testing.T) {
	m, err := (proxmoxDriver{}).detail(t.Context(), hvScript(t, pveConfigCall(pveGuestConfig+"name: web\nlock: migrate\nserial0: socket")), Machine{ID: "101", Name: "web", State: "running"})
	if err != nil || m.Console != "" || len(m.Actions) != 0 {
		t.Fatalf("controls on migrating machine: %+v, %v", m, err)
	}
}

func TestProxmoxGuestIdentityComesFromConfiguration(t *testing.T) {
	d := proxmoxDriver{}
	m := Machine{ID: "101", Name: "web", State: "stopped", Actions: []string{"clone"}}
	for config, identity := range map[string]string{
		pveGuestConfig:                        pveGuestIdentity,
		"vmgenid: " + strings.ToUpper(hvUUID): "|" + hvUUID + "|",
		"smbios1: uuid=" + hvUUID + ",serial=sensitive\nvmgenid: 0": hvUUID + "||",
	} {
		r := hvScript(t, pveConfigCall(config), pveSnapshotCall("[]"))
		guest, err := d.detail(t.Context(), r, m)
		if err != nil || guest.identity != identity {
			t.Fatalf("identity in %+v, err=%v", guest, err)
		}
		hvCheckActions(t, guest, []string{"clone", "delete"}, nil)
	}
	m.State = "running"
	for _, config := range []string{"name: web", "vmgenid: 1", "smbios1: uuid=not-a-uuid", "meta: ctime=1234", "vmgenid: 00000000-0000-0000-0000-000000000000", "smbios1: uuid=FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"} {
		guest, err := d.detail(t.Context(), hvScript(t, pveConfigCall(config+"\nserial0: socket")), m)
		if err != nil || guest.Note == "" || len(guest.Actions) > 0 || guest.Console != "" || guest.identity != "" {
			t.Fatalf("unidentifiable guest: %+v, %v", guest, err)
		}
	}
}

func TestProxmoxRefusesReusedVMIDForDeleteAndClone(t *testing.T) {
	d := proxmoxDriver{}
	m := pveTestTarget()
	req := CreateRequest{Name: "other", Source: "101", VMID: 102, sourceIdentity: pveGuestIdentity, sourceDependencyRevision: m.dependencyRevision}
	for _, config := range []string{
		strings.Replace(pveGuestConfig, hvUUID, hvSecondUUID, 1),
		strings.Replace(pveGuestConfig, hvSecondUUID, hvUUID, 1),
		strings.Replace(pveGuestConfig, "1680000100", "1680000500", 1),
		pveGuestConfig + "lock: backup",
		pveGuestConfig + "vmgenid: " + hvUUID,
		"name: web",
	} {
		if err := d.change(t.Context(), hvScript(t, pveConfigCall(config)), m, Change{Action: "delete"}); err != errConflict {
			t.Fatalf("delete accepted changed guest %q: %v", config, err)
		}
		if err := d.create(t.Context(), hvScript(t, pveConfigCall(config)), req); err != errConflict {
			t.Fatalf("clone accepted changed guest %q: %v", config, err)
		}
	}
	for _, config := range []string{pveGuestConfig + "protection: 1", pveGuestConfig + "template: 1"} {
		if err := d.change(t.Context(), hvScript(t, pveConfigCall(config)), m, Change{Action: "delete"}); err != errConflict {
			t.Fatal("delete bypassed newly enabled protection")
		}
	}
	req.sourceIdentity = ""
	if err := d.create(t.Context(), hvScript(t), req); err != errConflict {
		t.Fatal("cloned without a confirmed source")
	}
}

func TestProxmoxRestoresOnlyConfirmedDiskSnapshotsWhileStopped(t *testing.T) {
	d := proxmoxDriver{}
	m := pveTestTarget()
	ledger := `[{"name":"current","running":false},{"name":"cold","vmstate":false,"snaptime":1704067200},
		{"name":"cold2","vmstate":"0","snaptime":1704067201},{"name":"ram","vmstate":1,"snaptime":1704067202},
		{"name":"unknown","snaptime":1704067203},{"name":"null","vmstate":null,"snaptime":1704067204}]`
	r := hvScript(t, pveConfigCall(pveGuestConfig), pveSnapshotCall(ledger))
	guest, err := d.detail(t.Context(), r, m)
	if err != nil || len(guest.Snapshots) != 5 {
		t.Fatalf("ledger: %+v, %v", guest, err)
	}
	hvCheckActions(t, guest, []string{"delete-snapshot", "restore"}, nil)
	for _, s := range guest.Snapshots {
		if s.NoRestore == strings.HasPrefix(s.Name, "cold") {
			t.Errorf("unexpected restore state: %+v", s)
		}
	}
	for _, changed := range []string{
		`[{"name":"current","running":0},{"name":"before","vmstate":true}]`,
		`[{"name":"current","running":0},{"name":"before"}]`,
		`[{"name":"current","running":0},{"name":"before","vmstate":null}]`,
		`[{"name":"current","running":1},{"name":"before","vmstate":0}]`,
		`[{"name":"current"},{"name":"before","vmstate":0}]`,
		`[{"name":"current","running":0},{"name":"before","vmstate":0,"snapstate":"prepare"}]`,
		`[{"name":"current","running":0},{"name":"before","vmstate":0},{"name":"before","vmstate":1}]`,
	} {
		changed = strings.ReplaceAll(changed, `"name":"before"`, `"name":"before","snaptime":1704067200`)
		guest, err := d.detail(t.Context(), hvScript(t, pveConfigCall(pveGuestConfig), pveSnapshotCall(changed)), m)
		if err != nil || slices.Contains(guest.Actions, "restore") {
			t.Errorf("unsafe restore offered: %s", changed)
		}
		if err := d.change(t.Context(), hvScript(t, pveSnapshotCall(changed)), m, Change{Action: "restore", Snapshot: "before"}); err != errConflict {
			t.Errorf("unsafe rollback: %s: %v", changed, err)
		}
	}
}

func TestProxmoxStaleApprovalsCannotReachReusedVMID(t *testing.T) {
	listing := pveListCall(`[{"vmid":101,"name":"same-name","status":"stopped","cpus":4,"maxmem":2147483648}]`)
	previous := pveConfigCall(pveGuestConfig + "name: same-name")
	replacement := pveConfigCall(strings.Replace(pveGuestConfig, hvUUID, hvSecondUUID, 1) + "name: same-name")
	ledger := pveSnapshotCall(pveColdSnapshots)
	r := hvScript(t, listing, previous, ledger, listing, replacement, ledger, listing, replacement, ledger)
	service := newService(r, proxmoxDriver{})
	defer service.Close()
	guest, err := service.Detail(t.Context(), "proxmox", "101")
	if err != nil || guest.TargetToken == "" {
		t.Fatalf("detail: %+v, %v", guest, err)
	}
	if err := service.Change(t.Context(), "proxmox", "101", Change{Action: "delete", TargetToken: guest.TargetToken}); err != errConflict {
		t.Fatalf("delete reused a numeric slot: %v", err)
	}
	if err := service.Create(t.Context(), "proxmox", CreateRequest{Source: "101", SourceToken: guest.TargetToken, Name: "copy", VMID: 102}); err != errConflict {
		t.Fatalf("clone reused a numeric slot: %v", err)
	}
}
