package procs

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// unitFolder stands a systemd whose one unit folder is the one returned, and
// answers how many times its unit files have been listed.
func unitFolder(t *testing.T) (dir string, listed func() int) {
	t.Helper()
	bin, dir := t.TempDir(), t.TempDir()
	log := filepath.Join(bin, "calls")
	script := fmt.Sprintf(`#!/bin/sh
echo "$1 $2" >> %[1]q
case "$1" in
show) echo %[2]q ;;
list-unit-files)
	state=disabled
	[ -e %[2]q/multi-user.target.wants/a.service ] && state=enabled
	printf '[{"unit_file":"a.service","state":"%%s"},{"unit_file":"a.timer","state":"static"}]\n' "$state" ;;
*) echo '[{"unit":"a.service","load":"loaded","active":"active","sub":"running","description":"A"}]' ;;
esac
`, log, dir)
	if err := os.WriteFile(filepath.Join(bin, "systemctl"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	standSystemd(t, true)
	return dir, func() int {
		raw, _ := os.ReadFile(log)
		return strings.Count(string(raw), "list-unit-files")
	}
}

func TestUnitFilesAreListedAgainOnlyWhenOneChanged(t *testing.T) {
	dir, listed := unitFolder(t)
	put := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	put("a.service", "[Service]\n")
	if err := os.Mkdir(filepath.Join(dir, "multi-user.target.wants"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := NewSystemd()
	state := func() string {
		t.Helper()
		units, files, err := s.ListInstalled(t.Context())
		if err != nil || len(units) != 1 || len(files) != 1 {
			t.Fatalf("%+v %v, %v", units, files, err)
		}
		return units[0].UnitFile
	}
	if got := state(); got != "disabled" || state() != "disabled" || listed() != 1 {
		t.Fatalf("%s after %d listings", got, listed())
	}
	// The timers are in the same reading.
	if files := s.enabledStates(t.Context()); files["a.timer"] != "static" || listed() != 1 {
		t.Fatalf("%v after %d listings", files, listed())
	}
	// Enabled in a shell: a link in one of the folders systemd reads.
	if err := os.Symlink("../a.service", filepath.Join(dir, "multi-user.target.wants", "a.service")); err != nil {
		t.Fatal(err)
	}
	if got := state(); got != "enabled" || listed() != 2 {
		t.Fatalf("%s after %d listings", got, listed())
	}
	put("b.service", "[Service]\n")
	if state(); listed() != 3 {
		t.Fatalf("a unit installed: %d listings", listed())
	}
	put("a.service", "[Service]\n[Install]\n")
	if state(); listed() != 4 {
		t.Fatalf("a unit edited: %d listings", listed())
	}
	s.forgetUnitFiles()
	if state(); listed() != 5 {
		t.Fatalf("after a command of the dashboard's own: %d listings", listed())
	}
	s.state.filesAt = time.Now().Add(-unitFilesLongest)
	if state(); listed() != 6 {
		t.Fatalf("past their longest: %d listings", listed())
	}
}

// Where the folders cannot be looked in, the states stand for a short while.
func TestUnitFilesWithoutFoldersStandForAWhile(t *testing.T) {
	dir, listed := unitFolder(t)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	s := NewSystemd()
	s.enabledStates(t.Context())
	if s.enabledStates(t.Context()); listed() != 1 || s.state.filesState != "" {
		t.Fatalf("%d listings, state %q", listed(), s.state.filesState)
	}
	s.state.filesAt = time.Now().Add(-unitFilesFor)
	if s.enabledStates(t.Context()); listed() != 2 {
		t.Fatalf("%d listings", listed())
	}
}
