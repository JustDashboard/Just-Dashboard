package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// The dashboard was called "VPS Dashboard" and read VPSD_* settings. Both
// fallbacks below exist so that pulling the rename does not lock an operator
// out of their own server, which is the one upgrade failure with no recovery
// short of restoring a backup.

func TestEnvFallsBackToLegacyPrefix(t *testing.T) {
	t.Setenv("JD_TERMINAL_SHELL", "")
	t.Setenv("VPSD_TERMINAL_SHELL", "/bin/zsh")
	if got := Env("JD_TERMINAL_SHELL"); got != "/bin/zsh" {
		t.Fatalf("legacy VPSD_ name ignored: got %q", got)
	}

	t.Setenv("JD_TERMINAL_SHELL", "/bin/fish")
	if got := Env("JD_TERMINAL_SHELL"); got != "/bin/fish" {
		t.Fatalf("current JD_ name should win: got %q", got)
	}
}

func TestEnvIgnoresLegacyForNonPrefixedKeys(t *testing.T) {
	t.Setenv("VPSD_PATH", "surprise")
	if got := Env("PATH_THAT_IS_NOT_OURS"); got != "" {
		t.Fatalf("unprefixed key should not consult VPSD_: got %q", got)
	}
}

func TestWakeSocketDirectoryIsIndependentOfNginx(t *testing.T) {
	t.Setenv("JD_NGINX_DIR", "/opt/nginx")
	t.Setenv("VPSD_WAKE_SOCKET_DIR", "")
	for value, want := range map[string]string{"": "/run/just-dashboard", "/run/jd-custom": "/run/jd-custom"} {
		t.Setenv("JD_WAKE_SOCKET_DIR", value)
		cfg, err := loadBind(t, "127.0.0.1:8080", "")
		if err != nil || cfg.WakeSocketDir != want {
			t.Fatalf("JD_WAKE_SOCKET_DIR=%q: want %q, error %v", value, want, err)
		}
	}
}

func TestAdoptLegacyDataPrefersTheDirectoryHoldingTheDatabase(t *testing.T) {
	root := t.TempDir()
	current := filepath.Join(root, "just-dashboard")
	legacy := filepath.Join(root, "vps-dashboard")

	// Docker bind-mounts create the configured directory whether or not
	// anything has ever been written to it, so an empty new directory must not
	// count as "already migrated".
	mkdir(t, current)
	mkdir(t, legacy)
	writeDatabase(t, legacy)

	if got := adoptLegacyData(current, legacy); got != legacy {
		t.Fatalf("expected the legacy database to be adopted, got %q", got)
	}

	// Once the new location has its own database, the old one is history.
	writeDatabase(t, current)
	if got := adoptLegacyData(current, legacy); got != current {
		t.Fatalf("expected the configured directory to win, got %q", got)
	}
}

func TestAdoptLegacyDataLeavesFreshInstallsAlone(t *testing.T) {
	root := t.TempDir()
	current := filepath.Join(root, "just-dashboard")
	legacy := filepath.Join(root, "vps-dashboard")
	mkdir(t, current)

	if got := adoptLegacyData(current, legacy); got != current {
		t.Fatalf("no legacy database exists, so nothing should be adopted: got %q", got)
	}
}

func TestDeployRootsRejectsExplicitEmptyValue(t *testing.T) {
	t.Setenv("JD_DEPLOY_ROOTS", "  ")
	l := &loader{}
	if roots := deployRoots(l); roots != nil {
		t.Fatalf("deployRoots = %#v, want nil", roots)
	}
	if len(l.errs) != 1 {
		t.Fatalf("errors = %#v, want one configuration error", l.errs)
	}
}

