package hostexec

import (
	"os"
	"path/filepath"
	"testing"
)

// A folder of the host's may be a link to one elsewhere, written from the
// host's root. From this container it leads nowhere, or to a file of ours.
func TestAFileIsLookedAtWhereTheHostHasIt(t *testing.T) {
	root := t.TempDir()
	at := func(path string) string { return filepath.Join(root, path) }
	for _, dir := range []string{"/data/cron/tabs", "/etc", "/var/spool"} {
		if err := os.MkdirAll(at(dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(at(path), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	link := func(target, path string) {
		t.Helper()
		if err := os.Symlink(target, at(path)); err != nil {
			t.Fatal(err)
		}
	}
	mark := func(path string) FileMark {
		t.Helper()
		m, err := Mark(root, path)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	write("/data/cron/tabs/alex", "one")
	link("/data/cron", "/var/spool/cron")
	link("/data/cron/tabs/alex", "/etc/one")
	link("/etc/passwd", "/etc/two")

	entries, there, err := Marks(root, "/var/spool/cron/tabs")
	if err != nil || !there || len(entries) != 1 || entries[0].Name != "alex" || entries[0].FileMark != mark("/data/cron/tabs/alex") {
		t.Fatalf("%+v %t, %v", entries, there, err)
	}
	before := mark("/etc/one")
	if !before.There() || before.IsLink() || before.IsDir() || !mark("/var/spool/cron").IsDir() {
		t.Fatalf("%+v", before)
	}
	write("/data/cron/tabs/alex", "one and two")
	if mark("/etc/one") == before {
		t.Fatal("an edit behind a link did not show")
	}
	if m := mark("/etc/two"); m.There() || m.String() != "-" {
		t.Fatalf("a file of this side's was looked at: %s", m)
	}
	entries, _, err = Marks(root, "/etc")
	if err != nil || len(entries) != 2 || !entries[0].IsLink() || entries[1].Name != "two" || !entries[1].There() {
		t.Fatalf("%+v, %v", entries, err)
	}

	// Nothing there is an answer; not being able to look is none.
	if _, there, err := Marks(root, "/var/spool/none"); there || err != nil {
		t.Fatalf("%t, %v", there, err)
	}
	if _, _, err := Marks(root, "/data/cron/tabs/alex"); err == nil {
		t.Fatal("a file was read as a folder")
	}
	if _, err := Mark(at("/nowhere"), "/etc"); err == nil {
		t.Fatal("under a root that cannot be opened nothing was missed")
	}
	if _, there, err := Marks(at("/nowhere"), "/etc"); there || err == nil {
		t.Fatal("under a root that cannot be opened a folder is said not to be there")
	}
}
