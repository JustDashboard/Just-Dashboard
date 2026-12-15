package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// boundaryHostForTest makes the boundary's host reads stand-ins for the rest
// of the test. sshd is the one dump describes over the files in tree (paths
// under the host's root, such as "etc/ssh/sshd_config"), or none when dump is
// empty; Tailscale names no address (netsec.UseBoundaryHostForTest). PATH is
// a folder of its own, so the boundary's other readers (the tailnet serve
// list, the settings page's tailnet identity) find no tool by name either. A
// test that reads the boundary, /exposure or the SSH configuration, or posts
// a change the boundary judges (an SSH apply, a ban, a CrowdSec decision),
// takes it: without it the test ran this machine's `sshd -T`, `systemctl
// is-active` and `tailscale status --json`, and read every account's keys.
func boundaryHostForTest(t *testing.T, dump string, tree map[string]string) {
	t.Helper()
	root := t.TempDir()
	for name, body := range tree {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", t.TempDir())
	t.Cleanup(netsec.UseBoundaryHostForTest(root, dump))
}

// boundaryHostFromDistroForTest is boundaryHostForTest with a distribution's
// sshd as the netsec package captured it (`sshd -T` and its configuration
// tree, under netsec/testdata/sshd), copied so nothing reads the fixture in
// place, and no account holding a key.
func boundaryHostFromDistroForTest(t *testing.T, distro string) {
	t.Helper()
	dir := filepath.Join("..", "netsec", "testdata", "sshd", distro)
	dump, err := os.ReadFile(filepath.Join(dir, "sshd-T.txt"))
	if err != nil {
		t.Fatal(err)
	}
	tree := map[string]string{"etc/passwd": "root:x:0:0:root:/root:/bin/bash\n"}
	root := filepath.Join(dir, "root")
	err = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		body, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		tree[rel] = string(body)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	boundaryHostForTest(t, string(dump), tree)
}

// The boundary reads the sshd the test hands in, not this machine's: its SSH
// check names the stand-in's port, and with no sshd it says none is
// installed.
func TestTheBoundaryReadsTheStandInSSHD(t *testing.T) {
	c, _ := newClient(t)
	boundaryHostForTest(t, "port 2222\npasswordauthentication no\n", map[string]string{
		"etc/ssh/sshd_config": "Port 2222\nPasswordAuthentication no\n",
		"etc/passwd":          "root:x:0:0:root:/root:/bin/bash\n",
	})
	ssh := boundarySSHCheck(t, c)
	if !slices.Contains(ssh.Facts, "ports 2222") {
		t.Fatalf("ssh check = %+v, want the stand-in's port 2222", ssh)
	}

	c2, _ := newClient(t)
	boundaryHostForTest(t, "", nil)
	if ssh := boundarySSHCheck(t, c2); ssh.State != netsec.BoundaryUnknown || len(ssh.Facts) != 0 {
		t.Fatalf("ssh check with no sshd = %+v", ssh)
	}
}

func boundarySSHCheck(t *testing.T, c *client) netsec.BoundaryCheck {
	t.Helper()
	w := c.do(http.MethodGet, "/api/v1/security/boundary", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("boundary=%d %s", w.Code, w.Body.String())
	}
	var b netsec.AccessBoundary
	if err := json.Unmarshal(w.Body.Bytes(), &b); err != nil {
		t.Fatal(err)
	}
	for _, check := range b.Checks {
		if check.ID == "ssh" {
			return check
		}
	}
	t.Fatalf("no ssh check in %+v", b)
	return netsec.BoundaryCheck{}
}
