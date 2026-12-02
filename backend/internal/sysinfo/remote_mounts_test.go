package sysinfo

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/common"
	"github.com/shirou/gopsutil/v4/disk"
	"golang.org/x/sys/unix"
)

// remoteProc is a server with shares of every kind mounted on it, among the
// FUSE mounts that are not shares.
func remoteProc() context.Context {
	return context.WithValue(context.Background(), common.EnvKey,
		common.EnvMap{common.HostProcEnvKey: "testdata/remote-proc"})
}

const tib = 1 << 40

// shareSizes are what each mount point of testdata/remote-proc answers.
func shareSizes() map[string]*disk.UsageStat {
	box := usageOf(5*tib, 256<<10)
	nas := usageOf(8*tib, 6*tib)
	return map[string]*disk.UsageStat{
		"/":                               usageOf(38*gib, 12*gib),
		"/mnt/data":                       usageOf(100*gib, 90*gib),
		"/mnt/storagebox":                 box,
		"/srv/films":                      box,
		"/mnt/box one":                    usageOf(1*tib, 400*gib),
		"/mnt/smb":                        usageOf(2*tib, 1*tib),
		"/mnt/dav":                        usageOf(10*gib, 1*gib),
		"/var/lib/docker/volumes/a/_data": nas,
		"/var/lib/docker/volumes/b/_data": nas,
		// Object stores have no capacity and make one up.
		"/mnt/covered": usageOf(256*tib, 0),
		"/mnt/bucket":  usageOf(1024*tib, 0),
		"/mnt/efs":     usageOf(8<<60, 30*gib),
		// Nobody but its owner may enter it, root included.
		"/home/me/private": {},
		"/opt/app":         usageOf(90<<20, 90<<20),
		"/var/lib/lxcfs":   usageOf(4096, 0),
		"/mnt/pool":        usageOf(200*gib, 90*gib),
		"/etc/pve":         usageOf(128<<20, 32<<10),
	}
}

func inPlace(fn func()) error { fn(); return nil }

func TestSharesAreReportedBesideTheDisks(t *testing.T) {
	sizes := shareSizes()
	var mu sync.Mutex
	asked := map[string]bool{}
	c := collectorWith(newMountProbe(inPlace, func(path string) (*disk.UsageStat, error) {
		mu.Lock()
		asked[path] = true
		mu.Unlock()
		if u, ok := sizes[path]; ok {
			return u, nil
		}
		return nil, syscall.ENOTCONN
	}, time.Second))

	got := c.mounts(remoteProc(), 0)

	want := []struct {
		point, device, fs string
		total             uint64
		remote            bool
	}{
		{"/", "/dev/sda1", "ext4", 38 * gib, false},
		{"/mnt/box one", "u123@box.example:/home", "fuse.sshfs", 1 * tib, true},
		{"/mnt/data", "/dev/sdc1", "ext4", 100 * gib, false},
		// The password the URL carried is not shown to whoever reads metrics.
		{"/mnt/dav", "https://me@dav.example/files", "fuse", 10 * gib, true},
		// Mounted over the trigger that mounts it.
		{"/mnt/smb", "//box.example/backup", "cifs", 2 * tib, true},
		{"/mnt/storagebox", "storagebox:media", "fuse.rclone", 5 * tib, true},
		// One filesystem, though Docker mounts it once for each volume.
		{"/var/lib/docker/volumes/a/_data", "nas.example:/export/a", "nfs4", 8 * tib, true},
	}
	if len(got) != len(want) {
		t.Fatalf("%d mounts, want %d: %+v", len(got), len(want), got)
	}
	for i, w := range want {
		m := got[i]
		if m.Mountpoint != w.point || m.Device != w.device || m.FSType != w.fs || m.Total != w.total || m.Remote != w.remote {
			t.Errorf("mount %d = %s on %s (%s), %d bytes, remote %v; want %s on %s (%s), %d bytes, remote %v",
				i, m.Mountpoint, m.Device, m.FSType, m.Total, m.Remote, w.point, w.device, w.fs, w.total, w.remote)
		}
	}
	if box := got[5]; box.Used != 256<<10 || box.Free != 5*tib-256<<10 {
		t.Errorf("the storage box = %+v, want 256 KiB used of 5 TiB", box)
	}
	// Where else each shows, so a folder there is known to be on it.
	for i, also := range map[int][]string{5: {"/srv/films"}, 6: {"/var/lib/docker/volumes/b/_data"}, 1: nil, 0: nil} {
		if !slices.Equal(got[i].AlsoAt, also) {
			t.Errorf("%s is also at %q, want %q", got[i].Mountpoint, got[i].AlsoAt, also)
		}
	}
	for _, point := range []string{"/var/lib/lxcfs", "/mnt/pool", "/etc/pve", "/srv/films", "/var/lib/docker/volumes/b/_data"} {
		if asked[point] {
			t.Errorf("%s was measured: it is no share of its own", point)
		}
	}
}

