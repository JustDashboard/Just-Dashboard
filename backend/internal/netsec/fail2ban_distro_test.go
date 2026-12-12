package netsec

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// testdata/fail2ban/<distribution>/ holds what fail2ban-client printed in a
// throwaway container of each supported distribution, with the package from
// its own repositories (EPEL on Rocky 9) and a server started on a dummy
// action: Fail2Ban 0.11.2 (Ubuntu 22.04), 1.0.2 (Debian 12, Ubuntu 24.04),
// 1.1.0 (Debian 13, Ubuntu 26.04, Fedora, Rocky 9) and 1.1.1 (Arch,
// Tumbleweed). Each test reads every distribution's copy, so a parser that
// holds on one release and not another fails by name.

var fail2banDistros = []string{
	"debian-12", "debian-13", "ubuntu-22.04", "ubuntu-24.04", "ubuntu-26.04",
	"rocky9", "fedora", "tumbleweed", "archlinux",
}

func distroFixture(t *testing.T, distro, name string) string {
	t.Helper()
	return testdata(t, filepath.Join("fail2ban", distro, name+".txt"))
}

func TestJailStatusReadsEveryReleaseAndShape(t *testing.T) {
	for _, distro := range fail2banDistros {
		t.Run(distro, func(t *testing.T) {
			j := parseJailStatus("sshd", distroFixture(t, distro, "status-sshd-banned"))
			if j.CurrentlyBan != 4 || j.TotalBanned != 4 {
				t.Fatalf("counts = %+v", j)
			}
			// An IPv6 address and a network keep their colons and slash.
			if got := strings.Join(j.BannedIPs, " "); got != "203.0.113.9 2001:db8::7 198.51.100.0/24 not-an-address" {
				t.Errorf("banned = %q", got)
			}
			if strings.Join(j.FileList, ",") != "/var/log/test-auth.log" || j.JournalMatch != "" {
				t.Errorf("watches = %v %q", j.FileList, j.JournalMatch)
			}
			// A journal jail says what it matches where a file jail names a file.
			journal := parseJailStatus("journal-ssh", distroFixture(t, distro, "status-journal"))
			if !strings.HasPrefix(journal.JournalMatch, "_SYSTEMD_UNIT=") || len(journal.FileList) != 0 {
				t.Errorf("journal jail = %+v", journal)
			}
			// A name with a dot and a dash is listed whole.
			if got := parseJailList(distroFixture(t, distro, "status")); strings.Join(got, ",") != "journal-ssh,sshd,web.app-1" {
				t.Errorf("jails = %v", got)
			}
		})
	}
}

func TestJailStatusKeepsAThousandsLongListBounded(t *testing.T) {
	out := testdata(t, "fail2ban/status-many.txt")
	j := parseJailStatus("web.app-1", out)
	if j.CurrentlyBan != 1500 || len(j.BannedIPs) != 1500 || j.BannedCapped {
		t.Fatalf("1500 bans: count %d, listed %d, capped %v", j.CurrentlyBan, len(j.BannedIPs), j.BannedCapped)
	}
	// Past the cap the list stops and says so; the count stays exact.
	var b strings.Builder
	b.WriteString("Status for the jail: big\n`- Actions\n   |- Currently banned:\t50000\n   `- Banned IP list:\t")
	for i := range 50000 {
		b.WriteString("198.51.100.")
		b.WriteString(string(rune('0' + i%10)))
		b.WriteByte(' ')
	}
	started := time.Now()
	big := parseJailStatus("big", b.String())
	if len(big.BannedIPs) != maxBannedListed || !big.BannedCapped || big.CurrentlyBan != 50000 {
		t.Fatalf("listed %d capped %v count %d", len(big.BannedIPs), big.BannedCapped, big.CurrentlyBan)
	}
	if time.Since(started) > time.Second {
		t.Errorf("fifty thousand addresses took %s", time.Since(started))
	}
}

