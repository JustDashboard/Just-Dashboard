// Package config resolves the dashboard's settings from the environment once
// at boot (Load): each JD_* variable with its default and bounds, the VPSD_*
// name an older install still carries (Env), and the refusals to start (no
// allowlist, or one that admits every address, on an address that is not
// loopback; a malformed value). It only reads: changing a setting from the
// page is selfcfg's. The settings are listed in docs/guides/configuration.md.
package config

import (
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/metrics"
	"github.com/Wayy01/Just-Dashboard/backend/internal/remotedesk"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// Config is resolved once at boot from the environment. Every configurable
// field that weakens the security posture (such as the allowlist or TLS)
// fails closed: the zero value is the restrictive one.
type Config struct {
	Addr           string
	DataDir        string
	MasterKeyHex   string
	TrustedProxies []*net.IPNet
	AllowedCIDRs   []*net.IPNet
	AllowedOrigins []string
	SessionTTL     time.Duration
	IdleTTL        time.Duration
	DockerHost     string
	// Site and TLSMode describe how the proxy in front of this process is
	// reached. This process never binds them — the Compose stack keeps it on
	// loopback (invariant 7) — but it is the half of the stack that can run
	// `tailscale cert` on the host, and it is what the settings page reports
	// the address from.
	Site           string
	TLSMode        string
	TerminalEnable bool
	AgentMode      bool
	// RemoteDesktopBridge is a Moonlight Web stream bridge on another
	// machine, as host:port on the tailnet, in place of the container this
	// server would run. Empty is the normal case. Remote Desktop's picture
	// always passes through the bridge, so one near the browser and the
	// computer spares them the trip to this server and back.
	RemoteDesktopBridge string
	// Require2FA makes an authenticator mandatory for every account: a
	// password-only session then reaches nothing but the enrolment routes.
	//
	// It used to be unconditional, and the reasoning was sound for the install
	// this product was first written for. It is wrong for the one it is
	// actually installed into: a dashboard reachable only over a tailnet or an
	// ssh tunnel already sits behind an authenticated network, and forcing an
	// authenticator app onto a single operator setting up their own server was
	// turning the first ninety seconds of the product into a chore that could
	// not be skipped. Enrolment is still offered, still encouraged, and can be
	// made compulsory again by setting this — but the default no longer
	// decides on the operator's behalf.
	Require2FA    bool
	TerminalShell string
	TerminalUser  string
	FileRoots     []string
	LogRoots      []string
	NginxDir      string
	WakeSocketDir string
	CaddyFile     string
	// IngressContainer names the Caddy container deployment domains are
	// served through when discovery cannot choose it: one bound to a single
	// address rather than every address, or an isolated acceptance stack's
	// ingress on loopback. Empty discovers the public one.
	IngressContainer string
	ComposeRoots     []string
	GitRoots         []string
	DeployRoots      []string
	DeployHeavySlots int
	DeployLightSlots int
	DeployLeaseTTL   time.Duration
	BackupLocalDir   string
	// DBUploadMaxMB is the most one uploaded import file or database dump may
	// hold, in MiB.
	DBUploadMaxMB int
	Dev           bool

	// MetricsInterval is how often the backend samples the host into its
	// own history, independently of any browser. MetricsRetention of 0
	// turns that recording off; the live charts still work, they just have
	// nothing to show for the time nobody was watching.
	MetricsInterval  time.Duration
	MetricsRetention time.Duration

	// DeployHistoryRuns is how many of an environment's newest deployment
	// runs keep everything they printed; an older one keeps the end of it and
	// the rest of its record. 0 keeps every run whole.
	DeployHistoryRuns int
	// FileVersions is how many earlier contents the Files page keeps of each
	// file the dashboard saves over (JD_FILE_VERSIONS, 0 turns it off), and
	// FileVersionsMB what they may hold in all (JD_FILE_VERSIONS_MB).
	FileVersions   int
	FileVersionsMB int

	// UpdateCheck is whether the dashboard may ask the repository whether a
	// newer version exists. Turning it off leaves the compiled-in changelog
	// readable. Deployment branch monitoring uses separate Git connections
	// and is independent of update discovery.
	UpdateCheck bool
	// UpdateRepo is the GitHub repository releases are read from, as
	// owner/name. A fork sets it and starts describing its own releases.
	UpdateRepo string
	// UpdateBranch is the ref the changelog is read from and the checkout is
	// fast-forwarded to.
	UpdateBranch string
	// UpdateDir is the checkout this dashboard was installed from. Empty is
	// the normal case: it is discovered by asking Docker where this stack was
	// deployed from, which is a fact nobody has to keep in step with reality.
	UpdateDir string

	// AccountURL is the site this install may link to, as a bare origin, and
	// AccountLink whether linking to it is permitted at all. Off, the Settings
	// page offers nothing, the installer does not ask, the terminal command
	// refuses, and a link already made goes quiet. Linking is something an
	// operator does; this is how an operator who never wants it makes sure of
	// that.
	AccountURL  string
	AccountLink bool

	// UsagePing is whether this install may ever send the optional daily count
	// to AccountURL. On, an administrator is still asked first and nothing goes
	// until they say yes; off, nobody is asked and nothing is ever sent.
	UsagePing bool

	// AppDomains is JD_APP_DOMAINS: whether this server may hold an app
	// domain, <app>.<handle>.<zone>, through its account link. On, nothing
	// happens until an administrator claims a handle; off, the offer is
	// gone, nothing about domains is ever sent to the site and no wildcard
	// is issued for one. A handle already held is left as it is on the site.
	AppDomains bool

	// HubLink is whether this server may be connected to a Just Hub on its
	// tailnet. Off, there is no discovery answer, no connect and no terminal
	// command, and a link already made stays stored but idle. Independent of
	// AccountLink.
	HubLink bool
	// HubLinkTestOrigin is JD_HUB_LINK_TEST_ORIGIN: one loopback origin a test
	// harness runs a hub at, which is accepted without the tailnet rule. It is
	// for tests only and is documented nowhere an operator would copy it from.
	HubLinkTestOrigin string
	// HubSignIn is JD_HUB_SIGNIN, the operator's switch for hub sign-in
	// (hub-link-protocol.md section 9): a Just Hub this server is linked to
	// may open a session for an account that opted in, without this server's
	// own second factor. Off by default; it counts as off while HubLink is.
	// With a test origin set it refuses to start, unless the binary was built
	// for the local end-to-end harness (the hublinktest build tag).
	HubSignIn bool
	// FilesTrashDays is JD_FILES_TRASH_DAYS: how long the Files page's Trash
	// keeps what was deleted before removing it in the background; 0 keeps
	// everything until it is emptied.
	FilesTrashDays int
	// FilesIndex is JD_FILES_INDEX: whether Find answers from the on-disk
	// index of names, built in the background, or walks the disk each time.
	FilesIndex     bool
	InstallProfile string
}

func Load() (*Config, error) {
	l := &loader{}
	c := &Config{
		Addr:                env("JD_ADDR", "127.0.0.1:8080"),
		DataDir:             env("JD_DATA_DIR", "/var/lib/just-dashboard"),
		MasterKeyHex:        Env("JD_MASTER_KEY"),
		SessionTTL:          l.duration("JD_SESSION_TTL", 12*time.Hour),
		IdleTTL:             l.duration("JD_SESSION_IDLE_TTL", 60*time.Minute),
		DockerHost:          env("JD_DOCKER_HOST", "unix:///var/run/docker.sock"),
		Site:                env("JD_SITE", "localhost"),
		TLSMode:             strings.ToLower(env("JD_TLS", "internal")),
		TerminalEnable:      l.boolean("JD_TERMINAL_ENABLED", true),
		AgentMode:           l.boolean("JD_AGENT_MODE", false),
		RemoteDesktopBridge: env("JD_REMOTE_DESKTOP_BRIDGE", ""),
		Require2FA:          l.boolean("JD_REQUIRE_2FA", false),
		// Empty means "the account's own login shell", read from the host's
		// passwd file. Naming a shell here would override what the operator
		// chose with chsh, which is the opposite of behaving like ssh.
		TerminalShell: env("JD_TERMINAL_SHELL", ""),
		// Empty means "the lowest regular account on the host" — the login a
		// VPS provider creates, and the one an operator would reach for.
		TerminalUser:     env("JD_TERMINAL_USER", ""),
		FileRoots:        envList("JD_FILE_ROOTS", "/"),
		LogRoots:         envList("JD_LOG_ROOTS", "/var/log"),
		NginxDir:         env("JD_NGINX_DIR", "/etc/nginx"),
		WakeSocketDir:    env("JD_WAKE_SOCKET_DIR", "/run/just-dashboard"),
		CaddyFile:        env("JD_CADDYFILE", "/etc/caddy/Caddyfile"),
		IngressContainer: env("JD_INGRESS_CONTAINER", ""),
		ComposeRoots:     envList("JD_COMPOSE_ROOTS", "/opt,/srv,/home"),
		GitRoots:         envList("JD_GIT_ROOTS", "/opt,/srv,/home,/root"),
		DeployRoots:      deployRoots(l),
		DeployHeavySlots: l.integer("JD_DEPLOY_HEAVY_SLOTS", 1, 1, 8),
		DeployLightSlots: l.integer("JD_DEPLOY_LIGHT_SLOTS", 2, 1, 8),
		DeployLeaseTTL:   l.boundedDuration("JD_DEPLOY_LEASE_TTL", 30*time.Second, 5*time.Second, 5*time.Minute),
		BackupLocalDir:   env("JD_BACKUP_DIR", "/var/backups/just-dashboard"),
		DBUploadMaxMB:    l.integer("JD_DB_UPLOAD_MAX_MB", 2048, 1, 1<<20),
		Dev:              l.boolean("JD_DEV", false),
		MetricsInterval:  l.window("JD_METRICS_INTERVAL", metrics.DefaultInterval),
		MetricsRetention: l.optionalWindow("JD_METRICS_RETENTION", metrics.DefaultRetention),
		UpdateCheck:      l.boolean("JD_UPDATE_CHECK", true),
		UpdateRepo:       env("JD_UPDATE_REPO", selfupdate.DefaultRepo),
		UpdateBranch:     env("JD_UPDATE_BRANCH", selfupdate.DefaultRef),
		UpdateDir:        env("JD_UPDATE_DIR", ""),
		AccountLink:      l.boolean("JD_ACCOUNT_LINK", true),
		UsagePing:        l.boolean("JD_USAGE_PING", true),
		AppDomains:       l.boolean("JD_APP_DOMAINS", true),
		HubLink:          l.boolean("JD_HUB_LINK", true),
		HubSignIn:        l.boolean("JD_HUB_SIGNIN", false),
	}
	c.DeployHistoryRuns = l.integer("JD_DEPLOY_HISTORY_RUNS", 200, 0, 100000)
	c.FileVersions = l.integer("JD_FILE_VERSIONS", 50, 0, 1000)
	c.FileVersionsMB = l.integer("JD_FILE_VERSIONS_MB", 512, 1, 1<<20)
	c.FilesTrashDays = l.integer("JD_FILES_TRASH_DAYS", 30, 0, 3650)
	c.FilesIndex = l.boolean("JD_FILES_INDEX", true)
	c.InstallProfile = env("JD_INSTALL_PROFILE", "full")
	if !ValidProfile(c.InstallProfile) {
		l.errs = append(l.errs, "JD_INSTALL_PROFILE must be essentials, full or custom with a list of features")
	}
	c.AccountURL = l.accountURL()
	c.HubLinkTestOrigin = l.hubLinkTestOrigin()
	if c.HubSignIn && c.HubLinkTestOrigin != "" && !hubSignInTestOriginAllowed {
		// A hub at a test origin is reached over plain HTTP and checked by
		// nothing on the tailnet; letting it sign people in is for the local
		// end-to-end harness alone, which builds with the hublinktest tag.
		l.errs = append(l.errs, "JD_HUB_SIGNIN=true cannot be used with JD_HUB_LINK_TEST_ORIGIN: "+
			"the test origin is for tests, and only a build made for them (go build -tags hublinktest) allows both")
	}

	// The dashboard is root-equivalent. It must never be reachable from the
	// open internet, so an explicit network allowlist is mandatory. Binding
	// to loopback only is the one configuration that implies its own
	// perimeter (reverse proxy / WireGuard terminates in front of us).
	// Agent mode is held to the same rule: it binds JD_ADDR as well, and
	// the hub's address is known.
	raw := Env("JD_ALLOWED_CIDRS")
	if raw == "" {
		if !isLoopbackBind(c.Addr) {
			return nil, fmt.Errorf("JD_ALLOWED_CIDRS is required when JD_ADDR (%s) is not bound to loopback: "+
				"expose this dashboard only through a WireGuard/VPN interface or a reverse proxy with an IP allowlist", c.Addr)
		}
		raw = "127.0.0.1/32,::1/128"
	}
	nets, err := parseCIDRs(raw)
	if err != nil {
		return nil, fmt.Errorf("JD_ALLOWED_CIDRS: %w", err)
	}
	// 0.0.0.0/0 on a routable bind is the open internet with a setting
	// beside it, which the rule above exists to refuse.
	if !isLoopbackBind(c.Addr) && admitsEveryAddress(nets) {
		return nil, fmt.Errorf("JD_ALLOWED_CIDRS admits every address, so it is no allowlist for JD_ADDR (%s), which is not bound to loopback: "+
			"name the WireGuard/VPN or tailnet ranges that may reach this dashboard", c.Addr)
	}
	c.AllowedCIDRs = nets

	if tp := Env("JD_TRUSTED_PROXIES"); tp != "" {
		nets, err := parseCIDRs(tp)
		if err != nil {
			return nil, fmt.Errorf("JD_TRUSTED_PROXIES: %w", err)
		}
		c.TrustedProxies = nets
	}

	// An install that predates the "Just Dashboard" rename keeps its database
	// where it left it. Adopting that path is the difference between an
	// upgrade and a dashboard that boots with an empty account table and
	// bootstraps a new admin over the top of a real one.
	c.DataDir = adoptLegacyData(c.DataDir, "/var/lib/vps-dashboard")

	c.AllowedOrigins = envList("JD_ALLOWED_ORIGINS", "")
	if c.RemoteDesktopBridge != "" {
		address, err := remotedesk.ParseBridgeAddress(c.RemoteDesktopBridge)
		if err != nil {
			return nil, err
		}
		c.RemoteDesktopBridge = address
	}
	if len(c.MasterKeyHex) != 64 {
		return nil, fmt.Errorf("JD_MASTER_KEY must be 64 hex characters (32 bytes); generate one with: openssl rand -hex 32")
	}
	if err := l.err(); err != nil {
		return nil, err
	}
	return c, nil
}

// loader collects malformed settings so Load can refuse to start.
//
// These used to fall back to the default on a parse error, silently. That is
// wrong for JD_SESSION_TTL=12 — no unit, so the operator who meant twelve
// minutes gets twelve hours and nothing in the log disagrees with them. A
// package whose doc comment promises to fail closed has to fail closed on the
// settings it cannot read, too.
type loader struct{ errs []string }

func (l *loader) boolean(k string, def bool) bool {
	v := Env(k)
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q is not a boolean (true/false)", k, v))
		return def
	}
	return b
}