// A disk with a share mounted over it answers for the share, so it is not
// reported at all rather than as a disk of the share's size.
func TestADiskUnderAShareIsNotReportedAsTheShare(t *testing.T) {
	table := []mountEntry{
		{dev: "8:1", root: "/", point: "/", fstype: "ext4", source: "/dev/sda1"},
		{dev: "8:49", root: "/", point: "/mnt/a", fstype: "ext4", source: "/dev/sdd1"},
		{dev: "0:60", root: "/", point: "/mnt/a", fstype: "fuse.rclone", source: "box:"},
		{dev: "0:61", root: "/", point: "/mnt/b", fstype: "nfs4", source: "nas:/"},
		{dev: "8:65", root: "/", point: "/mnt/b", fstype: "ext4", source: "/dev/sde1"},
	}
	hidden := hiddenByRemote(table)
	if !hidden["/mnt/a"] || hidden["/mnt/b"] || hidden["/"] {
		t.Fatalf("hidden = %v, want /mnt/a alone", hidden)
	}
	if shares := remoteMounts(table); len(shares) != 1 || shares[0].point != "/mnt/a" {
		t.Fatalf("shares = %+v, want the one mounted over the disk", shares)
	}
}

func TestAShareIsListedWhereTheMostOfItShows(t *testing.T) {
	shares := remoteMounts([]mountEntry{
		{dev: "0:60", root: "/films", point: "/srv/films", fstype: "fuse.rclone", source: "box:media"},
		{dev: "0:60", root: "/", point: "/mnt/box", fstype: "fuse.rclone", source: "box:media"},
		{dev: "0:60", root: "/shows", point: "/srv/shows", fstype: "fuse.rclone", source: "box:media"},
		// Another filesystem with the same source: every s3fs mount is "s3fs".
		{dev: "0:61", root: "/", point: "/mnt/other", fstype: "fuse.rclone", source: "box:media"},
	})
	if len(shares) != 2 || shares[0].point != "/mnt/box" || shares[1].point != "/mnt/other" {
		t.Fatalf("shares = %+v, want /mnt/box and /mnt/other", shares)
	}
	if also := shares[0].alsoAt; !slices.Equal(also, []string{"/srv/films", "/srv/shows"}) {
		t.Fatalf("/mnt/box is also at %q, want the two binds of its folders", also)
	}
	if also := shares[1].alsoAt; len(also) != 0 {
		t.Fatalf("/mnt/other is also at %q, want nowhere", also)
	}
}

