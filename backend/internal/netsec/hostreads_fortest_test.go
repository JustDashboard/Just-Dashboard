package netsec

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The bare host stands in for every host file the security routes read, and
// puts each seam back in reverse order: a nested stand-in (UseBoundaryHostForTest
// inside it) restores to what was there before the bare host, never to the
// bare host's own values. Run twice in one process, the second run starts from
// the first one's restore.
func TestTheBareHostReadsNoFileOfThisMachineAndRestoresInOrder(t *testing.T) {
	for range 2 {
		beforeRoots, beforeLogs, beforeDirs, beforeHost := slices.Clone(hostRoots), slices.Clone(fail2banLogs), slices.Clone(fail2banDirs), sshdHost
		beforePath := hostPathOf("/var/log/btmp")
		root := t.TempDir()
		restore := UseBareHostForTest(root)
		under := func(p string) bool { return strings.HasPrefix(p, root+"/") || p == root }
		if got := hostRootsHostFirst(); len(got) != 1 || got[0] != root {
			t.Errorf("engine reads resolve under %v", got)
		}
		for _, p := range append(slices.Clone(fail2banLogs), fail2banDirs...) {
			if !under(p) {
				t.Errorf("fail2ban is read at %s", p)
			}
		}
		if p := hostPathOf("/var/log/btmp"); !under(p) {
			t.Errorf("btmp is read at %s", p)
		}
		if sshdHost.root != root {
			t.Errorf("sshd is read under %q", sshdHost.root)
		}
		if events, _ := (&Service{}).BanHistory(context.Background(), 10); len(events) != 0 {
			t.Errorf("ban history on a bare host: %v", events)
		}
		inner := UseBoundaryHostForTest(filepath.Join(root, "inner"), "")
		inner()
		if sshdHost.root != root {
			t.Errorf("the inner stand-in restored sshd to %q, not the bare host's", sshdHost.root)
		}
		restore()
		if !slices.Equal(hostRoots, beforeRoots) || !slices.Equal(fail2banLogs, beforeLogs) || !slices.Equal(fail2banDirs, beforeDirs) || sshdHost != beforeHost {
			t.Fatalf("not restored: roots %v logs %v dirs %v sshd %+v", hostRoots, fail2banLogs, fail2banDirs, sshdHost)
		}
		if hostPathOf("/var/log/btmp") != beforePath {
			t.Fatalf("host paths not restored: %s", hostPathOf("/var/log/btmp"))
		}
	}
}
