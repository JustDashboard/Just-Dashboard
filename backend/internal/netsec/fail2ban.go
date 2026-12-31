package netsec

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

type Jail struct {
	Name         string   `json:"name"`
	Currently    int      `json:"currentlyFailed"`
	TotalFailed  int      `json:"totalFailed"`
	CurrentlyBan int      `json:"currentlyBanned"`
	TotalBanned  int      `json:"totalBanned"`
	BannedIPs    []string `json:"bannedIps"`
	FileList     []string `json:"fileList"`
	// JournalMatch is what a jail on `backend = systemd` reads instead of a
	// file: its status prints "Journal matches" where a file jail prints
	// "File list", and the page said "no log named" of every journal jail.
	JournalMatch string `json:"journalMatch,omitempty"`
	// Missing are the watched files this host does not have. A jail whose
	// every file is missing reads nothing and bans nobody while its status
	// says it is running.
	Missing []string `json:"missing,omitempty"`
	// MissesSessions says a journal jail on sshd matches neither
	// sshd-session nor the unit it runs in, so on an OpenSSH that writes
	// its authentication lines as sshd-session it counts nothing.
	MissesSessions bool `json:"missesSessions,omitempty"`
	// BannedCapped says BannedIPs stops short of CurrentlyBan: a jail under
	// a campaign holds thousands, and the count is the figure to read.
	BannedCapped bool `json:"bannedCapped,omitempty"`
	// The policy in force, in seconds and a count, where it could be read.
	BanTime  int `json:"banTime,omitempty"`
	FindTime int `json:"findTime,omitempty"`
	MaxRetry int `json:"maxRetry,omitempty"`
	// Error is set on a jail fail2ban listed and would not report on, which
	// is kept rather than dropped from the list.
	Error string `json:"error,omitempty"`
}

type Fail2banStatus struct {
	Available bool   `json:"available"`
	Running   bool   `json:"running"`
	Jails     []Jail `json:"jails"`
	Error     string `json:"error,omitempty"`
	// Version is the client's, "1.0.2".
	Version string `json:"version,omitempty"`
	// Since is when the service last started, from its unit.
	Since time.Time `json:"since,omitzero"`
	// LogTarget is where fail2ban writes its own log: a path, or
	// SYSTEMD-JOURNAL, SYSLOG, STDERR.
	LogTarget string `json:"logTarget,omitempty"`
	// Fault says why an installed fail2ban is not answering.
	Fault *Fail2banFault `json:"fault,omitempty"`
	// Install says how fail2ban comes onto this host where it is missing.
	Install *Fail2banInstall `json:"install,omitempty"`
}

// maxBannedListed bounds the addresses one jail ships. Its count is exact
// whatever the list holds.
const maxBannedListed = 2000

// fail2banClient is the one name the host's client is run by.
const fail2banClient = "fail2ban-client"

// fail2banStatusTTL is how long one read answers every page that asks:
// the Intrusion page, its merged list and a jail's page each poll it, and
// every jail costs one start of the Python client.
const fail2banStatusTTL = 3 * time.Second

// fail2banState is the Service's memory of fail2ban: the last status for a
// few seconds, the version and each jail's numbers for longer.
type fail2banState struct {
	mu sync.Mutex
	// changes counts the changes made here. A reading is remembered only when
	// none was made since it began, or it would stand for what it was before.
	changes  uint64
	status   *Fail2banStatus
	at       time.Time
	inflight chan struct{}
	// jails are the names the last read that worked listed, which the next one
	// asks about in the same breath.
	jails   []string
	version string
	versAt  time.Time
	numbers map[string]jailNumbers
	// times is every jail's bans with their start and end, for the merged
	// list, which polls it.
	times   map[string]map[string]JailBan
	timesAt time.Time
	// write holds the drop-in for one change at a time: each reads the
	// file, merges its section and replaces it.
	write sync.Mutex
	// swept says the test copies a process that died during a test left in
	// the configuration directory are gone (sweepLeftCopies).
	swept atomic.Bool
}

type jailNumbers struct {
	banTime, findTime, maxRetry int
	at                          time.Time
}

