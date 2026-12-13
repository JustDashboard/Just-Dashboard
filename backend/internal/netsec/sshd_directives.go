package netsec

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// sshDirective describes one setting this page offers.
type sshDirective struct {
	Key      string
	Label    string
	Default  string
	LegalMax int
	LegalMin int
	Detail   string
	Risk     string
	Options  []string
	Kind     string
	Group    string
	// Legacy is the keyword an older sshd knows the same setting by. It is
	// read when the new one is absent and written when it is the only one
	// the installed sshd prints.
	Legacy string
	// Aliases maps a spelling sshd still prints onto the one this page's
	// control offers. They are the same setting; a value the dropdown has no
	// entry for renders as an empty control, which reads as "not set" for a
	// setting that very much is.
	Aliases map[string]string
}

// canonical folds a spelling sshd prints onto the one this page offers.
func (d sshDirective) canonical(value string) string {
	if to, ok := d.Aliases[strings.ToLower(strings.TrimSpace(value))]; ok {
		return to
	}
	return value
}

// readKey is the keyword this directive's value is read under, and whether
// the source has it at all.
func (d sshDirective) readKey(values map[string][]string) (string, bool) {
	if _, ok := values[d.Key]; ok {
		return d.Key, true
	}
	if d.Legacy != "" {
		if _, ok := values[d.Legacy]; ok {
			return d.Legacy, true
		}
	}
	return d.Key, false
}

// unprintedWhenUnset marks the directives `sshd -T` prints only when they are
// set: the account and group lists. Their absence says nothing about whether
// sshd understands them, and every OpenSSH this runs on does.
func (d sshDirective) unprintedWhenUnset() bool {
	return d.Kind == "list"
}

// The settings sections, in the page's order.
const (
	groupAuth     = "Authentication"
	groupAccess   = "Access"
	groupSessions = "Sessions"
	groupForward  = "Forwarding"
)