// accountURL reads JD_ACCOUNT_URL. A value that is not an origin is refused at
// start rather than quietly replaced, because the site named here is the one
// this install would hand a signing key to.
func (l *loader) accountURL() string {
	url, err := accountlink.ParseSiteURL(Env("JD_ACCOUNT_URL"))
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("JD_ACCOUNT_URL=%q: %v", Env("JD_ACCOUNT_URL"), err))
		return accountlink.DefaultSiteURL
	}
	return url
}

// hubLinkTestOrigin reads JD_HUB_LINK_TEST_ORIGIN. Anything but one loopback
// origin refuses to start, like a bad JD_ACCOUNT_URL: a value that is quietly
// ignored is one an operator believes is in force.
func (l *loader) hubLinkTestOrigin() string {
	origin, err := hublink.ParseTestOrigin(Env("JD_HUB_LINK_TEST_ORIGIN"))
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("JD_HUB_LINK_TEST_ORIGIN=%q: %v", Env("JD_HUB_LINK_TEST_ORIGIN"), err))
		return ""
	}
	return origin
}

func (l *loader) duration(k string, def time.Duration) time.Duration {
	v := Env(k)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q is not a duration; use a unit, for example 12h or 60m", k, v))
		return def
	}
	if d <= 0 {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q must be positive", k, v))
		return def
	}
	return d
}

