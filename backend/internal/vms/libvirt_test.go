package vms

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"slices"
	"strings"
	"testing"
)

const (
	hvUUID       = "6695eb01-f6a4-8304-79aa-97f2502e193f"
	hvSecondUUID = "6695eb01-f6a4-8304-79aa-97f2502e193e"
)

// Provider tests compare individual arguments, including names that resemble
// options or contain whitespace. Joining argv would lose that distinction.
type hvCall struct {
	argv []string
	out  string
}

func hvScript(t *testing.T, calls ...hvCall) testRunner {
	t.Helper()
	t.Cleanup(func() {
		if len(calls) != 0 {
			t.Errorf("missing call %q", calls[0].argv)
		}
	})
	return testRunner{runFunc: func(_ context.Context, tool string, args ...string) ([]byte, error) {
		t.Helper()
		actual := append([]string{tool}, args...)
		if len(calls) == 0 {
			t.Fatalf("unexpected call %q", actual)
		}
		want := calls[0]
		calls = calls[1:]
		if !slices.Equal(want.argv, actual) {
			t.Fatalf("got %q, want %q", actual, want.argv)
		}
		if want.out == "<unavailable>" {
			return nil, errCommand
		}
		return []byte(want.out), nil
	}}
}

func hvCheckActions(t *testing.T, m Machine, want, denied []string) {
	t.Helper()
	for _, action := range want {
		if !slices.Contains(m.Actions, action) {
			t.Errorf("%s missing for %q (%v)", action, m.Name, m.Actions)
		}
	}
	for _, action := range denied {
		if slices.Contains(m.Actions, action) {
			t.Errorf("should not offer %q for %q (%v)", action, m.Name, m.Actions)
		}
	}
	b, err := json.Marshal(m)
	if err != nil || strings.Contains(string(b), "sensitive") {
		t.Errorf("unsafe or unencodable VM response: %s %v", b, err)
	}
}

func virshCall(out string, args ...string) hvCall {
	return hvCall{append([]string{"virsh", "--connect", "qemu:///system"}, args...), out}
}

const (
	libvirtInfo = "Name: web\nUUID: " + hvUUID + "\nState: running\nCPU(s): 2\nMax memory: 4194304 KiB\nPersistent: yes\nAutostart: disable\nManaged save: no\n"
	libvirtXML  = `<domain type='kvm'><name>web</name><uuid>` + hvUUID + `</uuid>
	<vcpu>2</vcpu><devices><graphics passwd='sensitive'/>
	<console type='pty'/><disk type='file' device='disk'><driver type='qcow2'/><source file='/sensitive/image.qcow2'/><target dev='vda'/></disk>
	<disk device='cdrom'><readonly/><target dev='sda'/></disk>
	<interface type='network'><mac address='52:54:00:aa:bb:cc'/><source network='default'/><target dev='vnet0'/></interface>
	</devices></domain>`
)

func TestLibvirtInventoryAndSerialConsole(t *testing.T) {
	d := libvirtDriver{}
	r := hvScript(t,
		virshCall(hvUUID+" web\n"+hvSecondUUID+" staging box\n\n", "list", "--all", "--uuid", "--name"),
		virshCall("Domain: 'web'\n  state.state=1\n  vcpu.current=2\n  balloon.maximum=4194304\n\nDomain: 'staging box'\n  state.state=5\n", "domstats", "--state", "--vcpu", "--balloon", "--raw", "--nowait"),
		virshCall(libvirtInfo, "dominfo", hvUUID),
		virshCall(libvirtXML, "dumpxml", hvUUID),
		virshCall("Target Capacity Allocation Physical\n vda 10737418240 500 600\n sda 2147483648 12 10\n", "domblkinfo", hvUUID, "--all"),
		virshCall("vnet0 52:54:00:AA:BB:CC ipv4 192.168.122.4/24\nvnet1 52:00:00:00:00:00 ipv4 192.168.1.22/24\n", "domifaddr", hvUUID, "--source", "lease", "--full"),
		virshCall("before patch\n", "snapshot-list", hvUUID, "--name"),
		virshCall(" before patch   2026-12-29 04:37:42 +0000   running\n", "snapshot-list", hvUUID),
	)
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 2 || list[1].Name != "staging box" || list[1].State != "stopped" ||
		list[0].State != "running" || list[0].CPUs != 2 || list[0].MemoryMiB != 4096 {
		t.Fatalf("list: %+v %v", list, err)
	}
	hvCheckActions(t, list[1], []string{"clone"}, nil)
	m, err := d.detail(t.Context(), r, list[0])
	if err != nil || m.CPUs != 2 || m.MemoryMiB != 4096 || m.DiskGiB != 10 || len(m.Disks) != 1 || m.Disks[0].Format != "qcow2" ||
		len(m.Networks) != 1 || m.Networks[0].Network != "default" || !slices.Equal(m.Addresses, []string{"192.168.122.4"}) ||
		len(m.Snapshots) != 1 || m.Snapshots[0].Name != "before patch" || !m.Snapshots[0].NoRestore || m.Autostart == nil || *m.Autostart {
		t.Fatalf("detail: %+v %v", m, err)
	}
	hvCheckActions(t, m, []string{"shutdown", "restart", "pause", "force-stop", "enable-autostart", "snapshot", "delete-snapshot"}, []string{"restore", "delete", "undefine", "clone", "resize"})
	console, err := d.console(m)
	if err != nil || !slices.Equal(console, []string{"virsh", "--connect", "qemu:///system", "console", hvUUID, "--safe"}) {
		t.Fatalf("console: %v %v", console, err)
	}
}