// sshDirectives is the closed set. Closed because every entry here becomes a
// line this dashboard is willing to write into sshd_config, and an open set
// would make this endpoint a config editor with extra steps — one that can
// take the machine off the network. UsePAM, ListenAddress and the key files
// are read and shown, never offered: each is a way to lose the machine with
// nothing gained from a web page.
var sshDirectives = []sshDirective{
	{
		Key: "passwordauthentication", Label: "Password authentication", Default: "yes", Group: groupAuth,
		Kind: "choice", Options: []string{"no", "yes"},
		Detail: "Whether a password alone is enough to get a shell.",
		Risk:   "With this on, your server's security is whatever the weakest password on it is. Keys cannot be guessed.",
	},
	{
		Key: "kbdinteractiveauthentication", Legacy: "challengeresponseauthentication",
		Label: "Keyboard-interactive", Default: "yes", Group: groupAuth,
		Kind: "choice", Options: []string{"no", "yes"},
		Detail: "Whether sshd may ask questions at login. With UsePAM on, PAM's question is the account's password, so this is a second way a password gets in.",
		Risk:   "On with UsePAM, password authentication off still accepts a password. Leave it on only for a second factor PAM asks for.",
	},
	{
		Key: "pubkeyauthentication", Label: "Public key authentication", Default: "yes", Group: groupAuth,
		Kind: "choice", Options: []string{"yes", "no"},
		Detail: "Whether keys are accepted. This is the way in that replaces passwords.",
		Risk:   "Turning this off with passwords already disabled leaves nobody a way in.",
	},
	{
		Key: "permitrootlogin", Label: "Root login", Default: "prohibit-password", Group: groupAuth,
		Kind: "choice", Options: []string{"no", "prohibit-password", "forced-commands-only", "yes"},
		// `sshd -T` on OpenSSH 9.9 — Ubuntu 25.04, which is to say a current
		// mainstream server — still prints the deprecated spelling for the
		// value the distributions actually ship as their default. The two are
		// the same setting.
		Aliases: map[string]string{"without-password": "prohibit-password"},
		Detail:  "Whether root may log in over SSH at all, and if so how.",
		Risk:    "\"yes\" lets every bot on the internet guess at the one account that already has full control. Every one of them tries root first.",
	},
	{
		Key: "permitemptypasswords", Label: "Empty passwords", Default: "no", Group: groupAuth,
		Kind: "choice", Options: []string{"no", "yes"},
		Detail: "Whether an account with a blank password may log in.",
		Risk:   "There is no legitimate reason for this on a server reachable from anywhere.",
	},
	{
		Key: "authenticationmethods", Label: "Required methods", Default: "any", Group: groupAuth,
		Kind:   "methods",
		Detail: "What a login has to pass, as lists of methods: \"publickey,keyboard-interactive\" asks for a key and then PAM's second factor. \"any\" accepts any one method that is on.",
		Risk:   "A list naming a method that is off can never be satisfied, and a server whose every list is like that lets nobody in.",
	},
	{
		Key: "maxauthtries", Label: "Attempts per connection", Default: "6", Group: groupAuth,
		LegalMin: 1, LegalMax: 100, Kind: "number",
		Detail: "How many guesses one connection gets before it is dropped.",
		Risk:   "The default of six lets a bot try six passwords per handshake instead of one. Below three, a client offering several keys can run out before it reaches the right one.",
	},
	{
		Key: "port", Label: "Port", Default: "22", Group: groupAccess,
		// Any port is as secure as any other. Moving off 22 removes the
		// background noise of untargeted scanning and nothing else, which is
		// worth saying rather than dressing up as hardening — so it is not
		// graded, only bounded. Several ports are several Port lines, and a
		// change keeps them all.
		LegalMin: 1, LegalMax: 65535,
		Kind: "ports", Detail: "Where sshd listens: one port, or several separated by spaces. Moving off 22 quiets the logs; it does not make the server harder to break into.",
		Risk: "Change this and the firewall must already allow the new port, or the next connection has nowhere to land.",
	},
	{
		Key: "allowusers", Label: "Only these accounts", Default: "", Group: groupAccess,
		Kind: "list", Detail: "Accounts that may log in, separated by spaces; user@host limits one to an address. Leave empty to allow every account that is otherwise permitted.",
		Risk: "An account left off this list cannot log in at all, however good its key is.",
	},
	{
		Key: "allowgroups", Label: "Only these groups", Default: "", Group: groupAccess,
		Kind: "list", Detail: "Groups whose members may log in, separated by spaces. Leave empty for no restriction.",
		Risk: "An account in none of these groups cannot log in at all.",
	},
	{
		Key: "denyusers", Label: "Never these accounts", Default: "", Group: groupAccess,
		Kind: "list", Detail: "Accounts that may never log in, separated by spaces. Checked before the allow lists.",
	},
	{
		Key: "denygroups", Label: "Never these groups", Default: "", Group: groupAccess,
		Kind: "list", Detail: "Groups whose members may never log in, separated by spaces.",
	},
	{
		Key: "logingracetime", Label: "Login grace time", Default: "120", Group: groupSessions,
		LegalMin: 0, LegalMax: 3600, Kind: "number",
		Detail: "Seconds an unauthenticated connection may stay open. 0 is no limit.",
		Risk:   "A long grace time lets a small number of connections hold every available slot.",
	},
	{
		Key: "maxstartups", Label: "Unauthenticated connections", Default: "10:30:100", Group: groupSessions,
		Kind:   "startups",
		Detail: "How many connections may wait to authenticate at once: start:rate:full drops rate% of new ones past start, and all of them past full.",
		Risk:   "Too low and a scan takes every slot, so a real login waits; too high and a flood of half-open logins costs memory.",
	},
	{
		Key: "clientaliveinterval", Label: "Idle check interval", Default: "0", Group: groupSessions,
		LegalMin: 0, LegalMax: 86400, Kind: "number",
		Detail: "Seconds between checks that a quiet session's client is still there. 0 never checks.",
		Risk:   "At zero, a session whose client vanished stays open indefinitely.",
	},
	{
		Key: "clientalivecountmax", Label: "Missed checks before closing", Default: "3", Group: groupSessions,
		LegalMin: 0, LegalMax: 100, Kind: "number",
		Detail: "How many idle checks may go unanswered before the session is closed.",
	},
	{
		Key: "maxsessions", Label: "Sessions per connection", Default: "10", Group: groupForward,
		// A multiplexed connection (ControlMaster) shares one login across its
		// sessions, so a bastion serving many people through one master
		// wants more and a hardened server fewer; neither is wrong.
		LegalMin: 1, LegalMax: 64, Kind: "number", Detail: "How many shells, forwards and file transfers one login may have open at once.",
		Risk: "Lowering it below what automation multiplexes over one connection makes the extra sessions fail with an error that does not mention this setting.",
	},
	{
		Key: "allowtcpforwarding", Label: "TCP forwarding", Default: "yes", Group: groupForward,
		// Not graded: a jump host exists to forward TCP, and "no" there takes
		// the host's one job away. Everywhere else it is the setting that
		// turns a stolen key into a tunnel into the internal network, which
		// is what the recommendation says. "local" is the middle answer for
		// a bastion: ProxyJump needs it, remote forwards (-R) do not.
		Kind: "choice", Options: []string{"no", "local", "remote", "all", "yes"},
		Detail: "Whether a login may open TCP tunnels through this server (ssh -L and -R, and ProxyJump).",
		Risk:   "With forwarding on, anyone holding a key can reach whatever this server can reach, from outside the firewall. A jump host needs yes or local; a server that is not one should say no.",
	},
	{
		Key: "gatewayports", Label: "Forwarded ports on all interfaces", Default: "no", Group: groupForward,
		Kind: "choice", Options: []string{"no", "clientspecified", "yes"},
		Detail: "Whether a port forwarded with -R listens on this server's public addresses or only on loopback.",
		Risk:   "With yes, a remote forward is open to the whole network instead of the one session that asked for it.",
	},
	{
		Key: "allowagentforwarding", Label: "Agent forwarding", Default: "yes", Group: groupForward,
		Kind: "choice", Options: []string{"no", "yes"},
		Detail: "Whether a login may use the SSH agent on the machine it came from, from this server.",
		Risk:   "Anyone with root here can use the forwarded agent to sign in as you elsewhere for as long as you are connected. ProxyJump reaches the same hosts without lending out the agent.",
	},
	{
		Key: "permittunnel", Label: "Tunnel devices", Default: "no", Group: groupForward,
		Kind: "choice", Options: []string{"no", "point-to-point", "ethernet", "yes"},
		Detail: "Whether a login may create a tun or tap device on this server, which is a VPN over SSH.",
		Risk:   "A tunnel device puts the client on this server's network at layer 3 or 2, past anything that filters TCP forwards.",
	},
	{
		Key: "x11forwarding", Label: "X11 forwarding", Default: "no", Group: groupForward,
		Kind: "choice", Options: []string{"no", "yes"},
		Detail: "Lets a remote session open windows on your desktop.",
		Risk:   "Rarely wanted on a server, and it widens what a compromised session can reach.",
	},
}

