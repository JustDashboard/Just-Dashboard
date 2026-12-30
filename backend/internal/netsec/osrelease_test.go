package netsec

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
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
		{"a link into /proc stays under the root", map[string]string{
			// Escaped, this is the test machine's own file.
			"etc/os-release":     "-> /proc/self/root/etc/os-release",
			"usr/lib/os-release": debian,
		}, "debian"},
		{"a long run of dots in a link is read in one pass", map[string]string{
			"etc/os-release":     "-> " + strings.Repeat("./", 1000) + strings.Repeat("../", 300) + "usr/lib/os-release",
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

// A FIFO where the file should be must not hold the page's request: the open
// would wait for a writer that never comes.
func TestOSReleaseNeverWaitsOnAFIFO(t *testing.T) {
	root := osReleaseRoot(t, map[string]string{"usr/lib/os-release": "ID=debian\n"})
	if err := os.MkdirAll(filepath.Join(root, "etc"), 0o755); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(root, "etc/os-release")
	if err := syscall.Mkfifo(fifo, 0o644); err != nil {
		t.Skipf("no FIFO here: %v", err)
	}
	done := make(chan string, 1)
	go func() {
		// Opened directly, past the name's own check: the descriptor's is the one that counts.
		if _, err := readRegularWithoutWaiting(fifo, syscall.O_NOFOLLOW, osReleaseCap); err != errNotRegular {
			done <- fmt.Sprintf("read a FIFO: %v", err)
			return
		}
		done <- readOSReleaseUnder(root).id
	}()
	select {
	case got := <-done:
		if got != "debian" {
			t.Fatalf("got %q, want the /usr/lib file", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the read waited on a FIFO")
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

func TestHostDistributionUsesTheHostIDAndFullVersion(t *testing.T) {
	root := osReleaseRoot(t, map[string]string{
		"etc/os-release":     "-> /etc/vendor-release",
		"etc/vendor-release": "ID=derivative\nID_LIKE=debian\nVERSION_ID=13\n",
		"usr/lib/os-release": "ID='Ubuntu'\nVERSION_ID=\"24.04\"\n",
	})
	old := hostPathOf
	hostPathOf = func(p string) string { return filepath.Join(root, p) }
	t.Cleanup(func() { hostPathOf = old })

	if id, version := HostDistribution(); id != "derivative" || version != "13" {
		t.Fatalf("host override = %q %q", id, version)
	}
	if err := os.Remove(filepath.Join(root, "etc/os-release")); err != nil {
		t.Fatal(err)
	}
	if id, version := HostDistribution(); id != "ubuntu" || version != "24.04" {
		t.Fatalf("vendor release = %q %q", id, version)
	}
	if err := os.Remove(filepath.Join(root, "usr/lib/os-release")); err != nil {
		t.Fatal(err)
	}
	if id, version := HostDistribution(); id != "" || version != "" {
		t.Fatalf("missing release = %q %q", id, version)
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
// brought their own once, and they disagreed on where the file is. The whole
// module is searched, not this package alone, and a path is found however its
// string is written: quoted or raw, or joined from pieces with +. Inside this
// package the file list and the parser are osrelease.go's own, so nothing
// reads the file around the root-kept, capped read.
func TestOnlyOneReaderOfOSRelease(t *testing.T) {
	module, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	own, err := filepath.Abs("osrelease.go")
	if err != nil {
		t.Fatal(err)
	}
	here := filepath.Dir(own)
	scanned := 0
	err = filepath.WalkDir(module, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if name := d.Name(); name == "testdata" || name == "vendor" || name == "node_modules" || strings.HasPrefix(name, ".") && path != module {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || path == own {
			return nil
		}
		scanned++
		for _, hit := range osReleaseReadersIn(t, path, filepath.Dir(path) == here) {
			t.Errorf("%s: %s; read it with readOSRelease", path, hit)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if scanned < 100 {
		t.Fatalf("only %d files searched: the walk did not reach the module", scanned)
	}
}

// osReleaseReadersIn names what in one file reads os-release around
// osrelease.go: a string that names the file, and in this package the file
// list or the parser used directly.
func osReleaseReadersIn(t *testing.T, path string, samePackage bool) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(b, []byte("release")) && !bytes.Contains(b, []byte("os-")) && !samePackage {
		return nil
	}
	file, err := parser.ParseFile(token.NewFileSet(), path, b, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	var hits []string
	ast.Inspect(file, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.BinaryExpr, *ast.BasicLit:
			if s, ok := osReleaseConstString(n.(ast.Expr)); ok && strings.Contains(s, "os-release") {
				hits = append(hits, fmt.Sprintf("names %q", s))
				return false
			}
		case *ast.Ident:
			if samePackage && (n.Name == "osReleaseFiles" || n.Name == "parseOSRelease") {
				hits = append(hits, "uses "+n.Name)
			}
		}
		return true
	})
	return hits
}

// osReleaseConstString is the value of a string literal, or of literals joined
// with +, as the compiler would fold it.
func osReleaseConstString(e ast.Expr) (string, bool) {
	switch e := e.(type) {
	case *ast.BasicLit:
		if e.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(e.Value)
		return s, err == nil
	case *ast.ParenExpr:
		return osReleaseConstString(e.X)
	case *ast.BinaryExpr:
		if e.Op != token.ADD {
			return "", false
		}
		l, ok := osReleaseConstString(e.X)
		if !ok {
			return "", false
		}
		r, ok := osReleaseConstString(e.Y)
		return l + r, ok
	}
	return "", false
}

func TestTheSingleReaderTestCatchesEveryWayOfWritingThePath(t *testing.T) {
	dir := t.TempDir()
	cases := map[string]string{
		"quoted":      `package x; var p = "/etc/os-release"`,
		"raw":         "package x; var p = `/usr/lib/os-release`",
		"joined":      `package x; var p = "/etc/os-" + "release"`,
		"bracket":     `package x; var p = ("/usr/lib/" + ("os-" + "rel")) + "ease"`,
		"joined path": `package x; import "path/filepath"; var p = filepath.Join("/etc", "os-release")`,
	}
	for name, src := range cases {
		path := filepath.Join(dir, strings.ReplaceAll(name, " ", "_")+".go")
		if err := os.WriteFile(path, []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
		if len(osReleaseReadersIn(t, path, false)) == 0 {
			t.Errorf("%s: not caught", name)
		}
	}
	direct := filepath.Join(dir, "direct.go")
	if err := os.WriteFile(direct, []byte("package x; func f() { _ = parseOSRelease(string(must(osReleaseFiles[0]))) }"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := osReleaseReadersIn(t, direct, true); len(got) != 2 {
		t.Errorf("the file list and the parser used directly: %v", got)
	}
	clean := filepath.Join(dir, "clean.go")
	if err := os.WriteFile(clean, []byte(`package x; var k = "/proc/sys/kernel/osrelease"`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := osReleaseReadersIn(t, clean, true); len(got) != 0 {
		t.Errorf("the kernel's release is another file: %v", got)
	}
}