func (l *loader) boundedDuration(k string, def, min, max time.Duration) time.Duration {
	d := l.duration(k, def)
	if Env(k) == "" {
		return d
	}
	if d < min || d > max {
		l.errs = append(l.errs, fmt.Sprintf("%s must be between %s and %s", k, min, max))
		return def
	}
	return d
}

func (l *loader) integer(k string, def, min, max int) int {
	v := Env(k)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q is not an integer", k, v))
		return def
	}
	if n < min || n > max {
		l.errs = append(l.errs, fmt.Sprintf("%s must be between %d and %d", k, min, max))
		return def
	}
	return n
}

// window is duration, extended with the day and week suffixes time.ParseDuration
// refuses. Retention on a monitoring page is naturally expressed in days, and
// making an operator write "168h" for a week is the kind of paper cut that
// ends with the setting left at its default.
func (l *loader) window(k string, def time.Duration) time.Duration {
	v := Env(k)
	if v == "" {
		return def
	}
	d, err := metrics.ParseWindow(v)
	if err != nil {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q is not a duration; use a unit, for example 30s, 12h or 7d", k, v))
		return def
	}
	if d <= 0 {
		l.errs = append(l.errs, fmt.Sprintf("%s=%q must be positive", k, v))
		return def
	}
	return d
}