// jailNumbersTTL is how long a jail's three numbers are believed. They
// change through this dashboard (which forgets them when it does) or a
// restart; five minutes is the longest a hand edit goes unseen.
const jailNumbersTTL = 5 * time.Minute

func (s *Service) Fail2banAvailable() bool {
	return hasTool(fail2banClient)
}

// forgetFail2ban drops what is remembered after a change made here, so the
// next read is the server's and not the moment before the change.
func (s *Service) forgetFail2ban(jail string) {
	s.f2b.mu.Lock()
	defer s.f2b.mu.Unlock()
	s.f2b.changes++
	s.f2b.status = nil
	s.f2b.times = nil
	if jail != "" && s.f2b.numbers != nil {
		delete(s.f2b.numbers, jail)
	}
}

// Fail2banStatus queries fail2ban-client. Its output is a fixed-shape text
// report rather than JSON, so it is parsed by the labels it prints. One read
// is shared by every caller for a few seconds, and callers arriving while it
// is out wait for it rather than starting another.
func (s *Service) Fail2banStatus(ctx context.Context) (*Fail2banStatus, error) {
	s.sweepLeftCopies()
	for {
		s.f2b.mu.Lock()
		if s.f2b.status != nil && time.Since(s.f2b.at) < fail2banStatusTTL {
			st := s.f2b.status
			s.f2b.mu.Unlock()
			return st, nil
		}
		if wait := s.f2b.inflight; wait != nil {
			s.f2b.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		done := make(chan struct{})
		s.f2b.inflight = done
		began := s.f2b.changes
		s.f2b.mu.Unlock()

		st := s.readFail2ban(ctx, began)
		s.f2b.mu.Lock()
		if ctx.Err() == nil && began == s.f2b.changes {
			s.f2b.status, s.f2b.at = st, time.Now()
		}
		s.f2b.inflight = nil
		s.f2b.mu.Unlock()
		close(done)
		return st, nil
	}
}

// readFail2ban reads it all; began is the changes made here until then.
func (s *Service) readFail2ban(ctx context.Context, began uint64) *Fail2banStatus {
	st := &Fail2banStatus{Jails: []Jail{}}
	if !s.Fail2banAvailable() {
		st.Install = fail2banInstall(readOSRelease())
		return st
	}
	st.Available = true
	st.Version = s.fail2banVersion(ctx)
	hostexec.Ahead(ctx, hostexec.Question("systemctl", unitSinceArgs("fail2ban.service")...))
	said := f2bAnswers{}
	s.f2b.mu.Lock()
	known := s.f2b.jails
	s.f2b.mu.Unlock()
	if len(known) > 0 {
		said.together(ctx, append([]string{"status", "get logtarget"}, s.jailQuestions(known)...)...)
	}
	out, err := said.ask(ctx, "status")
	if err != nil {
		s.f2b.mu.Lock()
		s.f2b.jails = nil
		s.f2b.mu.Unlock()
		st.Error = clientError(out, err)
		st.Fault = s.fail2banFault(ctx, st.Error)
		return st
	}
	st.Running = true
	st.Since = unitSince(ctx, "fail2ban.service")
	names := parseJailList(out)
	s.f2b.mu.Lock()
	s.f2b.jails = names
	s.f2b.mu.Unlock()
	said.together(ctx, append([]string{"get logtarget"}, s.jailQuestions(names)...)...)
	if target, err := said.ask(ctx, "get", "logtarget"); err == nil {
		st.LogTarget = parseLogTarget(target)
	}
	st.Jails = make([]Jail, len(names))
	// A jail no session answered for is one start of the Python client, a
	// fifth of a second; five of those one after another kept the page waiting
	// a second and more.
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			jail, err := s.jailStatusFrom(ctx, said, name)
			if err != nil {
				st.Jails[i] = Jail{Name: name, BannedIPs: []string{}, FileList: []string{}, Error: headLine(err.Error())}
				return
			}
			s.fillJailNumbers(ctx, said, jail, began)
			jail.Missing = missingFiles(jail.FileList)
			if strings.Contains(jail.JournalMatch, "sshd") {
				jail.MissesSessions = missesSessions(jail.JournalMatch)
			}
			st.Jails[i] = *jail
		}()
	}
	wg.Wait()
	sort.Slice(st.Jails, func(i, j int) bool { return st.Jails[i].Name < st.Jails[j].Name })
	return st
}