func TestLibvirtStoppedAndSavedGuestCapabilities(t *testing.T) {
	for _, tc := range []struct {
		name, info, snapshots, state string
		want, denied                 []string
	}{
		{"stopped", libvirtInfo, "", "stopped", []string{"start", "snapshot", "clone", "undefine", "resize"}, []string{"force-stop", "delete", "restore"}},
		{"saved", strings.Replace(libvirtInfo, "Managed save: no", "Managed save: yes", 1), "", "suspended", []string{"start"}, []string{"undefine", "delete", "clone", "resize", "snapshot"}},
		{"transient", strings.Replace(libvirtInfo, "Persistent: yes", "Persistent: no", 1), "", "stopped", nil, []string{"shutdown", "start", "enable-autostart", "delete", "undefine", "resize", "clone"}},
		{"retained snapshot", libvirtInfo, "keep\n", "stopped", []string{"restore", "delete-snapshot"}, []string{"undefine"}},
		{"snapshot list unavailable", libvirtInfo, "<unavailable>", "stopped", []string{"start", "clone"}, []string{"restore", "delete-snapshot", "undefine", "snapshot"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := []hvCall{virshCall(strings.Replace(tc.info, "running", "shut off", 1), "dominfo", hvUUID),
				virshCall(libvirtXML, "dumpxml", hvUUID), virshCall("", "domblkinfo", hvUUID, "--all"),
				virshCall(tc.snapshots, "snapshot-list", hvUUID, "--name")}
			if tc.snapshots == "keep\n" {
				calls = append(calls, virshCall(" keep   2026-12-29 04:37:42 +0000   shutoff\n", "snapshot-list", hvUUID))
			}
			r := hvScript(t, calls...)
			d := libvirtDriver{}
			m, err := d.detail(t.Context(), r, Machine{ID: hvUUID, Name: "web", Actions: []string{"clone"}})
			if err != nil || m.State != tc.state || m.Console != "" {
				t.Fatalf("got %+v %v", m, err)
			}
			hvCheckActions(t, m, tc.want, tc.denied)
			if _, err := d.console(m); err == nil {
				t.Fatal("console offered while not running")
			}
		})
	}
}

func TestLibvirtCloneAndResizeRefuseUnsafeSources(t *testing.T) {
	for _, insert := range []string{"<hostdev/>", "<filesystem/>", "<tpm/>", "<interface type='hostdev'/>",
		"<disk type='block' device='disk'/>", "<disk type='file' device='disk'><shareable/><source file='/data/a'/></disk>",
		"<disk type='file' device='disk'><source file='/data/b'/><backingStore><source file='/data/base'/></backingStore></disk>"} {
		dom := strings.Replace(libvirtXML, "<devices>", "<devices>"+insert, 1)
		h := hvScript(t, virshCall(dom, "dumpxml", hvUUID))
		if err := (libvirtDriver{}).create(t.Context(), h, CreateRequest{Name: "other", Source: hvUUID}); err == nil {
			t.Fatalf("accepted %s", insert)
		}
	}
	for _, insert := range []string{"<cpu><topology/></cpu>", "<cpu><numa/></cpu>", "<cputune/>", "<vcpus/>", "<maxMemory/>"} {
		var domain libvirtDomain
		body := strings.Replace(libvirtXML, "<devices>", insert+"<devices>", 1)
		if xml.Unmarshal([]byte(body), &domain) != nil || domain.resizable() {
			t.Fatalf("accepted topology %s", insert)
		}
	}
}

