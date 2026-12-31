package vms

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const (
	vmwareLive   = "/root/sensitive/Dev VM.vmx"
	vmwareCold   = "/root/sensitive/Old lab.vmx"
	vmwareConfig = `config.version = "8"
virtualHW.version = "21"
uuid.bios = "42 01 56 78 00 2a 67 33-a8 18 44 cf 39 6b d3 ab"
displayName = "Dev VM"
numvcpus = "4"
memsize = "4096"
guestOS = "ubuntu-64"
ethernet0.present = "TRUE"
ethernet0.connectionType = "nat"
ethernet0.generatedAddress = "00:50:56:ff:22:33"
ethernet1.present = "FALSE"
scsi0:0.present = "TRUE"
scsi0:0.fileName = "sensitive.vmdk"
sata0:1.present = "TRUE"
sata0:1.fileName = "sensitive.iso"
`
)

func vmwareWithFiles(files map[string]string) vmwareDriver {
	return vmwareDriver{read: func(name string) ([]byte, error) {
		if content, exists := files[name]; exists {
			return []byte(content), nil
		}
		return nil, os.ErrNotExist
	}}
}

func vmrunCall(out string, args ...string) hvCall {
	return hvCall{append([]string{"vmrun", "-T", "ws"}, args...), out}
}

const vmwareLedger = "/root/sensitive/Dev VM.vmsd"

func vmwareTestLedger(name string) string {
	return `snapshot.numSnapshots = "1"
snapshot0.uid = "1"
snapshot0.displayName = "` + name + `"
snapshot0.filename = "sensitive.vmsn"
snapshot0.createTimeHigh = "395245"
snapshot0.createTimeLow = "-1123646450"
`
}

func TestVMwareInventoryAndGuestTools(t *testing.T) {
	d := vmwareWithFiles(map[string]string{
		vmwareInventory: `vmlist0.config = "/root/sensitive/Dev VM.vmx"
vmlist1.config = "/root/sensitive/Old lab.vmx"
vmlist2.config = "/root/sensitive/Missing.vmx"
vmlist3.config = "../vm.vmx"
vmlist4.config = "https://example.invalid/host.vmx"
other.config = "/root/sensitive/Unregistered.vmx"`,
		vmwareLive:                         vmwareConfig,
		vmwareCold:                         strings.Replace(vmwareConfig, "Dev VM", "Old lab", 1),
		"/root/sensitive/Old lab.vmsd":     vmwareTestLedger("Before patch"),
		"/root/sensitive/Unregistered.vmx": vmwareConfig,
	})
	r := hvScript(t,
		vmrunCall("Total running VMs: 1\n"+vmwareLive+"\n", "list"),
		vmrunCall("192.168.12.4\r\n", "getGuestIPAddress", vmwareLive),
		vmrunCall("Total snapshots: 1\nClean install\n", "listSnapshots", vmwareLive),
		vmrunCall("Total snapshots: 1\nBefore patch\n", "listSnapshots", vmwareCold),
	)
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 2 || list[0].Name != "Dev VM" || list[0].State != "running" || list[0].ID == list[1].ID || list[1].State != "stopped" {
		t.Fatalf("inventory = %+v, %v", list, err)
	}
	live, err := d.detail(t.Context(), r, list[0])
	if err != nil || live.CPUs != 4 || live.MemoryMiB != 4096 || live.OS != "ubuntu-64" || live.identity != "42 01 56 78 00 2a 67 33-a8 18 44 cf 39 6b d3 ab" ||
		len(live.Networks) != 1 || live.Networks[0].MAC != "00:50:56:ff:22:33" || live.Networks[0].Network != "nat" ||
		!slices.Equal(live.Addresses, []string{"192.168.12.4"}) || len(live.Disks) != 1 || live.Disks[0].Format != "VMDK" ||
		len(live.Snapshots) != 1 || live.Snapshots[0].ID != "Clean install" {
		t.Fatalf("detail = %+v, %v", live, err)
	}
	hvCheckActions(t, live, []string{"shutdown", "restart", "force-stop", "snapshot"}, []string{"start", "restore", "delete-snapshot"})
	cold, err := d.detail(t.Context(), r, list[1])
	if err != nil || cold.Name != "Old lab" || cold.vmxPath != vmwareCold {
		t.Fatalf("stopped guest = %+v, %v", cold, err)
	}
	hvCheckActions(t, cold, []string{"start", "restore", "snapshot", "delete-snapshot"}, []string{"delete", "clone", "resize", "force-stop"})
}