func parseJailList(out string) []string {
	for _, line := range strings.Split(out, "\n") {
		if !strings.Contains(line, "Jail list:") {
			continue
		}
		_, after, _ := strings.Cut(line, "Jail list:")
		names := []string{}
		for _, n := range strings.Split(after, ",") {
			if n = strings.TrimSpace(n); n != "" && jailNameRe.MatchString(n) {
				names = append(names, n)
			}
		}
		return names
	}
	return nil
}

var jailNameRe = regexp.MustCompile(`^[A-Za-z0-9._\-]{1,64}$`)

func (s *Service) jailStatus(ctx context.Context, name string) (*Jail, error) {
	return s.jailStatusFrom(ctx, nil, name)
}

func (s *Service) jailStatusFrom(ctx context.Context, said f2bAnswers, name string) (*Jail, error) {
	if !jailNameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid jail name %q", name)
	}
	out, err := said.ask(ctx, "status", name)
	if err != nil {
		return nil, errors.New(clientError(out, err))
	}
	return parseJailStatus(name, out), nil
}

// parseJailStatus reads `fail2ban-client status <jail>`, the same tree from
// 0.10 to 1.1 on every distribution:
//
//	Status for the jail: sshd
//	|- Filter
//	|  |- Currently failed:	3
//	|  |- Total failed:	812
//	|  `- File list:	/var/log/auth.log            (or Journal matches:)
//	`- Actions
//	   |- Currently banned:	2
//	   |- Total banned:	41
//	   `- Banned IP list:	203.0.113.9 2001:db8::7 198.51.100.0/24
//
// A value is after the label's first colon, so an IPv6 address in the list
// keeps its own. The banned list is one line however long it is; it is read
// once, and only the first maxBannedListed addresses are kept.
func parseJailStatus(name, out string) *Jail {
	j := &Jail{Name: name, BannedIPs: []string{}, FileList: []string{}}
	for line := range strings.Lines(out) {
		label, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		switch {
		case strings.Contains(label, "Currently failed"):
			j.Currently = atoi(value)
		case strings.Contains(label, "Total failed"):
			j.TotalFailed = atoi(value)
		case strings.Contains(label, "Currently banned"):
			j.CurrentlyBan = atoi(value)
		case strings.Contains(label, "Total banned"):
			j.TotalBanned = atoi(value)
		case strings.Contains(label, "Banned IP list"):
			j.BannedIPs = firstFields(value, maxBannedListed)
		case strings.Contains(label, "File list"):
			j.FileList = strings.Fields(value)
		case strings.Contains(label, "Journal matches"):
			j.JournalMatch = value
		}
	}
	j.BannedCapped = j.CurrentlyBan > len(j.BannedIPs)
	return j
}

// firstFields is strings.Fields stopped after n, so a line of fifty thousand
// addresses is not split into fifty thousand strings to keep two thousand.
func firstFields(s string, n int) []string {
	out := []string{}
	for len(out) < n {
		s = strings.TrimLeft(s, " \t")
		if s == "" {
			break
		}
		end := strings.IndexAny(s, " \t")
		if end < 0 {
			out = append(out, s)
			break
		}
		out = append(out, s[:end])
		s = s[end:]
	}
	return out
}

// missingFiles are the watched files the host does not have, looked for on
// the host's own filesystem.
func missingFiles(files []string) []string {
	var missing []string
	for _, f := range files {
		if !strings.HasPrefix(f, "/") {
			continue
		}
		if _, err := statOnHost(f); errors.Is(err, os.ErrNotExist) {
			missing = append(missing, f)
		}
	}
	return missing
}

// statOnHost is a variable so a test can say which files a host has.
var statOnHost = func(path string) (os.FileInfo, error) { return os.Stat(hostexec.HostPath(path)) }

// jailQuestions are what a status asks about each jail.
func (s *Service) jailQuestions(names []string) []string {
	var questions []string
	for _, name := range names {
		questions = append(questions, "status "+name)
		if _, ok := s.keptNumbers(name); !ok {
			questions = append(questions, "get "+name+" bantime", "get "+name+" findtime", "get "+name+" maxretry")
		}
	}
	return questions
}