func TestDeployRootsRetainsShippedDefaultWhenUnset(t *testing.T) {
	for _, key := range []string{"JD_DEPLOY_ROOTS", "VPSD_DEPLOY_ROOTS"} {
		value, set := os.LookupEnv(key)
		t.Cleanup(func() {
			if set {
				_ = os.Setenv(key, value)
			} else {
				_ = os.Unsetenv(key)
			}
		})
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	l := &loader{}
	want := []string{"/opt", "/srv", "/home", "/root"}
	got := deployRoots(l)
	if len(got) != len(want) {
		t.Fatalf("deployRoots = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("deployRoots = %#v, want %#v", got, want)
		}
	}
}

func TestDeploymentWorkerSettingsUseBoundedDefaults(t *testing.T) {
	l := &loader{}
	if got := l.integer("JD_DEPLOY_HEAVY_SLOTS", 1, 1, 8); got != 1 {
		t.Fatalf("heavy slots = %d, want 1", got)
	}
	if got := l.integer("JD_DEPLOY_LIGHT_SLOTS", 2, 1, 8); got != 2 {
		t.Fatalf("light slots = %d, want 2", got)
	}
	if got := l.boundedDuration("JD_DEPLOY_LEASE_TTL", 30*time.Second, 5*time.Second, 5*time.Minute); got != 30*time.Second {
		t.Fatalf("lease TTL = %s, want 30s", got)
	}
	if err := l.err(); err != nil {
		t.Fatal(err)
	}
}

func TestDeploymentWorkerSettingsRejectMalformedAndOutOfRangeValues(t *testing.T) {
	t.Setenv("JD_DEPLOY_HEAVY_SLOTS", "many")
	t.Setenv("JD_DEPLOY_LIGHT_SLOTS", "0")
	t.Setenv("JD_DEPLOY_LEASE_TTL", "4s")
	l := &loader{}
	_ = l.integer("JD_DEPLOY_HEAVY_SLOTS", 1, 1, 8)
	_ = l.integer("JD_DEPLOY_LIGHT_SLOTS", 2, 1, 8)
	_ = l.boundedDuration("JD_DEPLOY_LEASE_TTL", 30*time.Second, 5*time.Second, 5*time.Minute)
	err := l.err()
	if err == nil {
		t.Fatal("invalid deployment worker settings were accepted")
	}
	for _, key := range []string{"JD_DEPLOY_HEAVY_SLOTS", "JD_DEPLOY_LIGHT_SLOTS", "JD_DEPLOY_LEASE_TTL"} {
		if !strings.Contains(err.Error(), key) {
			t.Fatalf("error %q does not identify %s", err, key)
		}
	}
}

// The history of a deployment's runs is limited unless somebody says
// otherwise, 0 says otherwise, and a value that is not a count is refused
// rather than read as no limit.
func TestDeploymentHistoryKeepsTwoHundredRunsWholeByDefault(t *testing.T) {
	read := func() (int, error) {
		l := &loader{}
		return l.integer("JD_DEPLOY_HISTORY_RUNS", 200, 0, 100000), l.err()
	}
	if got, err := read(); got != 200 || err != nil {
		t.Fatalf("unset = %d %v, want 200", got, err)
	}
	t.Setenv("JD_DEPLOY_HISTORY_RUNS", "0")
	if got, err := read(); got != 0 || err != nil {
		t.Fatalf("0 = %d %v, want 0: keep everything", got, err)
	}
	for _, bad := range []string{"-1", "forever", "100001"} {
		t.Setenv("JD_DEPLOY_HISTORY_RUNS", bad)
		if _, err := read(); err == nil || !strings.Contains(err.Error(), "JD_DEPLOY_HISTORY_RUNS") {
			t.Fatalf("%q was accepted: %v", bad, err)
		}
	}
}

func mkdir(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
}

func writeDatabase(t *testing.T, dir string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, store.DatabaseFile), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
}

// loadBind loads with the two settings the bind rule reads, and blanks the
// legacy name too, so an allowlist in the environment the tests run in
// cannot answer for the one under test.
func loadBind(t *testing.T, addr, allowlist string) (*Config, error) {
	t.Helper()
	t.Setenv("JD_MASTER_KEY", strings.Repeat("ab", 32))
	t.Setenv("JD_ADDR", addr)
	t.Setenv("JD_ALLOWED_CIDRS", allowlist)
	t.Setenv("VPSD_ALLOWED_CIDRS", "")
	return Load()
}

// SECURITY.md promises the backend refuses to start on an address that is
// not loopback without an allowlist; this is the refusal, in its own words.
// A name counts as routable, localhost included, since it is resolved when
// the listener opens. Agent mode binds JD_ADDR as well and gets no pass.
func TestARoutableAddressWithoutAnAllowlistRefusesToStart(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:8080", ":8080", "[::]:8080", "100.64.0.5:8080", "203.0.113.7:8080", "localhost:8080", "dashboard.example:8080"} {
		_, err := loadBind(t, addr, "")
		want := "JD_ALLOWED_CIDRS is required when JD_ADDR (" + addr + ") is not bound to loopback"
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s with no allowlist: %v, want the refusal %q", addr, err, want)
		}
	}
	t.Setenv("JD_AGENT_MODE", "true")
	if _, err := loadBind(t, "0.0.0.0:8443", ""); err == nil || !strings.Contains(err.Error(), "JD_ALLOWED_CIDRS is required") {
		t.Errorf("agent mode on every address with no allowlist: %v", err)
	}
	// A list with nothing in it is not an allowlist either.
	if _, err := loadBind(t, "0.0.0.0:8080", " , "); err == nil || !strings.Contains(err.Error(), "JD_ALLOWED_CIDRS: no usable entries") {
		t.Errorf("an allowlist of commas: %v", err)
	}
}