func TestVMwareVerifyConfigAndControls(t *testing.T) {
	files := map[string]string{vmwareLive: vmwareConfig, vmwareInventory: `vmlist1.config = "` + vmwareLive + `"`}
	files[vmwareLedger] = vmwareTestLedger("Sample backup")
	d := vmwareWithFiles(files)
	m := vmwareMachine(vmwareLive, vmwareFields([]byte(vmwareConfig)), true)
	for _, tc := range []struct{ action, snapshot, verb, option string }{
		{"shutdown", "", "stop", "soft"},
		{"restart", "", "reset", "soft"},
		{"force-stop", "", "stop", "hard"},
		{"start", "", "start", "nogui"},
		{"snapshot", "clean", "snapshot", "clean"},
		{"restore", "Sample backup", "revertToSnapshot", "Sample backup"},
		{"delete-snapshot", "Sample backup", "deleteSnapshot", "Sample backup"},
	} {
		current, selected := "Total running VMs: 1\n"+vmwareLive, m
		if tc.action == "start" || tc.action == "restore" || tc.action == "delete-snapshot" {
			current, selected.State = "Total running VMs: 0", "stopped"
		}
		if tc.action == "restore" || tc.action == "delete-snapshot" {
			selected.Snapshots = []Snapshot{{ID: tc.snapshot, Name: tc.snapshot}}
			selected.dependencyRevision = d.snapshotRevision(selected, vmwareFields([]byte(vmwareConfig)))
		}
		r := hvScript(t, vmrunCall(current, "list"), vmrunCall("", tc.verb, vmwareLive, tc.option))
		if err := d.change(t.Context(), r, selected, Change{Action: tc.action, Snapshot: tc.snapshot}); err != nil {
			t.Fatalf("%s = %v", tc.action, err)
		}
	}
	r := hvScript(t)
	for _, name := range []string{"", "parent/child", " -foo", "-deleteChildren", "@file", "a\nb", "a\\b"} {
		if err := d.change(t.Context(), r, m, Change{Action: "restore", Snapshot: name}); !errors.Is(err, errInvalid) {
			t.Errorf("unsafe snapshot %q returned %v", name, err)
		}
	}
	for _, data := range []string{
		strings.Replace(vmwareConfig, "42 01", "77 01", 1),
		strings.Replace(vmwareConfig, "Dev VM", "Another", 1),
		vmwareConfig + `encryption.keySafe = "sensitive"`,
		"",
	} {
		files[vmwareLive] = data
		live := hvScript(t, vmrunCall("Total running VMs: 1\n"+vmwareLive, "list"))
		if err := d.change(t.Context(), live, m, Change{Action: "force-stop"}); !errors.Is(err, errConflict) {
			t.Fatalf("changed VMX was trusted: %v", err)
		}
	}
	delete(files, vmwareLive)
	if _, err := d.detail(t.Context(), r, m); !errors.Is(err, errConflict) {
		t.Fatalf("missing configuration = %v", err)
	}
	if err := d.change(t.Context(), r, Machine{ID: vmwareLive}, Change{Action: "start"}); !errors.Is(err, errUnsupported) {
		t.Fatal("client path accepted")
	}
}

func TestVMwareIncompleteAndAmbiguousResults(t *testing.T) {
	d := vmwareWithFiles(map[string]string{})
	for _, out := range []string{"", "Total running VMs: 0\nextra", "Total running VMs: 1\n-relative.vmx", "Total running VMs: 2\n/a.vmx\n/a.vmx"} {
		if _, err := d.list(t.Context(), hvScript(t, vmrunCall(out, "list"))); !errors.Is(err, errUnavailable) {
			t.Errorf("accepted incomplete inventory %q, %v", out, err)
		}
	}
	list, err := d.list(t.Context(), hvScript(t, vmrunCall("Total running VMs: 1\n"+vmwareLive, "list")))
	if err != nil || len(list) != 1 || list[0].Note == "" || list[0].vmxPath != "" || len(list[0].Actions) != 0 {
		t.Fatalf("missing VMX enabled controls: %+v, %v", list, err)
	}
	config := vmwareConfig + `checkpoint.vmState = "Dev VM.vmss"`
	d = vmwareWithFiles(map[string]string{vmwareLive: config})
	m := vmwareMachine(vmwareLive, vmwareFields([]byte(config)), false)
	m, err = d.detail(t.Context(), hvScript(t, vmrunCall("Total snapshots: 0\n", "listSnapshots", vmwareLive)), m)
	if err != nil || m.State != "suspended" || !slices.Equal(m.Actions, []string{"start"}) {
		t.Fatalf("suspended guest = %+v, %v", m, err)
	}
	m = vmwareMachine(vmwareLive, vmwareFields([]byte(config)), true)
	for _, output := range []string{"<unavailable>", "Total snapshots: 2\nonly one", "Total snapshots: 2\nOld\nold", "Total snapshots: 1\na/b"} {
		r := hvScript(t, vmrunCall("not-an-ip", "getGuestIPAddress", vmwareLive), vmrunCall(output, "listSnapshots", vmwareLive))
		got, err := d.detail(t.Context(), r, m)
		if err != nil || len(got.Addresses) != 0 || len(got.Snapshots) != 0 || got.Note == "" {
			t.Fatalf("invalid optional results = %+v, %v", got, err)
		}
		hvCheckActions(t, got, []string{"shutdown"}, []string{"snapshot", "restore", "delete-snapshot"})
	}
}

