package procs

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// unitFolder stands a systemd whose one unit folder is the one returned, and
// answers how many times its unit files have been listed. Files beside the
// folder steer the listing: it waits while <dir>.slow is there, fails where
// <dir>.broken is, and has a.service enabled by <dir>.enabled too.
func unitFolder(t *testing.T) (dir string, listed func() int) {
	t.Helper()
	bin, dir := t.TempDir(), t.TempDir()
	log := filepath.Join(bin, "calls")
	script := fmt.Sprintf(`#!/bin/sh
case "$1" in
show) echo %[2]q ;;
list-unit-files)
	state=disabled
	dropin=%[2]q/a.service.d/override.conf
	if [ -f "$dropin" ] && ! grep -q '^WantedBy=.' "$dropin"; then state=static; fi
	[ -e %[2]q/multi-user.target.wants/a.service ] || [ -e %[2]q.enabled ] && state=enabled
	echo "$1" >> %[1]q
	while [ -e %[2]q.slow ]; do sleep 0.01; done
	[ -e %[2]q.broken ] && exit 1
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

func TestUnitFileStateFollowsAnEditInsideAnExistingDropIn(t *testing.T) {
	dir, listed := unitFolder(t)
	dropIn := filepath.Join(dir, "a.service.d", "override.conf")
	if err := os.Mkdir(filepath.Dir(dropIn), 0o755); err != nil {
		t.Fatal(err)
	}
	s := NewSystemd()
	check := func(content, want string, calls int) {
		t.Helper()
		if err := os.WriteFile(dropIn, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if got := s.enabledStates(t.Context())["a.service"]; got != want || listed() != calls {
				t.Fatalf("got %q after %d listings, want %q after %d", got, listed(), want, calls)
			}
		}
	}
	check("[Install]\n", "static", 1)
	check("[Install]\nWantedBy=multi-user.target\n", "disabled", 2)
}

func TestUnitFilesFollowDropInLinksFromTheHostsRoot(t *testing.T) {
	root := t.TempDir()
	for _, path := range []string{"units", "srv/drop-ins"} {
		if err := os.MkdirAll(filepath.Join(root, path), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for link, target := range map[string]string{
		"units/a.timer.d":            "/srv/drop-ins",
		"srv/drop-ins/override.conf": "/srv/timer.conf",
	} {
		if err := os.Symlink(target, filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	folders := []string{"/units"}
	path := filepath.Join(root, "srv/timer.conf")
	put(t, path)
	before := unitFilesState(folders, root)
	if err := os.WriteFile(path, []byte("[Install]\nWantedBy=timers.target\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if after := unitFilesState(folders, root); before == "" || after == "" || before == after {
		t.Fatalf("edited a linked timer drop-in: %q -> %q", before, after)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := unitFilesState(folders, root); got != "" {
		t.Fatalf("a drop-in with an unresolved link gave a state: %q", got)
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

func put(t *testing.T, path string) {
	t.Helper()
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

func eventually(t *testing.T, what string, is func() bool) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); !is(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("never " + what)
		}
	}
}

// A systemd that hangs keeps the pages waiting once, together: they are told
// what the one reading came to, and one that is closed waits for nothing.
func TestPagesWaitForAHangingSystemdTogether(t *testing.T) {
	dir, listed := unitFolder(t)
	put(t, dir+".slow")
	put(t, dir+".broken")
	s := NewSystemd()
	answers := make(chan map[string]string, 6)
	var asking sync.WaitGroup
	for range cap(answers) {
		asking.Add(1)
		go func() {
			asking.Done()
			answers <- s.enabledStates(t.Context())
		}()
	}
	asking.Wait()
	eventually(t, "asked", func() bool { return listed() == 1 })

	closing, leave := context.WithCancel(t.Context())
	left := make(chan struct{})
	go func() {
		s.enabledStates(closing)
		close(left)
	}()
	leave()
	select {
	case <-left:
	case <-time.After(20 * time.Second):
		t.Fatal("a page that was closed is still waiting")
	}

	time.Sleep(200 * time.Millisecond)
	if err := os.Remove(dir + ".slow"); err != nil {
		t.Fatal(err)
	}
	for range cap(answers) {
		if states := <-answers; len(states) != 0 {
			t.Fatalf("a listing that failed said %v", states)
		}
	}
	if n := listed(); n != 1 {
		t.Fatalf("%d pages had systemd asked %d times", cap(answers), n)
	}
	// It is not kept: the next page asks, and is answered.
	if err := os.Remove(dir + ".broken"); err != nil {
		t.Fatal(err)
	}
	if states := s.enabledStates(t.Context()); states["a.service"] != "disabled" {
		t.Fatalf("after it failed: %v", states)
	}
}

// Where the folders cannot say that a unit was enabled here while the states
// were being read, that reading is neither kept nor given to who asks after.
func TestAReadingOfUnitFilesAChangeOvertookIsNotKept(t *testing.T) {
	dir, listed := unitFolder(t)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	remove := func(path string) {
		t.Helper()
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	s := NewSystemd()
	page := func() chan map[string]string {
		states := make(chan map[string]string, 1)
		go func() { states <- s.enabledStates(t.Context()) }()
		return states
	}
	put(t, dir+".slow")
	early := page()
	eventually(t, "asked", func() bool { return listed() == 1 })
	put(t, dir+".enabled")
	s.forgetUnitFiles()
	remove(dir + ".slow")
	if states := <-early; states["a.service"] != "disabled" {
		t.Fatalf("asked before it: %v", states)
	}
	if states := s.enabledStates(t.Context()); states["a.service"] != "enabled" {
		t.Fatalf("kept: %v", states)
	}

	s.forgetUnitFiles()
	put(t, dir+".slow")
	early = page()
	eventually(t, "asked", func() bool { return listed() == 3 })
	remove(dir + ".enabled")
	s.forgetUnitFiles()
	late := page()
	eventually(t, "asked beside the reading that is out", func() bool { return listed() == 4 })
	remove(dir + ".slow")
	if states := <-early; states["a.service"] != "enabled" {
		t.Fatalf("asked before it: %v", states)
	}
	if states := <-late; states["a.service"] != "disabled" {
		t.Fatalf("asked after it: %v", states)
	}
}

// The folders are the host's, a link among them read from its root, and one
// that cannot be read leaves nothing known: what changed may be in there.
func TestUnitFoldersAreLookedAtWhereTheHostHasThem(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"/etc/systemd/system", "/srv/units", "/run"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/srv/units", filepath.Join(root, "/run/units")); err != nil {
		t.Fatal(err)
	}
	folders := []string{"/etc/systemd/system", "/run/units", "/usr/local/lib/systemd/system"}
	before := unitFilesState(folders, root)
	if before == "" || unitFilesState(folders, root) != before {
		t.Fatalf("unchanged: %q", before)
	}
	put(t, filepath.Join(root, "/srv/units/a.service"))
	if after := unitFilesState(folders, root); after == "" || after == before {
		t.Fatalf("a unit put behind the link: %q", after)
	}
	put(t, filepath.Join(root, "/run/closed"))
	if state := unitFilesState(append(folders, "/run/closed"), root); state != "" {
		t.Fatalf("with a folder that cannot be read: %q", state)
	}
}
