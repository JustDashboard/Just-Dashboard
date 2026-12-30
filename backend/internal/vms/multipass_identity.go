package vms

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"golang.org/x/sys/unix"
)

const (
	multipassSnapData = "/var/snap/multipass/common/data"
	multipassData     = multipassSnapData + "/multipassd"
)

// Multipass's JSON reports the base image hash, shared by many machines.
// Its daemon gets a guest's creation time from the instance directory's
// birth time. Use that same metadata and the registered management MAC.
func multipassDiskIdentity(root, name string, uid uint32) string {
	if !multipassName.MatchString(name) {
		return ""
	}
	dir, err := trustedVMDirectory(root, multipassData+"/vault/instances/"+name, uid)
	if err != nil {
		return ""
	}
	var st unix.Statx_t
	const fields = unix.STATX_TYPE | unix.STATX_MODE | unix.STATX_UID | unix.STATX_INO | unix.STATX_BTIME
	if unix.Statx(unix.AT_FDCWD, dir, unix.AT_SYMLINK_NOFOLLOW, fields, &st) != nil ||
		st.Mask&fields != fields || st.Mode&unix.S_IFMT != unix.S_IFDIR || st.Mode&0022 != 0 ||
		st.Uid != uid || st.Ino == 0 || st.Btime.Sec <= 0 {
		return ""
	}

	// The directory walk above verified every parent of the registry too.
	path := filepath.Join(root, multipassData, "multipassd-vm-instances.json")
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return ""
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Size() > maxOutput {
		return ""
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok || owner.Uid != uid || owner.Nlink != 1 {
		return ""
	}
	// Only project the two fields we need. The registry also contains
	// host mounts and backend arguments, which must stay private.
	var instances map[string]struct {
		MAC     string `json:"mac_addr"`
		Deleted *bool  `json:"deleted"`
	}
	raw, err := io.ReadAll(io.LimitReader(file, maxOutput+1))
	defer clear(raw)
	if err != nil || len(raw) > maxOutput || json.Unmarshal(raw, &instances) != nil {
		return ""
	}
	instance := instances[name]
	if instance.Deleted == nil || *instance.Deleted {
		return ""
	}
	mac, err := net.ParseMAC(instance.MAC)
	if err != nil || len(mac) != 6 || mac[0]&1 != 0 || mac.String() == "00:00:00:00:00:00" {
		return ""
	}
	return fmt.Sprintf("%d:%d:%d:%d.%09d:%s", st.Dev_major, st.Dev_minor, st.Ino, st.Btime.Sec, st.Btime.Nsec, mac)
}

// The default tree can remain after moving a snap to MULTIPASS_STORAGE.
// The CLI does not report the active data directory. Check only the snap
// service's running process and never use a path taken from its environment.
func multipassDefaultStorage(proc, pid string, uid uint32) bool {
	n, err := strconv.ParseUint(pid, 10, 32)
	if err != nil || n <= 1 || pid != strconv.FormatUint(n, 10) {
		return false
	}
	task, err := os.OpenRoot(filepath.Join(proc, pid))
	if err != nil {
		return false
	}
	defer task.Close()
	info, err := task.Stat(".")
	if err != nil {
		return false
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok || owner.Uid != uid {
		return false
	}
	exe, err := task.Readlink("exe")
	if err != nil || !strings.HasPrefix(exe, "/snap/multipass/") || filepath.Base(exe) != "multipassd" {
		return false
	}
	env, err := task.Open("environ")
	if err != nil {
		return false
	}
	defer env.Close()
	return multipassUsesDefaultData(env)
}

func multipassUsesDefaultData(r io.Reader) bool {
	const limit = 64 << 10
	// Read directly into one bounded buffer so it can be cleared in full.
	data := make([]byte, limit+1)
	defer clear(data)
	n, err := io.ReadFull(r, data)
	if err != io.ErrUnexpectedEOF || n == 0 || data[n-1] != 0 {
		return false
	}
	found := false
	for entry := range bytes.SplitSeq(data[:n], []byte{0}) {
		if value, ok := bytes.CutPrefix(entry, []byte("MULTIPASS_STORAGE=")); ok && len(value) > 0 {
			return false
		}
		if value, ok := bytes.CutPrefix(entry, []byte("XDG_DATA_HOME=")); ok {
			if found || !bytes.Equal(value, []byte(multipassSnapData)) {
				return false
			}
			found = true
		}
	}
	return found
}

func (d multipassDriver) identity(ctx context.Context, r runner, name string) string {
	if d.readIdentity != nil {
		return d.readIdentity(name)
	}
	if executable(ctx, "multipass") != "/snap/bin/multipass" {
		return ""
	}
	driver, err := r.run(ctx, "multipass", "get", "--raw", "local.driver")
	if err != nil || strings.TrimSpace(string(driver)) != "qemu" {
		return ""
	}
	pid, err := r.run(ctx, "systemctl", "show", "--property=MainPID", "--value", "snap.multipass.multipassd.service")
	if err != nil {
		return ""
	}
	var identity string
	if err := hostexec.InHostMounts(func() {
		if multipassDefaultStorage("/proc", strings.TrimSpace(string(pid)), 0) {
			identity = multipassDiskIdentity("/", name, 0)
		}
	}); err != nil {
		return ""
	}
	return identity
}

func (d multipassDriver) sameInstance(m Machine) bool {
	if m.identity == "" {
		return false
	}
	if d.readIdentity != nil {
		return d.readIdentity(m.Name) == m.identity
	}
	var current string
	err := hostexec.InHostMounts(func() {
		current = multipassDiskIdentity("/", m.Name, 0)
	})
	return err == nil && current == m.identity
}