// A node that mounts one export once for each pod says a bounded number of
// them, though the share is one row whatever the count.
func TestAShareMountedManyTimesNamesABoundedFew(t *testing.T) {
	table := make([]mountEntry, 0, 3*maxAlsoAt)
	for i := range 3 * maxAlsoAt {
		table = append(table, mountEntry{dev: "0:60", root: "/", point: fmt.Sprintf("/var/lib/kubelet/pods/%03d/nfs", i), fstype: "nfs4", source: "nas:/"})
	}
	shares := remoteMounts(table)
	if len(shares) != 1 || len(shares[0].alsoAt) != maxAlsoAt {
		t.Fatalf("shares = %d, the first also at %d places; want one, at %d", len(shares), len(shares[0].alsoAt), maxAlsoAt)
	}
}

func TestRemoteTellsAShareFromEveryOtherMount(t *testing.T) {
	for _, m := range []mountEntry{
		{fstype: "nfs", source: "nas:/a"}, {fstype: "NFS4", source: "nas:/a"}, {fstype: "cifs", source: "//nas/a"},
		{fstype: "smb3", source: "//nas/a"}, {fstype: "ceph", source: "10.0.0.1:/"}, {fstype: "9p", source: "share"},
		{fstype: "virtiofs", source: "share"}, {fstype: "fuse.sshfs", source: "me@far:"},
		{fstype: "fuse.rclone", source: "box:"}, {fstype: "fuse.glusterfs", source: "far:/v"},
		{fstype: "fuse", source: "https://dav.example/"},
		// One nobody has heard of yet.
		{fstype: "fuse.brandnewfs", source: "bucket"},
	} {
		if !m.remote() {
			t.Errorf("%s from %s is not a share", m.fstype, m.source)
		}
	}
	for _, m := range []mountEntry{
		{fstype: "ext4", source: "/dev/sda1"}, {fstype: "zfs", source: "tank/data"}, {fstype: "btrfs", source: "/dev/sdb"},
		{fstype: "tmpfs", source: "tmpfs"}, {fstype: "overlay", source: "overlay"}, {fstype: "autofs", source: "systemd-1"},
		{fstype: "fuseblk", source: "/dev/sdb1"}, {fstype: "fusectl", source: "fusectl"}, {fstype: "nfsd", source: "nfsd"},
		{fstype: "fuse.lxcfs", source: "lxcfs"}, {fstype: "fuse.gvfsd-fuse", source: "gvfsd-fuse"},
		{fstype: "fuse.portal", source: "portal"}, {fstype: "fuse.fuse-overlayfs", source: "fuse-overlayfs"},
		{fstype: "fuse.mergerfs", source: "a:b"}, {fstype: "fuse.gocryptfs", source: "/home/me/cipher"},
		{fstype: "fuse.apfs", source: "/dev/sdb2"}, {fstype: "fuse", source: "/dev/fuse"},
	} {
		if m.remote() {
			t.Errorf("%s from %s is taken for a share", m.fstype, m.source)
		}
	}
}

func TestMeasuredLeavesOutASizeNobodyReported(t *testing.T) {
	share := mountEntry{fstype: "fuse.rclone"}
	image := mountEntry{fstype: "fuse.rclone", readOnly: true}
	for name, c := range map[string]struct {
		mount mountEntry
		usage *disk.UsageStat
		want  bool
	}{
		"a storage box":                {share, usageOf(5*tib, 256<<10), true},
		"a full one":                   {share, usageOf(5*tib, 5*tib), true},
		"an empty one":                 {share, usageOf(5*tib, 0), true},
		"a small power of two":         {share, usageOf(1*tib, 0), true},
		"a petabyte that is real":      {share, usageOf(1500*tib, 900*tib), true},
		"a read-only share":            {image, usageOf(5*tib, 3*tib), true},
		"a read-only image":            {image, usageOf(90<<20, 90<<20), false},
		"one only its owner may enter": {share, &disk.UsageStat{}, false},
		"s3fs":                         {share, usageOf(256*tib, 0), false},
		"gcsfuse":                      {share, usageOf(1024*tib, 0), false},
		"JuiceFS":                      {share, usageOf(1024*tib, 70*gib), false},
		// rclone on a remote that says what is used and not what is free.
		"rclone with no free figure": {share, usageOf(1024*tib+70*gib, 70*gib), false},
		"EFS":                        {share, usageOf(8<<60, 30*gib), false},
		"a server with no statvfs":   {share, usageOf(1000*gib, 0), false},
		"a 1000 GiB one in use":      {share, usageOf(1000*gib, gib), true},
	} {
		if got := measured(c.mount, c.usage); got != c.want {
			t.Errorf("%s: measured = %v, want %v", name, got, c.want)
		}
	}
}

