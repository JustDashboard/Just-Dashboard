package netsec

import (
	"bufio"
	"bytes"
	"context"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// SSH is where a single-server operator is actually attacked.
//
// Every panel in this class shows the firewall and stops. The firewall decides
// who may knock; sshd decides what happens next, and its defaults are a
// compromise struck for compatibility across twenty years of clients rather
// than for a machine sitting on a public address. The three settings that
// matter — root login, password authentication and empty passwords — are one
// line each in a file nobody opens, and the difference between them being
// right and wrong is the difference between a bot wasting its time and a bot
// getting in.
//
// So this reads the *effective* configuration rather than the file: `sshd -T`
// resolves includes, defaults and the values sshd will really use, and a file
// that sets PasswordAuthentication twice does not read the way it looks.

// SSHDConfig is the running SSH server's configuration as it will behave.
type SSHDConfig struct {
	Available bool `json:"available"`
	// Source says where the answer came from, because the two are not equally
	// trustworthy: "sshd -T" is what the daemon computed, a file path is our
	// own reading of it.
	Source string `json:"source"`
	// ConfigFile is the main file sshd reads on this host: /etc/ssh/sshd_config,
	// or openSUSE's vendor /usr/etc/ssh/sshd_config where /etc has none.
	ConfigFile string `json:"configFile,omitempty"`
	// Settings are the ones worth a control, each with what it is set to,
	// what it should be, and why. Only the directives the installed sshd
	// understands are here.
	Settings []SSHSetting `json:"settings"`
	Ports    []string     `json:"ports"`
	// ManagedFile is where a change would be written. Naming it up front is
	// the difference between a settings page and an unmarked edit of a file
	// somebody else may be managing.
	ManagedFile string `json:"managedFile,omitempty"`
	// LegacyFile is the drop-in 0.9.2 and earlier wrote, when it is still
	// there: the next change moves its lines into ManagedFile and removes it,
	// and the review says so.
	LegacyFile string `json:"legacyFile,omitempty"`
	// KeyedAccounts is who could still get in with password authentication
	// switched off, with every key each one holds. Turning passwords off with
	// this list empty is a lockout, and it is the commonest way people lock
	// themselves out of a server.
	KeyedAccounts []KeyedAccount `json:"keyedAccounts"`
	// KeySources says where those keys were looked for.
	KeySources SSHKeySources `json:"keySources"`
	// loginAccounts are the accounts with a login shell, nil when the
	// account files could not be read or are not all there is. Only the
	// lockout guard reads them.
	loginAccounts []loginAccount
	// accountsElsewhere is a source of accounts or groups besides the local
	// files (accountsElsewhere): the allow and deny lists are not judged
	// there, and the apply says so. Keys still are, by the local files, which
	// errs toward refusing and is what the page says.
	accountsElsewhere string
	// HasMatchBlocks warns that some of these values are overridden for some
	// users; MatchBlocks says which and where.
	HasMatchBlocks bool       `json:"hasMatchBlocks"`
	MatchBlocks    []SSHMatch `json:"matchBlocks,omitempty"`
	// Socket is a systemd socket unit holding SSH's listener. Where one is
	// active it owns the port and sshd_config's does nothing, which is the
	// difference between the port control working and reporting success while
	// changing nothing.
	Socket SSHSocket `json:"socket"`
	// Facts are directives the page reads and does not offer to change.
	Facts SSHFacts `json:"facts"`
	// Service is the unit that runs sshd and whether it is running.
	Service *SSHService `json:"service,omitempty"`
	// Version is the OpenSSH release, as sshd prints it.
	Version string `json:"version,omitempty"`
	// HostKeys are the server's own public keys.
	HostKeys []HostKey `json:"hostKeys,omitempty"`
	// Invalid is sshd's own message when it refuses the configuration, so
	// the page can show it while the reader fixes it.
	Invalid string `json:"invalid,omitempty"`
	// Install says how to install an SSH server on this distribution, when
	// there is none.
	Install *SSHInstall `json:"install,omitempty"`
	Error   string      `json:"error,omitempty"`
}

// SSHSetting is one directive, carrying the reasoning next to the value the
// same way a Docker finding does.
type SSHSetting struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Value   string   `json:"value"`
	Detail  string   `json:"detail"`
	Risk    string   `json:"risk,omitempty"`
	Options []string `json:"options,omitempty"`
	// Kind is "choice" for a fixed set, "number" for a bounded integer,
	// "list" for account or group names, "ports" for one or more ports,
	// "methods" for AuthenticationMethods and "startups" for MaxStartups, so
	// the UI knows which control to draw.
	Kind string `json:"kind"`
	// Group is the settings section the directive belongs to.
	Group string `json:"group"`
	// Default is sshd's own value when nothing sets it.
	Default string `json:"default"`
	// Origin is the file that sets the value sshd uses, and OriginLine its
	// line; empty when the value is sshd's default.
	Origin     string `json:"origin,omitempty"`
	OriginLine int    `json:"originLine,omitempty"`
	// keyword is what the installed sshd calls it, which is what a change
	// writes: ChallengeResponseAuthentication on an sshd that knows no other.
	keyword string
}