func TestVersionLogTargetAndRefusalsReadOnEveryRelease(t *testing.T) {
	want := map[string]string{
		"debian-12": "1.0.2", "ubuntu-24.04": "1.0.2", "ubuntu-22.04": "0.11.2",
		"debian-13": "1.1.0", "ubuntu-26.04": "1.1.0", "fedora": "1.1.0", "rocky9": "1.1.0",
		"archlinux": "1.1.1", "tumbleweed": "1.1.1",
	}
	for _, distro := range fail2banDistros {
		t.Run(distro, func(t *testing.T) {
			if got := parseFail2banVersion(distroFixture(t, distro, "version-flag")); got != want[distro] {
				t.Errorf("version = %q, want %q", got, want[distro])
			}
			if got := parseLogTarget(distroFixture(t, distro, "get-logtarget")); got != "/var/log/fail2ban.log" {
				t.Errorf("logtarget = %q", got)
			}
			// The server down is told by its socket, without the logger's prefix.
			down := clientError(distroFixture(t, distro, "status-down"), errors.New("exit status 255"))
			if !strings.HasPrefix(down, "Failed to access socket path") {
				t.Errorf("down = %q", down)
			}
			f := &Fail2banFault{}
			explainFault(f, down, "")
			if f.Reason != "socket" {
				t.Errorf("reason = %q", f.Reason)
			}
			// An address the jail does not hold is released as 0, which is
			// not a release.
			if strings.TrimSpace(distroFixture(t, distro, "unbanip-missing")) != "0" {
				t.Errorf("unbanip of a stranger did not answer 0")
			}
		})
	}
}

// Every release refuses to start a jail whose log file is not there, in
// one of two spellings, and the unit's journal carries the line.
func TestAJailOnAMissingLogIsTheReasonOnEveryRelease(t *testing.T) {
	for _, distro := range fail2banDistros {
		t.Run(distro, func(t *testing.T) {
			f := &Fail2banFault{}
			explainFault(f, "", distroFixture(t, distro, "start-missing"))
			if f.Reason != "missing-log" || f.Jail != "sshd" || !strings.Contains(f.Said, "Have not found any log file") {
				t.Fatalf("fault = %+v", f)
			}
			if strings.HasPrefix(f.Said, "2026-") {
				t.Errorf("the logger prefix stayed: %q", f.Said)
			}
			// A broken file is a configuration fault with what fail2ban said of it.
			broken := &Fail2banFault{}
			explainFault(broken, "", distroFixture(t, distro, "test-broken"))
			if broken.Reason != "config" || !strings.Contains(broken.Said, "no section headers") {
				t.Errorf("broken = %+v", broken)
			}
			if got := testFailure(distroFixture(t, distro, "test-broken"), errors.New("exit 255")); got != "File contains no section headers." {
				t.Errorf("test failure = %q", got)
			}
		})
	}
	// Debian 12 and Ubuntu 22.04 as shipped: the sshd jail on auth.log.
	for _, distro := range []string{"debian-12", "ubuntu-22.04"} {
		f := &Fail2banFault{}
		explainFault(f, "", distroFixture(t, distro, "test-shipped"))
		if f.Reason != "missing-log" || f.Jail != "sshd" {
			t.Errorf("%s as shipped: %+v", distro, f)
		}
	}
}

func TestSinceIsReadFromTheMonotonicStamp(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	// Booted 10,000 s ago; the unit became active 4,000 s after boot.
	got := sinceFromMonotonic(4_000_000_000, "10000.00 30000.00\n", now)
	if want := now.Add(-6000 * time.Second); !got.Equal(want) {
		t.Errorf("since = %v, want %v", got, want)
	}
	if !sinceFromMonotonic(20_000_000_000, "100.0 1.0", now).IsZero() {
		t.Error("a stamp after the uptime is no time")
	}
	if !sinceFromMonotonic(1, "garbage", now).IsZero() {
		t.Error("an unreadable uptime is no time")
	}
}

