package vms

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const (
	testLibvirtPool = "<pool type='dir'><name>default</name><uuid>" + hvUUID + "</uuid><target><path>/var/lib/libvirt/images</path></target></pool>"
	testLibvirtNAT  = "<network><name>default</name><uuid>" + hvSecondUUID + "</uuid><forward mode='nat'/></network>"
	testLinuxISO    = "debian-12.8-amd64.iso"
)

func libvirtISOLab(t *testing.T) (libvirtDriver, string) {
	t.Helper()
	root := t.TempDir()
	for _, dir := range []string{libvirtBoot, libvirtImages} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0755); err != nil {
			t.Fatal(err)
		}
	}
	libvirtWriteISO(t, filepath.Join(root, libvirtBoot, testLinuxISO))
	return libvirtDriver{mediaFiles: func(ctx context.Context, name string) ([]libvirtISO, error) {
		return libvirtMediaFiles(ctx, root, uint32(os.Geteuid()), name)
	}}, root
}

func libvirtWriteISO(t *testing.T, path string) {
	t.Helper()
	payload := make([]byte, 17*2048)
	copy(payload[16*2048:], "\x01CD001")
	if err := os.WriteFile(path, payload, 0444); err != nil {
		t.Fatal(err)
	}
}

func libvirtMediaCalls(net string) []hvCall {
	calls := []hvCall{
		virshCall(" default   \n", "pool-list", "--name", "--type", "dir"),
		virshCall(testLibvirtPool, "pool-dumpxml", "default"),
	}
	if net == "" {
		return append(calls, virshCall("prod\n", "net-list", "--name"))
	}
	return append(calls, virshCall("default\nprod\n", "net-list", "--name"), virshCall(net, "net-dumpxml", "default"))
}

func TestLibvirtSerialInstallUsesNewStorageAndExplicitNetwork(t *testing.T) {
	for _, tc := range []struct{ network, label, argument string }{
		{testLibvirtNAT, "default", "network=default,model=virtio"},
		{"", "none", "none"},
		{strings.Replace(testLibvirtNAT, "nat", "bridge", 1), "none", "none"},
	} {
		d, _ := libvirtISOLab(t)
		console := "ttyS0"
		if runtime.GOARCH == "arm64" {
			console = "ttyAMA0"
		}
		calls := []hvCall{virshCall("", "list", "--all", "--uuid", "--name")}
		// Discovery, validation and execution each use a fresh view.
		for range 3 {
			calls = append(calls, libvirtMediaCalls(tc.network)...)
		}
		calls = append(calls,
			virshCall("", "list", "--all", "--name"),
			hvCall{[]string{"virt-install", "--connect", "qemu:///system", "--name", "first", "--memory", "2048", "--vcpus", "2",
				"--disk", "pool=default,format=qcow2,bus=virtio,size=8", "--network", tc.argument,
				"--location", "/var/lib/libvirt/boot/" + testLinuxISO, "--extra-args=console=" + console + ",115200n8", "--graphics", "none",
				"--console", "pty,target.type=serial", "--noautoconsole", "--osinfo", "detect=on,name=linux2020"}, ""})
		service := newService(hvScript(t, calls...), d)
		t.Cleanup(service.Close)
		inventory := service.Inventory(t.Context(), "")
		if len(inventory.Machines) != 0 || len(inventory.Providers) != 1 || inventory.Providers[0].Status != "ready" {
			t.Fatalf("empty server = %+v", inventory)
		}
		media, msg := inventory.Providers[0].InstallMedia, inventory.Providers[0].MediaMessage
		if len(media) != 1 || media[0].Name != testLinuxISO || media[0].Network != tc.label || !strings.HasPrefix(media[0].ID, "iso-") || strings.Contains(media[0].ID, "/") || msg != "" {
			t.Fatalf("media=%+v %q", media, msg)
		}
		err := service.Create(t.Context(), "libvirt", CreateRequest{Name: "first", Source: media[0].ID, CPUs: 2, MemoryMiB: 2048, DiskGiB: 8})
		if err != nil {
			t.Fatalf("install: %v", err)
		}
	}
}