// SSHFacts are what sshd does that the page reads but does not offer to
// change: changing them from a web page is a way to lose the machine with
// nothing gained.
type SSHFacts struct {
	// UsePAM decides whether keyboard-interactive asks for the account's
	// password, which makes it a second way a password gets in.
	UsePAM string `json:"usePam,omitempty"`
	// ListenAddresses are where sshd binds, when it binds itself.
	ListenAddresses []string `json:"listenAddresses,omitempty"`
}

// SSHInstall is the package that brings sshd on this distribution.
type SSHInstall struct {
	Distribution string `json:"distribution,omitempty"`
	Package      string `json:"package"`
	Command      string `json:"command"`
}

// sshdCandidates are where sshd lives. The binary is in sbin, which is not on
// this process's PATH, and nsenter resolves the name with the PATH it inherits
// rather than the host's — so the absolute paths are tried first and the bare
// name is the fallback for a host that keeps it somewhere else. Arch installs
// it in /usr/bin, which /usr/sbin points at there, but not on every merged-usr
// host.
var sshdCandidates = []string{"/usr/sbin/sshd", "/sbin/sshd", "/usr/bin/sshd", "/usr/local/sbin/sshd", "sshd"}

// sshdBinary finds sshd on the host. Only the host's: the dashboard's own image
// carrying an sshd would say nothing about the server.
var sshdBinary = func() (string, bool) {
	for _, c := range sshdCandidates {
		if filepath.IsAbs(c) {
			if sshdHost.exists(c) {
				return c, true
			}
			continue
		}
		if hostexec.AvailableOnHost(c) {
			return c, true
		}
	}
	return "", false
}

// sshConfigDir is the host's SSH configuration directory. The container mounts
// the host's /etc at the same path, so this is the real one.
const sshConfigDir = "/etc/ssh"

// managedDropIn is where this dashboard writes. A separate file rather than
// edits scattered through sshd_config: it can be read, diffed and deleted as
// one thing, and it says plainly which lines came from here. It is named to
// sort before every drop-in a distribution or cloud-init ships (50-cloud-init,
// 50-redhat, 40-redhat-crypto…), because sshd keeps the first value it reads.
const managedDropIn = "00-just-dashboard.conf"

// legacyDropIn is where 0.9.2 and earlier wrote. It sorted last, so a
// cloud-init drop-in setting the same keyword beat it; a change moves its
// lines into managedDropIn and removes it.
const legacyDropIn = "99-just-dashboard.conf"

// sshdDump runs `sshd -T` and says why it could not, when it could not.
var sshdDump = func(ctx context.Context, bin string, args ...string) (string, string, bool) {
	runCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := hostexec.CommandOnHost(runCtx, bin, append([]string{"-T"}, args...)...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", msg, false
	}
	return stdout.String(), "", true
}

// privsepRe is the one refusal of `sshd -T` and `sshd -t` that is about the
// machine and not the configuration: OpenSSH before 10 checks that its
// privilege-separation directory exists, and Debian and Ubuntu create it only
// when ssh.service starts. A stopped sshd, or Ubuntu's socket before its first
// connection, made every read fall back to the file and every apply fail as
// "rejected".
var privsepRe = regexp.MustCompile(`Missing privilege separation directory: (/(?:var/)?run/sshd)\b`)

// ensurePrivsep creates the directory the message names, as the unit's
// RuntimeDirectory would, and reports whether it did.
var ensurePrivsep = func(ctx context.Context, msg string) bool {
	m := privsepRe.FindStringSubmatch(msg)
	if m == nil {
		return false
	}
	runCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return hostexec.CommandOnHost(runCtx, "mkdir", "-p", "-m", "0755", m[1]).Run() == nil
}