func TestLibvirtMutationsUseUUIDAndFixedArguments(t *testing.T) {
	d := libvirtDriver{}
	m := Machine{ID: hvUUID, Name: "web", State: "stopped", Snapshots: []Snapshot{
		{ID: "--force", Name: "--force", Created: libvirtTestTime},
		{ID: "before patch", Name: "before patch", Created: libvirtTestTime, NoRestore: true},
	}}
	r := hvScript(t, virshCall(libvirtXML, "dumpxml", hvUUID),
		hvCall{[]string{"virt-clone", "--connect", "qemu:///system", "--original=web", "--name", "demo", "--auto-clone"}, ""},
		hvCall{[]string{"virt-xml", "--connect", "qemu:///system", "web", "--edit", "--xml", "./vcpu=3", "--xml", "./memory=2097152", "--xml", "./currentMemory=2097152"}, ""},
		virshCall("", "snapshot-create-as", hvUUID, "--name=before", "--atomic"),
		virshCall(libvirtTestSnapshotXML("--force", "shutoff"),
			"snapshot-dumpxml", hvUUID, "--snapshotname=--force"),
		virshCall("", "snapshot-revert", hvUUID, "--snapshotname=--force"),
		virshCall(libvirtTestSnapshotXML("before patch", "running"), "snapshot-dumpxml", hvUUID, "--snapshotname=before patch"),
		virshCall("", "snapshot-delete", hvUUID, "--snapshotname=before patch"),
		virshCall("", "destroy", hvUUID),
		virshCall("", "undefine", hvUUID),
	)
	var source libvirtDomain
	if err := xml.Unmarshal([]byte(libvirtXML), &source); err != nil {
		t.Fatal(err)
	}
	if err := d.create(t.Context(), r, CreateRequest{Name: "demo", Source: hvUUID, sourceDependencyRevision: source.storageRevision()}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []Change{{Action: "resize", CPUs: 3, MemoryMiB: 2048}, {Action: "snapshot", Snapshot: "before"},
		{Action: "restore", Snapshot: "--force"}, {Action: "delete-snapshot", Snapshot: "before patch"}, {Action: "force-stop"}, {Action: "undefine"}} {
		if err := d.change(t.Context(), r, m, c); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.change(t.Context(), r, m, Change{Action: "delete"}); err != errUnsupported {
		t.Fatal("unexpected libvirt delete")
	}
	m.ID = "--force"
	if err := d.change(t.Context(), r, m, Change{Action: "start"}); err != errInvalid {
		t.Fatal("invalid UUID")
	}
}

func TestLibvirtRejectsChangedUUID(t *testing.T) {
	d := libvirtDriver{}
	r := hvScript(t, virshCall(libvirtInfo, "dominfo", hvUUID), virshCall(strings.Replace(libvirtXML, hvUUID, hvSecondUUID, 1), "dumpxml", hvUUID))
	if _, err := d.detail(t.Context(), r, Machine{ID: hvUUID, Name: "web"}); err != errConflict {
		t.Fatal("acted on a different UUID")
	}
}

func TestLibvirtUsesOnlyConfiguredGuestNICs(t *testing.T) {
	for _, state := range []string{"connected", "disconnected"} {
		var dom libvirtDomain
		body := strings.Replace(libvirtXML, "<devices>", "<devices><channel type='unix'><target name='org.qemu.guest_agent.0' state='"+state+"'/></channel>", 1)
		if err := xml.Unmarshal([]byte(body), &dom); err != nil {
			t.Fatal(err)
		}
		calls := []hvCall{
			virshCall("", "domblkinfo", hvUUID, "--all"),
			virshCall("<unavailable>", "domifaddr", hvUUID, "--source", "lease", "--full"),
		}
		var want []string
		if state == "connected" {
			calls = append(calls, virshCall("eth0 52:54:00:AA:BB:CC ipv4 10.10.0.2/24\neth0 52:54:00:AA:BB:CC ipv6 fe80::ab/64\neth1 00:11:22:33:44:55 ipv4 192.168.1.2/24",
				"domifaddr", hvUUID, "--source", "agent", "--full"))
			want = []string{"10.10.0.2"}
		}
		m := Machine{ID: hvUUID, State: "running"}
		dom.devices(t.Context(), hvScript(t, calls...), &m)
		if !slices.Equal(m.Addresses, want) {
			t.Fatalf("%s agent addresses = %v", state, m.Addresses)
		}
	}
}

func TestLibvirtRejectsAmbiguousEditNames(t *testing.T) {
	for _, name := range []string{"1_2", "999999999999999999999999", hvUUID, "-x", "."} {
		m := Machine{ID: hvUUID, Name: name}
		if err := (libvirtDriver{}).change(t.Context(), hvScript(t), m, Change{Action: "resize", CPUs: 2, MemoryMiB: 1024}); err != errInvalid {
			t.Errorf("ambiguous name %q returned %v", name, err)
		}
	}
}

func TestLibvirtLifecycleActionsFollowActiveDomainPolicy(t *testing.T) {
	for _, tc := range []struct {
		policy       string
		want, denied []string
	}{
		{"<on_poweroff>destroy</on_poweroff><on_reboot>restart</on_reboot>", []string{"shutdown", "restart"}, nil},
		{"<on_poweroff>restart</on_poweroff>", []string{"restart"}, []string{"shutdown"}},
		{"<on_reboot>destroy</on_reboot>", []string{"shutdown"}, []string{"restart"}},
		{"<on_poweroff>preserve</on_poweroff><on_reboot>rename-restart</on_reboot>", []string{"pause"}, []string{"shutdown", "restart"}},
	} {
		xml := strings.Replace(libvirtXML, "<devices>", tc.policy+"<devices>", 1)
		r := hvScript(t, virshCall(libvirtInfo, "dominfo", hvUUID), virshCall(xml, "dumpxml", hvUUID),
			virshCall("", "domblkinfo", hvUUID, "--all"), virshCall("", "domifaddr", hvUUID, "--source", "lease", "--full"),
			virshCall("", "snapshot-list", hvUUID, "--name"))
		m, err := (libvirtDriver{}).detail(t.Context(), r, Machine{ID: hvUUID, Name: "web"})
		if err != nil {
			t.Fatal(err)
		}
		hvCheckActions(t, m, tc.want, tc.denied)
	}
}

func TestLibvirtSnapshotLedgerRetainsMemorySnapshotsForDeletionOnly(t *testing.T) {
	const table = " cold   2026-12-29 04:37:42 +0000   shutoff\n live   2026-12-29 04:37:42 +0000   running\n disks only   2026-12-29 04:37:42 +0000   disk-snapshot\n"
	for _, filtered := range []string{table, "<unavailable>", "", strings.Replace(table, "live", "other", 1), strings.Replace(table, "live", "cold", 1), strings.Replace(table, "04:37:42", "04:37:99", 1)} {
		r := hvScript(t, virshCall(strings.Replace(libvirtInfo, "running", "shut off", 1), "dominfo", hvUUID),
			virshCall(libvirtXML, "dumpxml", hvUUID), virshCall("", "domblkinfo", hvUUID, "--all"),
			virshCall("live\ncold\ndisks only\n", "snapshot-list", hvUUID, "--name"),
			virshCall(filtered, "snapshot-list", hvUUID))
		m, err := (libvirtDriver{}).detail(t.Context(), r, Machine{ID: hvUUID, Name: "web"})
		restorable := filtered == table
		if err != nil || len(m.Snapshots) != 3 || !m.Snapshots[0].NoRestore || m.Snapshots[1].NoRestore == restorable || m.Snapshots[2].NoRestore == restorable ||
			slices.Contains(m.Actions, "restore") != restorable || slices.Contains(m.Actions, "delete-snapshot") != restorable ||
			(m.Snapshots[1].Created == libvirtTestTime) != restorable {
			t.Fatalf("snapshot ledger (%q): %+v %v", filtered, m, err)
		}
		hvCheckActions(t, m, []string{"snapshot"}, []string{"undefine"})
	}
}

func TestLibvirtRestoreRechecksSnapshotContent(t *testing.T) {
	d := libvirtDriver{}
	m := Machine{ID: hvUUID, State: "stopped", Snapshots: []Snapshot{{ID: "before", Name: "before", Created: libvirtTestTime}}}
	change := Change{Action: "restore", Snapshot: "before"}
	base := libvirtTestSnapshotXML("before", "disk-snapshot")
	for _, changed := range []string{
		strings.Replace(base, "disk-snapshot", "running", 1), strings.Replace(base, "disk-snapshot", "paused", 1),
		strings.Replace(base, "disk-snapshot", "unknown", 1), strings.Replace(base, "'no'", "'internal'", 1),
		strings.Replace(base, "'no'", "'external'", 1), strings.Replace(base, hvUUID, hvSecondUUID, 1),
		strings.Replace(base, "before", "another", 1), "<domainsnapshot/>", "<unavailable>",
	} {
		r := hvScript(t, virshCall(changed, "snapshot-dumpxml", hvUUID, "--snapshotname=before"))
		if err := d.change(t.Context(), r, m, change); err == nil {
			t.Errorf("restored unsafe snapshot %q", changed)
		}
	}
	r := hvScript(t, virshCall(base, "snapshot-dumpxml", hvUUID, "--snapshotname=before"),
		virshCall("", "snapshot-revert", hvUUID, "--snapshotname=before"))
	if err := d.change(t.Context(), r, m, change); err != nil {
		t.Fatal(err)
	}
	m.State = "running"
	if err := d.change(t.Context(), hvScript(t), m, change); err != errConflict {
		t.Fatal("restored running guest")
	}
}