func TestALoopbackAddressStartsWithLoopbackAsItsAllowlist(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:8080", "127.0.0.1:0", "[::1]:8080"} {
		c, err := loadBind(t, addr, "")
		if err != nil {
			t.Fatalf("%s: %v", addr, err)
		}
		if got := fmt.Sprint(c.AllowedCIDRs); got != "[127.0.0.1/32 ::1/128]" {
			t.Errorf("%s: allowlist %s, want loopback alone", addr, got)
		}
	}
}

// The case SECURITY.md documents: a routable JD_ADDR is the operator's to
// choose, kept to the networks they name.
func TestARoutableAddressStartsWithTheAllowlistItWasGiven(t *testing.T) {
	for addr, allowlist := range map[string]string{
		"100.64.0.5:8080": "100.64.0.0/10,127.0.0.1/32,::1/128",
		"0.0.0.0:8080":    "10.8.0.0/24",
		"[::]:8080":       "fd7a:115c:a1e0::/48,100.64.0.0/10",
		"localhost:8080":  "127.0.0.1",
	} {
		c, err := loadBind(t, addr, allowlist)
		if err != nil {
			t.Errorf("%s with %s: %v", addr, allowlist, err)
			continue
		}
		if len(c.AllowedCIDRs) != len(strings.Split(allowlist, ",")) {
			t.Errorf("%s: allowlist %v, want %s", addr, c.AllowedCIDRs, allowlist)
		}
	}
}

// An allowlist that lets every address in is the open internet with a
// setting beside it. On a routable address that is refused, however it is
// spelt; on loopback the bind is the perimeter, as it is with no list.
func TestAnAllowlistOfEveryAddressIsRefusedOnARoutableAddress(t *testing.T) {
	everything := []string{
		"0.0.0.0/0",
		"::/0",
		"10.8.0.0/24,0.0.0.0/0",
		"0.0.0.0/1,128.0.0.0/1",
		"0.0.0.0/2,64.0.0.0/2,128.0.0.0/1",
		"::/1,8000::/1",
		"::ffff:0:0/96",
	}
	for _, allowlist := range everything {
		_, err := loadBind(t, "0.0.0.0:8080", allowlist)
		if err == nil || !strings.Contains(err.Error(), "JD_ALLOWED_CIDRS admits every address") ||
			!strings.Contains(err.Error(), "JD_ADDR (0.0.0.0:8080)") {
			t.Errorf("%s on 0.0.0.0:8080: %v, want refused", allowlist, err)
		}
		if _, err := loadBind(t, "127.0.0.1:8080", allowlist); err != nil {
			t.Errorf("%s on loopback: %v, want it to start", allowlist, err)
		}
	}
	// 0.0.0.0 with no length is one address, the way parseCIDRs reads any
	// bare address.
	for _, allowlist := range []string{"0.0.0.0", "0.0.0.0/1", "0.0.0.0/1,128.0.0.0/2", "::/1", "::ffff:0:0/97", "0.0.0.0/1,::/1,8000::/2"} {
		if _, err := loadBind(t, "0.0.0.0:8080", allowlist); err != nil {
			t.Errorf("%s leaves addresses out and must start: %v", allowlist, err)
		}
	}
}

func TestRemoteDesktopBridgeMustBeHostAndPort(t *testing.T) {
	t.Setenv("JD_MASTER_KEY", strings.Repeat("ab", 32))
	t.Setenv("JD_ADDR", "127.0.0.1:0")
	t.Setenv("JD_REMOTE_DESKTOP_BRIDGE", "100.64.0.5")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_REMOTE_DESKTOP_BRIDGE") {
		t.Fatalf("a bridge without a port must refuse to start, got %v", err)
	}
	t.Setenv("JD_REMOTE_DESKTOP_BRIDGE", " 100.64.0.5:8080 ")
	c, err := Load()
	if err != nil || c.RemoteDesktopBridge != "100.64.0.5:8080" {
		t.Fatalf("bridge %q, %v", c.RemoteDesktopBridge, err)
	}
	t.Setenv("JD_REMOTE_DESKTOP_BRIDGE", "")
	if c, err := Load(); err != nil || c.RemoteDesktopBridge != "" {
		t.Fatalf("no bridge: %q, %v", c.RemoteDesktopBridge, err)
	}
}