func TestShareNameLeavesOutAPassword(t *testing.T) {
	for source, want := range map[string]string{
		"storagebox:media":                     "storagebox:media",
		"u123@box.example:/home":               "u123@box.example:/home",
		"//box.example/backup":                 "//box.example/backup",
		"[fd00::1]:/export":                    "[fd00::1]:/export",
		"https://dav.example/files":            "https://dav.example/files",
		"https://dav.example:8443/a@b":         "https://dav.example:8443/a@b",
		"https://me@dav.example/files":         "https://me@dav.example/files",
		"https://me:secret@dav.example/files":  "https://me@dav.example/files",
		"curlftpfs#ftp://me:s@crt@ftp.example": "curlftpfs#ftp://me@ftp.example",
		// curlftpfs with no scheme: the program's name, a # and the host.
		"curlftpfs#me:secret@ftp.example/": "curlftpfs#me@ftp.example/",
		"sshfs#u123@box.example:/home":     "sshfs#u123@box.example:/home",
		"//box/b#c":                        "//box/b#c",
		// An rclone connection string: its settings hold the keys.
		":s3,access_key_id=AKIA1,secret_access_key=s3cr3t:bucket/media": ":s3:bucket/media",
		`:sftp,host=box.example,pass="a:b,c":media`:                     ":sftp:media",
		"box,pass='it''s':media":                                        "box:media",
		":webdav,url='https://me:secret@dav.example/'":                  ":webdav",
		"box{a1b2c}:media":                                              "box{a1b2c}:media",
		// CephFS's monitors are a list with commas, and no settings.
		"10.0.0.1,10.0.0.2:/":           "10.0.0.1,10.0.0.2:/",
		"10.0.0.1:6789,10.0.0.2:6789:/": "10.0.0.1:6789,10.0.0.2:6789:/",
	} {
		if got := shareName(source); got != want {
			t.Errorf("shareName(%q) = %q, want %q", source, got, want)
		}
	}
}

func TestParseMountEntry(t *testing.T) {
	m, ok := parseMountEntry(`64 63 0:63 /a\040b /mnt/smb\134x rw,relatime shared:93 master:2 - cifs //box/b\043c ro,vers=3`)
	if !ok || m != (mountEntry{dev: "0:63", root: "/a b", point: `/mnt/smb\x`, fstype: "cifs", source: "//box/b#c", readOnly: true}) {
		t.Fatalf("entry = %+v, %v", m, ok)
	}
	if m, ok := parseMountEntry(`64 63 0:63 / /mnt/a ro,relatime - nfs4 nas:/a rw`); !ok || !m.readOnly {
		t.Fatalf("a read-only mount of a writable share = %+v, %v", m, ok)
	}
	// "errors=remount-ro" is an option of its own and does not say read-only.
	if m, ok := parseMountEntry(`31 1 8:1 / / rw - ext4 /dev/sda1 rw,errors=remount-ro`); !ok || m.readOnly {
		t.Fatalf("a writable disk = %+v, %v", m, ok)
	}
	for _, line := range []string{"", "nonsense", "31 1 8:1 / / rw shared:1", "31 1 8:1 - ext4 /dev/sda1 rw", "31 1 8:1 / / rw - ext4"} {
		if m, ok := parseMountEntry(line); ok {
			t.Errorf("%q parsed as %+v", line, m)
		}
	}
}

