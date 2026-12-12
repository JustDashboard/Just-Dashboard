package netsec

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// osReleaseRoot makes a host root in a temporary directory with the files
// given (a value starting "-> " is a link to the rest).
func osReleaseRoot(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for name, body := range files {
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if target, ok := strings.CutPrefix(body, "-> "); ok {
			if err := os.Symlink(target, full); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func TestOSReleaseIsReadUnderTheHostRootWhereverItsLinkPoints(t *testing.T) {
	// The process's own /usr/lib/os-release names this test machine; any read
	// that escapes the root lands on it instead of the host's.
	debian := "ID=debian\nPRETTY_NAME=\"Debian GNU/Linux 13 (trixie)\"\nVERSION_ID=\"13\"\n"
	cases := []struct {
		name  string
		files map[string]string
		id    string
	}{
		{"a plain file", map[string]string{"etc/os-release": debian}, "debian"},
		{"a relative link into /usr/lib", map[string]string{
			"etc/os-release":     "-> ../usr/lib/os-release",
			"usr/lib/os-release": debian,
		}, "debian"},
		{"an absolute link stays under the root", map[string]string{
			"etc/os-release":     "-> /usr/lib/os-release",
			"usr/lib/os-release": debian,
		}, "debian"},
		{"dot-dots stop at the root", map[string]string{
			"etc/os-release":     "-> ../../../../../../usr/lib/os-release",
			"usr/lib/os-release": debian,
		}, "debian"},
		{"a link through a linked directory", map[string]string{
			"etc/os-release":       "-> /lib/os-release",
			"lib":                  "-> usr/lib",
			"usr/lib/os-release":   "-> ../share/os-release",
			"usr/share/os-release": debian,
		}, "debian"},
		{"no /etc file falls back to /usr/lib", map[string]string{"usr/lib/os-release": debian}, "debian"},
		{"a dangling /etc link falls back to /usr/lib", map[string]string{
			"etc/os-release":     "-> /nowhere",
			"usr/lib/os-release": debian,
		}, "debian"},
		{"a link loop reads nothing", map[string]string{
			"etc/os-release":  "-> os-release2",
			"etc/os-release2": "-> os-release",
		}, ""},
		{"a directory is not the file", map[string]string{"etc/os-release/x": debian}, ""},
		{"neither file", map[string]string{}, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := readOSReleaseUnder(osReleaseRoot(t, c.files))
			if got.id != c.id {
				t.Fatalf("id %q, want %q", got.id, c.id)
			}
			if c.id != "" && got.pretty != "Debian GNU/Linux 13 (trixie)" {
				t.Errorf("pretty %q", got.pretty)
			}
		})
	}
}

func TestReadOSReleaseGoesThroughTheHostPath(t *testing.T) {
	root := osReleaseRoot(t, map[string]string{
		"etc/os-release":     "-> /usr/lib/os-release",
		"usr/lib/os-release": "ID=fedora\nVERSION_ID=41\n",
	})
	old := hostPathOf
	hostPathOf = func(p string) string { return filepath.Join(root, p) }
	t.Cleanup(func() { hostPathOf = old })
	if got := readOSRelease(); got.id != "fedora" || got.major() != 41 {
		t.Fatalf("read %+v", got)
	}
}

func TestOSReleaseReadIsCapped(t *testing.T) {
	big := "ID=arch\n" + strings.Repeat("# padding\n", 2*osReleaseCap/10) + "ID=wrong\n"
	root := osReleaseRoot(t, map[string]string{"etc/os-release": big})
	if got := readOSReleaseUnder(root); got.id != "arch" {
		t.Fatalf("id %q: the read went past its cap", got.id)
	}
}

func TestOSReleaseValuesAreUnquotedAsTheSpecSays(t *testing.T) {
	cases := []struct{ value, want string }{
		{`debian`, "debian"},
		{`"Debian GNU/Linux 12 (bookworm)"`, "Debian GNU/Linux 12 (bookworm)"},
		{`'single $quoted "value"'`, `single $quoted "value"`},
		{`"with \"escaped\" quotes"`, `with "escaped" quotes`},
		{`"a \$dollar, a \\backslash and a \` + "`" + `tick"`, "a $dollar, a \\backslash and a `tick"},
		{`"\n stays"`, `\n stays`},
		{`open\ space`, "open space"},
		{`"joined"'parts'`, "joinedparts"},
		{`"unterminated`, "unterminated"},
		{`two words`, "two"},
		{``, ""},
	}
	for _, c := range cases {
		if got := unquoteOSReleaseValue(c.value); got != c.want {
			t.Errorf("%s: %q, want %q", c.value, got, c.want)
		}
	}
	r := parseOSRelease("# comment\n  ID=opensuse-tumbleweed  \nID_LIKE=\"opensuse suse\"\nNOT A LINE\nVERSION_ID=\"20261201\"\n")
	if r.id != "opensuse-tumbleweed" || !r.is("suse") || r.version != "20261201" {
		t.Fatalf("parsed %+v", r)
	}
}

func TestOSReleaseParsingIsLinear(t *testing.T) {
	body := "PRETTY_NAME=\"" + strings.Repeat(`\"`, 1<<20) + "\n" + strings.Repeat("X=\\", 1<<18)
	start := time.Now()
	parseOSRelease(body)
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Fatalf("took %v", d)
	}
}

// Every reader of os-release goes through osrelease.go: four lanes each
// brought their own once, and they disagreed on where the file is.
func TestOnlyOneReaderOfOSRelease(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "osrelease.go" {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `os-release"`) {
			t.Errorf("%s names an os-release path; read it with readOSRelease", f)
		}
	}
}