func TestInstallSaysWhereFail2banComesFrom(t *testing.T) {
	prev := statOnHost
	t.Cleanup(func() { statOnHost = prev })
	statOnHost = func(string) (os.FileInfo, error) { return nil, fs.ErrNotExist }
	cases := []struct{ release, family, command string }{
		{"ID=debian\n", "debian", "apt install fail2ban"},
		{"ID=ubuntu\nID_LIKE=debian\n", "debian", "apt install fail2ban"},
		{"ID=fedora\n", "fedora", "dnf install fail2ban"},
		{`ID="rocky"` + "\n" + `ID_LIKE="rhel centos fedora"` + "\n", "rhel", "dnf install epel-release && dnf install fail2ban"},
		{"ID=opensuse-tumbleweed\nID_LIKE=\"opensuse suse\"\n", "suse", "zypper install fail2ban"},
		{"ID=arch\n", "arch", "pacman -S fail2ban"},
	}
	for _, c := range cases {
		in := fail2banInstall(parseOSRelease(c.release))
		if in.Family != c.family || in.Command != c.command {
			t.Errorf("%q: %+v", c.release, in)
		}
	}
	// With EPEL set up, the RHEL family installs fail2ban alone.
	statOnHost = func(p string) (os.FileInfo, error) {
		if p == "/etc/yum.repos.d/epel.repo" {
			return nil, nil
		}
		return nil, fs.ErrNotExist
	}
	if in := fail2banInstall(parseOSRelease("ID=almalinux\nID_LIKE=\"rhel centos fedora\"\n")); in.EPEL || strings.Join(in.Packages, ",") != "fail2ban" {
		t.Errorf("with EPEL: %+v", in)
	}
}

func TestMissesSessionsOnlyWhereTheMatchCannotSeeThem(t *testing.T) {
	prev := statOnHost
	t.Cleanup(func() { statOnHost = prev })
	host := func(files ...string) {
		statOnHost = func(p string) (os.FileInfo, error) {
			for _, f := range files {
				if f == p {
					return nil, nil
				}
			}
			return nil, fs.ErrNotExist
		}
	}
	old := "_SYSTEMD_UNIT=sshd.service + _COMM=sshd"
	// Debian with OpenSSH 10: the unit is ssh.service and the lines are sshd-session's.
	host("/usr/lib/openssh/sshd-session", "/lib/systemd/system/ssh.service")
	if !missesSessions(old) {
		t.Error("Debian with sshd-session and the 1.0 match should miss")
	}
	if missesSessions("_SYSTEMD_UNIT=ssh.service + _COMM=sshd") {
		t.Error("Debian 13's own match names the unit, which carries sshd-session")
	}
	// Fedora: the unit is sshd.service, which the match names.
	host("/usr/libexec/openssh/sshd-session")
	if missesSessions(old) {
		t.Error("the unit sshd.service carries sshd-session's lines")
	}
	// An OpenSSH before 9.8 writes as sshd.
	host("/lib/systemd/system/ssh.service")
	if missesSessions(old) {
		t.Error("no sshd-session, nothing missed")
	}
}

// A status shared by everybody for a few seconds: a page, its merged list and
// a jail's page asking at once start the client once per jail, not three times.
func TestStatusIsOneReadForEveryCallerAtOnce(t *testing.T) {
	var calls atomic.Int32
	prevRun, prevHas, prevStat := run, hasTool, statOnHost
	t.Cleanup(func() { run, hasTool, statOnHost = prevRun, prevHas, prevStat })
	hasTool = func(string) bool { return true }
	statOnHost = func(string) (os.FileInfo, error) { return nil, nil }
	run = func(_ context.Context, name string, args ...string) (string, error) {
		calls.Add(1)
		line := strings.Join(args, " ")
		switch {
		case name == "systemctl" || name == "journalctl":
			return "", errors.New("no systemd")
		case line == "--version":
			return "Fail2Ban v1.0.2\n", nil
		case line == "status":
			time.Sleep(20 * time.Millisecond)
			return "Status\n|- Number of jail:\t1\n`- Jail list:\tsshd\n", nil
		case line == "status sshd":
			return testdata(t, "fail2ban/debian-12/status-sshd-banned.txt"), nil
		case line == "get logtarget":
			return testdata(t, "fail2ban/debian-12/get-logtarget.txt"), nil
		case strings.HasPrefix(line, "get sshd "):
			return "600\n", nil
		}
		return "", errors.New("unexpected " + line)
	}
	s := New()
	done := make(chan *Fail2banStatus, 3)
	for range 3 {
		go func() {
			st, _ := s.Fail2banStatus(t.Context())
			done <- st
		}()
	}
	for range 3 {
		st := <-done
		if st == nil || !st.Running || len(st.Jails) != 1 || st.Jails[0].MaxRetry != 600 || st.Version != "1.0.2" {
			t.Fatalf("status = %+v", st)
		}
	}
	// version, status, logtarget, status sshd and three numbers, plus the unit's since.
	if n := calls.Load(); n > 8 {
		t.Errorf("%d commands for three callers", n)
	}
	before := calls.Load()
	if _, err := s.Fail2banStatus(t.Context()); err != nil || calls.Load() != before {
		t.Errorf("a read within the TTL ran again")
	}
	// A change made here forgets it.
	s.forgetFail2ban("sshd")
	if _, _ = s.Fail2banStatus(t.Context()); calls.Load() == before {
		t.Errorf("a forgotten status was not read again")
	}
}

