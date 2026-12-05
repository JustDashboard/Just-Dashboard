package sysinfo

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/shirou/gopsutil/v4/common"
	"github.com/shirou/gopsutil/v4/disk"
)

// remoteFS are the kernel's own filesystems that another machine, or the
// hypervisor, answers for. gopsutil's list of partitions has none of them: it
// keeps what /proc/filesystems does not mark nodev, which is what a block
// device of this server holds, so a storage box that df shows was nowhere on
// the dashboard.
var remoteFS = map[string]bool{
	"nfs": true, "nfs4": true, "cifs": true, "smb3": true, "smbfs": true, "ncpfs": true,
	"ceph": true, "afs": true, "lustre": true, "beegfs": true, "gpfs": true, "wekafs": true,
	"orangefs": true, "pvfs2": true, "glusterfs": true, "davfs": true, "coda": true,
	"9p": true, "virtiofs": true, "vboxsf": true, "vmhgfs": true, "prl_fs": true,
}

// localFUSE are the programs that serve something other than storage of their
// own: the plumbing of containers and desktops, images that are always exactly
// full, and other views of disks that are already listed (mergerfs, bindfs, an
// encrypted folder), which would be the same bytes a second time. FUSE is
// listed by exception rather than by name because the program is the type: a
// list of the remote ones would miss whichever came out next.
var localFUSE = map[string]bool{
	"lxcfs": true, "cgmfs": true, "sysboxfs": true, "gvfsd-fuse": true, "kio-fuse": true,
	"portal": true, "fuse-overlayfs": true, "vmware-vmblock": true, "osxfs": true, "grpcfuse": true,
	"snapfuse": true, "squashfuse": true, "squashfuse_ll": true, "erofsfuse": true, "dwarfs": true,
	"fuseiso": true, "archivemount": true, "ratarmount": true, "fuse-archive": true, "fuse-zip": true,
	"mergerfs": true, "unionfs": true, "unionfs-fuse": true, "shfs": true, "bindfs": true,
	"encfs": true, "gocryptfs": true, "cryfs": true, "securefs": true,
	"jmtpfs": true, "simple-mtpfs": true, "go-mtpfs": true, "ifuse": true,
}

// mountEntry is one line of the mount table, as much of it as a share needs.
type mountEntry struct {
	// dev is the filesystem's device number: two mounts with one are two ways
	// into the same filesystem.
	dev string
	// root is the directory of that filesystem this mount shows, "/" unless it
	// is a bind of something inside it.
	root     string
	point    string
	fstype   string
	source   string
	readOnly bool
}

// remote reports whether another machine answers for this filesystem.
func (m mountEntry) remote() bool {
	fstype := strings.ToLower(m.fstype)
	if remoteFS[fstype] {
		return true
	}
	program, isFUSE := strings.CutPrefix(fstype, "fuse.")
	if !isFUSE && fstype != "fuse" {
		return false
	}
	// A FUSE filesystem served from a path is a local device, image or folder:
	// apfs-fuse on /dev/sdb2, gocryptfs on its ciphertext, Proxmox's /etc/pve
	// on /dev/fuse.
	return !localFUSE[program] && !strings.HasPrefix(m.source, "/")
}

// mountTable reads the host's mount table, where gopsutil reads it from.
func mountTable(ctx context.Context) ([]mountEntry, error) {
	f, err := os.Open(hostProcPath(ctx, "1", "mountinfo"))
	if err != nil {
		if f, err = os.Open(hostProcPath(ctx, "self", "mountinfo")); err != nil {
			return nil, err
		}
	}
	defer f.Close()
	var out []mountEntry
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		if m, ok := parseMountEntry(scanner.Text()); ok {
			out = append(out, m)
		}
	}
	return out, scanner.Err()
}

// hostProcPath is gopsutil's own rule for where /proc is, so this table and
// its list of partitions are always of one server.
func hostProcPath(ctx context.Context, parts ...string) string {
	root := "/proc"
	if set := os.Getenv(string(common.HostProcEnvKey)); set != "" {
		root = set
	}
	if env, ok := ctx.Value(common.EnvKey).(common.EnvMap); ok && env[common.HostProcEnvKey] != "" {
		root = env[common.HostProcEnvKey]
	}
	return filepath.Join(append([]string{root}, parts...)...)
}

// parseMountEntry reads one line of proc_pid_mountinfo(5):
//
//	36 35 0:60 / /mnt/box rw,nosuid shared:1 - fuse.rclone box:media rw,user_id=0
//
// The optional fields before the " - " vary in number, so what follows it is
// found by it rather than by position.
func parseMountEntry(line string) (mountEntry, bool) {
	before, after, ok := strings.Cut(line, " - ")
	if !ok {
		return mountEntry{}, false
	}
	mount, super := strings.Fields(before), strings.Fields(after)
	if len(mount) < 6 || len(super) < 2 {
		return mountEntry{}, false
	}
	m := mountEntry{
		dev: mount[2], root: unescapeMount(mount[3]), point: unescapeMount(mount[4]),
		fstype: super[0], source: unescapeMount(super[1]),
		readOnly: hasOption(mount[5], "ro"),
	}
	if len(super) > 2 {
		m.readOnly = m.readOnly || hasOption(super[2], "ro")
	}
	return m, true
}

func hasOption(list, option string) bool {
	for rest, more := list, true; more; {
		var one string
		if one, rest, more = strings.Cut(rest, ","); one == option {
			return true
		}
	}
	return false
}