func sshDirectiveFor(key string) (sshDirective, bool) {
	key = strings.ToLower(strings.TrimSpace(key))
	for _, d := range sshDirectives {
		if d.Key == key || (d.Legacy != "" && d.Legacy == key) {
			return d, true
		}
	}
	return sshDirective{}, false
}

var (
	sshValueRe = regexp.MustCompile(`^[A-Za-z0-9._:/@,\-]{1,64}$`)
	// A list of accounts needs spaces, which the scalar pattern refuses on
	// purpose. Names are checked individually rather than the whole line
	// being loosened. user@host is AllowUsers' own form; the host part may
	// be an address, a CIDR or a name.
	sshUserRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,32}(@[A-Za-z0-9._:/\-]{1,64})?$`)
	// AuthenticationMethods' methods, with keyboard-interactive's PAM or BSD
	// device named the way sshd accepts it.
	sshMethodRe   = regexp.MustCompile(`^(publickey|password|hostbased|gssapi-with-mic|keyboard-interactive(:(pam|bsdauth))?)$`)
	sshStartupsRe = regexp.MustCompile(`^([0-9]{1,5})(:([0-9]{1,3}):([0-9]{1,5}))?$`)
)

// validateSSHValue keeps a directive to the values its own control offers. A
// number is bounded generously — the recommendation is stricter than what is
// allowed, because refusing a legal setting because we would not have chosen
// it is not this endpoint's job.
func validateSSHValue(def sshDirective, value string) error {
	// A newline inside a value would put a directive of the caller's choosing
	// into sshd_config on the line after this one. Fields would happily split
	// on it, so it is refused explicitly rather than normalised away.
	if strings.ContainsAny(value, "\n\r") {
		return fmt.Errorf("%s must be a single line", def.Label)
	}
	switch def.Kind {
	case "list":
		// An empty list means "no restriction", which is expressed by
		// removing the directive rather than by writing an empty one — sshd
		// refuses a keyword with no argument.
		if value == "" {
			return nil
		}
		fields := strings.Fields(value)
		if len(fields) > 64 {
			return fmt.Errorf("%s: too many names", def.Label)
		}
		for _, name := range fields {
			if !sshUserRe.MatchString(name) || (strings.HasSuffix(def.Key, "groups") && strings.Contains(name, "@")) {
				return fmt.Errorf("%q is not a valid name for %s", name, def.Label)
			}
		}
		return nil
	case "ports":
		fields := strings.Fields(value)
		if len(fields) == 0 || len(fields) > 8 {
			return fmt.Errorf("%s takes between one and eight ports", def.Label)
		}
		seen := map[int]bool{}
		for _, f := range fields {
			n, err := strconv.Atoi(f)
			if err != nil || n < def.LegalMin || n > def.LegalMax {
				return fmt.Errorf("%s must be between %d and %d", def.Label, def.LegalMin, def.LegalMax)
			}
			if seen[n] {
				return fmt.Errorf("%s names %d twice", def.Label, n)
			}
			seen[n] = true
		}
		return nil
	case "methods":
		return validateMethods(value)
	case "startups":
		m := sshStartupsRe.FindStringSubmatch(value)
		if m == nil {
			return fmt.Errorf("%s is a number, or start:rate:full", def.Label)
		}
		start, _ := strconv.Atoi(m[1])
		if start < 1 {
			return fmt.Errorf("%s must allow at least one connection", def.Label)
		}
		if m[2] != "" {
			rate, _ := strconv.Atoi(m[3])
			full, _ := strconv.Atoi(m[4])
			if rate < 1 || rate > 100 || full < start {
				return fmt.Errorf("%s: rate is 1 to 100 and full is at least start", def.Label)
			}
		}
		return nil
	case "number":
		n, err := strconv.Atoi(value)
		if err != nil {
			return fmt.Errorf("%s must be a number", def.Label)
		}
		lo, hi := 0, 86400
		if def.LegalMin > 0 || def.LegalMax > 0 {
			lo, hi = def.LegalMin, def.LegalMax
		}
		if n < lo || n > hi {
			return fmt.Errorf("%s must be between %d and %d", def.Label, lo, hi)
		}
		return nil
	}
	for _, opt := range def.Options {
		if value == opt {
			return nil
		}
	}
	return fmt.Errorf("%s must be one of %s", def.Label, strings.Join(def.Options, ", "))
}

// validateMethods checks AuthenticationMethods: "any", or up to eight lists of
// comma-joined methods, no method twice in one list.
func validateMethods(value string) error {
	if value == "any" {
		return nil
	}
	lists := strings.Fields(value)
	if len(lists) == 0 || len(lists) > 8 {
		return fmt.Errorf("required methods are \"any\" or between one and eight lists")
	}
	for _, list := range lists {
		seen := map[string]bool{}
		for _, m := range strings.Split(list, ",") {
			if !sshMethodRe.MatchString(m) {
				return fmt.Errorf("%q is not an authentication method sshd knows", m)
			}
			if seen[m] {
				return fmt.Errorf("%q appears twice in %q", m, list)
			}
			seen[m] = true
		}
	}
	return nil
}

// canonicalDirective restores sshd's own capitalisation. sshd does not care,
// and a file where half the lines are lowercase reads as damaged.
func canonicalDirective(key string) string {
	for _, name := range []string{
		"PermitRootLogin", "PasswordAuthentication", "PubkeyAuthentication",
		"PermitEmptyPasswords", "X11Forwarding", "MaxAuthTries", "LoginGraceTime",
		"ClientAliveInterval", "ClientAliveCountMax", "Port", "AllowUsers", "DenyUsers",
		"AllowGroups", "DenyGroups", "AllowTcpForwarding", "GatewayPorts",
		"AllowAgentForwarding", "PermitTunnel", "MaxSessions", "MaxStartups",
		"KbdInteractiveAuthentication", "ChallengeResponseAuthentication",
		"AuthenticationMethods", "PerSourcePenalties",
	} {
		if strings.EqualFold(name, key) {
			return name
		}
	}
	return key
}