func (s *Service) keptNumbers(jail string) (jailNumbers, bool) {
	s.f2b.mu.Lock()
	defer s.f2b.mu.Unlock()
	n, ok := s.f2b.numbers[jail]
	return n, ok && time.Since(n.at) <= jailNumbersTTL
}

// fillJailNumbers adds the three numbers of a jail's policy, remembered for
// a few minutes: three more starts of the client per jail on every read was
// the cost of a column.
func (s *Service) fillJailNumbers(ctx context.Context, said f2bAnswers, j *Jail, began uint64) {
	n, ok := s.keptNumbers(j.Name)
	if !ok {
		get := func(param string) int {
			out, err := said.ask(ctx, "get", j.Name, param)
			if err != nil {
				return 0
			}
			return atoi(lastLine(out))
		}
		n = jailNumbers{banTime: get("bantime"), findTime: get("findtime"), maxRetry: get("maxretry"), at: time.Now()}
		if n.maxRetry > 0 {
			s.f2b.mu.Lock()
			if s.f2b.numbers == nil {
				s.f2b.numbers = map[string]jailNumbers{}
			}
			if began == s.f2b.changes {
				s.f2b.numbers[j.Name] = n
			}
			s.f2b.mu.Unlock()
		}
	}
	j.BanTime, j.FindTime, j.MaxRetry = n.banTime, n.findTime, n.maxRetry
}

// fail2banVersion is the client's own version, "1.0.2", asked of the client
// alone (`--version` needs no server) and remembered for ten minutes.
func (s *Service) fail2banVersion(ctx context.Context) string {
	s.f2b.mu.Lock()
	if s.f2b.version != "" && time.Since(s.f2b.versAt) < 10*time.Minute {
		v := s.f2b.version
		s.f2b.mu.Unlock()
		return v
	}
	s.f2b.mu.Unlock()
	out, err := run(ctx, fail2banClient, "--version")
	if err != nil {
		return ""
	}
	v := parseFail2banVersion(out)
	s.f2b.mu.Lock()
	s.f2b.version, s.f2b.versAt = v, time.Now()
	s.f2b.mu.Unlock()
	return v
}

var fail2banVersionRe = regexp.MustCompile(`(?i)fail2ban\s+v?(\d+\.\d+(?:\.\d+)?\S*)`)

// parseFail2banVersion reads "Fail2Ban v1.1.0" (and the copyright lines some
// builds print after it) as "1.1.0".
func parseFail2banVersion(out string) string {
	if m := fail2banVersionRe.FindStringSubmatch(out); m != nil {
		return m[1]
	}
	return ""
}

// parseLogTarget reads `get logtarget`: a heading, then the target as a
// branch (1.x) or a bare line (0.10).
func parseLogTarget(out string) string {
	if b := treeBranches(out); len(b) > 0 {
		return b[0]
	}
	return lastLine(out)
}

func lastLine(out string) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

