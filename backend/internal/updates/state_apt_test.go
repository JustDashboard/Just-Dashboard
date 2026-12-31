package updates

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type statedTestManager struct {
	installedTestManager
	state func() string
}

func (m statedTestManager) State() string { return m.state() }

func TestAListingStandsUntilThePackageDatabaseChanges(t *testing.T) {
	calls, state := 0, "one"
	m := statedTestManager{state: func() string { return state }}
	m.read = func(context.Context) ([]InstalledPackage, error) {
		calls++
		return []InstalledPackage{{Name: "package"}}, nil
	}
	s := New()
	ctx := installedTestContext(t)
	read := func() time.Time {
		t.Helper()
		_, at, err := s.installedIndex.read(ctx, s, m, installedTTL, m.ListInstalled)
		if err != nil {
			t.Fatal(err)
		}
		return at
	}
	age := func(by time.Duration) {
		s.mu.Lock()
		s.installedIndex.indexedAt = time.Now().Add(-by)
		s.mu.Unlock()
	}
	read()
	age(installedTTL + time.Minute)
	if at := read(); calls != 1 || time.Since(at) > time.Minute {
		t.Fatalf("an unchanged database was listed %d times, as of %s", calls, at)
	}
	state = "two"
	if read(); calls != 2 {
		t.Fatalf("a changed database was listed %d times", calls)
	}
	age(statedLongest + time.Second)
	if read(); calls != 3 {
		t.Fatalf("a listing outlived its longest: %d", calls)
	}
	s.Invalidate()
	if read(); calls != 4 {
		t.Fatalf("an install left the old listing: %d", calls)
	}
	// Nothing to go by any more: the old rule, a few seconds.
	state = ""
	if read(); calls != 5 {
		t.Fatalf("an unknown state was taken for the known one: %d", calls)
	}
	age(installedTTL + time.Second)
	if read(); calls != 6 {
		t.Fatalf("without a state the listing stood past its time: %d", calls)
	}
}

func TestAptStateMovesWithWhatDecidesAnUpgrade(t *testing.T) {
	root := t.TempDir()
	at := func(path string) string { return filepath.Join(root, path) }
	write := func(path, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(at(path)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(at(path), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if got := aptState(root); got != "" {
		t.Fatalf("a server without dpkg has state %q", got)
	}
	write("/var/lib/dpkg/status", "Package: a\n")
	write("/var/lib/apt/lists/archive_Packages", "one")
	write("/etc/apt/sources.list.d/archive.sources", "Enabled: yes\n")
	last := aptState(root)
	if last == "" || aptState(root) != last {
		t.Fatalf("the state of an unchanged server moved: %q", last)
	}
	for _, change := range []struct {
		what string
		do   func()
	}{
		{"a package installed", func() { write("/var/lib/dpkg/status", "Package: a\nPackage: b\n") }},
		{"an index fetched", func() {
			write("/var/lib/apt/partial", "two")
			if err := os.Rename(at("/var/lib/apt/partial"), at("/var/lib/apt/lists/archive_Packages")); err != nil {
				t.Fatal(err)
			}
		}},
		{"a source edited in place", func() { write("/etc/apt/sources.list.d/archive.sources", "Enabled: no\n") }},
		{"a pin added", func() { write("/etc/apt/preferences.d/pin", "Package: *\n") }},
		{"a hold by apt-mark auto", func() { write("/var/lib/apt/extended_states", "Auto-Installed: 1\n") }},
	} {
		change.do()
		now := aptState(root)
		if now == last {
			t.Errorf("%s did not move the state", change.what)
		}
		last = now
	}
}

// A sources file may be a link to one kept elsewhere, written from the host's
// root: an edit there decides an upgrade like any other.
func TestAptStateFollowsALinkAsTheHostDoes(t *testing.T) {
	root := t.TempDir()
	write := func(path, content string) {
		t.Helper()
		path = filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("/var/lib/dpkg/status", "Package: a\n")
	write("/etc/apt/apt.conf", "")
	write("/srv/apt/mirror.sources", "Enabled: yes\n")
	write("/srv/apt/lists/archive_Packages", "one")
	for _, dir := range []string{"/etc/apt/sources.list.d", "/var/lib/apt"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for link, target := range map[string]string{"/etc/apt/sources.list.d/mirror.sources": "/srv/apt/mirror.sources", "/var/lib/apt/lists": "/srv/apt/lists"} {
		if err := os.Symlink(target, filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	last := aptState(root)
	for what, do := range map[string]func(){
		"a source edited behind its link": func() { write("/srv/apt/mirror.sources", "Enabled: no\n") },
		"an index fetched behind a link":  func() { write("/srv/apt/lists/archive_Packages", "one, two") },
	} {
		do()
		now := aptState(root)
		if now == "" || now == last {
			t.Errorf("%s: %q after %q", what, now, last)
		}
		last = now
	}
}

// unmovedApt is apt on a server whose package files stay as they are.
type unmovedApt struct{ aptManager }

func (unmovedApt) State() string { return "one" }

// A list that lacks something is shown, and does not stand on the word of
// files that have nothing to do with what it lacks.
func TestAnIncompletePackageListDoesNotStandOnTheFilesWord(t *testing.T) {
	bin := t.TempDir()
	tool := func(name, script string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\n"+script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	const nginx = `printf 'ii \tnginx\t1.26\tamd64\t10\tno\tweb\tA server\n'` + "\n"
	const curl = `printf 'ii \tcurl\t8.5\tamd64\t10\tno\tweb\tA client\n'` + "\n"

	s := New()
	read := func(age time.Duration) (packages, byHand int) {
		t.Helper()
		s.mu.Lock()
		s.installedIndex.indexedAt = time.Now().Add(-age)
		s.mu.Unlock()
		list, err := s.installed(t.Context(), unmovedApt{}, false)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range list {
			if p.Explicit {
				byHand++
			}
		}
		return len(list), byHand
	}
	want := func(what string, age time.Duration, packages, byHand int) {
		t.Helper()
		if p, h := read(age); p != packages || h != byHand {
			t.Fatalf("%s: %d packages, %d installed by hand; want %d and %d", what, p, h, packages, byHand)
		}
	}
	tool("dpkg-query", nginx+curl)
	tool("apt-mark", "exit 1\n")
	want("without apt-mark", 0, 2, 0)
	tool("apt-mark", "echo nginx\n")
	want("a moment later", installedTTL/2, 2, 0)
	want("once a list may be asked for again", installedTTL+time.Second, 2, 1)
	tool("dpkg-query", nginx+"exit 2\n")
	want("a whole list stands", installedTTL+time.Second, 2, 1)

	want("dpkg broke off", statedLongest+time.Second, 1, 1)
	tool("dpkg-query", nginx+curl)
	want("and answers again", installedTTL+time.Second, 2, 1)
}
