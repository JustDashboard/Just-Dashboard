package netsec

import (
	"os"
	"testing"
)

// TestMain keeps the package's tests off a /host this machine may have: the
// engines look for a host path under /host before their own root
// (hostRootsHostFirst), so on a machine that mounts one, such as the
// dashboard's own container, every test that points Suricata's or CrowdSec's
// paths into a temporary folder looked for them under /host and failed, and
// read that machine's files. A test that needs a host root sets hostRoots
// itself.
func TestMain(m *testing.M) {
	hostRoots = []string{""}
	os.Exit(m.Run())
}