// clientLogPrefix is the timestamped logger prefix fail2ban-client puts on
// its own errors: "2026-12-11 12:29:35,468 fail2ban [78]: ERROR   ".
var clientLogPrefix = regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}[,.]\d+\s+\S+\s+\[\d+\]:\s+[A-Z]+\s+`)

// clientError is what the client said when it failed, without its logger
// prefix and without "NOK: (...)" repeating the sentence under it.
func clientError(out string, err error) string {
	text := strings.TrimSpace(out)
	if text == "" && err != nil {
		text = err.Error()
	}
	text = strings.TrimPrefix(text, fail2banClient+": ")
	var lines []string
	for line := range strings.Lines(text) {
		line = strings.TrimSpace(clientLogPrefix.ReplaceAllString(strings.TrimSpace(line), ""))
		if line == "" || strings.HasPrefix(line, "NOK:") {
			continue
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return strings.TrimSpace(text)
	}
	return strings.Join(lines, "\n")
}

func atoi(s string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		return 0
	}
	return n
}

// banTarget reads what a jail is asked to ban or release: one address, or
// a network, which fail2ban has taken since 0.10. fail2ban takes anything
// it is handed (`banip not-an-address` bans the words), so nothing reaches
// it that does not parse as one of the two.
func banTarget(value string) (netip.Prefix, error) {
	p, ok := refusedPrefix(value)
	if !ok {
		return netip.Prefix{}, fmt.Errorf("%q is not an IP address or a network", strings.TrimSpace(value))
	}
	return p, nil
}

// IsBanTarget says a value is an address or a network a jail can take.
func IsBanTarget(value string) bool {
	_, err := banTarget(value)
	return err == nil
}

// Unban releases one address or network from a jail. The jail name is held
// to a name pattern and the address is parsed, so neither can carry anything
// but what it claims to be.
func (s *Service) Unban(ctx context.Context, jail, ip string) (string, error) {
	if err := writableJail(jail); err != nil {
		return "", err
	}
	if _, err := banTarget(ip); err != nil {
		return "", err
	}
	// Sent as fail2ban listed it: it matches the string it holds, and
	// "127.0.0.1/8" written back as the network it means is not that string.
	ip = strings.TrimSpace(ip)
	defer s.forgetFail2ban("")
	out, err := run(ctx, fail2banClient, "set", jail, "unbanip", ip)
	if err != nil {
		return out, errors.New(clientError(out, err))
	}
	// A value written another way than fail2ban holds it ("::ffff:192.0.2.6"
	// for the 192.0.2.6 a ban from here stores, "2001:DB8::7") matches
	// nothing as typed; it is asked again as the ban route writes it.
	if p, _ := banTarget(ip); strings.TrimSpace(out) == "0" && blockValue(p) != ip {
		if again, err := run(ctx, fail2banClient, "set", jail, "unbanip", blockValue(p)); err == nil {
			out = again
		}
	}
	// The client answers how many it released. 0 is an address the jail did
	// not hold, which is not a release to report as done.
	if strings.TrimSpace(out) == "0" {
		return out, fmt.Errorf("%s does not hold %s", jail, ip)
	}
	return out, nil
}

// Ban adds an address or a network to a jail, which is to say it installs a
// firewall drop for it.
//
// callerIP is why this takes an argument the unban does not: a ban is a deny
// rule wearing a different name, and banning the address you are connected
// from severs the session exactly the way an inbound deny would. A network
// that contains the caller is refused for the same reason.
func (s *Service) Ban(ctx context.Context, jail, ip, callerIP string) (string, error) {
	if err := writableJail(jail); err != nil {
		return "", err
	}
	p, err := banTarget(ip)
	if err != nil {
		return "", err
	}
	if err := refuseEveryoneOrLoopback(p, strings.TrimSpace(ip)); err != nil {
		return "", err
	}
	if caller, err := netip.ParseAddr(strings.TrimSpace(callerIP)); err == nil && p.Contains(caller.Unmap()) {
		what := "the address you are connected from"
		if p.Bits() < p.Addr().BitLen() {
			what = "a network that holds the address you are connected from, " + caller.Unmap().String()
		}
		return "", fmt.Errorf("%w: %s is %s, and a ban installs a firewall drop for it",
			ErrLockout, blockValue(p), what)
	}
	defer s.forgetFail2ban("")
	out, err := run(ctx, fail2banClient, "set", jail, "banip", blockValue(p))
	if err != nil {
		return out, errors.New(clientError(out, err))
	}
	return out, nil
}

// Everything below is jail control rather than jail reporting.
//
// A dashboard that can only unban one address at a time is a viewer with a
// button. The jail's own parameters — how many failures, in what window, for
// how long — are the knobs that decide whether fail2ban is doing anything at
// all, and they live in a file under /etc/fail2ban that is a different shape
// on every distribution. fail2ban-client can read and set them on the running
// server, which is both easier to get right and honest about what is in force
// now rather than what a file says.

// JailConfig is a jail's working parameters.
type JailConfig struct {
	Name string `json:"name"`
	// BanTime, FindTime are seconds. MaxRetry is a count. Together they are
	// the whole policy: this many failures inside this window earns this long
	// a ban.
	BanTime  int      `json:"banTime"`
	FindTime int      `json:"findTime"`
	MaxRetry int      `json:"maxRetry"`
	IgnoreIP []string `json:"ignoreIp"`
	Actions  []string `json:"actions"`
	Error    string   `json:"error,omitempty"`
}

func (s *Service) JailConfig(ctx context.Context, jail string) (*JailConfig, error) {
	if !jailNameRe.MatchString(jail) {
		return nil, fmt.Errorf("invalid jail name %q", jail)
	}
	cfg := &JailConfig{Name: jail, IgnoreIP: []string{}, Actions: []string{}}
	var failed string
	get := func(param string) string {
		out, err := run(ctx, fail2banClient, "get", jail, param)
		if err != nil {
			if failed == "" {
				failed = clientError(out, err)
			}
			return ""
		}
		return strings.TrimSpace(out)
	}
	cfg.BanTime = atoi(get("bantime"))
	cfg.FindTime = atoi(get("findtime"))
	cfg.MaxRetry = atoi(get("maxretry"))
	cfg.IgnoreIP = parseClientList(get("ignoreip"))
	// One comma-separated line under a heading, which the address-list
	// parser read as prose whenever a jail had more than one action.
	cfg.Actions = parseActionList(get("actions"))
	if cfg.MaxRetry == 0 && failed != "" {
		// Zeros in a form read as a policy; say the jail did not answer.
		cfg.Error = failed
	}
	return cfg, nil
}

// parseClientList reads a multi-valued answer out of fail2ban-client, which
// prints three different things depending on the version and on whether there
// is anything to print.
//
// Current fail2ban — 1.x, which is Debian 12, Ubuntu 24.04 and everything else
// shipping today — draws a tree under a heading:
//
//	These IP addresses/networks are ignored:
//	|- 127.0.0.0/8
//	`- 10.0.0.0/8
//
// with none, it answers in a sentence — `No IP address/network is ignored` —
// and for a single-valued list it prints a heading and bare lines. Older 0.x
// builds print a Python list, `['127.0.0.1/8', '::1']`, and older ones still a
// bare space-separated line. Reading the current format with the old parser
// turned the allowlist into eleven entries reading "These", "IP",
// "addresses/networks" — and an empty one into five entries beginning "No".
func parseClientList(out string) []string {
	out = strings.TrimSpace(out)
	items := []string{}
	if out == "" {
		return items
	}
	if strings.HasPrefix(out, "[") && strings.HasSuffix(out, "]") {
		inner := strings.TrimSuffix(strings.TrimPrefix(out, "["), "]")
		for _, part := range strings.Split(inner, ",") {
			part = strings.Trim(strings.TrimSpace(part), `'"`)
			if part != "" {
				items = append(items, part)
			}
		}
		return items
	}

	// A tree is unambiguous: take the branches and nothing else.
	if branches := treeBranches(out); len(branches) > 0 {
		return branches
	}

	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		// A heading names what follows and is not one of the values.
		if line == "" || strings.HasSuffix(line, ":") {
			continue
		}
		fields := strings.Fields(line)
		// The one remaining ambiguity is a bare line: an old build's
		// space-separated values, or the modern sentence saying there are
		// none. Every value here is an address, a network or a path; prose is
		// not, so a multi-word line counts only when every word looks like one.
		if len(fields) > 1 && !allAddressLike(fields) {
			continue
		}
		items = append(items, fields...)
	}
	return items
}

