package netsec

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// cscliJobs stands a transcript behind runLong for the fix jobs.
func cscliJobs(t *testing.T, fail map[string]bool, after func(string)) *[]string {
	t.Helper()
	var mu sync.Mutex
	var calls []string
	prev := runLong
	runLong = func(_ context.Context, _ time.Duration, name string, args ...string) (string, error) {
		call := strings.TrimSpace(name + " " + strings.Join(args, " "))
		mu.Lock()
		calls = append(calls, call)
		mu.Unlock()
		if after != nil {
			after(call)
		}
		for prefix := range fail {
			if strings.HasPrefix(call, prefix) {
				return call + " said no", errors.New("exit status 1")
			}
		}
		return "", nil
	}
	t.Cleanup(func() { runLong = prev })
	return &calls
}

// crowdsecFixConfig writes a config.yaml naming an acquisition directory, as
// Debian's 1.4.6 does, without making the directory: Debian ships none.
func crowdsecFixConfig(t *testing.T, dir string) {
	t.Helper()
	body := "crowdsec_service:\n  acquisition_path: " + filepath.Join(crowdsecConfigDir, "acquis.yaml") + "\n"
	if dir != "" {
		body += "  acquisition_dir: " + dir + "\n"
	}
	if err := os.WriteFile(filepath.Join(crowdsecConfigDir, "config.yaml"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestReadCrowdSecLogInstallsWritesTestsAndReloads(t *testing.T) {
	h := newCscliHost(t, true)
	crowdsecFixConfig(t, filepath.Join(crowdsecConfigDir, "acquis.d"))
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	if err := os.MkdirAll(filepath.Join(crowdsecLogRoot, "var/log/nginx"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(crowdsecLogRoot, "var/log/nginx/access.log"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	calls := cscliJobs(t, nil, nil)
	if err := New().ReadCrowdSecLog(t.Context(), "nginx", &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(*calls, "\n") != "cscli collections install crowdsecurity/nginx\ncrowdsec -t\nsystemctl reload crowdsec" {
		t.Fatalf("calls = %q", *calls)
	}
	written, err := os.ReadFile(filepath.Join(crowdsecConfigDir, "acquis.d", "just-dashboard-nginx.yaml"))
	if err != nil || !strings.Contains(string(written), "  - /var/log/nginx/access.log\n") || !strings.Contains(string(written), "type: nginx") {
		t.Fatalf("written = %q, %v", written, err)
	}
	// Read and parsed now: nothing more to do, and nothing is run.
	h.replies["cscli hub list"] = strings.Replace(testdata(t, "crowdsec-v1.6.4-hub.txt"), `"collections": [`, `"collections": [{"name": "crowdsecurity/nginx", "status": "enabled"},`, 1)
	*calls = nil
	out := &recordingLines{}
	if err := New().ReadCrowdSecLog(t.Context(), "nginx", out); err != nil || len(*calls) != 0 || !strings.Contains(strings.Join(out.status, " "), "already reads") {
		t.Fatalf("again: %v %q %q", err, *calls, out.status)
	}
}

func TestReadCrowdSecLogRemovesARejectedFile(t *testing.T) {
	h := newCscliHost(t, true)
	crowdsecFixConfig(t, filepath.Join(crowdsecConfigDir, "acquis.d"))
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	// sshd with no auth.log on disk: the journal.
	calls := cscliJobs(t, map[string]bool{"crowdsec -t": true}, nil)
	err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "was removed") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(crowdsecConfigDir, "acquis.d", "just-dashboard-sshd.yaml")); !os.IsNotExist(err) {
		t.Fatalf("the rejected file stayed: %v", err)
	}
	if strings.Join(*calls, "\n") != "crowdsec -t" {
		t.Fatalf("calls = %q", *calls)
	}
	if err := New().ReadCrowdSecLog(t.Context(), "postfix", &recordingLines{}); !errors.Is(err, ErrUnknownLogService) {
		t.Fatalf("postfix = %v", err)
	}
}

// The file goes where config.yaml says the engine reads, and nowhere else: a
// configuration naming no acquisition directory, or one that cannot be read,
// is refused before anything is written, because crowdsec -t passes on a
// file it never opens and the job would report a log read that is not.
func TestReadCrowdSecLogWritesWhereTheEngineReads(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	// No config.yaml: where it reads is not known.
	calls := cscliJobs(t, nil, nil)
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "could not be read") || len(*calls) != 0 {
		t.Fatalf("unknown configuration: %v %q", err, *calls)
	}
	// A configuration with no acquisition_dir reads only acquis.yaml.
	crowdsecFixConfig(t, "")
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "no acquisition_dir") || len(*calls) != 0 {
		t.Fatalf("no directory: %v %q", err, *calls)
	}
	if entries, _ := os.ReadDir(crowdsecConfigDir); len(entries) != 1 {
		t.Fatalf("something was written: %v", entries)
	}
	// A directory of its own inside CrowdSec's, made where it is named and
	// read back with a .yml beside it.
	own := filepath.Join(crowdsecConfigDir, "sources")
	crowdsecFixConfig(t, own)
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(own, "just-dashboard-sshd.yaml")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(own, "caddy.yml"), []byte("filenames:\n  - /var/log/caddy/access.log\nlabels:\n  type: caddy\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	acq := readCrowdSecAcquisition(nil)
	if len(acq) != 2 || acq[0].Type != "caddy" || acq[1].Source != "journalctl" {
		t.Fatalf("acquisition = %+v", acq)
	}
}

// An acquisition_dir outside CrowdSec's own directory, by name, by a relative
// path or by a link inside it, is refused before anything changes: the page
// writes as root, and a configuration naming /etc/sudoers.d would have had a
// YAML file written where sudo reads it. The collection is not installed
// either, since the job ends there.
func TestReadCrowdSecLogStaysInsideCrowdSecsDirectory(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	// No hub answer: the collection would be installed first.
	elsewhere := t.TempDir()
	link := filepath.Join(crowdsecConfigDir, "linked")
	if err := os.Symlink(elsewhere, link); err != nil {
		t.Fatal(err)
	}
	// A link to nothing is there, though it resolves to nothing: it was
	// taken for a missing level and passed over, and the job went on.
	dangling := filepath.Join(crowdsecConfigDir, "dangling")
	if err := os.Symlink(filepath.Join(elsewhere, "nothing", "here"), dangling); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{
		elsewhere,
		"acquis.d",
		filepath.Join(crowdsecConfigDir, "..", filepath.Base(elsewhere)),
		link,
		filepath.Join(link, "deeper"),
		dangling,
		filepath.Join(dangling, "deeper"),
	} {
		crowdsecFixConfig(t, dir)
		calls := cscliJobs(t, nil, nil)
		err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{})
		if err == nil || !strings.Contains(err.Error(), "outside") || len(*calls) != 0 {
			t.Errorf("%s: %v, calls %q", dir, err, *calls)
		}
		if entries, _ := os.ReadDir(elsewhere); len(entries) != 0 {
			t.Fatalf("%s: written outside: %v", dir, entries)
		}
	}
}

// Where the file goes is checked again once its directory is made: a level
// turned into a link outside after the first check (the collection install
// between them takes minutes) is refused there, nothing is written outside,
// and the configuration is not tested.
func TestCrowdSecAcquisitionCheckedAgainWhereWritten(t *testing.T) {
	newCscliHost(t, true)
	elsewhere := t.TempDir()
	swapped := filepath.Join(crowdsecConfigDir, "acquis.d")
	if err := os.Symlink(elsewhere, swapped); err != nil {
		t.Fatal(err)
	}
	calls := cscliJobs(t, nil, nil)
	err := writeCrowdSecAcquisition(t.Context(), filepath.Join(swapped, "new"), "sshd", "source: file\n", &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "outside") || len(*calls) != 0 {
		t.Fatalf("err %v, calls %q", err, *calls)
	}
	if entries, _ := os.ReadDir(elsewhere); len(entries) != 0 {
		t.Fatalf("written or left outside: %v", entries)
	}
}

// The levels are made one at a time, and a put-back takes away only the ones
// this job made, each only while it is still the directory made and empty. A
// level somebody else makes in the window before the job's mkdir is theirs:
// MkdirAll took it in silence, and the put-back took it away.
func TestCrowdSecRemoveMadeDirsPartway(t *testing.T) {
	base := t.TempDir()
	if err := os.MkdirAll(filepath.Join(base, "kept"), 0o755); err != nil {
		t.Fatal(err)
	}
	dir, err := os.OpenRoot(base)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	// Somebody makes kept/a/b just before the job would.
	prev := crowdsecBeforeMkdir
	crowdsecBeforeMkdir = func(level string) {
		if level == "kept/a/b" {
			if err := os.Mkdir(filepath.Join(base, level), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Cleanup(func() { crowdsecBeforeMkdir = prev })
	made, err := makeAcquisitionLevels(dir, "kept/a/b/c")
	if err != nil {
		t.Fatal(err)
	}
	defer closeMadeLevels(made)
	var names []string
	for _, m := range made {
		names = append(names, m.path)
	}
	if strings.Join(names, ",") != "kept/a,kept/a/b/c" {
		t.Fatalf("made %v, want the job's own levels and not the one made in between", names)
	}
	removeMadeDirs(dir, made)
	if _, err := os.Lstat(filepath.Join(base, "kept/a/b/c")); !os.IsNotExist(err) {
		t.Fatalf("a level the job made stayed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(base, "kept/a/b")); err != nil {
		t.Fatalf("the level somebody else made went: %v", err)
	}
	if _, err := os.Stat(filepath.Join(base, "kept/a")); err != nil {
		t.Fatalf("a level the job made, holding another's, went: %v", err)
	}
	// A level that became a file, a directory made again in its place, or
	// one that holds something, stays.
	crowdsecBeforeMkdir = prev
	made, err = makeAcquisitionLevels(dir, "kept/x/y/z")
	if err != nil || len(made) != 3 {
		t.Fatalf("made %v %v", made, err)
	}
	defer closeMadeLevels(made)
	if err := os.Remove(filepath.Join(base, "kept/x/y/z")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base, "kept/x/y/z"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	removeMadeDirs(dir, made)
	if _, err := os.Lstat(filepath.Join(base, "kept/x/y/z")); err != nil {
		t.Fatalf("a file that took a level's name went: %v", err)
	}
	made, err = makeAcquisitionLevels(dir, "kept/again")
	if err != nil || len(made) != 1 {
		t.Fatalf("made %v %v", made, err)
	}
	defer closeMadeLevels(made)
	if err := os.Remove(filepath.Join(base, "kept/again")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(base, "kept/again"), 0o755); err != nil {
		t.Fatal(err)
	}
	removeMadeDirs(dir, made)
	if _, err := os.Stat(filepath.Join(base, "kept/again")); err != nil {
		t.Fatalf("a directory made again in a level's place went: %v", err)
	}
	made, err = makeAcquisitionLevels(dir, "kept/full")
	if err != nil {
		t.Fatal(err)
	}
	defer closeMadeLevels(made)
	if err := os.WriteFile(filepath.Join(base, "kept/full/f"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	removeMadeDirs(dir, made)
	for _, kept := range []string{"kept/full/f", "kept/x/y/z"} {
		if _, err := os.Lstat(filepath.Join(base, kept)); err != nil {
			t.Fatalf("%s went: %v", kept, err)
		}
	}
	// A level that is a link now is refused, not followed.
	if err := os.Symlink("full", filepath.Join(base, "kept/linked")); err != nil {
		t.Fatal(err)
	}
	if _, err := makeAcquisitionLevels(dir, "kept/linked/deeper"); err == nil {
		t.Fatal("a level that is a link was made through")
	}
}

// CrowdSec's directory under the host's root, as the dashboard's container
// sees it: an absolute link inside it is followed as the host follows it.
// One to a directory of CrowdSec's own is written through (it was refused as
// "outside", which was not true); one to /etc/sudoers.d is refused with where
// it leads, and nothing is written there, on the host or in this process's
// own /etc.
func TestCrowdSecAcquisitionFollowsLinksAsTheHost(t *testing.T) {
	newCscliHost(t, true)
	host := t.TempDir()
	prevRoots, prevConfig := hostRoots, crowdsecConfigDir
	hostRoots, crowdsecConfigDir = []string{host}, "/etc/crowdsec"
	t.Cleanup(func() { hostRoots, crowdsecConfigDir = prevRoots, prevConfig })
	for _, d := range []string{"etc/crowdsec/sources", "etc/sudoers.d"} {
		if err := os.MkdirAll(filepath.Join(host, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/etc/crowdsec/sources", filepath.Join(host, "etc/crowdsec/acquis.d")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/sudoers.d", filepath.Join(host, "etc/crowdsec/sudo")); err != nil {
		t.Fatal(err)
	}
	calls := cscliJobs(t, nil, nil)
	if err := writeCrowdSecAcquisition(t.Context(), "/etc/crowdsec/acquis.d", "sshd", "source: journalctl\n", &recordingLines{}); err != nil {
		t.Fatalf("a link inside CrowdSec's directory was refused: %v", err)
	}
	if _, err := os.Stat(filepath.Join(host, "etc/crowdsec/sources/just-dashboard-sshd.yaml")); err != nil {
		t.Fatalf("not written where the host's link leads: %v", err)
	}
	*calls = nil
	err := writeCrowdSecAcquisition(t.Context(), "/etc/crowdsec/sudo", "sshd", "source: journalctl\n", &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "leads to /etc/sudoers.d, outside /etc/crowdsec") || len(*calls) != 0 {
		t.Fatalf("err %v, calls %q", err, *calls)
	}
	if entries, _ := os.ReadDir(filepath.Join(host, "etc/sudoers.d")); len(entries) != 0 {
		t.Fatalf("written into the host's sudoers.d: %v", entries)
	}
	if _, err := os.Lstat("/etc/sudoers.d/just-dashboard-sshd.yaml"); err == nil {
		t.Fatal("written into this process's own sudoers.d")
	}
	// A level made below a link to nothing inside CrowdSec's directory goes
	// where the link points, and a loop is refused as one.
	if err := os.Symlink("/etc/crowdsec/later", filepath.Join(host, "etc/crowdsec/pending")); err != nil {
		t.Fatal(err)
	}
	if err := writeCrowdSecAcquisition(t.Context(), "/etc/crowdsec/pending/acq", "nginx", "source: file\n", &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(host, "etc/crowdsec/later/acq/just-dashboard-nginx.yaml")); err != nil {
		t.Fatalf("not written where the link points: %v", err)
	}
	if err := os.Symlink("loop", filepath.Join(host, "etc/crowdsec/loop")); err != nil {
		t.Fatal(err)
	}
	if err := writeCrowdSecAcquisition(t.Context(), "/etc/crowdsec/loop", "sshd", "x\n", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "could not be followed") {
		t.Fatalf("a loop: %v", err)
	}
}

// /etc/crowdsec itself an absolute link, as an install under /opt leaves it:
// the directory was looked for with os.Stat, which followed the link in this
// process's own filesystem, where it led nowhere, so the write was refused
// as "not there"; and acquis.d, a link out to where the engine reads, was
// listed through this process's links and its files not seen.
func TestCrowdSecDirectoryThatIsALinkOnTheHost(t *testing.T) {
	newCscliHost(t, true)
	host := t.TempDir()
	prevRoots, prevConfig := hostRoots, crowdsecConfigDir
	hostRoots, crowdsecConfigDir = []string{host}, "/etc/crowdsec"
	t.Cleanup(func() { hostRoots, crowdsecConfigDir = prevRoots, prevConfig })
	for _, d := range []string{"etc", "opt/jd-r6b-crowdsec/etc", "srv/jd-r6b-acquis"} {
		if err := os.MkdirAll(filepath.Join(host, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/opt/jd-r6b-crowdsec/etc", filepath.Join(host, "etc/crowdsec")); err != nil {
		t.Fatal(err)
	}
	cscliJobs(t, nil, nil)
	if err := writeCrowdSecAcquisition(t.Context(), "/etc/crowdsec/acquis.d", "sshd", "source: journalctl\n", &recordingLines{}); err != nil {
		t.Fatalf("CrowdSec's directory as a link was refused: %v", err)
	}
	if _, err := os.Stat(filepath.Join(host, "opt/jd-r6b-crowdsec/etc/acquis.d/just-dashboard-sshd.yaml")); err != nil {
		t.Fatalf("not written where the link leads: %v", err)
	}
	if got := crowdsecAcquisitionFiles("/etc/crowdsec/acquis.d"); strings.Join(got, ",") != "/etc/crowdsec/acquis.d/just-dashboard-sshd.yaml" {
		t.Fatalf("listed %v", got)
	}
	// An acquisition directory that is a link out of CrowdSec's directory
	// is listed where it leads on the host, though never written to.
	if err := os.WriteFile(filepath.Join(host, "srv/jd-r6b-acquis/nginx.yml"), []byte("source: file\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/srv/jd-r6b-acquis", filepath.Join(host, "opt/jd-r6b-crowdsec/etc/elsewhere")); err != nil {
		t.Fatal(err)
	}
	if got := crowdsecAcquisitionFiles("/etc/crowdsec/elsewhere"); strings.Join(got, ",") != "/etc/crowdsec/elsewhere/nginx.yml" {
		t.Fatalf("listed %v", got)
	}
}

// The acquisition directory's listing is bounded: a directory with more
// entries than the bound is listed only that far, and only so many files are
// read, the first by name.
func TestCrowdSecAcquisitionListingIsBounded(t *testing.T) {
	host := t.TempDir()
	prevRoots, prevEntries, prevFiles := hostRoots, crowdsecAcquisitionMaxEntries, crowdsecAcquisitionMaxFiles
	hostRoots, crowdsecAcquisitionMaxEntries, crowdsecAcquisitionMaxFiles = []string{host}, 40, 5
	t.Cleanup(func() {
		hostRoots, crowdsecAcquisitionMaxEntries, crowdsecAcquisitionMaxFiles = prevRoots, prevEntries, prevFiles
	})
	dir := filepath.Join(host, "etc/crowdsec/acquis.d")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := range 100 {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%03d.yaml", i)), []byte("source: file\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got := crowdsecAcquisitionFiles("/etc/crowdsec/acquis.d")
	if len(got) != 5 || !slices.IsSorted(got) {
		t.Fatalf("listed %d: %v", len(got), got)
	}
}

// The acquisition directory is opened only when it is a directory: a pipe at
// its name, or a link to one, is refused before it is opened, rather than
// holding the engines page's poll.
func TestCrowdSecAcquisitionListingNeverOpensAPipe(t *testing.T) {
	host := t.TempDir()
	prevRoots := hostRoots
	hostRoots = []string{host}
	t.Cleanup(func() { hostRoots = prevRoots })
	dir := filepath.Join(host, "etc/crowdsec")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(dir, "acquis.d")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	var got []string
	openerFinishesInTestTime(t, fifo, func() { got = crowdsecAcquisitionFiles("/etc/crowdsec/acquis.d") })
	if len(got) != 0 {
		t.Fatalf("listed %v", got)
	}
}

// A file of the name the job writes that is there already, naming some other
// log, is somebody's: the job is refused before the collection is installed,
// so the refusal's "left as it is" is true of the whole host, and the file is
// not touched.
func TestReadCrowdSecLogRefusesATakenNameBeforeInstalling(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	// No hub answer: the collection would be installed first.
	acq := filepath.Join(crowdsecConfigDir, "acquis.d")
	crowdsecFixConfig(t, acq)
	if err := os.MkdirAll(acq, 0o755); err != nil {
		t.Fatal(err)
	}
	theirs := "filenames:\n  - /var/log/nginx/access.log\nlabels:\n  type: nginx\n"
	taken := filepath.Join(acq, "just-dashboard-sshd.yaml")
	if err := os.WriteFile(taken, []byte(theirs), 0o644); err != nil {
		t.Fatal(err)
	}
	calls := cscliJobs(t, nil, nil)
	err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "already exists") || strings.Contains(err.Error(), "stays installed") {
		t.Fatalf("err = %v", err)
	}
	if len(*calls) != 0 {
		t.Fatalf("the host was changed before the refusal: %q", *calls)
	}
	if got, _ := os.ReadFile(taken); string(got) != theirs {
		t.Fatalf("their file = %q", got)
	}
}

// A refused configuration takes away the directory the job made for its file,
// every level of it, and leaves one that was already there.
func TestReadCrowdSecLogPutsBackTheDirectoryItMade(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	crowdsecFixConfig(t, filepath.Join(crowdsecConfigDir, "made", "acquis.d"))
	cscliJobs(t, map[string]bool{"crowdsec -t": true}, nil)
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "was removed") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Lstat(filepath.Join(crowdsecConfigDir, "made")); !os.IsNotExist(err) {
		t.Fatalf("the directory the job made stayed: %v", err)
	}
	if _, err := os.Stat(crowdsecConfigDir); err != nil {
		t.Fatalf("the configuration directory went: %v", err)
	}
}

func TestAcquisitionForJournal(t *testing.T) {
	got := acquisitionFor(crowdsecLogCandidates[0], "the journal (ssh.service or sshd.service)")
	want := "source: journalctl\njournalctl_filter:\n  - _SYSTEMD_UNIT=ssh.service\n  - _SYSTEMD_UNIT=sshd.service\nlabels:\n  type: syslog\n"
	if !strings.HasSuffix(got, want) {
		t.Fatalf("got %q", got)
	}
}

func TestUpgradeCrowdSecHub(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	calls := cscliJobs(t, nil, nil)
	if err := New().UpgradeCrowdSecHub(t.Context(), &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(*calls, "\n") != "cscli hub update\ncscli hub upgrade\nsystemctl reload crowdsec" {
		t.Fatalf("calls = %q", *calls)
	}
	failing := cscliJobs(t, map[string]bool{"cscli hub update": true}, nil)
	if err := New().UpgradeCrowdSecHub(t.Context(), &recordingLines{}); err == nil || len(*failing) != 1 {
		t.Fatalf("a failed index fetch went on: %v %q", err, *failing)
	}
}