func TestUsageFromCountsInFragments(t *testing.T) {
	// What sshfs hands on from a server whose block is 4 KiB and whose reads
	// are 128 KiB.
	u := usageFrom(unix.Statfs_t{Bsize: 128 << 10, Frsize: 4 << 10, Blocks: 1 << 28, Bfree: 1 << 27, Bavail: 1 << 26, Files: 100, Ffree: 25})
	if u.Total != 1*tib || u.Used != 512*gib || u.Free != 256*gib || u.InodesTotal != 100 || u.InodesUsed != 75 {
		t.Fatalf("usage = %+v, want 1 TiB with half used and a quarter free", u)
	}
	if want := float64(512) / (512 + 256) * 100; math.Abs(u.UsedPercent-want) > 1e-9 || u.InodesUsedPercent != 75 {
		t.Fatalf("used %v%%, inodes %v%%; want %v and 75", u.UsedPercent, u.InodesUsedPercent, want)
	}
	if u := usageFrom(unix.Statfs_t{Bsize: 4096, Blocks: 10, Bfree: 4, Bavail: 4}); u.Total != 40960 || u.Used != 24576 {
		t.Fatalf("with no fragment size = %+v, want blocks of f_bsize", u)
	}
	// More free than there is, and more than can be counted.
	if u := usageFrom(unix.Statfs_t{Bsize: 4096, Frsize: 4096, Blocks: 1, Bfree: 2, Bavail: 2, Files: 1, Ffree: 2}); u.Used != 0 || u.InodesUsed != 0 {
		t.Fatalf("usage = %+v, want nothing used", u)
	}
	if u := usageFrom(unix.Statfs_t{Bsize: 4096, Frsize: 4096, Blocks: math.MaxUint64, Bfree: math.MaxUint64, Bavail: math.MaxUint64}); u.Total != math.MaxUint64 || u.Used != 0 {
		t.Fatalf("usage = %+v, want the most there can be and not what it wraps to", u)
	}
	if u := usageFrom(unix.Statfs_t{}); u.UsedPercent != 0 || u.Total != 0 {
		t.Fatalf("usage of nothing = %+v", u)
	}
}

// answering is a share whose answers the test decides.
type answering struct {
	calls atomic.Int32
	hold  atomic.Pointer[chan struct{}]
	fail  atomic.Bool
	used  atomic.Uint64
}

func (a *answering) measure(string) (*disk.UsageStat, error) {
	a.calls.Add(1)
	if hold := a.hold.Load(); hold != nil {
		<-*hold
	}
	if a.fail.Load() {
		return nil, errors.New("transport endpoint is not connected")
	}
	return usageOf(5*tib, a.used.Load()), nil
}

func (a *answering) stop() (resume func()) {
	hold := make(chan struct{})
	a.hold.Store(&hold)
	return func() { a.hold.Store(nil); close(hold) }
}

var boxTarget = []mountTarget{{path: "/mnt/box", remote: "0:60"}}

func TestASharesAnswerIsNotAskedForAgainWhileItIsFresh(t *testing.T) {
	var box answering
	probe := newMountProbe(inPlace, box.measure, time.Second)
	probe.fresh = time.Hour
	for range 5 {
		if got := probe.usages(context.Background(), boxTarget); got["/mnt/box"] == nil {
			t.Fatal("the share is absent")
		}
	}
	if n := box.calls.Load(); n != 1 {
		t.Fatalf("the share was asked %d times, want once", n)
	}
	// A disk is asked every time: its answer is in memory and costs nothing.
	disk := []mountTarget{{path: "/"}}
	for range 3 {
		probe.usages(context.Background(), disk)
	}
	if n := box.calls.Load(); n != 4 {
		t.Fatalf("%d calls, want one for the share and three for the disk", n)
	}
}