// SSHDStatus reads the effective configuration: what every caller that needs
// sshd's port or its lockout facts reads.
func (s *Service) SSHDStatus(ctx context.Context) *SSHDConfig {
	return readSSHD(ctx, sshdHost, false)
}

// SSHDView is SSHDStatus with what only the SSH page reads: the unit and
// whether it runs, the version, the host keys and sshd's verdict on its
// configuration.
func (s *Service) SSHDView(ctx context.Context) *SSHDConfig {
	return readSSHD(ctx, sshdHost, true)
}

func readSSHD(ctx context.Context, h sshHost, view bool) *SSHDConfig {
	cfg := &SSHDConfig{Settings: []SSHSetting{}, Ports: []string{}, KeyedAccounts: []KeyedAccount{}, KeySources: SSHKeySources{Files: []string{}}}
	bin, ok := sshdBinary()
	cfg.ConfigFile = h.mainConfig()
	if !ok && !h.exists(cfg.ConfigFile) {
		if view {
			cfg.Install = sshInstallHint(h)
		}
		return cfg
	}
	cfg.Available = true

	var values map[string][]string
	var refused string
	if ok {
		out, msg, ran := sshdDump(ctx, bin)
		if !ran && ensurePrivsep(ctx, msg) {
			out, msg, ran = sshdDump(ctx, bin)
		}
		if ran {
			values = parseSSHDDump(out)
			cfg.Source = bin + " -T"
		} else {
			refused = msg
		}
	}
	// The files are read whichever source supplied the values: they say
	// where each value was set and which blocks are conditional, which
	// `sshd -T` does not.
	tree, err := h.readTree(cfg.ConfigFile, nil)
	if values == nil {
		// sshd -T needs root and a valid config; neither is guaranteed. The
		// file is a worse answer — it does not resolve defaults — but it is
		// an answer, and saying which one this is matters more than hiding it.
		if err != nil {
			cfg.Error = err.Error()
			return cfg
		}
		values = tree.flat()
		cfg.Source = cfg.ConfigFile
		if refused != "" && ok {
			// sshd would not read it: say why in its own words, so the page
			// can show the line to fix while still offering the controls.
			cfg.Invalid = clipText(refused, 600)
		}
	}
	if tree != nil {
		cfg.MatchBlocks = tree.Matches
		cfg.HasMatchBlocks = len(tree.Matches) > 0
	}

	cfg.Socket = readSSHSocket(ctx)
	cfg.Ports = values["port"]
	if len(cfg.Ports) == 0 {
		cfg.Ports = []string{"22"}
	}
	// The socket's port is the one connections actually arrive on.
	if len(cfg.Socket.Ports) > 0 {
		cfg.Ports = cfg.Socket.Ports
	}
	fromDump := strings.HasSuffix(cfg.Source, " -T")
	for _, def := range sshDirectives {
		key, present := def.readKey(values)
		if fromDump && !present && !def.unprintedWhenUnset() {
			// The installed sshd does not know this directive: offering it
			// would write a line that stops sshd from starting.
			continue
		}
		value := def.canonical(first(values[key], def.Default))
		switch def.Kind {
		case "list":
			// sshd accumulates these across every line that sets them, so the
			// first value alone would silently hide the rest.
			value = strings.Join(strings.Fields(strings.Join(values[key], " ")), " ")
		case "ports":
			value = strings.Join(cfg.Ports, " ")
		}
		setting := SSHSetting{
			Key: def.Key, Label: def.Label, Value: value, Default: def.Default,
			Detail: def.Detail, Risk: def.Risk, Options: def.Options, Kind: def.Kind, Group: def.Group,
			keyword: key,
		}
		if tree != nil {
			if v, ok := tree.first(def.Key); ok {
				setting.Origin, setting.OriginLine = v.File, v.Line
			}
		}
		cfg.Settings = append(cfg.Settings, setting)
	}
	cfg.Facts = SSHFacts{UsePAM: first(values["usepam"], "no"), ListenAddresses: values["listenaddress"]}

	cfg.ManagedFile = filepath.Join(sshConfigDir, "sshd_config.d", managedDropIn)
	if tree == nil || !tree.IncludesDropIns {
		cfg.ManagedFile = cfg.ConfigFile
	} else if legacy := filepath.Join(filepath.Dir(cfg.ManagedFile), legacyDropIn); h.exists(legacy) {
		cfg.LegacyFile = legacy
	}

	cfg.KeySources.Files = keyFilePatterns(values)
	if cmd := first(values["authorizedkeyscommand"], "none"); !strings.EqualFold(cmd, "none") {
		cfg.KeySources.Command = clipText(cmd, 200)
		cfg.KeySources.Partial = commandIsPartial(cmd)
	}
	cfg.accountsElsewhere = accountsElsewhere(h)
	if f, err := os.Open(h.path("/etc/passwd")); err == nil {
		cfg.KeyedAccounts, cfg.KeySources.Unreadable = keyedAccountsFrom(f, cfg.KeySources.Files, h.path)
		f.Close()
		cfg.loginAccounts = addGroups(h, cfg.KeyedAccounts)
	}

	if view {
		cfg.Service = readSSHService(ctx)
		cfg.Version = sshdVersion(ctx, bin)
		cfg.HostKeys = readHostKeys(values["hostkey"], h.path)
		if cfg.Invalid == "" && ok && fromDump {
			// `sshd -T` reads the files without every check `-t` makes (a
			// host key it cannot load, a bad Match): ask the stricter one.
			if valid, msg := sshdTest(ctx); !valid && !privsepRe.MatchString(msg) {
				cfg.Invalid = clipText(msg, 600)
			}
		}
	}
	return cfg
}