// unescapeMount undoes the octal escapes the kernel writes in this table.
var unescapeMount = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`, `\043`, "#").Replace

// share is a filesystem another machine answers for, at the mount point where
// the most of it shows.
type share struct {
	mountEntry
	// alsoAt are the other mount points it shows at, so a folder under one of
	// them is known to be on it: the Files page says this share's free space
	// there, not the root disk's.
	alsoAt []string
}

// maxAlsoAt bounds alsoAt, which travels in every frame: a Kubernetes node
// mounts one NFS export once for each pod that uses it.
const maxAlsoAt = 16

// remoteMounts are the filesystems other machines answer for, one line each,
// in the table's order. A filesystem mounted in several places, or bound from
// one into another, is listed where the most of it shows: its space is one
// figure however many ways in there are, and Docker alone gives every volume
// of one NAS a mount of its own.
func remoteMounts(table []mountEntry) []share {
	top := topmost(table)
	at := map[string]int{}
	var out []share
	for i, m := range table {
		if top[m.point] != i || !m.remote() {
			continue
		}
		have, ok := at[m.dev]
		if !ok {
			at[m.dev] = len(out)
			out = append(out, share{mountEntry: m})
			continue
		}
		s := &out[have]
		other := m.point
		if len(m.root) < len(s.root) {
			other, s.mountEntry = s.point, m
		}
		if len(s.alsoAt) < maxAlsoAt {
			s.alsoAt = append(s.alsoAt, other)
		}
	}
	for i := range out {
		sort.Strings(out[i].alsoAt)
	}
	return out
}

// topmost is the line of the table that answers at each mount point: the last
// one, since what is mounted over another hides it.
func topmost(table []mountEntry) map[string]int {
	top := make(map[string]int, len(table))
	for i, m := range table {
		top[m.point] = i
	}
	return top
}

// hiddenByRemote are the mount points a share is mounted over. Whatever is
// under one cannot be measured: the path answers for the share.
func hiddenByRemote(table []mountEntry) map[string]bool {
	out := map[string]bool{}
	for point, i := range topmost(table) {
		if table[i].remote() {
			out[point] = true
		}
	}
	return out
}

// shareName is a mount's source as it can be shown: some are what they were
// mounted with, sign-in and all, and every account that can read the metrics
// reads this. A URL's password goes (curlftpfs, some WebDAV clients, with the
// scheme or after the program's name and a #), and so do an rclone connection
// string's settings, where its keys and passwords are written.
func shareName(source string) string {
	source = withoutSettings(source)
	start := strings.Index(source, "://")
	switch hash := strings.IndexByte(source, '#'); {
	case start >= 0:
		start += len("://")
	case hash >= 0:
		start = hash + 1
	default:
		return source
	}
	authority := source[start:]
	if end := strings.IndexByte(authority, '/'); end >= 0 {
		authority = authority[:end]
	}
	at := strings.LastIndexByte(authority, '@')
	if at < 0 {
		return source
	}
	user, _, hasPassword := strings.Cut(authority[:at], ":")
	if !hasPassword {
		return source
	}
	return source[:start] + user + source[start+at:]
}

// withoutSettings is an rclone remote with the settings of a connection string
// left out: ":sftp,host=box,pass=…:media" is ":sftp:media". They run from the
// first comma of the remote's name to the colon that ends it, and a value with
// a colon or comma in it is quoted. A comma with no "=" after it is a list of
// another kind (CephFS's monitors) and stays.
func withoutSettings(source string) string {
	name := strings.TrimPrefix(source, ":")
	end := strings.IndexAny(name, ",:")
	if end < 0 || name[end] != ',' {
		return source
	}
	end += len(source) - len(name)
	var quote byte
	for i := end; i < len(source); i++ {
		switch c := source[i]; {
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
		case c == ':':
			if !strings.Contains(source[end:i], "=") {
				return source
			}
			return source[:end] + source[i:]
		}
	}
	// No colon after them, or a quote left open: the rest is all settings.
	if strings.Contains(source[end:], "=") {
		return source[:end]
	}
	return source
}

const (
	// notionalSize is the least a size that is one power of two exactly has to
	// be to be a stand-in: object stores have no capacity, so what serves them
	// as a filesystem makes one up (s3fs 256 TiB; rclone, gcsfuse, goofys and
	// JuiceFS 1 PiB, as the total or as what is free).
	notionalSize = 1 << 48
	// endlessSize is past any one filesystem there is. Amazon's EFS says 8 EiB.
	endlessSize = 1 << 60
	// sshfsUnknown is what sshfs answers for a server that has no statvfs:
	// 1000 GiB, all of it free.
	sshfsUnknown = 1000 << 30
)

// measured reports whether a share said how big it is. One nobody but its owner
// may enter answers zeros to everyone else, root included; a made-up size would
// be a meter of nothing, and a read-only one with nothing free is an image, which
// is always exactly full and is not a disk about to fill.
func measured(m mountEntry, u *disk.UsageStat) bool {
	switch {
	case u.Total == 0, u.Total >= endlessSize:
		return false
	case powerOfTwo(u.Total) && u.Total >= notionalSize, powerOfTwo(u.Free) && u.Free >= notionalSize:
		return false
	case u.Used == 0 && u.Total == sshfsUnknown:
		return false
	}
	return !m.readOnly || u.Free > 0
}

func powerOfTwo(n uint64) bool { return n != 0 && n&(n-1) == 0 }