func TestAccountLinkDefaultsToOnAtTheProjectsSiteAndRefusesAnythingButAnOrigin(t *testing.T) {
	t.Setenv("JD_MASTER_KEY", strings.Repeat("ab", 32))
	t.Setenv("JD_ADDR", "127.0.0.1:0")
	c, err := Load()
	if err != nil || !c.AccountLink || c.AccountURL != "https://just-dashboard.com" {
		t.Fatalf("defaults: link %v, url %q, %v", c.AccountLink, c.AccountURL, err)
	}

	// One spelling of the origin, so the site's own address compares equal to it.
	t.Setenv("JD_ACCOUNT_URL", "https://Just-Dashboard.COM:443/")
	if c, err := Load(); err != nil || c.AccountURL != "https://just-dashboard.com" {
		t.Fatalf("a default port and capitals in the host: %q, %v", c.AccountURL, err)
	}

	t.Setenv("JD_ACCOUNT_LINK", "false")
	t.Setenv("JD_ACCOUNT_URL", "http://localhost:3000/")
	c, err = Load()
	if err != nil || c.AccountLink || c.AccountURL != "http://localhost:3000" {
		t.Fatalf("switched off, loopback site: link %v, url %q, %v", c.AccountLink, c.AccountURL, err)
	}

	for _, bad := range []string{
		"http://just-dashboard.com", "https://u:p@just-dashboard.com", "https://just-dashboard.com/link",
		"https://just-dashboard.com?x=1", "just-dashboard.com", "ftp://just-dashboard.com",
	} {
		t.Setenv("JD_ACCOUNT_URL", bad)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_ACCOUNT_URL") {
			t.Fatalf("%q must refuse to start, got %v", bad, err)
		}
	}
	t.Setenv("JD_ACCOUNT_URL", "")
	t.Setenv("JD_ACCOUNT_LINK", "maybe")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_ACCOUNT_LINK") {
		t.Fatalf("a malformed switch must refuse to start, got %v", err)
	}
}

func TestHubLinkDefaultsToOnAndItsTestOriginIsOneLoopbackOrigin(t *testing.T) {
	t.Setenv("JD_MASTER_KEY", strings.Repeat("ab", 32))
	t.Setenv("JD_ADDR", "127.0.0.1:0")
	c, err := Load()
	if err != nil || !c.HubLink || c.HubLinkTestOrigin != "" {
		t.Fatalf("defaults: link %v, test origin %q, %v", c.HubLink, c.HubLinkTestOrigin, err)
	}
	// Independent of the account link.
	t.Setenv("JD_ACCOUNT_LINK", "false")
	t.Setenv("JD_HUB_LINK_TEST_ORIGIN", "http://127.0.0.1:43180/")
	c, err = Load()
	if err != nil || !c.HubLink || c.HubLinkTestOrigin != "http://127.0.0.1:43180" {
		t.Fatalf("account link off, test origin set: link %v, origin %q, %v", c.HubLink, c.HubLinkTestOrigin, err)
	}
	t.Setenv("JD_HUB_LINK", "false")
	if c, err := Load(); err != nil || c.HubLink {
		t.Fatalf("switched off: %v, %v", c.HubLink, err)
	}
	for _, bad := range []string{"https://hub.tailed39ba.ts.net", "http://10.0.0.1:43180", "http://127.0.0.1:43180/path", "ftp://127.0.0.1"} {
		t.Setenv("JD_HUB_LINK_TEST_ORIGIN", bad)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_HUB_LINK_TEST_ORIGIN") {
			t.Fatalf("%q must refuse to start, got %v", bad, err)
		}
	}
	t.Setenv("JD_HUB_LINK_TEST_ORIGIN", "")
	t.Setenv("JD_HUB_LINK", "maybe")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_HUB_LINK") {
		t.Fatalf("a malformed switch must refuse to start, got %v", err)
	}
}

// Hub sign-in is off unless the operator turns it on, and never runs against
// a hub at a test origin in a build made for release.
func TestHubSignInIsOffByDefaultAndRefusesATestOriginInARelease(t *testing.T) {
	t.Setenv("JD_MASTER_KEY", strings.Repeat("ab", 32))
	t.Setenv("JD_ADDR", "127.0.0.1:0")
	c, err := Load()
	if err != nil || c.HubSignIn {
		t.Fatalf("default: sign-in %v, %v", c.HubSignIn, err)
	}
	t.Setenv("JD_HUB_SIGNIN", "true")
	if c, err = Load(); err != nil || !c.HubSignIn {
		t.Fatalf("switched on: %v, %v", c.HubSignIn, err)
	}
	t.Setenv("JD_HUB_LINK_TEST_ORIGIN", "http://127.0.0.1:43180")
	_, err = Load()
	if hubSignInTestOriginAllowed {
		if err != nil {
			t.Fatalf("a hublinktest build must allow both: %v", err)
		}
	} else if err == nil || !strings.Contains(err.Error(), "JD_HUB_SIGNIN") {
		t.Fatalf("sign-in with a test origin must refuse to start in a release build, got %v", err)
	}
	t.Setenv("JD_HUB_LINK_TEST_ORIGIN", "")
	t.Setenv("JD_HUB_SIGNIN", "maybe")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "JD_HUB_SIGNIN") {
		t.Fatalf("a malformed switch must refuse to start, got %v", err)
	}
}
