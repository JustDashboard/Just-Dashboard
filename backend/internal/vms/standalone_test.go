package vms

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func fakeHypervisor(t *testing.T, proc, pid, exe, group, cmdline string) string {
	t.Helper()
	dir := filepath.Join(proc, pid)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(exe, filepath.Join(dir, "exe")); err != nil {
		t.Fatal(err)
	}
	fields := strings.Fields(strings.Repeat("0 ", 22))
	fields[0], fields[17], fields[19], fields[21] = "S", "4", "987", strconv.Itoa((10<<20)/os.Getpagesize())
	for name, data := range map[string]string{
		"stat":   pid + " (private ) name) " + strings.Join(fields, " "),
		"cgroup": group, "cmdline": cmdline,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestStandaloneObservationsAreReadOnly(t *testing.T) {
	d := standaloneDriver{}
	if p := d.info(); p.ID != "standalone" || !p.Observations || p.Create != "" || p.Tool != "" {
		t.Fatalf("unexpected discovery contract: %+v", p)
	}
	proc := t.TempDir()
	argv := "/private/bin/qemu\x00-name\x00guest=worker-1,process=private\x00-drive\x00file=/private/disk\x00"
	fakeHypervisor(t, proc, "111", "/private/bin/qemu-system-x86_64 (deleted)", "0::/user.slice/private", argv)
	fakeHypervisor(t, proc, "222", "/private/firecracker-v1.14.4-x86_64", "", argv)
	fakeHypervisor(t, proc, "333", "/private/cloud-hypervisor-static-aarch64", "", argv)
	fakeHypervisor(t, proc, "444", "/private/qemu-kvm", "0::/machine.slice/machine-qemu\\x2d1\\x2dmanaged.scope", argv)
	fakeHypervisor(t, proc, "555", "/private/bash", "", argv)
	fakeHypervisor(t, proc, "self", "/private/firecracker", "", argv)
	got, err := standaloneProcesses(t.Context(), proc)
	if err != nil || len(got) != 4 {
		t.Fatalf("unexpected observations: %+v, %v", got, err)
	}
	want := map[string]string{
		"process-111-987": "QEMU worker-1 · PID 111",
		"process-222-987": "Firecracker · PID 222",
		"process-333-987": "Cloud Hypervisor · PID 333",
		"process-444-987": "QEMU worker-1 · PID 444",
	}
	for _, m := range got {
		if m.Name != want[m.ID] || m.State != "unknown" || !strings.Contains(m.Note, "4 threads and 10 MiB") ||
			m.MemoryMiB != 0 || m.CPUs != 0 || len(m.Actions) != 0 || m.Console != "" || len(m.SSH) != 0 {
			t.Fatalf("unexpected observation: %+v", m)
		}
		delete(want, m.ID)
		if _, err := d.console(m); err != errUnsupported {
			t.Fatal("a process must never authorize a connection")
		}
		if err := d.change(t.Context(), nil, m, Change{Action: "force-stop"}); err != errUnsupported {
			t.Fatal("a process must never authorize an operation")
		}
	}
	if err := d.create(t.Context(), nil, CreateRequest{}); err != errUnsupported {
		t.Fatal("process discovery cannot create machines")
	}
	if data, err := json.Marshal(got); err != nil || strings.Contains(string(data), "private") {
		t.Fatal("process metadata leaked")
	}
}

func TestStandaloneRejectsAmbiguousQEMUNames(t *testing.T) {
	proc := t.TempDir()
	dir := fakeHypervisor(t, proc, "111", "/usr/bin/qemu-system-aarch64", "", "")
	for _, argv := range []string{
		"-name\x00guest=argv-zero\x00", "qemu\x00-name\x00plain\x00", "qemu\x00-other\x00guest=misplaced\x00",
		"qemu\x00-name\x00guest=/private/key\x00", "qemu\x00-name\x00guest=control\nchar\x00",
		"qemu\x00-name\x00guest=invalid,,comma\x00", "qemu\x00-name\x00guest=truncated",
		"qemu\x00-name\x00guest=" + strings.Repeat("x", 64) + "\x00",
		"qemu\x00" + strings.Repeat("x\x00", 1<<13) + "-name\x00guest=too-late\x00",
	} {
		if err := os.WriteFile(filepath.Join(dir, "cmdline"), []byte(argv), 0600); err != nil {
			t.Fatal(err)
		}
		got, err := standaloneProcesses(t.Context(), proc)
		if err != nil || len(got) != 1 || got[0].Name != "QEMU · PID 111" {
			t.Fatalf("unsafe label in observation: %+v, %v", got, err)
		}
	}
}

func TestStandaloneQEMUGuestIdentity(t *testing.T) {
	proc := t.TempDir()
	dir := fakeHypervisor(t, proc, "111", "/usr/bin/qemu-kvm", "", "")
	const name = "-name\x00guest=worker,debug-threads=on\x00"
	const id = "-uuid\x00" + hvUUID + "\x00"
	for _, tc := range []struct{ args, label, uuid string }{
		{name + id, "worker", hvUUID},
		{"-uuid\x00" + strings.ToUpper(hvUUID) + "\x00" + name, "worker", hvUUID},
		{name + "-object\x00" + strings.Repeat("x", 5000) + "\x00" + id, "worker", hvUUID},
		{"-name\x00guest=/private/file\x00" + id, "", hvUUID},
		{name + "-uuid\x00" + hvUUID, "worker", ""},
		{name + "-uuid\x00not-a-uuid\x00", "worker", ""},
		{name + "-uuid\x0000000000-0000-0000-0000-000000000000\x00", "worker", ""},
		{name + "-uuid\x00FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF\x00", "worker", ""},
		{name + id + "-uuid\x00" + hvSecondUUID + "\x00", "worker", ""},
		{name + strings.Repeat("x\x00", 1<<13) + id, "worker", ""},
	} {
		if err := os.WriteFile(filepath.Join(dir, "cmdline"), []byte("qemu\x00"+tc.args), 0600); err != nil {
			t.Fatal(err)
		}
		task, err := os.OpenRoot(dir)
		if err != nil {
			t.Fatal(err)
		}
		label, uuid := qemuGuestIdentity(task)
		task.Close()
		if label != tc.label || uuid != tc.uuid {
			t.Errorf("got (%q, %q), want (%q, %q)", label, uuid, tc.label, tc.uuid)
		}
	}
}

func TestStandaloneReconcilesOnlyLiveManagedUUIDs(t *testing.T) {
	proc := t.TempDir()
	argv := "qemu\x00-name\x00guest=worker,process=private\x00-uuid\x00" + hvUUID + "\x00"
	fakeHypervisor(t, proc, "222", "/private/bin/qemu-kvm", "0::/machine.slice/machine-qemu-123.scope", argv)
	got, err := standaloneProcesses(t.Context(), proc)
	if err != nil || len(got) != 1 || got[0].observedUUID != hvUUID || got[0].Name != "QEMU worker · PID 222" {
		t.Fatalf("initial observation: %+v, %v", got, err)
	}
	if data, err := json.Marshal(got); err != nil || strings.Contains(string(data), hvUUID) || strings.Contains(string(data), "private") {
		t.Fatal("raw process identity leaked")
	}
	for _, tc := range []struct {
		id, state string
		keep      bool
	}{
		{"", "", true}, // Missing ID fails the manager's inventory.
		{hvSecondUUID, "running", true},
		{hvUUID, "unknown", true},
		{hvUUID, "stopped", true},
		{hvUUID, "running", false},
		{strings.ToUpper(hvUUID), "paused", false},
	} {
		for _, provider := range []string{"libvirt", "incus", "lxd"} {
			manager := Machine{ID: tc.id, Name: "worker", State: tc.state}
			if provider != "libvirt" && tc.id != "" {
				manager.ID, manager.identity = "qa/worker/"+tc.id, tc.id
			}
			s := newService(testRunner{},
				&consoleFixture{provider: standaloneDriver{}.info(), machine: got[0]},
				&consoleFixture{provider: Provider{ID: provider}, machine: manager})
			inv := s.Inventory(t.Context(), "")
			scoped := s.Inventory(t.Context(), "standalone")
			s.Close()
			if len(scoped.Providers) != 1 || scoped.Providers[0].ID != "standalone" ||
				(len(scoped.Machines) == 1) != tc.keep || len(scoped.Machines) > 1 || len(scoped.Machines) == 1 && scoped.Machines[0].Provider != "standalone" {
				t.Errorf("wrong scoped observations for %s: %+v", provider, scoped)
			}
			if keep := slices.ContainsFunc(inv.Machines, func(m Machine) bool { return m.Provider == "standalone" }); keep != tc.keep {
				t.Errorf("%s observation kept=%v for %+v", provider, keep, tc)
			}
		}
	}
}

func TestStandaloneKeepsManagedProcessesAndSkipsUnrelatedTools(t *testing.T) {
	proc := t.TempDir()
	groups := []string{
		"0::/qemu.slice/101.scope", "0::/machine.slice/machine-qemu-123.scope", "5:cpu:/libvirt/qemu/vm1",
		"0::/machine.slice/machine-ch\\x2d2.scope", "0::/system.slice/incus.service", "0::/incus/guest",
		"0::/system.slice/snap.lxd.daemon.service", "0::/system.slice/snap.multipass.multipassd.service",
	}
	for i, group := range groups {
		fakeHypervisor(t, proc, strconv.Itoa(100+i), "/usr/bin/qemu-kvm", "3:cpu:/\n"+group, "")
	}
	if got, err := standaloneProcesses(t.Context(), proc); err != nil || len(got) != len(groups) {
		t.Fatalf("manager membership hid guests: %+v, %v", got, err)
	}
	for _, target := range []string{"qemu-kvm", "/bin/qemu-img", "/bin/qemu-ga", "/bin/qemu-system-", "/bin/firecracker-test", "/bin/cloud-hypervisor-wrapper"} {
		if hypervisorExecutable(target) != "" {
			t.Errorf("unexpected match for %q", target)
		}
	}
}

func TestStandaloneSkipsGoneOrMalformedTasks(t *testing.T) {
	proc := t.TempDir()
	dir := fakeHypervisor(t, proc, "100", "/bin/firecracker", "", "")
	stat := filepath.Join(dir, "stat")
	data, err := os.ReadFile(stat)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		"100 (truncated", "100 (broken) R", "110" + string(data),
		strings.Replace(string(data), ") S ", ") Z ", 1), strings.Replace(string(data), "987", "-", 1),
	} {
		if err := os.WriteFile(stat, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		got, err := standaloneProcesses(t.Context(), proc)
		if err != nil || len(got) != 0 {
			t.Fatal("malformed or dead task returned")
		}
	}
	if err := os.Remove(stat); err != nil {
		t.Fatal(err)
	}
	if got, err := standaloneProcesses(t.Context(), proc); err != nil || len(got) != 0 {
		t.Fatal("exited task returned")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := standaloneProcesses(ctx, proc); err != context.Canceled {
		t.Fatal("cancelled scan must abort")
	}
	if _, err := standaloneProcesses(t.Context(), filepath.Join(proc, "missing")); err != errUnavailable {
		t.Fatal("missing procfs should not appear empty")
	}
}