func TestBanAndReleaseSendOnlyAddressesAndRefuseTheCaller(t *testing.T) {
	calls := f2bHost(t, map[string]string{
		"set sshd banip 198.51.100.0/24": "1",
		"set sshd banip 2001:db8::7":     "1",
		"set sshd unbanip 203.0.113.9":   "1",
		"set sshd unbanip 192.0.2.250":   "0",
	})
	s := New()
	if _, err := s.Ban(t.Context(), "sshd", " 198.51.100.7/24 ", "192.0.2.1"); err != nil {
		t.Fatalf("a network: %v", err)
	}
	if _, err := s.Ban(t.Context(), "sshd", "2001:db8::7", ""); err != nil {
		t.Fatalf("IPv6: %v", err)
	}
	// fail2ban bans whatever it is handed; nothing that is not an address reaches it.
	if _, err := s.Ban(t.Context(), "sshd", "not-an-address", ""); err == nil {
		t.Error("words were sent as an address")
	}
	if _, err := s.Ban(t.Context(), "sshd", "203.0.113.0/24", "203.0.113.40"); !errors.Is(err, ErrLockout) {
		t.Errorf("a network holding the caller: %v", err)
	}
	if _, err := s.Ban(t.Context(), "sshd", "::ffff:203.0.113.40", "203.0.113.40"); !errors.Is(err, ErrLockout) {
		t.Errorf("the caller written as IPv4 in IPv6: %v", err)
	}
	if _, err := s.Unban(t.Context(), "sshd", "203.0.113.9"); err != nil {
		t.Errorf("release: %v", err)
	}
	if _, err := s.Unban(t.Context(), "sshd", "192.0.2.250"); err == nil || !strings.Contains(err.Error(), "does not hold") {
		t.Errorf("a release of nothing is not done: %v", err)
	}
	if len(*calls) != 4 {
		t.Errorf("calls = %v", *calls)
	}
}

// A ban no caller check can judge is refused before fail2ban is asked: a /0
// passes the guard whenever the caller is of the other family, and a ban on
// loopback cuts the host off from itself. The same ranges CrowdSec refuses.
func TestBanRefusesEveryAddressAndLoopback(t *testing.T) {
	calls := f2bHost(t, map[string]string{})
	s := New()
	for _, value := range []string{
		"::/0",                 // every IPv6 address, from an IPv4 caller
		"0.0.0.0/0",            // every IPv4 address, from an IPv6 caller
		"::ffff:0.0.0.0/96",    // the same, written as IPv4 in IPv6
		"127.0.0.0/8",          // loopback
		"127.0.0.1",            // this machine
		"::1",                  // this machine over IPv6
		"::/1",                 // a range holding ::1
		"100.0.0.0/1",          // a range holding 127.0.0.1
		"::ffff:127.0.0.1/128", // loopback written as IPv4 in IPv6
	} {
		caller := "192.0.2.1"
		if !strings.Contains(value, ":") {
			caller = "2001:db8::1"
		}
		if _, err := s.Ban(t.Context(), "sshd", value, caller); err == nil || errors.Is(err, ErrLockout) {
			t.Errorf("%s: %v", value, err)
		}
	}
	if len(*calls) != 0 {
		t.Errorf("reached fail2ban: %v", *calls)
	}
	// The same check CrowdSec's decisions run.
	if _, _, _, err := parseDecisionTarget("::/0"); err == nil {
		t.Error("crowdsec took ::/0")
	}
}

