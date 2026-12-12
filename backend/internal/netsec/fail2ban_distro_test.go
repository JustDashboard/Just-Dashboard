package netsec

import (
	"context"
	"errors"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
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
		"127.0.1.1",            // Debian's own name for the host
		"127.0.0.53",           // systemd-resolved
		"127.0.1.0/24",         // loopback without 127.0.0.1
		"0.0.0.0",              // no client
		"::",                   // no client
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
	for _, value := range []string{"::/0", "127.0.1.0/24", "127.0.1.1/32", "0.0.0.0/32"} {
		if _, _, _, err := parseDecisionTarget(value); err == nil {
			t.Errorf("crowdsec took %s", value)
		}
	}
	// A range beside loopback is not loopback.
	for _, value := range []string{"128.0.0.0/8", "126.0.0.0/8", "198.51.100.7/32", "2001:db8::/32"} {
		if err := refuseEveryoneOrLoopback(netip.MustParsePrefix(value), value); err != nil {
			t.Errorf("%s: %v", value, err)
		}
	}
}

// fail2ban holds an address as the ban route wrote it, and answers 0 to the
// same address written another way (captured on Debian 12: unbanip of
// ::ffff:192.0.2.6 released nothing, 192.0.2.6 released it). Nothing that
// starts with a dash or is not an address reaches the client.
func TestReleaseFindsAnAddressWrittenAnotherWay(t *testing.T) {
	calls := f2bHost(t, map[string]string{
		"set sshd unbanip ::ffff:192.0.2.6": "0",
		"set sshd unbanip 192.0.2.6":        "1",
		"set sshd unbanip 2001:DB8::7":      "0",
		"set sshd unbanip 2001:db8::7":      "1",
	})
	s := New()
	if _, err := s.Unban(t.Context(), "sshd", "::ffff:192.0.2.6"); err != nil {
		t.Errorf("mapped: %v", err)
	}
	if _, err := s.Unban(t.Context(), "sshd", "2001:DB8::7"); err != nil {
		t.Errorf("upper case: %v", err)
	}
	for _, bad := range []string{"-1.2.3.4", "--all", "-h", "192.0.2.1 198.51.100.1", "192.0.2.0/33"} {
		if _, err := s.Unban(t.Context(), "sshd", bad); err == nil {
			t.Errorf("unban %q reached the client", bad)
		}
		if _, err := s.Ban(t.Context(), "sshd", bad, ""); err == nil {
			t.Errorf("ban %q reached the client", bad)
		}
	}
	if len(*calls) != 4 {
		t.Errorf("calls = %v", *calls)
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
// with a jail.conf, an sshd filter that names a journal match, and nothing
// of the host's: fail2banPython reads no server script.
func fakeFail2banDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, sub := range []string{"filter.d", "jail.d", "action.d"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		"jail.conf":                     "[INCLUDES]\nbefore = paths-debian.conf\n[sshd]\nenabled = false\n",
		"paths-debian.conf":             "[DEFAULT]\nsshd_log = /var/log/auth.log\n",
		"jail.d/defaults-debian.conf":   "[sshd]\nenabled = true\n",
		"filter.d/sshd.conf":            "[Definition]\njournalmatch = _SYSTEMD_UNIT=sshd.service + _COMM=sshd\n",
		"filter.d/nginx-http-auth.conf": "[Definition]\nfailregex = x\n",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	prev, prevServers := fail2banDirs, fail2banServers
	fail2banDirs, fail2banServers = []string{dir}, nil
	t.Cleanup(func() { fail2banDirs, fail2banServers = prev, prevServers })
	return dir
}

// f2bTestRun is a fake fail2ban-client -t over the test's directory: the
// configuration "fails" when its drop-in is one of refused, and on the line
// refused names. It records what the live drop-in held while a copy was
// tested, and refuses to run on a cancelled context, as runOnHost does.
type f2bTestRun struct {
	t       *testing.T
	live    string
	refused map[string]string
	// seenLive is the live drop-in as it was during each copy's test.
	seenLive []string
	copies   []string
}

func (f *f2bTestRun) run(ctx context.Context, name string, args ...string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if name != fail2banClient {
		return "", errors.New("unexpected " + name)
	}
	dropIn := f.live
	switch {
	case len(args) == 3 && args[0] == "-c" && args[2] == "-t":
		dropIn = filepath.Join(args[1], "jail.d", jailOverrideFile)
		f.copies = append(f.copies, args[1])
		body, _ := os.ReadFile(f.live)
		f.seenLive = append(f.seenLive, string(body))
		if _, err := os.Stat(filepath.Join(args[1], "filter.d", "sshd.conf")); err != nil {
			f.t.Errorf("the copy is not whole: %v", err)
		}
	case len(args) == 1 && args[0] == "-t":
	default:
		return "", errors.New("unexpected " + strings.Join(args, " "))
	}
	body, _ := os.ReadFile(dropIn)
	if line, ok := f.refused[string(body)]; ok {
		return "ERROR   Failed during configuration: " + line + "\nERROR   ERROR: test configuration failed\n",
			errors.New("exit status 255")
	}
	return "OK: configuration test is successful\n", nil
}

// Every write to the drop-in is tested in a copy before it replaces the
// live file, so the live file is never one fail2ban refused: not during the
// test, not after a refusal, not when the request is cancelled part way.
func TestDropInIsTestedInACopyBeforeItReplacesTheLiveFile(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	fake := &f2bTestRun{t: t, live: path, refused: map[string]string{}}
	run = fake.run
	s := New()
	set := func(body string) func(string) string { return func(string) string { return body } }
	read := func() string { b, _ := os.ReadFile(path); return string(b) }

	// Accepted: kept, and the live file was not the candidate during its test.
	if _, err := s.updateOverride(t.Context(), path, set("[sshd]\nbantime = 600\n")); err != nil {
		t.Fatal(err)
	}
	if read() != "[sshd]\nbantime = 600\n" || fake.seenLive[0] != "" {
		t.Fatalf("accepted: live %q, seen during the test %q", read(), fake.seenLive)
	}

	// Refused where the live configuration loads: nothing written, at any
	// moment, and the reason said.
	fake.refused["[sshd]\nbantime = nonsense\n"] = "no section headers"
	_, err := s.updateOverride(t.Context(), path, set("[sshd]\nbantime = nonsense\n"))
	if err == nil || !strings.Contains(err.Error(), "no section headers") || !strings.Contains(err.Error(), "nothing was written") {
		t.Fatalf("refused write: %v", err)
	}
	if read() != "[sshd]\nbantime = 600\n" || fake.seenLive[1] != "[sshd]\nbantime = 600\n" {
		t.Errorf("a refused write reached the live file: %q, during the test %q", read(), fake.seenLive[1])
	}

	// A request that goes away part way does not keep a refused file: the
	// test runs on its own clock, so the refusal is read as a refusal and not
	// as "it was broken before".
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.updateOverride(cancelled, path, set("[sshd]\nbantime = nonsense\n")); err == nil {
		t.Error("a cancelled request kept a refused file")
	}
	if read() != "[sshd]\nbantime = 600\n" {
		t.Errorf("a cancelled request changed the live file: %q", read())
	}
	if _, err := s.updateOverride(cancelled, path, set("[sshd]\nbantime = 700\n")); err != nil || read() != "[sshd]\nbantime = 700\n" {
		t.Errorf("a cancelled request dropped an accepted change: %v %q", err, read())
	}

	// Refused before and after on the same line (Debian 12's missing
	// auth.log): kept, with a warning.
	fake.refused["[sshd]\nbantime = 700\n"] = "Have not found any log file for sshd jail"
	fake.refused["[sshd]\nbantime = 900\n"] = "Have not found any log file for sshd jail"
	warn, err := s.updateOverride(t.Context(), path, set("[sshd]\nbantime = 900\n"))
	if err != nil || !strings.Contains(warn, "does not load as it stands") || read() != "[sshd]\nbantime = 900\n" {
		t.Fatalf("already broken: %q %v %q", warn, err, read())
	}
	// Refused on another line than the live one: this change broke it.
	fake.refused["[sshd]\nbantime = 900\nbroken\n"] = "File contains no section headers"
	if _, err := s.updateOverride(t.Context(), path, set("[sshd]\nbantime = 900\nbroken\n")); err == nil {
		t.Error("a change that fails on a line of its own was kept on a broken configuration")
	}
	if read() != "[sshd]\nbantime = 900\n" {
		t.Errorf("live = %q", read())
	}

	// No copy is left behind, and one a dead process left is cleared; one
	// young enough that another process may still be reading it is kept.
	stale := filepath.Join(dir, scratchPrefix+"dead")
	young := filepath.Join(dir, scratchPrefix+"other")
	for _, d := range []string{stale, young} {
		if err := os.MkdirAll(filepath.Join(d, "jail.d"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	then := time.Now().Add(-fail2banCopyLife - time.Minute)
	if err := os.Chtimes(stale, then, then); err != nil {
		t.Fatal(err)
	}
	if _, err := s.updateOverride(t.Context(), path, set("[sshd]\nbantime = 1000\n")); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, scratchPrefix+"*")); len(left) != 1 || left[0] != young {
		t.Errorf("copies left behind: %v", left)
	}
	for _, c := range fake.copies {
		if strings.Contains(c, scratchPrefix+"dead") || strings.Contains(c, scratchPrefix+"other") {
			t.Error("a copy was made of an old copy")
		}
	}
}

// fail2ban run on an empty directory answers that the configuration test
// is successful, so a copy that is not whole is never tested.
func TestAnIncompleteCopyIsNeverTested(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	if err := os.Remove(filepath.Join(dir, "jail.conf")); err != nil {
		t.Fatal(err)
	}
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	run = func(context.Context, string, ...string) (string, error) {
		return "OK: configuration test is successful\n", nil
	}
	if _, err := New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\n" }); err == nil {
		t.Fatal("a copy without jail.conf was tested and kept")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("the drop-in was written: %v", err)
	}
}

// Two changes at once each keep their section: they are merged one after
// the other, never both into the file the other replaces.
func TestDropInChangesAtOnceKeepEverySection(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	run = func(context.Context, string, ...string) (string, error) { return "OK", nil }
	s := New()
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			jail := "jail" + strconv.Itoa(i)
			if _, err := s.PersistJailValue(t.Context(), jail, "bantime", "60"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	body, _ := os.ReadFile(path)
	for i := range 12 {
		if !strings.Contains(string(body), "[jail"+strconv.Itoa(i)+"]") {
			t.Errorf("jail%d lost: %s", i, body)
		}
	}
}

// A jail's name from the address never becomes one of the configuration's
// own sections: [DEFAULT] in the drop-in sets the value for every jail, and
// fail2ban's test passes it.
func TestNoWriteNamesTheConfigurationsOwnSections(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	var ran []string
	run = func(_ context.Context, name string, args ...string) (string, error) {
		ran = append(ran, strings.Join(args, " "))
		if len(args) > 1 && args[0] == "set" {
			return "Sorry but the jail '" + args[1] + "' does not exist\n", errors.New("exit status 255")
		}
		return "OK", nil
	}
	s := New()
	for _, jail := range []string{"DEFAULT", "default", "INCLUDES", "Definition", "Init", "-x", ".hidden", "../sshd", "a/b", ""} {
		if _, err := s.SetJailParams(t.Context(), jail, map[string]int{"bantime": 600}); err == nil {
			t.Errorf("SetJailParams(%q) was taken", jail)
		}
		if _, err := s.PersistJailValue(t.Context(), jail, "ignoreip", "192.0.2.1"); err == nil {
			t.Errorf("PersistJailValue(%q) was taken", jail)
		}
		if _, err := s.ReadJournal(t.Context(), jail); err == nil {
			t.Errorf("ReadJournal(%q) was taken", jail)
		}
	}
	if len(ran) != 0 {
		t.Errorf("a refused name reached the client: %v", ran)
	}
	// A running server with no such jail: no section is written for it.
	if _, err := s.SetJailParams(t.Context(), "nosuch", map[string]int{"bantime": 600}); err == nil ||
		!strings.Contains(err.Error(), "no jail named nosuch") {
		t.Errorf("a jail the server does not have: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		body, _ := os.ReadFile(path)
		t.Errorf("a section was written for a jail nobody has: %s", body)
	}
}

// journalHost is a fake host for ReadJournal: systemd present or not, the
// journal module importable or not, fail2ban running with or without the
// jail, and whether the jail comes up after a start.
type journalHost struct {
	systemd, module, server, jail, comesUp bool
	ran                                    []string
	// refuse fails a reload or a start it names, and changes nothing.
	refuse func(line string) bool
	// upOn, when set, decides instead of comesUp whether the jail comes up
	// after a reload or a start (on the file as it is then).
	upOn func() bool
}

func (h *journalHost) up() bool {
	if h.upOn != nil {
		return h.upOn()
	}
	return h.comesUp
}

func (h *journalHost) install(t *testing.T) {
	prevRun, prevHas, prevStat, prevSettle := run, hasTool, statOnHost, journalSettle
	t.Cleanup(func() { run, hasTool, statOnHost, journalSettle = prevRun, prevHas, prevStat, prevSettle })
	hasTool = func(string) bool { return true }
	journalSettle = 50 * time.Millisecond
	statOnHost = func(p string) (os.FileInfo, error) {
		if p == "/run/systemd/system" && h.systemd {
			return nil, nil
		}
		return nil, fs.ErrNotExist
	}
	run = func(_ context.Context, name string, args ...string) (string, error) {
		line := name + " " + strings.Join(args, " ")
		h.ran = append(h.ran, line)
		switch {
		case line == "python3 -c import systemd.journal":
			if h.module {
				return "", nil
			}
			return "ModuleNotFoundError: No module named 'systemd'\n", errors.New("exit status 1")
		case strings.HasSuffix(line, " -t"):
			return "OK", nil
		case line == "fail2ban-client status sshd":
			if h.jail {
				return testdata(t, "fail2ban/debian-12/status-sshd-banned.txt"), nil
			}
			if h.server {
				return "Sorry but the jail 'sshd' does not exist\n", errors.New("exit status 255")
			}
			return testdata(t, "fail2ban/debian-12/status-down.txt"), errors.New("exit status 255")
		case line == "fail2ban-client status":
			if h.server {
				return testdata(t, "fail2ban/debian-12/status.txt"), nil
			}
			return testdata(t, "fail2ban/debian-12/status-down.txt"), errors.New("exit status 255")
		case h.refuse != nil && h.refuse(line):
			return "ERROR  Backend 'systemd' failed to initialize\n", errors.New("exit status 255")
		case line == "fail2ban-client reload sshd", line == "fail2ban-client reload":
			h.jail = h.up()
			return "OK", nil
		case line == "systemctl restart fail2ban.service":
			h.server, h.jail = true, h.up()
			return "", nil
		}
		return "", errors.New("unexpected " + line)
	}
}

func TestReadJournalWritesTheBackendAndStartsWhatCouldNotStart(t *testing.T) {
	dir := fakeFail2banDir(t)
	dropIn := filepath.Join(dir, "jail.d", jailOverrideFile)
	h := &journalHost{systemd: true, module: true, comesUp: true}
	h.install(t)
	s := New()

	// Stopped (Debian 12 refuses to start on the missing auth.log): written
	// and started, and done only once the jail answers.
	res, err := s.ReadJournal(t.Context(), "sshd")
	if err != nil || !res.Restarted {
		t.Fatalf("stopped fail2ban: %+v %v", res, err)
	}
	body, _ := os.ReadFile(dropIn)
	if !strings.Contains(string(body), "[sshd]\nbackend = systemd") {
		t.Errorf("drop-in = %q", body)
	}

	// Running with the jail: that jail alone reloads, nothing restarts.
	h.ran = nil
	res, err = s.ReadJournal(t.Context(), "sshd")
	if err != nil || !res.Reloaded || res.Restarted {
		t.Fatalf("running fail2ban: %+v %v", res, err)
	}
	for _, line := range h.ran {
		if strings.HasPrefix(line, "systemctl") {
			t.Errorf("restarted a running fail2ban: %v", h.ran)
		}
	}

	// Running without the jail: the configuration reloads (bans kept), it
	// is not a restart.
	h.jail, h.ran = false, nil
	res, err = s.ReadJournal(t.Context(), "sshd")
	if err != nil || !res.Reloaded || res.Restarted || !slicesContain(h.ran, "fail2ban-client reload") {
		t.Fatalf("running without the jail: %+v %v %v", res, err, h.ran)
	}

	// A filter with no journal match is not switched.
	if _, err := s.ReadJournal(t.Context(), "nginx-http-auth"); err == nil {
		t.Error("switched a jail whose filter cannot read the journal")
	}
}

// What the configuration test does not see: the module the journal is read
// through, and a host with no systemd. Both refused before anything is
// written; a jail that does not come up is said, not reported as done.
func TestReadJournalRefusesWhatTheTestCannotSee(t *testing.T) {
	dir := fakeFail2banDir(t)
	dropIn := filepath.Join(dir, "jail.d", jailOverrideFile)
	h := &journalHost{systemd: true, module: false, comesUp: true}
	h.install(t)
	s := New()

	_, err := s.ReadJournal(t.Context(), "sshd")
	if err == nil || !strings.Contains(err.Error(), "python3-systemd") {
		t.Fatalf("no python3-systemd: %v", err)
	}
	if _, err := os.Stat(dropIn); !os.IsNotExist(err) {
		t.Error("written without the journal module")
	}

	h.module, h.systemd = true, false
	if _, err := s.ReadJournal(t.Context(), "sshd"); err == nil || !strings.Contains(err.Error(), "does not run systemd") {
		t.Fatalf("no systemd: %v", err)
	}
	if _, err := os.Stat(dropIn); !os.IsNotExist(err) {
		t.Error("written on a host without systemd")
	}

	// Started with no jails (the server comes up, the jail does not).
	h.systemd, h.comesUp = true, false
	res, err := s.ReadJournal(t.Context(), "sshd")
	if err == nil || !strings.Contains(err.Error(), "sshd is not running") || res == nil || !res.Restarted {
		t.Fatalf("a jail that never came up read as done: %+v %v", res, err)
	}
}

func TestShebangInterpreter(t *testing.T) {
	for head, want := range map[string]string{
		"#!/usr/bin/python3\nimport x":   "/usr/bin/python3",
		"#!/usr/bin/python3 -s\n":        "/usr/bin/python3 -s",
		"#! /usr/bin/env python3\n":      "python3",
		"#!/usr/bin/env -S python3 -E\n": "python3 -E",
		"#!/opt/f2b/venv/bin/python\n":   "/opt/f2b/venv/bin/python",
		"#!/usr/bin/env\n":               "",
		"import sys\n":                   "",
		"#!\n":                           "",
	} {
		if got := strings.Join(shebangInterpreter(head), " "); got != want {
			t.Errorf("%q: %q, want %q", head, got, want)
		}
	}
}

func slicesContain(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

// A switch the server will not run is put back and the reload or start run
// again on the old file, and the error says both: kept, it left the jail, or
// all of fail2ban, down over a change reported as failed. That holds for each
// way the switch is taken up, and for a jail that ran before and is not
// running after; a jail that was not running before keeps the switch. What
// ran before is asked again after the put-back, and one that still does not
// answer is said, not left to read as all well again.
func TestReadJournalPutsTheDropInBackWhenTheReloadFails(t *testing.T) {
	const before = "[nginx-http-auth]\nbantime = 600\n"
	for _, tc := range []struct {
		name                 string
		server, jail, wedged bool
		// old: the jail comes up on the old file and not on the switch.
		old   bool
		again string
		still bool
	}{
		{name: "the jail's reload", server: true, jail: true, again: "fail2ban-client reload sshd"},
		{name: "the configuration's reload", server: true, again: "fail2ban-client reload"},
		{name: "the start", again: "systemctl restart fail2ban.service"},
		{name: "a jail that stopped and comes back", server: true, jail: true, wedged: true, old: true, again: "fail2ban-client reload sshd"},
		{name: "a jail that stays stopped", server: true, jail: true, wedged: true, again: "fail2ban-client reload sshd", still: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := fakeFail2banDir(t)
			path := filepath.Join(dir, "jail.d", jailOverrideFile)
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(before), 0o644); err != nil {
				t.Fatal(err)
			}
			h := &journalHost{systemd: true, module: true, server: tc.server, jail: tc.jail, comesUp: !tc.wedged}
			onJournal := func() bool {
				body, _ := os.ReadFile(path)
				return strings.Contains(string(body), "backend = systemd")
			}
			if !tc.wedged {
				h.refuse = func(line string) bool { return line == tc.again && onJournal() }
			}
			if tc.old {
				h.upOn = func() bool { return !onJournal() }
			}
			h.install(t)
			res, err := New().ReadJournal(t.Context(), "sshd")
			// The result goes back with the error for the audit, which says
			// the drop-in was put back.
			if err == nil || res == nil || res.Undo != JournalPutBack || !strings.Contains(err.Error(), "put back as it was and "+tc.again+" ran again") {
				t.Fatalf("res=%+v err=%v", res, err)
			}
			if still := strings.Contains(err.Error(), "still not running"); still != tc.still {
				t.Errorf("still not running said %v, want %v: %v", still, tc.still, err)
			}
			if body, _ := os.ReadFile(path); string(body) != before {
				t.Errorf("drop-in = %q", body)
			}
			if n := strings.Count(strings.Join(h.ran, "\n")+"\n", tc.again+"\n"); n != 2 {
				t.Errorf("%q ran %d times: %v", tc.again, n, h.ran)
			}
		})
	}
}

// The put-back takes the drop-in's write lock and leaves a file that is no
// longer the one the switch wrote: another change landed on it since, and the
// old file over it would undo that change too.
func TestUndoJournalLeavesAFileChangedSince(t *testing.T) {
	dir := fakeFail2banDir(t)
	path := filepath.Join(dir, "jail.d", jailOverrideFile)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	const since = "[sshd]\nbackend = systemd\nbantime = 3600\n"
	if err := os.WriteFile(path, []byte(since), 0o644); err != nil {
		t.Fatal(err)
	}
	prevRun := run
	t.Cleanup(func() { run = prevRun })
	ran := 0
	run = func(context.Context, string, ...string) (string, error) { ran++; return "", nil }
	undone, err := New().undoJournal(t.Context(), path, "", "[sshd]\nbackend = systemd\n", []string{fail2banClient, "reload", "sshd"}, "sshd did not reload", nil)
	if err == nil || !strings.Contains(err.Error(), "left as it is") || undone != JournalLeft {
		t.Fatalf("undone %q, err = %v", undone, err)
	}
	if body, _ := os.ReadFile(path); string(body) != since || ran != 0 {
		t.Fatalf("drop-in = %q, ran %d", body, ran)
	}
}

// A request that goes away once the drop-in is written does not take the
// switch's reload down with it: killed halfway, it left the jail stopped, and
// the put-back's own reload, run on the same dead context, never started.
func TestReadJournalOutlivesItsRequestOnceWritten(t *testing.T) {
	fakeFail2banDir(t)
	h := &journalHost{systemd: true, module: true, server: true, jail: true, comesUp: true}
	h.install(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	inner := run
	var dead []string
	run = func(c context.Context, name string, args ...string) (string, error) {
		line := name + " " + strings.Join(args, " ")
		if strings.HasSuffix(line, " -t") {
			// The browser leaves while the candidate is tested.
			cancel()
		}
		if c.Err() != nil {
			dead = append(dead, line)
			return "", c.Err()
		}
		return inner(c, name, args...)
	}
	res, err := New().ReadJournal(ctx, "sshd")
	if err != nil || res == nil || !res.Reloaded {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if len(dead) != 0 {
		t.Fatalf("ran on the request's dead context: %q", dead)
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
