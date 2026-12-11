package netsec

import (
	"bufio"
	"context"
	"errors"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// An installed fail2ban that does not answer is one of a few things, and the
// page used to say all of them as "not answering": stopped, which Start
// fixes; failed at start, which Start does not fix and the unit's journal
// explains; or running and unreachable, where the client cannot reach its
// socket. The commonest of the second is the one every Debian 12 and Ubuntu
// 22.04 install without rsyslog meets: the packaged sshd jail reads
// /var/log/auth.log, which those hosts do not keep, and fail2ban refuses to
// start at all ("Have not found any log file for sshd jail"). The fix is one
// line — read the journal instead — which the page offers as a button.

// Fail2banFault is why an installed fail2ban is not answering.
type Fail2banFault struct {
	// Unit is systemd's ActiveState for fail2ban.service ("inactive",
	// "failed", "active", "activating"), empty where systemd was not asked.
	Unit string `json:"unit,omitempty"`
	// Reason is missing-log (a jail's log file is not on this host), config
	// (its configuration does not load), socket (the client cannot reach
	// the server) or permission (the socket refused the client); empty where
	// nothing said why.
	Reason string `json:"reason,omitempty"`
	// Jail is the jail the reason names.
	Jail string `json:"jail,omitempty"`
	// Said is the line that says so, from the unit's journal or the client.
	Said string `json:"said,omitempty"`
	// Journal says the jail's filter can read the journal instead, so the
	// page can offer to switch it (POST /fail2ban/{jail}/journal).
	Journal bool `json:"journal,omitempty"`
}

var (
	missingLogRe = regexp.MustCompile(`Have not found any log file for '?([A-Za-z0-9._\-]+)'? jail`)
	configFailRe = regexp.MustCompile(`Failed during configuration: (.+)`)
)

// fail2banFault reads systemd's view of the unit and the end of its journal.
// said is what the client answered.
func (s *Service) fail2banFault(ctx context.Context, said string) *Fail2banFault {
	f := &Fail2banFault{}
	if out, err := run(ctx, "systemctl", "show", "fail2ban.service", "-p", "ActiveState"); err == nil {
		f.Unit = showValue(out, "ActiveState")
	}
	journal := ""
	if f.Unit != "active" {
		if out, err := run(ctx, "journalctl", "-u", "fail2ban.service", "-n", "60", "-o", "cat", "--no-pager"); err == nil {
			journal = out
		}
	}
	explainFault(f, said, journal)
	return f
}

// explainFault reads the reason out of the client's words and the unit's
// journal, the journal's last start winning. Pure, for the tests.
func explainFault(f *Fail2banFault, said, journal string) {
	lines := strings.Split(journal, "\n")
	for i := len(lines) - 1; i >= 0 && f.Reason == ""; i-- {
		line := strings.TrimSpace(lines[i])
		if m := missingLogRe.FindStringSubmatch(line); m != nil {
			f.Reason, f.Jail, f.Said = "missing-log", m[1], strings.TrimSpace(clientLogPrefix.ReplaceAllString(line, ""))
		} else if m := configFailRe.FindStringSubmatch(line); m != nil {
			f.Reason, f.Said = "config", strings.TrimSpace(m[0])
		}
	}
	if f.Reason == "" {
		lower := strings.ToLower(said)
		switch {
		case strings.Contains(lower, "permission denied"):
			f.Reason = "permission"
		case strings.Contains(lower, "socket"):
			f.Reason = "socket"
		}
		if f.Said == "" {
			f.Said = headLine(said)
		}
	}
	if f.Jail != "" {
		f.Journal = filterReadsJournal(f.Jail)
	}
}

// showValue reads one `Key=value` line out of `systemctl show`.
func showValue(out, key string) string {
	for line := range strings.Lines(out) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), key+"="); ok {
			return v
		}
	}
	return ""
}

// unitSince is when a unit last became active. It is read as the monotonic
// stamp and the kernel's uptime, which a container shares with its host,
// rather than as the wall-clock line, whose zone is an abbreviation Go cannot
// read back ("Thu 2026-12-10 12:55:56 CET").
func unitSince(ctx context.Context, unit string) time.Time {
	out, err := run(ctx, "systemctl", "show", unit, "-p", "ActiveEnterTimestampMonotonic")
	if err != nil {
		return time.Time{}
	}
	mono, err := strconv.ParseInt(showValue(out, "ActiveEnterTimestampMonotonic"), 10, 64)
	if err != nil || mono <= 0 {
		return time.Time{}
	}
	raw, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return time.Time{}
	}
	return sinceFromMonotonic(mono, string(raw), time.Now())
}

func sinceFromMonotonic(monoMicros int64, uptime string, now time.Time) time.Time {
	first, _, _ := strings.Cut(strings.TrimSpace(uptime), " ")
	up, err := strconv.ParseFloat(first, 64)
	if err != nil || up <= 0 {
		return time.Time{}
	}
	ago := time.Duration(up*float64(time.Second)) - time.Duration(monoMicros)*time.Microsecond
	if ago < 0 {
		return time.Time{}
	}
	return now.Add(-ago).Truncate(time.Second)
}

// fail2banDirs are where the configuration may be; a variable so a test
// writes into a directory of its own and never the host's.
var fail2banDirs = []string{"/etc/fail2ban", "/host/etc/fail2ban"}

// fail2banConfigDir is where the host's fail2ban configuration is reached
// from this process: /etc is the host's in the shipped stack.
func fail2banConfigDir() string {
	for _, base := range fail2banDirs {
		if st, err := os.Stat(base); err == nil && st.IsDir() {
			return base
		}
	}
	return ""
}