// Releasing every ban names them, many to a call: `set <jail> unbanip --all`
// releases nothing (every release above answers 0 to it).
func TestUnbanAllReleasesByNameInBatches(t *testing.T) {
	for _, distro := range fail2banDistros {
		if strings.TrimSpace(distroFixture(t, distro, "unbanip-missing")) != "0" {
			t.Fatalf("%s: unbanip of a stranger", distro)
		}
	}
	var sent [][]string
	prev := run
	t.Cleanup(func() { run = prev })
	many := testdata(t, "fail2ban/status-many.txt")
	released := false
	run = func(_ context.Context, name string, args ...string) (string, error) {
		if args[0] == "status" {
			if released {
				return "Status for the jail: web.app-1\n`- Actions\n   |- Currently banned:\t0\n   `- Banned IP list:\t\n", nil
			}
			return many, nil
		}
		sent = append(sent, args)
		released = true
		return strconv.Itoa(len(args) - 3), nil
	}
	n, err := New().UnbanAll(t.Context(), "web.app-1")
	if err != nil || n != 1500 {
		t.Fatalf("released %d, %v", n, err)
	}
	if len(sent) != 1500/unbanBatch+min(1, 1500%unbanBatch) {
		t.Errorf("%d calls", len(sent))
	}
	for _, args := range sent {
		if args[0] != "set" || args[1] != "web.app-1" || args[2] != "unbanip" || args[3] == "--all" {
			t.Fatalf("sent %v", args[:4])
		}
	}
}

// A journal-only host's record is the unit's journal, read as epoch seconds.
func TestBanHistoryReadsTheJournalWhereNoFileIsKept(t *testing.T) {
	journal := "1765450000.123456 web-1 fail2ban-server[812]: fail2ban.actions        [812]: NOTICE  [sshd] Ban 203.0.113.9\n" +
		"1765450100.000001 web-1 fail2ban-server[812]: fail2ban.filter         [812]: INFO    [sshd] Found 203.0.113.9 - 2026-12-11 12:00:00\n" +
		"1765453600.5 web-1 fail2ban-server[812]: NOTICE  [nginx-http-auth] Unban 2001:db8::7\n" +
		"not a line\n"
	got := parseJournalBans(journal)
	if len(got) != 2 || got[0].Jail != "sshd" || got[0].IP != "203.0.113.9" || got[0].Action != "ban" ||
		got[1].Action != "unban" || got[1].IP != "2001:db8::7" {
		t.Fatalf("events = %+v", got)
	}
	if got[0].At.Unix() != 1765450000 {
		t.Errorf("at = %v", got[0].At)
	}

	prevLogs, prevRun, prevHas := fail2banLogs, run, hasTool
	t.Cleanup(func() { fail2banLogs, run, hasTool = prevLogs, prevRun, prevHas })
	fail2banLogs = []string{filepath.Join(t.TempDir(), "fail2ban.log")}
	hasTool = func(string) bool { return true }
	run = func(_ context.Context, name string, args ...string) (string, error) {
		if name != "journalctl" {
			t.Errorf("ran %s", name)
		}
		return journal, nil
	}
	sum := New().BanOffenders(t.Context(), 100, 10)
	if sum.Source != "journal" || sum.Bans != 1 || sum.Unbans != 1 {
		t.Errorf("summary = %+v", sum)
	}
}

// A long journal is read once, in a straight line.
func TestJournalBansAreLinear(t *testing.T) {
	line := "1765450000.1 web-1 fail2ban-server[1]: fail2ban.filter [1]: INFO    [sshd] Found 203.0.113.9 - x\n"
	big := strings.Repeat(line, 200_000)
	started := time.Now()
	if got := parseJournalBans(big); len(got) != 0 {
		t.Fatalf("found %d", len(got))
	}
	if time.Since(started) > 5*time.Second {
		t.Errorf("200,000 lines took %s", time.Since(started))
	}
}

// fakeFail2banDir points the configuration at a directory of the test's own,
// with an sshd filter that names a journal match.
func fakeFail2banDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "filter.d"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "filter.d", "sshd.conf"),
		[]byte("[Definition]\njournalmatch = _SYSTEMD_UNIT=sshd.service + _COMM=sshd\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "filter.d", "nginx-http-auth.conf"), []byte("[Definition]\nfailregex = x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev := fail2banDirs
	fail2banDirs = []string{dir}
	t.Cleanup(func() { fail2banDirs = prev })
	return dir
}