// optionalWindow is window, plus the one value that means "do not do this at
// all". Retention is the setting an operator on a tiny disk needs to be able
// to switch off, and making them do it by setting an absurdly small number
// would leave the sampler running for nothing.
func (l *loader) optionalWindow(k string, def time.Duration) time.Duration {
	v := Env(k)
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "0", "off", "false", "none", "never":
		return 0
	}
	return l.window(k, def)
}

func (l *loader) err() error {
	if len(l.errs) == 0 {
		return nil
	}
	return fmt.Errorf("invalid configuration: %s", strings.Join(l.errs, "; "))
}

func parseCIDRs(raw string) ([]*net.IPNet, error) {
	var out []*net.IPNet
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if !strings.Contains(part, "/") {
			ip := net.ParseIP(part)
			if ip == nil {
				return nil, fmt.Errorf("invalid address %q", part)
			}
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			part = fmt.Sprintf("%s/%d", part, bits)
		}
		_, n, err := net.ParseCIDR(part)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no usable entries")
	}
	return out, nil
}

// isLoopbackBind is true only for a literal loopback address. A name, even
// localhost, is resolved when the listener opens and can be anything the
// host's resolver says, and an empty host is every address.
func isLoopbackBind(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// admitsEveryAddress reports whether the allowlist lets in every IPv4 or
// every IPv6 address, as the allowlist middleware matches them
// (net.IPNet.Contains). No entry need be a /0 for that: 0.0.0.0/1 and
// 128.0.0.0/1 together are as open, and an IPv4-mapped entry such as
// ::ffff:0:0/96 is matched against an IPv4 client as 0.0.0.0/0.
func admitsEveryAddress(nets []*net.IPNet) bool {
	var v4, v6 []netip.Prefix
	for _, n := range nets {
		p, ok := matchedPrefix(n)
		switch {
		case !ok:
		case p.Addr().Is4():
			v4 = append(v4, p)
		default:
			v6 = append(v6, p)
		}
	}
	return covers(v4, netip.PrefixFrom(netip.IPv4Unspecified(), 0)) ||
		covers(v6, netip.PrefixFrom(netip.IPv6Unspecified(), 0))
}

// matchedPrefix is n as net.IPNet.Contains applies it, which reads an
// IPv4-mapped network as IPv4 with the last 32 bits of its mask.
func matchedPrefix(n *net.IPNet) (netip.Prefix, bool) {
	ip, mask := n.IP.To4(), n.Mask
	if ip == nil {
		ip = n.IP
	} else if len(mask) == net.IPv6len {
		mask = mask[12:]
	}
	addr, ok := netip.AddrFromSlice(ip)
	ones, bits := mask.Size()
	if !ok || bits != addr.BitLen() {
		return netip.Prefix{}, false
	}
	return netip.PrefixFrom(addr, ones).Masked(), true
}

// covers reports whether nets, all of p's family, hold every address in p.
// It halves p only where an entry overlaps without holding it, so the walk
// is bounded by the entries' lengths, not by the size of the space.
func covers(nets []netip.Prefix, p netip.Prefix) bool {
	overlaps := false
	for _, n := range nets {
		if n.Bits() <= p.Bits() && n.Contains(p.Addr()) {
			return true
		}
		overlaps = overlaps || n.Overlaps(p)
	}
	if !overlaps || p.Bits() == p.Addr().BitLen() {
		return false
	}
	high := p.Addr().AsSlice()
	high[p.Bits()/8] |= 0x80 >> (p.Bits() % 8)
	upper, _ := netip.AddrFromSlice(high)
	return covers(nets, netip.PrefixFrom(p.Addr(), p.Bits()+1)) &&
		covers(nets, netip.PrefixFrom(upper, p.Bits()+1))
}

// adoptLegacyData returns the pre-rename data directory when it holds the
// database and the configured one does not.
//
// It looks for the database file rather than for the directory, because the
// compose stack bind-mounts the configured path and Docker creates it empty if
// it is missing — so "the new directory exists" says nothing about whether
// anything has ever been written to it.
func adoptLegacyData(current, legacy string) string {
	if current == legacy || hasDatabase(current) || !hasDatabase(legacy) {
		return current
	}
	return legacy
}

func hasDatabase(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, store.DatabaseFile))
	return err == nil && !info.IsDir()
}

// Env reads a JD_* setting, falling back to the VPSD_* name the dashboard
// used when it was called "VPS Dashboard". An install that predates the rename
// keeps its .env working; a new one never sees the old prefix.
func Env(k string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	if legacy, ok := strings.CutPrefix(k, "JD_"); ok {
		return strings.TrimSpace(os.Getenv("VPSD_" + legacy))
	}
	return ""
}

func env(k, def string) string {
	if v := Env(k); v != "" {
		return v
	}
	return def
}

func envList(k, def string) []string {
	v := Env(k)
	if v == "" {
		v = def
	}
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func deployRoots(l *loader) []string {
	// Unlike the general list settings, an explicitly empty deployment root
	// must not acquire a permissive filesystem default. Unset keeps the shipped
	// compatibility roots; set-but-empty is a configuration error.
	for _, key := range []string{"JD_DEPLOY_ROOTS", "VPSD_DEPLOY_ROOTS"} {
		if raw, ok := os.LookupEnv(key); ok {
			if strings.TrimSpace(raw) == "" {
				l.errs = append(l.errs, key+" must contain at least one absolute path")
				return nil
			}
			break
		}
	}
	return envList("JD_DEPLOY_ROOTS", "/opt,/srv,/home,/root")
}
