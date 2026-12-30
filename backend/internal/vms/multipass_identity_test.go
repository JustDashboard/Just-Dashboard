package vms

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

const multipassRecord = `{"web-1":{"deleted":false,"disk_space":"8589934592","mac_addr":"52:54:00:21:43:80",
  "mem_size":"2147483648","num_cores":2,"state":0,"ssh_username":"ubuntu","zone":"zone1",
  "metadata":{"arguments":["-drive","file=/private/image"]},"mounts":[],"extra_interfaces":[],"clone_count":0}}`

func multipassRegistration(t *testing.T) (root, dir, file string) {
	t.Helper()
	root = t.TempDir()
	dir = filepath.Join(root, multipassData, "vault/instances/web-1")
	file = filepath.Join(root, multipassData, "multipassd-vm-instances.json")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(multipassRecord), 0600); err != nil {
		t.Fatal(err)
	}
	return root, dir, file
}

func TestMultipassIdentityTracksRegistrationAndDirectoryCreation(t *testing.T) {
	root, dir, file := multipassRegistration(t)
	read := func() string { return multipassDiskIdentity(root, "web-1", uint32(os.Getuid())) }
	first := read()
	var st unix.Statx_t
	if err := unix.Statx(unix.AT_FDCWD, dir, unix.AT_SYMLINK_NOFOLLOW, unix.STATX_BTIME, &st); err != nil || st.Mask&unix.STATX_BTIME == 0 {
		if first != "" {
			t.Fatal("missing birth time must be read-only")
		}
		t.Skip("temporary filesystem has no birth time")
	}
	if first == "" || strings.Contains(first, "/") || strings.Contains(first, "private") {
		t.Fatalf("invalid or unsafe identity %q", first)
	}
	for _, tc := range []struct {
		before, after string
		same          bool
	}{
		{`"state":0`, `"state":4`, true},
		{`"num_cores":2`, `"num_cores":4`, true},
		{"52:54:00:21:43:80", "52:54:00:21:43:81", false},
		{"web-1", "web-1", true},
	} {
		if err := os.WriteFile(file, []byte(strings.Replace(multipassRecord, tc.before, tc.after, 1)), 0600); err != nil {
			t.Fatal(err)
		}
		if got := read(); got == "" || (got == first) != tc.same {
			t.Errorf("unexpected identity after replacing %s", tc.before)
		}
	}
	if err := os.Rename(dir, dir+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if got := read(); got == "" || got == first {
		t.Fatal("another instance directory inherited the previous identity")
	}
	if data, err := json.Marshal(Machine{Name: "web-1", identity: first}); err != nil || strings.Contains(string(data), first) {
		t.Fatal("private provider identity leaked")
	}
}

func TestMultipassIdentityRefusesUntrustedRegistrations(t *testing.T) {
	root, dir, file := multipassRegistration(t)
	uid := uint32(os.Getuid())
	for _, name := range []string{"", "../web-1", "web-1.snapshot", "other"} {
		if multipassDiskIdentity(root, name, uid) != "" {
			t.Fatalf("accepted invalid or missing guest %q", name)
		}
	}
	if multipassDiskIdentity(root, "web-1", uid+1) != "" {
		t.Fatal("trusted a tree owned by someone else")
	}
	refuse := func(reason string) {
		t.Helper()
		if multipassDiskIdentity(root, "web-1", uid) != "" {
			t.Errorf("trusted %s", reason)
		}
	}
	for _, report := range []string{
		"null", "{}", "{", `{"web-1":{"mac_addr":"52:54:00:21:43:80"}}`,
		strings.Replace(multipassRecord, "web-1", "another", 1),
		strings.Replace(multipassRecord, "false", "true", 1),
		strings.Replace(multipassRecord, "52:54:00:21:43:80", "00:00:00:00:00:00", 1),
		strings.Replace(multipassRecord, "52:54:00:21:43:80", "ff:ff:ff:ff:ff:ff", 1),
		strings.Replace(multipassRecord, "52:54:00:21:43:80", "not-an-address", 1),
	} {
		if err := os.WriteFile(file, []byte(report), 0600); err != nil {
			t.Fatal(err)
		}
		refuse("invalid registry")
	}
	if err := os.WriteFile(file, []byte(multipassRecord), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{file, dir, filepath.Dir(dir)} {
		if err := os.Chmod(path, 0770); err != nil {
			t.Fatal(err)
		}
		refuse("a group-writable path")
		if err := os.Chmod(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path, path+".saved"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(path+".saved", path); err != nil {
			t.Fatal(err)
		}
		refuse("a symlink")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path+".saved", path); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(file, file+".other"); err != nil {
		t.Fatal(err)
	}
	refuse("a hard-linked registry")
}

func TestMultipassIdentityRequiresActiveDefaultSnapStorage(t *testing.T) {
	const normal = "XDG_DATA_HOME=/var/snap/multipass/common/data\x00"
	proc := t.TempDir()
	dir := fakeHypervisor(t, proc, "123", "/snap/multipass/12345/bin/multipassd", "", "")
	uid := uint32(os.Getuid())
	for _, tc := range []struct {
		env string
		ok  bool
	}{
		{"https_proxy=sensitive\x00" + normal, true},
		{normal + "MULTIPASS_STORAGE=\x00", true},
		{"", false},
		{"XDG_DATA_HOME=/custom\x00", false},
		{normal + normal, false},
		{normal + "MULTIPASS_STORAGE=/custom\x00", false},
		{normal + "MULTIPASS_STORAGE=/truncated", false},
		{normal + strings.Repeat("x", 64<<10) + "\x00", false},
	} {
		if err := os.WriteFile(filepath.Join(dir, "environ"), []byte(tc.env), 0600); err != nil {
			t.Fatal(err)
		}
		if got := multipassDefaultStorage(proc, "123", uid); got != tc.ok {
			t.Errorf("unexpected daemon environment check %v, want %v", got, tc.ok)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "environ"), []byte(normal), 0600); err != nil {
		t.Fatal(err)
	}
	for _, pid := range []string{"", "0", "1", "0123", "../123", "-1", "self"} {
		if multipassDefaultStorage(proc, pid, uid) {
			t.Errorf("accepted invalid PID %q", pid)
		}
	}
	if multipassDefaultStorage(proc, "123", uid+1) {
		t.Fatal("accepted service owned by another user")
	}
	for _, exe := range []string{"/usr/local/bin/multipassd", "/snap/multipass/12345/bin/multipass", "/snap/multipass-other/12345/bin/multipassd"} {
		path := filepath.Join(dir, "exe")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(exe, path); err != nil {
			t.Fatal(err)
		}
		if multipassDefaultStorage(proc, "123", uid) {
			t.Errorf("trusted an unexpected daemon executable %q", exe)
		}
	}
}