func TestLibvirtISOExpectationsArePinnedAndExistingDisksPreserved(t *testing.T) {
	d, root := libvirtISOLab(t)
	calls := libvirtMediaCalls(testLibvirtNAT)
	media, msg := d.installMedia(t.Context(), hvScript(t, calls...))
	if len(media) != 1 {
		t.Fatal(msg)
	}
	req := CreateRequest{Name: "existing", Source: media[0].ID, CPUs: 1, MemoryMiB: 1024, DiskGiB: 10}
	for _, changed := range [][]hvCall{
		libvirtMediaCalls(""),
		libvirtMediaCalls(strings.Replace(testLibvirtNAT, hvSecondUUID, hvUUID, 1)),
		{calls[0], virshCall(strings.Replace(testLibvirtPool, hvUUID, hvSecondUUID, 1), "pool-dumpxml", "default"), calls[2], calls[3]},
	} {
		if err := d.install(t.Context(), hvScript(t, changed...), req); !errors.Is(err, errConflict) {
			t.Errorf("changed configuration returned %v", err)
		}
	}
	if err := d.install(t.Context(), hvScript(t, append(calls, virshCall("existing\n", "list", "--all", "--name"))...), req); err == nil {
		t.Fatal("existing guest name was accepted")
	}
	source := filepath.Join(root, libvirtBoot, testLinuxISO)
	// Keep the original inode alive until replacement. A remove followed
	// by an immediate create can reuse both its inode and timestamp.
	libvirtWriteISO(t, source+".new")
	if err := os.Rename(source+".new", source); err != nil {
		t.Fatal(err)
	}
	if err := d.install(t.Context(), hvScript(t, calls...), req); !errors.Is(err, errConflict) {
		t.Errorf("replaced ISO accepted: %v", err)
	}
	occupied := filepath.Join(root, libvirtImages, "existing.qcow2")
	if err := os.WriteFile(occupied, []byte("preserve"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := d.install(t.Context(), hvScript(t), req); err == nil || !strings.Contains(err.Error(), "image already exists") {
		t.Fatalf("occupied disk: %v", err)
	}
	if b, err := os.ReadFile(occupied); err != nil || string(b) != "preserve" {
		t.Fatal("existing disk changed")
	}
	if err := os.Remove(occupied); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("missing", occupied); err != nil {
		t.Fatal(err)
	}
	if err := d.install(t.Context(), hvScript(t), req); err == nil {
		t.Fatal("dangling link accepted")
	}
}

func TestLibvirtMediaDirectoryIsAnAllowlist(t *testing.T) {
	d, root := libvirtISOLab(t)
	boot := filepath.Join(root, libvirtBoot)
	source := filepath.Join(boot, testLinuxISO)
	for _, name := range []string{"--unsafe.iso", "a,kernel=bad.iso", "a\nb.iso", "guest.xml", "Installer.iso", "writable.iso", "linked.iso"} {
		libvirtWriteISO(t, filepath.Join(boot, name))
	}
	if err := os.Chmod(filepath.Join(boot, "writable.iso"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(boot, "linked.iso"), filepath.Join(boot, "second.iso")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(source, filepath.Join(boot, "symlink.iso")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(boot, "bogus.iso"), []byte("not ISO media"), 0444); err != nil {
		t.Fatal(err)
	}
	files, err := d.mediaFiles(t.Context(), "")
	if err != nil || len(files) != 1 || files[0].name != testLinuxISO {
		t.Fatalf("unsafe media found: %+v %v", files, err)
	}
	if _, ok := libvirtISOIdentity(source, uint32(os.Geteuid()+1)); ok {
		t.Error("trusted another account’s ISO")
	}
	if _, err := d.mediaFiles(t.Context(), "../disk"); !errors.Is(err, errInvalid) {
		t.Errorf("unsafe disk name: %v", err)
	}
	if err := os.Chmod(boot, 0777); err != nil {
		t.Fatal(err)
	}
	if media, msg := d.installMedia(t.Context(), hvScript(t)); len(media) != 0 || msg == "" {
		t.Fatalf("unsafe boot directory accepted: %v %v", media, msg)
	}
	if err := os.Chmod(boot, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(root, libvirtImages), 0777); err != nil {
		t.Fatal(err)
	}
	if media, msg := d.installMedia(t.Context(), hvScript(t)); len(media) != 0 || msg != libvirtPoolHelp {
		t.Fatalf("unsafe image directory accepted: %v %v", media, msg)
	}
}

func TestLibvirtInstallerNeedsExistingLocalPoolAndTools(t *testing.T) {
	d, _ := libvirtISOLab(t)
	noTools := hvScript(t)
	noTools.availableFunc = func(context.Context, string) bool { return false }
	if images, msg := d.installMedia(t.Context(), noTools); len(images) != 0 || !strings.Contains(msg, "xorriso") {
		t.Errorf("missing tools = %+v %s", images, msg)
	}
	for _, pool := range []string{
		"<unavailable>",
		strings.Replace(testLibvirtPool, "type='dir'", "type='netfs'", 1),
		strings.Replace(testLibvirtPool, libvirtImages, "/different", 1),
	} {
		r := hvScript(t, virshCall("default\n", "pool-list", "--name", "--type", "dir"), virshCall(pool, "pool-dumpxml", "default"))
		if images, msg := d.installMedia(t.Context(), r); len(images) != 0 || msg != libvirtPoolHelp {
			t.Errorf("incorrect pool = %+v %s", images, msg)
		}
	}
	for _, bad := range []CreateRequest{
		{Name: "first", Source: "https://example.invalid/disk.iso", CPUs: 2, MemoryMiB: 2048, DiskGiB: 8},
		{Name: "../bad", Source: "iso-id", CPUs: 2, MemoryMiB: 2048, DiskGiB: 8},
		{Name: "first", Source: "iso-id", CPUs: 0, MemoryMiB: 2048, DiskGiB: 8},
		{Name: "first", Source: "iso-id", CPUs: 2, MemoryMiB: 2048, DiskGiB: 9000},
	} {
		if err := d.install(t.Context(), hvScript(t), bad); !errors.Is(err, errInvalid) {
			t.Fatalf("invalid request %+v returned %v", bad, err)
		}
	}
}

func TestLibvirtGraphicalInstallUsesAnonymousDisplayOnly(t *testing.T) {
	d, _ := libvirtISOLab(t)
	calls := libvirtMediaCalls("")
	media, msg := d.installMedia(t.Context(), withLibvirtDisplay(hvScript(t, calls...)))
	if len(media) != 2 || media[0].Display != "" || media[1].Display != "vnc" || media[0].ID == media[1].ID || msg != "" {
		t.Fatalf("display methods must have distinct selections: %+v %s", media, msg)
	}
	req := CreateRequest{Name: "desktop", Source: media[1].ID, CPUs: 2, MemoryMiB: 2048, DiskGiB: 8}
	if err := d.install(t.Context(), hvScript(t, calls...), req); err != errConflict {
		t.Fatalf("lost display support: %v", err)
	}
	calls = append(calls, virshCall("", "list", "--all", "--name"),
		hvCall{[]string{"virt-install", "--connect", "qemu:///system", "--name", "desktop", "--memory", "2048", "--vcpus", "2",
			"--disk", "pool=default,format=qcow2,bus=virtio,size=8", "--network", "none", "--cdrom", "/var/lib/libvirt/boot/" + testLinuxISO,
			"--graphics", "vnc,listen=none", "--console", "pty,target.type=serial", "--noautoconsole", "--osinfo", "detect=on,name=linux2020"}, ""})
	runner := hvScript(t, calls...)
	runner.availableFunc = func(_ context.Context, tool string) bool { return tool != "xorriso" }
	if err := d.install(t.Context(), withLibvirtDisplay(runner), req); err != nil {
		t.Fatal(err)
	}
}