// A write fail2ban refuses is put back; a configuration that was already
// refused before the write (Debian 12's sshd on a missing auth.log) keeps it
// with a warning rather than refusing every change.
func TestDropInWritesAreTestedAndPutBack(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }

	refuse := map[string]bool{}
	run = func(_ context.Context, name string, args ...string) (string, error) {
		if strings.Join(args, " ") != "-t" {
			return "", errors.New("unexpected")
		}
		body, _ := os.ReadFile(path)
		if refuse[string(body)] {
			return testdata(t, "fail2ban/debian-12/test-broken.txt"), errors.New("exit status 255")
		}
		return "OK: configuration test is successful\n", nil
	}
	s := New()

	// Accepted: kept.
	if _, err := s.writeTestedOverride(t.Context(), path, "", "[sshd]\nbantime = 600\n"); err != nil {
		t.Fatal(err)
	}
	// Refused, where the old one passes: put back, and the reason said.
	refuse["[sshd]\nbantime = nonsense\n"] = true
	_, err := s.writeTestedOverride(t.Context(), path, "[sshd]\nbantime = 600\n", "[sshd]\nbantime = nonsense\n")
	if err == nil || !strings.Contains(err.Error(), "no section headers") {
		t.Fatalf("refused write: %v", err)
	}
	if body, _ := os.ReadFile(path); string(body) != "[sshd]\nbantime = 600\n" {
		t.Errorf("not put back: %q", body)
	}
	// Refused before and after: kept, with a warning.
	refuse["[sshd]\nbantime = 600\n"] = true
	refuse["[sshd]\nbantime = 900\n"] = true
	warn, err := s.writeTestedOverride(t.Context(), path, "[sshd]\nbantime = 600\n", "[sshd]\nbantime = 900\n")
	if err != nil || !strings.Contains(warn, "does not load as it stands") {
		t.Fatalf("already broken: %q %v", warn, err)
	}
	if body, _ := os.ReadFile(path); string(body) != "[sshd]\nbantime = 900\n" {
		t.Errorf("an already broken configuration lost the change: %q", body)
	}
	// A first write refused is removed, not left half there.
	other := filepath.Join(dir, "jail.d", "other.local")
	refuse["[x]\n"] = true
	path = other
	if _, err := s.writeTestedOverride(t.Context(), other, "", "[x]\n"); err == nil {
		t.Error("a refused first write was kept")
	}
	if _, err := os.Stat(other); !os.IsNotExist(err) {
		t.Errorf("a refused first write left a file: %v", err)
	}
}

func TestReadJournalWritesTheBackendAndStartsWhatCouldNotStart(t *testing.T) {
	dir := fakeFail2banDir(t)
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	var ran []string
	running := false
	run = func(_ context.Context, name string, args ...string) (string, error) {
		line := name + " " + strings.Join(args, " ")
		ran = append(ran, line)
		switch line {
		case "fail2ban-client -t":
			return "OK", nil
		case "fail2ban-client status sshd":
			if running {
				return testdata(t, "fail2ban/debian-12/status-sshd-banned.txt"), nil
			}
			return testdata(t, "fail2ban/debian-12/status-down.txt"), errors.New("exit status 255")
		case "fail2ban-client reload sshd":
			return "OK", nil
		case "systemctl restart fail2ban.service":
			return "", nil
		}
		return "", errors.New("unexpected " + line)
	}
	s := New()
	res, err := s.ReadJournal(t.Context(), "sshd")
	if err != nil || !res.Restarted {
		t.Fatalf("stopped fail2ban: %+v %v", res, err)
	}
	body, _ := os.ReadFile(filepath.Join(dir, "jail.d", jailOverrideFile))
	if !strings.Contains(string(body), "[sshd]\nbackend = systemd") {
		t.Errorf("drop-in = %q", body)
	}
	// A running server reloads the one jail and keeps every other's bans.
	running = true
	ran = nil
	res, err = s.ReadJournal(t.Context(), "sshd")
	if err != nil || !res.Reloaded || res.Restarted {
		t.Fatalf("running fail2ban: %+v %v", res, err)
	}
	for _, line := range ran {
		if strings.HasPrefix(line, "systemctl") {
			t.Errorf("restarted a running fail2ban: %v", ran)
		}
	}
	// A filter with no journal match is not switched.
	if _, err := s.ReadJournal(t.Context(), "nginx-http-auth"); err == nil {
		t.Error("switched a jail whose filter cannot read the journal")
	}
	if _, err := s.ReadJournal(t.Context(), "../sshd"); err == nil {
		t.Error("a path as a jail")
	}
}

