package hostexec

import (
	"os"
	"path/filepath"
	"testing"
)

// The host's own links are read as the host reads them: an absolute one from
// the host's root, not from this container's.
func TestAProgramIsFoundInTheHostsFolders(t *testing.T) {
	root := t.TempDir()
	file := func(path string, mode os.FileMode) {
		t.Helper()
		full := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("#!/bin/sh\n"), mode); err != nil {
			t.Fatal(err)
		}
	}
	link := func(target, path string) {
		t.Helper()
		if err := os.Symlink(target, filepath.Join(root, path)); err != nil {
			t.Fatal(err)
		}
	}
	file("usr/sbin/nginx", 0o755)
	file("usr/bin/notes", 0o644)
	file("etc/alternatives/iptables", 0o755)
	link("/etc/alternatives/iptables", "usr/sbin/iptables")
	link("/usr/bin/gone", "usr/bin/dangling")
	link("loop", "usr/bin/loop")
	if err := os.Mkdir(filepath.Join(root, "usr/bin/folder"), 0o755); err != nil {
		t.Fatal(err)
	}
	link("usr/bin", "bin")
	const path = "/usr/local/sbin:/usr/sbin:relative::/usr/bin:/bin"
	for name, want := range map[string]bool{
		"nginx": true, "iptables": true, "/usr/sbin/nginx": true,
		"notes": false, "dangling": false, "loop": false, "folder": false, "absent": false, "/usr/sbin/absent": false,
	} {
		if found, known := lookIn(root, path, name); !known || found != want {
			t.Errorf("%s: found %v (known %v), want %v", name, found, known, want)
		}
	}
	// Where the folders cannot be looked in, the host's shell is asked.
	if _, known := lookIn(filepath.Join(root, "nowhere"), path, "nginx"); known {
		t.Error("a root that cannot be opened was taken for an answer")
	}
	if _, known := lookIn(root, "", "nginx"); known {
		t.Error("an empty PATH was taken for an answer")
	}
}
