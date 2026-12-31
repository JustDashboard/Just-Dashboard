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
	if got := aptState(at); got != "" {
		t.Fatalf("a server without dpkg has state %q", got)
	}
	write("/var/lib/dpkg/status", "Package: a\n")
	write("/var/lib/apt/lists/archive_Packages", "one")
	write("/etc/apt/sources.list.d/archive.sources", "Enabled: yes\n")
	last := aptState(at)
	if last == "" || aptState(at) != last {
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
		now := aptState(at)
		if now == last {
			t.Errorf("%s did not move the state", change.what)
		}
		last = now
	}
}