// keyFilePatterns are AuthorizedKeysFile's patterns, as sshd -T prints them on
// one line or the first line of the files sets them.
func keyFilePatterns(values map[string][]string) []string {
	raw := values["authorizedkeysfile"]
	if len(raw) == 0 {
		return append([]string{}, defaultAuthorizedKeysFiles...)
	}
	// The first line that sets it decides it, as for any keyword sshd does
	// not add up: read from the files, a second line is one sshd ignores.
	return strings.Fields(raw[0])
}

// addGroups fills each keyed account's groups, for AllowGroups and DenyGroups,
// and returns every account whose shell lets it log in: who the allow and deny
// lists could still let in by any method. nil when the account files cannot be
// read, which leaves that question unanswered rather than answered "nobody".
func addGroups(h sshHost, accounts []KeyedAccount) []loginAccount {
	g, err := os.Open(h.path("/etc/group"))
	if err != nil {
		return nil
	}
	members, byGID := groupMembers(g)
	g.Close()
	p, err := os.Open(h.path("/etc/passwd"))
	if err != nil {
		return nil
	}
	entries := parsePasswd(p)
	p.Close()
	gids := map[string]string{}
	for _, e := range entries {
		gids[e.User] = e.GID
	}
	memberOf := map[string][]string{}
	for group, users := range members {
		for _, u := range users {
			memberOf[u] = append(memberOf[u], group)
		}
	}
	groupsOf := func(user string) []string {
		groups := append([]string{}, memberOf[user]...)
		if name, ok := byGID[gids[user]]; ok {
			groups = append(groups, name)
		}
		sort.Strings(groups)
		return dedupe(groups)
	}
	for i := range accounts {
		accounts[i].Groups = groupsOf(accounts[i].User)
	}
	if accountsElsewhere(h) != "" {
		return nil
	}
	logins := []loginAccount{}
	for _, e := range entries {
		if loginShell(e.Shell) {
			logins = append(logins, loginAccount{User: e.User, Groups: groupsOf(e.User)})
		}
	}
	return logins
}

// accountsElsewhere names a source of accounts or groups other than the
// local files, by nsswitch.conf's passwd and group lines, or "" where those
// files are all there is. A host that also takes them from sssd, LDAP,
// winbind or NIS logs people in as accounts, and puts accounts in groups,
// that no local file lists: a list judged by the local files alone is a
// guess there. No nsswitch.conf is glibc's own default, the local
// files.
func accountsElsewhere(h sshHost) string {
	data, err := os.ReadFile(h.path("/etc/nsswitch.conf"))
	if err != nil {
		if os.IsNotExist(err) {
			return ""
		}
		return "the sources nsswitch.conf names (it could not be read)"
	}
	for _, line := range strings.Split(string(data), "\n") {
		line, _, _ = strings.Cut(line, "#")
		key, sources, ok := strings.Cut(line, ":")
		if key = strings.TrimSpace(key); !ok || (key != "passwd" && key != "group") {
			continue
		}
		inAction := false
		for _, src := range strings.Fields(sources) {
			// [NOTFOUND=return] and the like are actions, not sources.
			if strings.HasPrefix(src, "[") {
				inAction = true
			}
			if inAction {
				inAction = !strings.HasSuffix(src, "]")
				continue
			}
			switch src {
			case "files", "compat", "systemd", "altfiles", "usrfiles":
			default:
				return src
			}
		}
	}
	return ""
}