func TestAShareThatIsSlowIsReportedAsItLastAnswered(t *testing.T) {
	var box answering
	box.used.Store(1 * tib)
	probe := newMountProbe(inPlace, box.measure, 10*time.Second)
	probe.fresh, probe.patience = 0, 50*time.Millisecond
	ctx := context.Background()

	probe.usages(ctx, boxTarget)
	resume := box.stop()
	began := time.Now()
	for range 4 {
		if got := probe.usages(ctx, boxTarget); got["/mnt/box"] == nil || got["/mnt/box"].Used != 1*tib {
			t.Fatalf("usage = %+v, want the last answer", got)
		}
	}
	// One wait of the patience, not the timeout, and none after it.
	if took := time.Since(began); took > 5*time.Second {
		t.Fatalf("four passes took %s over a share whose answer was in hand", took)
	}
	if n := box.calls.Load(); n != 2 {
		t.Fatalf("the share was asked %d times, want the first and the one still out", n)
	}

	// What it says when it does answer is kept, though nobody waited for it.
	box.used.Store(2 * tib)
	resume()
	deadline := time.Now().Add(5 * time.Second)
	for probe.usages(ctx, boxTarget)["/mnt/box"].Used != 2*tib {
		if time.Now().After(deadline) {
			t.Fatal("the late answer was never used")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAShareThatNeverAnswersInTimeIsStillReported(t *testing.T) {
	var box answering
	resume := box.stop()
	probe := newMountProbe(inPlace, box.measure, 20*time.Millisecond)
	if got := probe.usages(context.Background(), boxTarget); len(got) != 0 {
		t.Fatalf("usage = %+v, want none yet", got)
	}
	resume()
	deadline := time.Now().Add(5 * time.Second)
	for len(probe.usages(context.Background(), boxTarget)) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the answer that came after the first pass gave up was lost")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAShareThatFailsIsGoneAtOnce(t *testing.T) {
	var box answering
	probe := newMountProbe(inPlace, box.measure, time.Second)
	probe.fresh = 0
	ctx := context.Background()
	if len(probe.usages(ctx, boxTarget)) != 1 {
		t.Fatal("the share is absent")
	}
	box.fail.Store(true)
	if got := probe.usages(ctx, boxTarget); len(got) != 0 {
		t.Fatalf("usage = %+v, want none: its program died", got)
	}
}

func TestASharesLastAnswerRunsOut(t *testing.T) {
	var box answering
	probe := newMountProbe(inPlace, box.measure, time.Second)
	probe.fresh, probe.patience, probe.keep = 0, time.Millisecond, 100*time.Millisecond
	ctx := context.Background()
	probe.usages(ctx, boxTarget)
	resume := box.stop()
	defer resume()
	if len(probe.usages(ctx, boxTarget)) != 1 {
		t.Fatal("the share is absent while its last answer holds")
	}
	time.Sleep(150 * time.Millisecond)
	// The timeout is the whole second again with no answer in hand, and the
	// call is most of one old already.
	if got := probe.usages(ctx, boxTarget); len(got) != 0 {
		t.Fatalf("usage = %+v, want none: it has not answered for longer than that holds", got)
	}
}

// A server that went away leaves a call in the kernel, and the mount is taken
// off and put back while it is still there. The new one is its own.
func TestAShareMountedAgainIsNotHeldByTheCallThatHung(t *testing.T) {
	var box answering
	resume := box.stop()
	defer resume()
	probe := newMountProbe(inPlace, box.measure, 20*time.Millisecond)
	ctx := context.Background()
	if got := probe.usages(ctx, boxTarget); len(got) != 0 {
		t.Fatalf("usage = %+v, want none", got)
	}
	box.hold.Store(nil)
	if got := probe.usages(ctx, []mountTarget{{path: "/mnt/box", remote: "0:71"}}); len(got) != 1 {
		t.Fatal("the share mounted again is absent while the old call is out")
	}
}