// treeBranches pulls the values out of fail2ban's `|-` / “ `- “ drawing.
func treeBranches(out string) []string {
	items := []string{}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		for _, prefix := range []string{"|- ", "`- ", "|-\t", "`-\t"} {
			if rest, ok := strings.CutPrefix(line, prefix); ok {
				if rest = strings.TrimSpace(rest); rest != "" {
					items = append(items, rest)
				}
				break
			}
		}
	}
	return items
}

// allAddressLike reports whether every token could be an address, a network or
// a path — which is to say, whether the line is data rather than a sentence.
func allAddressLike(fields []string) bool {
	for _, f := range fields {
		if !strings.ContainsAny(f, "./:") {
			return false
		}
	}
	return true
}

// jailParams is the closed set of parameters this dashboard will set, with
// the bounds each is allowed. Closed for the same reason the sshd list is:
// every entry is a command this code is willing to run against the running
// intrusion-prevention service.
var jailParams = map[string]struct{ min, max int }{
	"bantime":  {60, 31536000},
	"findtime": {30, 604800},
	"maxretry": {1, 100},
}

// SetJailParam changes one parameter. It is the single-value shorthand for
// SetJailParams, which is where the work is.
func (s *Service) SetJailParam(ctx context.Context, jail, param string, value int) (*JailParamResult, error) {
	return s.SetJailParams(ctx, jail, map[string]int{strings.ToLower(strings.TrimSpace(param)): value})
}