// loginAccount is an account whose shell lets it log in, with its groups.
type loginAccount struct {
	User   string
	Groups []string
}

func dedupe(in []string) []string {
	out := in[:0]
	for i, s := range in {
		if i > 0 && in[i-1] == s {
			continue
		}
		out = append(out, s)
	}
	return out
}

var sshdVersionRe = regexp.MustCompile(`OpenSSH_[0-9]+\.[0-9]+(?:p[0-9]+)?`)

// sshdVersion asks sshd for its release. `-V` arrived in OpenSSH 9.x; an older
// sshd refuses the flag and prints its version in the usage that follows,
// which is read the same way.
func sshdVersion(ctx context.Context, bin string) string {
	if bin == "" {
		return ""
	}
	runCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, _ := hostexec.CommandOnHost(runCtx, bin, "-V").CombinedOutput()
	return parseSSHDVersion(string(out))
}

func parseSSHDVersion(out string) string {
	return sshdVersionRe.FindString(out)
}

// sshInstallHint names the package that brings sshd, from the host's
// os-release (a test's host has its own under its root).
func sshInstallHint(h sshHost) *SSHInstall {
	if h.root == "" {
		return sshInstallFor(readOSRelease())
	}
	return sshInstallFor(readOSReleaseUnder(h.root))
}

func sshInstallFor(r osRelease) *SSHInstall {
	switch {
	case r.is("arch"):
		return &SSHInstall{Distribution: r.pretty, Package: "openssh", Command: "pacman -S openssh"}
	case r.is("debian", "ubuntu"):
		return &SSHInstall{Distribution: r.pretty, Package: "openssh-server", Command: "apt install openssh-server"}
	case r.is("suse", "opensuse") || strings.HasPrefix(r.id, "opensuse"):
		return &SSHInstall{Distribution: r.pretty, Package: "openssh-server", Command: "zypper install openssh-server"}
	case r.is("rhel", "fedora", "centos"):
		return &SSHInstall{Distribution: r.pretty, Package: "openssh-server", Command: "dnf install openssh-server"}
	}
	return nil
}

func first(values []string, fallback string) string {
	if len(values) == 0 {
		return fallback
	}
	return values[0]
}

// parseSSHDDump reads `sshd -T`, whose output is one lowercase directive per
// line. Repeated keys accumulate in order — port and hostkey are the usual
// ones — so the value is a slice and callers take the first.
func parseSSHDDump(out string) map[string][]string {
	values := map[string][]string{}
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, " ")
		if !ok {
			continue
		}
		key = strings.ToLower(key)
		values[key] = append(values[key], strings.TrimSpace(value))
	}
	return values
}

// parseSSHDFiles reads sshd_config in dir and whatever it includes, for a
// caller that has only a directory.
//
// Two things about sshd's own semantics are load-bearing and get read
// backwards by anyone parsing this file as if it were an ini: the **first**
// value for a keyword wins, not the last, and everything after a Match block
// applies conditionally. So an earlier value is never overwritten, and a Match
// ends the file as far as this reader is concerned — with the fact reported,
// because "there are conditional overrides" is information, not something to
// silently drop.
func parseSSHDFiles(dir string) (map[string][]string, bool, error) {
	t, err := sshHost{}.readTree(filepath.Join(dir, "sshd_config"), nil)
	if err != nil {
		return nil, false, err
	}
	return t.flat(), len(t.Matches) > 0, nil
}

// includesDropIns reports whether sshd_config pulls in sshd_config.d at all.
// Where it sits is the plan's question: it reads the files as sshd will and
// refuses a value some earlier line would beat.
func includesDropIns(dir string) bool {
	t, err := sshHost{}.readTree(filepath.Join(dir, "sshd_config"), nil)
	return err == nil && t.IncludesDropIns
}
