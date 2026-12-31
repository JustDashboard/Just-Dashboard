package vms

import (
	"slices"
	"testing"
)

func vboxCall(out string, args ...string) hvCall {
	return hvCall{append([]string{"VBoxManage"}, args...), out}
}

func TestVirtualBoxInventoryAndDetail(t *testing.T) {
	d := virtualboxDriver{}
	r := hvScript(t,
		vboxCall(`"VM "one"" {`+hvUUID+`}
"lab" {`+hvSecondUUID+`}
`, "list", "vms"),
		vboxCall(`Name: VM "one"
UUID: `+hvUUID+`
Memory size: 512MB
Number of CPUs: 2
State: powered off (since yesterday)
   Name: restore (UUID: sensitive)
Name: lab
UUID: `+hvSecondUUID+`
State: saved (since yesterday)
`, "list", "--long", "vms"),
		vboxCall(`name="VM \"one\""
UUID="`+hvUUID+`"
CfgFile="/sensitive/VM.vbox"
VMState="poweroff"
ostype="Ubuntu (64-bit)"
memory=1024
cpus=4
autostart-enabled="off"
"SATA-0-0"="/sensitive/disk.vdi"
"SATA-ImageUUID-0-0"="`+hvSecondUUID+`"
"SATA-ImageUUID-1-0"="`+hvUUID+`"
macaddress1="080027B23076"
nic1="nat"
nic2="none"
SnapshotName="before"
SnapshotUUID="`+hvUUID+`"
SnapshotName-1-2="after update"
SnapshotUUID-1-2="`+hvSecondUUID+`"
CurrentSnapshotName="after update"
CurrentSnapshotUUID="`+hvSecondUUID+`"
`, "showvminfo", hvUUID, "--machinereadable"),
		vboxCall("UUID: "+hvSecondUUID+"\nLocation: sensitive\nStorage format: VDI\nCapacity: 8192 MBytes\n", "list", "hdds"),
		vboxCall("Autostart database path:    /sensitive\n", "list", "systemproperties"),
	)
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 2 || list[0].Name != `VM "one"` || list[0].State != "stopped" || list[0].CPUs != 2 || list[0].MemoryMiB != 512 || list[1].State != "suspended" {
		t.Fatalf("list: %+v %v", list, err)
	}
	hvCheckActions(t, list[0], []string{"clone"}, nil)
	hvCheckActions(t, list[1], nil, []string{"clone"})
	m, err := d.detail(t.Context(), r, list[0])
	if err != nil || m.MemoryMiB != 1024 || m.CPUs != 4 || m.DiskGiB != 8 || len(m.Disks) != 1 || m.Disks[0].Format != "VDI" ||
		len(m.Networks) != 1 || m.Networks[0].MAC != "08:00:27:b2:30:76" || len(m.Snapshots) != 2 || m.Snapshots[1].Name != "after update" {
		t.Fatalf("detail: %+v %v", m, err)
	}
	hvCheckActions(t, m, []string{"clone", "delete", "resize", "start", "enable-autostart", "snapshot", "restore", "delete-snapshot"}, []string{"shutdown", "force-stop"})
}

func TestVirtualBoxGuestAddressesAndRebootNeedGuestAdditions(t *testing.T) {
	d := virtualboxDriver{}
	r := hvScript(t,
		vboxCall(`name="live"
UUID="`+hvUUID+`"
VMState="running"
nic1="bridged"
macaddress1="080027B23076"
GuestAdditionsRunLevel=2
`, "showvminfo", hvUUID, "--machinereadable"),
		vboxCall(`Name: /VirtualBox/GuestInfo/Net/0/V4/IP, value: 10.2.3.4, timestamp: 123, flags:
Name: /VirtualBox/GuestInfo/Net/0/MAC, value: 080027B23076, timestamp: 124, flags:
Name: /VirtualBox/GuestInfo/Net/1/V4/IP, value: 10.4.5.6, timestamp: 123, flags:
Name: /VirtualBox/GuestInfo/Net/0/V4/IP, value: sensitive, timestamp: 123, flags:
`, "guestproperty", "enumerate", hvUUID, "--old-format", "/VirtualBox/GuestInfo/Net/*"))
	m, err := d.detail(t.Context(), r, Machine{Name: "live", ID: hvUUID, Actions: []string{"clone"}})
	if err != nil || !slices.Equal(m.Addresses, []string{"10.2.3.4"}) {
		t.Fatalf("detail: %+v %v", m, err)
	}
	hvCheckActions(t, m, []string{"shutdown", "restart", "pause", "force-stop", "snapshot"}, []string{"delete", "clone", "resize"})
	if _, err := d.console(m); err == nil {
		t.Fatal("VirtualBox has no direct guest console")
	}
}

