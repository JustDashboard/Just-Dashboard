package netsec

import (
	"errors"
	"io/fs"
	"os"
	"syscall"
)

// keepOwner gives the replacement file the owner and group of the file it
// replaces. The temporary file is created as root:root, and the RHEL family
// ships suricata.yaml as root:suricata 0640: renamed over it as it stands, a
// Suricata running as its own user could no longer read its configuration.
// A file that does not exist yet has no owner to keep.
func keepOwner(tmp, path string) error {
	info, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	return os.Chown(tmp, int(st.Uid), int(st.Gid))
}