// A switch the running server will not reload is put back and reloaded on
// the old file, and the error says both: kept, it left the jail down over a
// change reported as failed.
func TestReadJournalPutsTheDropInBackWhenTheReloadFails(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	before := "[nginx-http-auth]\nbantime = 600\n"
	if err := os.WriteFile(path, []byte(before), 0o644); err != nil {
		t.Fatal(err)
	}
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	reloads := 0
	run = func(_ context.Context, name string, args ...string) (string, error) {
		switch line := name + " " + strings.Join(args, " "); line {
		case "fail2ban-client -t":
			return "OK", nil
		case "fail2ban-client status sshd":
			return testdata(t, "fail2ban/debian-12/status-sshd-banned.txt"), nil
		case "fail2ban-client reload sshd":
			reloads++
			body, _ := os.ReadFile(path)
			if strings.Contains(string(body), "backend = systemd") {
				return "ERROR  Backend 'systemd' failed to initialize", errors.New("exit status 255")
			}
			return "OK", nil
		default:
			return "", errors.New("unexpected " + line)
		}
	}
	res, err := New().ReadJournal(t.Context(), "sshd")
	if err == nil || res != nil || !strings.Contains(err.Error(), "put back as it was") {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if body, _ := os.ReadFile(path); string(body) != before {
		t.Errorf("drop-in = %q", body)
	}
	if reloads != 2 {
		t.Errorf("%d reloads", reloads)
	}
}

// banip --with-time was captured on 0.11.2 (Ubuntu 22.04), 1.0.2 (Debian 12)
// and 1.1.0 (Debian 13), with permanent bans; the timed line is the shape the
// same releases print for a bantime of 600.
func TestBansWithTimeReadEveryRelease(t *testing.T) {
	for _, distro := range []string{"debian-12", "ubuntu-22.04", "debian-13"} {
		t.Run(distro, func(t *testing.T) {
			bans, capped := parseBansWithTime(distroFixture(t, distro, "banip-with-time"), 100, time.UTC)
			if capped || len(bans) != 3 {
				t.Fatalf("bans = %+v capped %v", bans, capped)
			}
			for _, b := range bans {
				if !b.Permanent || !b.Until.IsZero() || b.Since.Year() != 2026 {
					t.Errorf("permanent ban read as %+v", b)
				}
			}
			if bans[1].IP != "2001:db8::7" || bans[2].IP != "198.51.100.0/24" {
				t.Errorf("addresses = %+v", bans)
			}
		})
	}
	timed := "203.0.113.9 \t2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38\n" +
		"garbage line\n" +
		"198.51.100.4 \tnot a time\n"
	bans, _ := parseBansWithTime(timed, 100, time.UTC)
	if len(bans) != 2 {
		t.Fatalf("bans = %+v", bans)
	}
	if bans[0].Permanent || bans[0].Until.Sub(bans[0].Since) != 600*time.Second {
		t.Errorf("timed ban = %+v", bans[0])
	}
	// A line it cannot read keeps the address, so the count stays true.
	if bans[1].IP != "198.51.100.4" || !bans[1].Since.IsZero() {
		t.Errorf("unreadable times = %+v", bans[1])
	}
	var many strings.Builder
	for i := range 3000 {
		many.WriteString("203.0.113." + strconv.Itoa(i%250) + " \t2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38\n")
	}
	if bans, capped := parseBansWithTime(many.String(), maxBannedListed, time.UTC); !capped || len(bans) != maxBannedListed {
		t.Errorf("capped list = %d %v", len(bans), capped)
	}
}

func TestJailBansAsksTheRunningJail(t *testing.T) {
	var got []string
	prevRun := run
	t.Cleanup(func() { run = prevRun })
	run = func(_ context.Context, name string, args ...string) (string, error) {
		got = append([]string{name}, args...)
		return "203.0.113.9 \t2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38\n", nil
	}
	if _, err := (&Service{}).JailBans(context.Background(), "bad name"); err == nil {
		t.Fatal("a bad jail name reached the client")
	}
	b, err := (&Service{}).JailBans(context.Background(), "sshd")
	if err != nil || len(b.Bans) != 1 {
		t.Fatalf("bans = %+v, %v", b, err)
	}
	if strings.Join(got, " ") != "fail2ban-client get sshd banip --with-time" {
		t.Errorf("ran %v", got)
	}
}
