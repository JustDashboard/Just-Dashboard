// Package hostexectest helps the tests of other packages see whether what they
// did dropped the answers read requests share.
package hostexectest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Tools gives host commands an isolated PATH containing only the supplied
// shell scripts. Each can keep its state beside itself in $PATH.
func Tools(t *testing.T, scripts map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	write := func(name, script string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// Do the once-only namespace probe before replacing PATH. Even where
	// the probe succeeded, run the test tools here.
	if hostexec.HostPath("/") != "/" {
		write("nsenter", `while [ "$1" != "--" ]; do shift; done
shift
exec "$@"`)
	}
	for name, script := range scripts {
		write(name, script)
	}
	t.Setenv("PATH", dir)
	hostexec.ForgetReads()
	t.Cleanup(hostexec.ForgetReads)
	return dir
}

// SharedAnswer puts a tool on PATH that says how often it has been run, and
// returns a question to it as a read request asks one: the number stays while
// the answer is shared and moves on once it was forgotten.
func SharedAnswer(t *testing.T) func() string {
	t.Helper()
	dir := t.TempDir()
	ran := filepath.Join(dir, "ran")
	script := "#!/bin/sh\necho x >> '" + ran + "'\nwc -l < '" + ran + "'\n"
	if err := os.WriteFile(filepath.Join(dir, "who"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	hostexec.ForgetReads()
	t.Cleanup(hostexec.ForgetReads)
	return func() string {
		t.Helper()
		out, err := hostexec.CombinedOnHost(hostexec.WithSharedReads(t.Context()), "who", "-u")
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(out)
	}
}