func TestVMwareOwnedFiles(t *testing.T) {
	root := t.TempDir()
	uid := uint32(os.Geteuid())
	dir := filepath.Join(root, "root", "sensitive")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, vmwareLive)
	if err := os.WriteFile(path, []byte(vmwareConfig), 0600); err != nil {
		t.Fatal(err)
	}
	if data, err := readVMwareOwned(root, vmwareLive, uid); err != nil || string(data) != vmwareConfig {
		t.Fatalf("valid VMX = %v", err)
	}
	if _, err := readVMwareOwned(root, vmwareLive, uid+1); err == nil {
		t.Fatal("accepted another account’s VMX")
	}
	reject := func(name string) {
		t.Helper()
		if _, err := readVMwareOwned(root, name, uid); err == nil {
			t.Errorf("accepted file %q", name)
		}
	}
	for _, name := range []string{"", "./vm.vmx", "/a/../b.vmx", "/a\n.vmx", "/a.vmdk", "//x.vmx", "/a.vmx/"} {
		if vmwareConfigPath(name) {
			t.Errorf("accepted path %q", name)
		}
	}
	for _, p := range []string{path, dir} {
		if err := os.Chmod(p, 0777); err != nil {
			t.Fatal(err)
		}
		reject(vmwareLive)
		if err := os.Chmod(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(path, dir+"/link.vmx"); err != nil {
		t.Fatal(err)
	}
	reject("/root/sensitive/link.vmx")
	if err := os.Symlink(dir, root+"/linked"); err != nil {
		t.Fatal(err)
	}
	reject("/linked/Dev VM.vmx")
	if err := os.Link(path, dir+"/hard.vmx"); err != nil {
		t.Fatal(err)
	}
	reject(vmwareLive)
	if err := os.Remove(dir + "/hard.vmx"); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, vmwareMaxFile+1); err != nil {
		t.Fatal(err)
	}
	reject(vmwareLive)
}

func TestVMwareRechecksLivePowerStateBeforeDispatch(t *testing.T) {
	files := map[string]string{vmwareLive: vmwareConfig, vmwareInventory: `vmlist1.config = "` + vmwareLive + `"`}
	files[vmwareLedger] = vmwareTestLedger("Before")
	d := vmwareWithFiles(files)
	m := vmwareMachine(vmwareLive, vmwareFields([]byte(vmwareConfig)), false)
	started := vmrunCall("Total running VMs: 1\n"+vmwareLive, "list")
	stopped := vmrunCall("Total running VMs: 0", "list")
	r := hvScript(t, vmrunCall("Total snapshots: 1\nBefore", "listSnapshots", vmwareLive), started)
	m, err := d.detail(t.Context(), r, m)
	if err != nil || !slices.Contains(m.Actions, "restore") {
		t.Fatalf("snapshot detail: %+v, %v", m, err)
	}
	if err := d.change(t.Context(), r, m, Change{Action: "restore", Snapshot: "Before"}); err != errConflict {
		t.Fatalf("guest started during snapshot read: %v", err)
	}
	if err := d.change(t.Context(), hvScript(t), m, Change{Action: "snapshot", Snapshot: "before"}); err != errConflict {
		t.Fatalf("created a case-ambiguous snapshot: %v", err)
	}
	m.State = "running"
	if err := d.change(t.Context(), hvScript(t, stopped), m, Change{Action: "force-stop"}); err != errConflict {
		t.Fatalf("guest stopped before force-stop: %v", err)
	}
	m.State = "stopped"
	files[vmwareLive] = vmwareConfig + `checkpoint.vmState = "dev.vmss"`
	if err := d.change(t.Context(), hvScript(t, stopped), m, Change{Action: "start"}); err != errConflict {
		t.Fatalf("guest was suspended before start: %v", err)
	}
	files[vmwareLive] = vmwareConfig
	delete(files, vmwareInventory)
	if err := d.change(t.Context(), hvScript(t, stopped), m, Change{Action: "start"}); err != errConflict {
		t.Fatalf("guest was unregistered before start: %v", err)
	}
}