// There is deliberately no start/stop for a jail. fail2ban-client's status
// lists only the jails that are running, so a jail stopped from here would
// vanish from every listing with nothing left to start it again — a control
// that can only be used once is a trap, not a feature.

// IgnoreIP adds or removes an address from a jail's allowlist. This is the
// control an operator reaches for the moment they ban themselves, so it is
// worth having on the page rather than in a file.
func (s *Service) IgnoreIP(ctx context.Context, jail, ip string, add bool) (string, error) {
	if err := writableJail(jail); err != nil {
		return "", err
	}
	// A CIDR is as valid here as a single address, and is what somebody
	// allowlisting their office wants.
	if _, err := banTarget(ip); err != nil {
		return "", err
	}
	verb := "addignoreip"
	if !add {
		verb = "delignoreip"
	}
	defer s.forgetFail2ban(jail)
	// As typed or as listed: a removal has to name the entry exactly.
	out, err := run(ctx, fail2banClient, "set", jail, verb, strings.TrimSpace(ip))
	if err != nil {
		return out, errors.New(clientError(out, err))
	}
	// Written to disk as well, for the reason SetJailParams is: addignoreip
	// changes the running server and nothing else, so the allowlist somebody
	// adds after banning themselves is gone at the next restart — silently,
	// with the page still showing it. The list is read back rather than
	// computed here, because fail2ban is the one that knows what it now holds.
	cfg, cerr := s.JailConfig(ctx, jail)
	if cerr == nil && cfg.Error != "" {
		cerr = errors.New(cfg.Error)
	}
	if cerr != nil {
		return out, fmt.Errorf("applied to the running fail2ban, but its list could not be read back to write to disk, so it will be lost on restart: %w", cerr)
	}
	if _, perr := s.PersistJailValue(ctx, jail, "ignoreip", strings.Join(cfg.IgnoreIP, " ")); perr != nil {
		return out, fmt.Errorf("applied to the running fail2ban, but not written to disk, so it will be lost on restart: %w", perr)
	}
	return out, nil
}

// unbanBatch is how many addresses one start of the client releases.
const unbanBatch = 200

// UnbanAll releases every address a jail currently holds.
//
// `set <jail> unbanip --all` reads as the obvious call and is not one: the
// jail-level form takes `--all` as an address and releases nothing (Fail2Ban
// 1.1.1 answers 0), and the global `unban --all` empties every jail. The
// addresses are released by name instead, many to a call — `unbanip` has
// taken several since 0.10 — so a jail holding two thousand is ten starts of
// the client rather than two thousand. The list comes from our own parse of
// the jail's status, so nothing free-form reaches the client.
func (s *Service) UnbanAll(ctx context.Context, jail string) (int, error) {
	if err := writableJail(jail); err != nil {
		return 0, err
	}
	defer s.forgetFail2ban("")
	unbanned := 0
	for round := 0; round < 50; round++ {
		status, err := s.jailStatus(ctx, jail)
		if err != nil {
			return unbanned, err
		}
		var batch []string
		for _, ip := range status.BannedIPs {
			if p, ok := refusedPrefix(ip); ok {
				batch = append(batch, blockValue(p))
			}
		}
		if len(batch) == 0 {
			return unbanned, nil
		}
		released := 0
		for start := 0; start < len(batch); start += unbanBatch {
			end := min(start+unbanBatch, len(batch))
			out, err := run(ctx, fail2banClient, append([]string{"set", jail, "unbanip"}, batch[start:end]...)...)
			if err != nil {
				return unbanned, errors.New(clientError(out, err))
			}
			released += atoi(lastLine(out))
		}
		unbanned += released
		if released == 0 || !status.BannedCapped {
			return unbanned, nil
		}
	}
	return unbanned, nil
}

// headLine is the first line of what a tool said.
func headLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return strings.TrimSpace(s[:i])
	}
	return s
}