// filterReadsJournal says a jail's filter carries a journalmatch, so the jail
// can read the journal when its log file is not there. The jail's filter is
// taken to be its name, which is how every packaged jail is written; a jail
// with another filter is not offered the switch.
func filterReadsJournal(jail string) bool {
	if !jailNameRe.MatchString(jail) {
		return false
	}
	dir := fail2banConfigDir()
	if dir == "" {
		return false
	}
	for _, ext := range []string{".local", ".conf"} {
		f, err := os.Open(dir + "/filter.d/" + jail + ext)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		found := false
		for sc.Scan() {
			if strings.HasPrefix(strings.TrimSpace(sc.Text()), "journalmatch") {
				found = true
				break
			}
		}
		f.Close()
		if found {
			return true
		}
	}
	return false
}

// sshdSessionPaths are where OpenSSH 9.8 and later keep sshd-session, which
// writes every authentication line from then on under its own name.
var sshdSessionPaths = []string{
	"/usr/lib/openssh/sshd-session", "/usr/libexec/openssh/sshd-session",
	"/usr/lib/ssh/sshd-session", "/usr/libexec/sshd-session",
}

// sshdUnitFiles are where sshd's unit is installed, to tell which unit name
// the host runs it under: ssh.service on Debian and Ubuntu, sshd.service
// everywhere else.
var sshdUnitFiles = []string{"/lib/systemd/system/ssh.service", "/usr/lib/systemd/system/ssh.service"}

// missesSessions says a journal jail on sshd cannot see the lines that count:
// the host's OpenSSH writes them as sshd-session, and the match names
// neither that program nor the unit it runs in. fail2ban before 1.1 matched
// `_SYSTEMD_UNIT=sshd.service + _COMM=sshd`, which on a Debian-family host
// (whose unit is ssh.service) with OpenSSH 9.8 or later reads nothing.
func missesSessions(match string) bool {
	if match == "" || strings.Contains(match, "sshd-session") {
		return false
	}
	session := false
	for _, p := range sshdSessionPaths {
		if _, err := statOnHost(p); err == nil {
			session = true
			break
		}
	}
	if !session {
		return false
	}
	unit := "sshd.service"
	for _, p := range sshdUnitFiles {
		if _, err := statOnHost(p); err == nil {
			unit = "ssh.service"
			break
		}
	}
	return !strings.Contains(match, "_SYSTEMD_UNIT="+unit)
}

// Fail2banInstall says how fail2ban comes onto this host.
type Fail2banInstall struct {
	// Family is debian, rhel, fedora, suse or arch.
	Family string `json:"family,omitempty"`
	// Packages are what the install route is asked for, in order. On the
	// RHEL family fail2ban is EPEL's, so epel-release comes first where EPEL
	// is not set up yet.
	Packages []string `json:"packages"`
	// Command is the same as a line to type.
	Command string `json:"command"`
	// EPEL says fail2ban needs EPEL here and EPEL is not set up.
	EPEL bool `json:"epel,omitempty"`
}

// osRelease is /etc/os-release's ID and ID_LIKE.
type osRelease struct{ id, like string }

func readOSRelease() osRelease {
	raw, err := os.ReadFile(hostexec.HostPath("/etc/os-release"))
	if errors.Is(err, os.ErrNotExist) {
		raw, err = os.ReadFile("/etc/os-release")
	}
	if err != nil {
		return osRelease{}
	}
	return parseOSRelease(string(raw))
}

func parseOSRelease(raw string) osRelease {
	var r osRelease
	for line := range strings.Lines(raw) {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		value = strings.Trim(value, `"'`)
		switch key {
		case "ID":
			r.id = strings.ToLower(value)
		case "ID_LIKE":
			r.like = strings.ToLower(value)
		}
	}
	return r
}

// epelRepoFiles are where EPEL's repository is defined once it is set up.
var epelRepoFiles = []string{"/etc/yum.repos.d/epel.repo"}

func fail2banInstall(r osRelease) *Fail2banInstall {
	words := " " + r.id + " " + r.like + " "
	has := func(s string) bool { return strings.Contains(words, " "+s+" ") }
	switch {
	case has("debian") || has("ubuntu"):
		return &Fail2banInstall{Family: "debian", Packages: []string{"fail2ban"}, Command: "apt install fail2ban"}
	case r.id == "fedora":
		return &Fail2banInstall{Family: "fedora", Packages: []string{"fail2ban"}, Command: "dnf install fail2ban"}
	case has("rhel") || has("centos") || has("fedora"):
		in := &Fail2banInstall{Family: "rhel", Packages: []string{"fail2ban"}, Command: "dnf install fail2ban"}
		epel := false
		for _, p := range epelRepoFiles {
			if _, err := statOnHost(p); err == nil {
				epel = true
			}
		}
		if !epel {
			in.EPEL = true
			in.Packages = []string{"epel-release", "fail2ban"}
			in.Command = "dnf install epel-release && dnf install fail2ban"
		}
		return in
	case has("suse") || has("opensuse"):
		return &Fail2banInstall{Family: "suse", Packages: []string{"fail2ban"}, Command: "zypper install fail2ban"}
	case has("arch"):
		return &Fail2banInstall{Family: "arch", Packages: []string{"fail2ban"}, Command: "pacman -S fail2ban"}
	}
	return &Fail2banInstall{Packages: []string{"fail2ban"}, Command: "fail2ban from the distribution's packages"}
}