func TestVirtualBoxUnavailableSummaryAndAmbiguousDetail(t *testing.T) {
	d := virtualboxDriver{}
	r := hvScript(t, vboxCall("\"vm\" {"+hvUUID+"}\n", "list", "vms"), vboxCall("<unavailable>", "list", "--long", "vms"), vboxCall("name=\"vm\"\nUUID=\""+hvUUID+"\"\nVMState=\"running\"\nVMState=\"poweroff\"\n", "showvminfo", hvUUID, "--machinereadable"))
	machines, err := d.list(t.Context(), r)
	if err != nil || len(machines) != 1 || machines[0].State != "unknown" || machines[0].Note == "" {
		t.Fatalf("list: %+v %v", machines, err)
	}
	if _, err := d.detail(t.Context(), r, machines[0]); err != errConflict {
		t.Fatal("ambiguous VM state accepted")
	}
}

func TestVirtualBoxUsesNativeUUIDsAndShutsDownGracefully(t *testing.T) {
	d, m := virtualboxDriver{}, Machine{ID: hvUUID, Name: "--help", State: "running"}
	stopped := vboxCall("name=\"--help\"\nUUID=\""+hvUUID+"\"\nVMState=\"poweroff\"\n", "showvminfo", hvUUID, "--machinereadable")
	m.dependencyRevision = vboxStorageRevision(map[string]string{"name": m.Name})
	r := hvScript(t,
		stopped,
		vboxCall("", "clonevm", hvUUID, "--name=other", "--register"),
		vboxCall("", "startvm", hvUUID, "--type=headless"),
		vboxCall("", "controlvm", hvUUID, "acpipowerbutton"),
		vboxCall("", "controlvm", hvUUID, "reboot"),
		vboxCall("", "controlvm", hvUUID, "poweroff"),
		vboxCall("", "modifyvm", hvUUID, "--cpus=4", "--memory=4096"),
		vboxCall("", "snapshot", hvUUID, "take", "before", "--live"),
		vboxCall("", "snapshot", hvUUID, "restore", hvSecondUUID),
		vboxCall("", "snapshot", hvUUID, "delete", hvSecondUUID),
		stopped,
		vboxCall("", "unregistervm", hvUUID, "--delete"))
	if err := d.create(t.Context(), r, CreateRequest{Source: hvUUID, Name: "other", sourceDependencyRevision: m.dependencyRevision}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []Change{{Action: "start"}, {Action: "shutdown"}, {Action: "restart"}, {Action: "force-stop"}, {Action: "resize", CPUs: 4, MemoryMiB: 4096},
		{Action: "snapshot", Snapshot: "before"}, {Action: "restore", Snapshot: hvSecondUUID}, {Action: "delete-snapshot", Snapshot: hvSecondUUID}, {Action: "delete"}} {
		if c.Action == "delete" {
			m.State = "stopped"
		}
		if err := d.change(t.Context(), r, m, c); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []Change{{Action: "snapshot", Snapshot: "@file"}, {Action: "restore", Snapshot: "before"}, {Action: "delete-snapshot", Snapshot: "--help"}} {
		if err := d.change(t.Context(), r, m, c); err != errInvalid {
			t.Errorf("accepted %+v", c)
		}
	}
}
