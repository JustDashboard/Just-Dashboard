package netsec

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec/hostexectest"
	"golang.org/x/crypto/ssh"
)

// The fixtures under testdata/sshd were captured on 11 Dec 2026 from the
// official images with openssh-server installed (Debian 12 and 13, Ubuntu
// 22.04, 24.04 and 26.04, Rocky 9, Alma 8, Fedora, openSUSE Tumbleweed and
// Leap 15.6, Arch): `sshd -T`, `sshd -V`, `sshd -T` before host keys existed,
// the configuration tree without its comments, an Ed25519 host key and what
// `ssh-keygen -l` printed for it. Host names in key comments are web-1.

var sshDistros = []string{
	"debian-12", "debian-13", "ubuntu-22.04", "ubuntu-24.04", "ubuntu-26.04",
	"rocky-9", "alma-8", "fedora", "opensuse-tumbleweed", "opensuse-leap-15.6", "arch",
}

func sshdFixture(t *testing.T, distro, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "sshd", distro, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// stubSSHD replaces every host read the configuration read makes, so a test
// never runs sshd, systemctl, getenforce or a firewall tool on this machine.
func stubSSHD(t *testing.T, root, dump string) {
	t.Helper()
	oldHost, oldBin, oldDump, oldSock, oldPriv := sshdHost, sshdBinary, sshdDump, readSSHSocket, ensurePrivsep
	oldTest, oldReload, oldFW, oldSE := sshdTest, reloadSSHD, sshFirewallStatus, hostSELinux
	t.Cleanup(func() {
		sshdHost, sshdBinary, sshdDump, readSSHSocket, ensurePrivsep = oldHost, oldBin, oldDump, oldSock, oldPriv
		sshdTest, reloadSSHD, sshFirewallStatus, hostSELinux = oldTest, oldReload, oldFW, oldSE
	})
	sshdHost = sshHost{root: root}
	sshdBinary = func() (string, bool) { return "/usr/sbin/sshd", dump != "" }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		return dump, "", dump != ""
	}
	readSSHSocket = func(context.Context) SSHSocket { return SSHSocket{} }
	ensurePrivsep = func(context.Context, string) bool { return false }
	sshdTest = func(context.Context) (bool, string) { return true, "" }
	reloadSSHD = func(context.Context) (bool, error) { return true, nil }
	sshFirewallStatus = func(context.Context, *Service) (*FirewallStatus, error) { return nil, errors.New("none") }
	hostSELinux = selinux{mode: func(context.Context) string { return "" }}
}

// Every distribution's own sshd -T reads to the same settings: the casing
// OpenSSH 10.6 switched to (Fedora, Arch, Tumbleweed print "Port 22"), the
// deprecated spelling Debian 12 and Rocky 9 print for the default root
// setting, and the key files each ships.
func TestSSHDReadsEveryDistribution(t *testing.T) {
	for _, distro := range sshDistros {
		t.Run(distro, func(t *testing.T) {
			stubSSHD(t, filepath.Join("testdata", "sshd", distro, "root"), sshdFixture(t, distro, "sshd-T.txt"))
			cfg := readSSHD(t.Context(), sshdHost, false)
			if !cfg.Available || !strings.HasSuffix(cfg.Source, " -T") {
				t.Fatalf("available=%v source=%q", cfg.Available, cfg.Source)
			}
			if strings.Join(cfg.Ports, " ") != "22" {
				t.Errorf("ports = %v", cfg.Ports)
			}
			got := map[string]SSHSetting{}
			for _, s := range cfg.Settings {
				got[s.Key] = s
			}
			root := got["permitrootlogin"].Value
			if root != "prohibit-password" && root != "yes" {
				t.Errorf("permitrootlogin = %q", root)
			}
			if _, ok := got["kbdinteractiveauthentication"]; !ok && distro != "alma-8" {
				t.Errorf("keyboard-interactive not offered")
			}
			for _, key := range []string{"passwordauthentication", "pubkeyauthentication", "maxauthtries", "port", "allowusers", "allowtcpforwarding"} {
				if _, ok := got[key]; !ok {
					t.Errorf("%s not offered", key)
				}
			}
			if cfg.Facts.UsePAM != "yes" {
				t.Errorf("usePam = %q", cfg.Facts.UsePAM)
			}
			if len(cfg.KeySources.Files) == 0 || cfg.KeySources.Files[0] != ".ssh/authorized_keys" {
				t.Errorf("key files = %v", cfg.KeySources.Files)
			}
			// Where each one's file is, and where a change goes.
			switch distro {
			case "opensuse-tumbleweed":
				if cfg.ConfigFile != "/usr/etc/ssh/sshd_config" {
					t.Errorf("config file = %q", cfg.ConfigFile)
				}
			default:
				if cfg.ConfigFile != "/etc/ssh/sshd_config" {
					t.Errorf("config file = %q", cfg.ConfigFile)
				}
			}
			want := "/etc/ssh/sshd_config.d/00-just-dashboard.conf"
			if distro == "alma-8" {
				// RHEL 8 includes no drop-in directory: a file written there
				// is a file sshd never opens.
				want = "/etc/ssh/sshd_config"
			}
			if cfg.ManagedFile != want {
				t.Errorf("managed file = %q, want %q", cfg.ManagedFile, want)
			}
		})
	}
}

// Arch configures AuthorizedKeysCommand for systemd-homed; on a server it
// answers for nobody, and must not switch the lockout guard off.
func TestArchsUserdbCommandIsNotAKeySource(t *testing.T) {
	stubSSHD(t, filepath.Join("testdata", "sshd", "arch", "root"), sshdFixture(t, "arch", "sshd-T.txt"))
	cfg := readSSHD(t.Context(), sshdHost, false)
	if !strings.Contains(cfg.KeySources.Command, "userdbctl") || cfg.KeySources.Partial {
		t.Fatalf("key sources = %+v", cfg.KeySources)
	}
	if err := guardSSHLockout(cfg, map[string]string{"passwordauthentication": "no"}); !errors.Is(err, ErrLockout) {
		t.Fatalf("keys only with nobody keyed on Arch = %v", err)
	}
	cfg.KeySources.Command, cfg.KeySources.Partial = "/usr/local/bin/ldap-keys %u", true
	if err := guardSSHLockout(cfg, map[string]string{"passwordauthentication": "no"}); err != nil {
		t.Fatalf("an LDAP key command was refused on a guess: %v", err)
	}
}

func TestSSHDVersionOnEveryDistribution(t *testing.T) {
	for _, distro := range sshDistros {
		v := parseSSHDVersion(sshdFixture(t, distro, "sshd-V.txt"))
		if !strings.HasPrefix(v, "OpenSSH_") {
			t.Errorf("%s: version %q", distro, v)
		}
	}
	// Before 9.x, -V is refused and the version is in the usage.
	if v := parseSSHDVersion(sshdFixture(t, "alma-8", "sshd-V.txt")); v != "OpenSSH_8.0p1" {
		t.Errorf("alma 8 = %q", v)
	}
}

// OpenSSH before 10 refuses -T and -t while /run/sshd is missing, which is how
// a stopped sshd on Debian and Ubuntu's socket before its first connection
// look. That is the machine, not the configuration; no host keys is not.
func TestPrivsepRefusalIsTheMachineNotTheConfig(t *testing.T) {
	for _, distro := range sshDistros {
		msg := sshdFixture(t, distro, "sshd-T-nokeys.txt")
		want := distro == "debian-12" || distro == "ubuntu-22.04" || distro == "ubuntu-24.04"
		if got := privsepRe.MatchString(msg); got != want {
			t.Errorf("%s: privsep=%v for %q", distro, got, msg)
		}
	}
}

func TestSharedSSHDReadRetriesAfterPrivsepRepair(t *testing.T) {
	root := writeHost(t, map[string]string{"/etc/ssh/sshd_config": "Port 22\n"})
	bin := hostexectest.Tools(t, map[string]string{
		"sshd": `echo "sshd $*" >> "$PATH/asked"
if [ ! -e "$PATH/repaired" ]; then
  echo 'Missing privilege separation directory: /run/sshd' >&2
  exit 255
fi
echo 'port 2222'`,
		"mkdir": `echo "mkdir $*" >> "$PATH/asked"
[ "$*" = "-p -m 0755 /run/sshd" ] || exit 1
: > "$PATH/repaired"`,
	})
	oldBin, oldSocket := sshdBinary, readSSHSocket
	sshdBinary = func() (string, bool) { return "sshd", true }
	readSSHSocket = func(context.Context) SSHSocket { return SSHSocket{} }
	t.Cleanup(func() { sshdBinary, readSSHSocket = oldBin, oldSocket })
	for range 2 {
		cfg := readSSHD(hostexec.WithSharedReads(t.Context()), sshHost{root: root}, false)
		if cfg.Invalid != "" || cfg.Source != "sshd -T" || strings.Join(cfg.Ports, " ") != "2222" {
			t.Fatalf("source = %q, ports = %v, invalid = %q", cfg.Source, cfg.Ports, cfg.Invalid)
		}
	}
	asked, err := os.ReadFile(filepath.Join(bin, "asked"))
	if err != nil || string(asked) != "sshd -T\nmkdir -p -m 0755 /run/sshd\nsshd -T\n" {
		t.Fatalf("host calls = %q, %v", asked, err)
	}
}

func TestHostKeyFingerprintsMatchSSHKeygen(t *testing.T) {
	for _, distro := range sshDistros {
		root := filepath.Join("testdata", "sshd", distro, "root")
		keys := readHostKeys([]string{"/etc/ssh/ssh_host_ed25519_key"}, sshHost{root: root}.path)
		if len(keys) != 1 {
			t.Fatalf("%s: keys = %+v", distro, keys)
		}
		listing := sshdFixture(t, distro, "ssh-keygen-l.txt")
		if !strings.Contains(listing, "256 "+keys[0].Fingerprint+" ") || keys[0].Bits != 256 || keys[0].Type != "ssh-ed25519" {
			t.Errorf("%s: %+v not in\n%s", distro, keys[0], listing)
		}
	}
}

func TestInstallHintPerDistribution(t *testing.T) {
	want := map[string]string{
		"debian-12": "apt install openssh-server", "ubuntu-24.04": "apt install openssh-server",
		"rocky-9": "dnf install openssh-server", "alma-8": "dnf install openssh-server",
		"fedora": "dnf install openssh-server", "opensuse-tumbleweed": "zypper install openssh-server",
		"opensuse-leap-15.6": "zypper install openssh-server", "arch": "pacman -S openssh",
	}
	for distro, cmd := range want {
		hint := sshInstallFor(parseOSRelease(sshdFixture(t, distro, "os-release")))
		if hint == nil || hint.Command != cmd {
			t.Errorf("%s: %+v", distro, hint)
		}
	}
}

// writeHost builds a host under a temporary directory.
func writeHost(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for p, content := range files {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func edKey(t *testing.T, comment string) (string, string) {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	k, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(k))) + " " + comment
	return line, ssh.FingerprintSHA256(k)
}

const ubuntuMain = "Include /etc/ssh/sshd_config.d/*.conf\nKbdInteractiveAuthentication no\nUsePAM yes\n"

// cloud-init's drop-in sets PasswordAuthentication yes in 50-cloud-init.conf.
// 0.9.2 wrote 99-just-dashboard.conf, which sorts after it: turning passwords
// off wrote a line sshd never used and reported it applied. The change now
// lands in a file that sorts first, and the old file's lines move with it.
func TestPlanBeatsCloudInitAndMovesTheOldDropIn(t *testing.T) {
	deploy, _ := edKey(t, "deploy@laptop")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                          ubuntuMain,
		"/etc/ssh/sshd_config.d/50-cloud-init.conf":     "PasswordAuthentication yes\n",
		"/etc/ssh/sshd_config.d/99-just-dashboard.conf": "PermitRootLogin no\n",
		"/etc/passwd":                       "root:x:0:0:root:/root:/bin/bash\ndeploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/etc/group":                        "deploy:x:1000:\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"passwordauthentication": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.File != "/etc/ssh/sshd_config.d/00-just-dashboard.conf" || plan.Remove != "/etc/ssh/sshd_config.d/99-just-dashboard.conf" {
		t.Fatalf("file=%q remove=%q", plan.File, plan.Remove)
	}
	for _, line := range []string{"PermitRootLogin no", "PasswordAuthentication no"} {
		if !strings.Contains(plan.Content, line+"\n") {
			t.Errorf("content lacks %q:\n%s", line, plan.Content)
		}
	}
	files := plan.Files()
	if len(files) != 2 || !files[1].Remove || files[1].Path != plan.Remove {
		t.Fatalf("files = %+v", files)
	}

	// Applying writes the new file, removes the old one, and checks with
	// sshd that the value took.
	sshdBinary = func() (string, bool) { return "/usr/sbin/sshd", true }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		return "port 22\npasswordauthentication no\npermitrootlogin no\n", "", true
	}
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if err != nil || !res.Reloaded {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if _, err := os.Stat(filepath.Join(root, plan.Remove)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the old drop-in is still there: %v", err)
	}
	b, _ := os.ReadFile(filepath.Join(root, plan.File))
	if !strings.Contains(string(b), "PasswordAuthentication no") {
		t.Errorf("written:\n%s", b)
	}
}

// A file that sorts before the dashboard's, or a line above the Include, still
// decides the value: the change is refused with the line to remove.
func TestPlanRefusesAValueAnotherFileDecides(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	base := map[string]string{
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	}
	cases := map[string]map[string]string{
		"an earlier drop-in": {
			"/etc/ssh/sshd_config":                    ubuntuMain,
			"/etc/ssh/sshd_config.d/00-aaa-site.conf": "PasswordAuthentication yes\n",
		},
		"a line above the Include": {
			"/etc/ssh/sshd_config": "PasswordAuthentication yes\n" + ubuntuMain,
		},
	}
	for name, files := range cases {
		t.Run(name, func(t *testing.T) {
			for k, v := range base {
				files[k] = v
			}
			stubSSHD(t, writeHost(t, files), "")
			_, err := New().PlanSSHSettings(t.Context(), map[string]string{"passwordauthentication": "no"})
			if !errors.Is(err, ErrSSHNotInForce) || !strings.Contains(err.Error(), "PasswordAuthentication yes") {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

// Port is a list in sshd: every Port line adds a listener. A Port 22 left in
// sshd_config kept 22 open after a "move" to 2222, and the page said moved.
func TestPlanRefusesAPortAnotherLineKeepsOpen(t *testing.T) {
	stubSSHD(t, writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain + "Port 22\n",
	}), "")
	_, err := New().PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if !errors.Is(err, ErrSSHNotInForce) || !strings.Contains(err.Error(), "adds Port 22") {
		t.Fatalf("err = %v", err)
	}
}

// Several ports are several lines, and a change keeps the ones it names.
func TestApplyDirectivesWritesEveryPort(t *testing.T) {
	got := applyDirectives("Port 22\nPort 2200\nX11Forwarding no\n", map[string]string{"port": "22 2222"}, false)
	if !strings.Contains(got, "Port 22\nPort 2222\n") || strings.Contains(got, "\nPort 2200") {
		t.Fatalf("got:\n%s", got)
	}
}

// RHEL 8 has no Include: the change is made in sshd_config, in place.
func TestPlanEditsSSHDConfigWhereNothingIsIncluded(t *testing.T) {
	main := sshdFixture(t, "alma-8", "root/etc/ssh/sshd_config")
	stubSSHD(t, writeHost(t, map[string]string{"/etc/ssh/sshd_config": main}), "")
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"permitrootlogin": "prohibit-password"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.File != "/etc/ssh/sshd_config" || !strings.Contains(plan.Content, "PermitRootLogin prohibit-password\n") || strings.Contains(plan.Content, "PermitRootLogin yes") {
		t.Fatalf("file=%q content:\n%s", plan.File, plan.Content)
	}
}

// openSUSE Tumbleweed has no /etc/ssh/sshd_config: the vendor file includes
// /etc/ssh/sshd_config.d, which is where the change goes, never /usr.
func TestPlanOnTumbleweedWritesTheEtcDropIn(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/usr/etc/ssh/sshd_config": sshdFixture(t, "opensuse-tumbleweed", "root/usr/etc/ssh/sshd_config"),
	})
	stubSSHD(t, root, "")
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.File != "/etc/ssh/sshd_config.d/00-just-dashboard.conf" {
		t.Fatalf("file = %q", plan.File)
	}
}

// After the write, sshd's own answer decides: a value it does not report is
// put back and said.
func TestApplyPutsBackAValueSSHDDoesNotUse(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"passwordauthentication": "no"})
	if err != nil {
		t.Fatal(err)
	}
	sshdBinary = func() (string, bool) { return "/usr/sbin/sshd", true }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		return "PasswordAuthentication yes\n", "", true
	}
	reloaded := false
	reloadSSHD = func(context.Context) (bool, error) { reloaded = true; return true, nil }
	_, err = svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, ErrSSHNotInForce) || reloaded {
		t.Fatalf("err=%v reloaded=%v", err, reloaded)
	}
	if _, err := os.Stat(filepath.Join(root, plan.File)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the new drop-in was left behind: %v", err)
	}
}

// A stopped sshd stays stopped, and the apply says the settings wait for it.
func TestApplyDoesNotStartAStoppedSSHD(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	reloadSSHD = func(context.Context) (bool, error) { return false, nil }
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if err != nil || !res.NotRunning || res.Reloaded || res.Failure() != nil {
		t.Fatalf("res=%+v err=%v", res, err)
	}
}

// statusLines keeps what an apply says, for a test that reads its words.
type statusLines struct{ said []string }

func (s *statusLines) Status(format string, args ...any) {
	s.said = append(s.said, fmt.Sprintf(format, args...))
}
func (s *statusLines) Line(string, string) {}

// Behind a socket an idle sshd.service is not "stopped": the next connection
// starts it with the new file, and the apply says that instead.
func TestApplyOnAnIdleSocketSaysWhenItApplies(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	for _, tc := range []struct {
		name   string
		socket SSHSocket
		want   string
	}{
		{"stopped", SSHSocket{}, "sshd is not running"},
		{"socket", SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}}, "starts on the next connection"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := writeHost(t, map[string]string{
				"/etc/ssh/sshd_config":              ubuntuMain,
				"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
				"/home/deploy/.ssh/authorized_keys": deploy + "\n",
			})
			stubSSHD(t, root, "")
			reloadSSHD = func(context.Context) (bool, error) { return false, nil }
			svc := New()
			plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
			if err != nil {
				t.Fatal(err)
			}
			readSSHSocket = func(context.Context) SSHSocket { return tc.socket }
			out := &statusLines{}
			res, err := svc.ApplySSHPlan(t.Context(), plan, out)
			if err != nil || !res.NotRunning {
				t.Fatalf("res=%+v err=%v", res, err)
			}
			if last := out.said[len(out.said)-1]; !strings.Contains(last, tc.want) {
				t.Fatalf("said %q, want %q", last, tc.want)
			}
		})
	}
}

func TestParseUnitShow(t *testing.T) {
	// Debian: sshd.service is ssh.service's alias, so both answer as ssh.
	debian := "Id=ssh.service\nLoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n\nId=ssh.service\nLoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n"
	if svc := parseUnitShow(debian); svc == nil || svc.Unit != "ssh.service" || svc.Active != "inactive" || svc.Enabled != "disabled" {
		t.Fatalf("debian = %+v", svc)
	}
	// RHEL: ssh.service is not found; sshd.service is.
	rhel := "Id=ssh.service\nLoadState=not-found\nActiveState=inactive\nUnitFileState=\n\nId=sshd.service\nLoadState=loaded\nActiveState=active\nUnitFileState=enabled\n"
	if svc := parseUnitShow(rhel); svc == nil || svc.Unit != "sshd.service" || svc.Active != "active" {
		t.Fatalf("rhel = %+v", svc)
	}
	if svc := parseUnitShow("Id=ssh.service\nLoadState=not-found\n\nId=sshd.service\nLoadState=not-found\n"); svc != nil {
		t.Fatalf("no unit = %+v", svc)
	}
}

// Keys are read the way sshd reads them: AuthorizedKeysFile's tokens, a
// relative path from the home, an absolute path, options, comments, a line
// sshd would refuse, a home that cannot be read.
func TestKeyedAccountsReadEveryKeyFile(t *testing.T) {
	deploy, deployFP := edKey(t, "deploy@laptop")
	ci, ciFP := edKey(t, "ci")
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	rsaPub, _ := ssh.NewPublicKey(&rsaKey.PublicKey)
	rsaLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(rsaPub))) + " old-laptop"
	root := writeHost(t, map[string]string{
		"/etc/passwd": strings.Join([]string{
			"root:x:0:0:root:/root:/bin/bash",
			"deploy:x:1000:1000::/home/deploy:/bin/bash",
			"git:x:1001:1001::/srv/git:/usr/sbin/nologin",
			"ubuntu:x:1002:1002::/home/ubuntu:/bin/bash",
		}, "\n") + "\n",
		"/home/deploy/.ssh/authorized_keys":  "# keys\n" + deploy + "\nnot a key at all\n" + `from="192.0.2.0/24",no-pty ` + ci + "\n",
		"/home/deploy/.ssh/authorized_keys2": rsaLine + "\n",
		"/etc/ssh/keys/git":                  deploy + "\n",
		"/home/ubuntu/.ssh/authorized_keys":  deploy + "\n",
	})
	if err := os.Chmod(filepath.Join(root, "/home/ubuntu/.ssh/authorized_keys"), 0); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() == 0 {
		t.Skip("root reads every file")
	}
	h := sshHost{root: root}
	passwd, _ := os.Open(h.path("/etc/passwd"))
	defer passwd.Close()
	accounts, unreadable := keyedAccountsFrom(passwd, []string{"%h/.ssh/authorized_keys", ".ssh/authorized_keys2", "/etc/ssh/keys/%u"}, h.path)
	if unreadable != 1 {
		t.Errorf("unreadable = %d", unreadable)
	}
	if len(accounts) != 2 || accounts[0].User != "deploy" || accounts[1].User != "git" {
		t.Fatalf("accounts = %+v", accounts)
	}
	d := accounts[0]
	if d.Keys != 3 || d.Entries[0].Fingerprint != deployFP || d.Entries[0].Comment != "deploy@laptop" || d.Entries[0].Line != 2 {
		t.Fatalf("deploy = %+v", d)
	}
	if d.Entries[1].Fingerprint != ciFP || strings.Join(d.Entries[1].Options, ",") != `from="192.0.2.0/24",no-pty` {
		t.Errorf("options = %+v", d.Entries[1])
	}
	if d.Entries[2].Type != "ssh-rsa" || d.Entries[2].Bits != 2048 || d.Entries[2].File != "/home/deploy/.ssh/authorized_keys2" {
		t.Errorf("rsa = %+v", d.Entries[2])
	}
	if !accounts[1].NoShell || accounts[1].Entries[0].File != "/etc/ssh/keys/git" {
		t.Errorf("git = %+v", accounts[1])
	}
}

func TestExpandKeyFile(t *testing.T) {
	acct := passwdEntry{User: "deploy", UID: "1000", Home: "/home/deploy"}
	for pattern, want := range map[string]string{
		".ssh/authorized_keys":    "/home/deploy/.ssh/authorized_keys",
		"%h/.ssh/keys":            "/home/deploy/.ssh/keys",
		"/etc/ssh/keys/%u":        "/etc/ssh/keys/deploy",
		"/var/keys/%U/%%literal":  "/var/keys/1000/%literal",
		"/etc/ssh/../ssh/keys/%u": "/etc/ssh/keys/deploy",
	} {
		if got, ok := expandKeyFile(pattern, acct); !ok || got != want {
			t.Errorf("%s = %q, want %q", pattern, got, want)
		}
	}
	if _, ok := expandKeyFile("/etc/%z", acct); ok {
		t.Error("an unknown token was expanded")
	}
}

// The guards that turn on more than "a key exists".
func TestGuardSSHLockoutReadsHowALoginReallyGetsIn(t *testing.T) {
	settings := []SSHSetting{
		{Key: "passwordauthentication", Value: "yes"},
		{Key: "kbdinteractiveauthentication", Value: "yes"},
		{Key: "pubkeyauthentication", Value: "yes"},
		{Key: "permitrootlogin", Value: "prohibit-password"},
	}
	pam := SSHFacts{UsePAM: "yes"}
	// With keyboard-interactive on and PAM, a password still gets in: turning
	// PasswordAuthentication off on a host with no key is no lockout.
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, Facts: pam}, map[string]string{"passwordauthentication": "no"}); err != nil {
		t.Fatalf("refused while PAM still takes a password: %v", err)
	}
	// Both off, nobody keyed: a lockout.
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, Facts: pam}, map[string]string{"passwordauthentication": "no", "kbdinteractiveauthentication": "no"}); !errors.Is(err, ErrLockout) {
		t.Fatalf("allowed a lockout: %v", err)
	}
	// A key held only by an account with no shell is no way in.
	git := []KeyedAccount{{User: "git", Keys: 1, NoShell: true}}
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: git}, map[string]string{"passwordauthentication": "no", "kbdinteractiveauthentication": "no"}); !errors.Is(err, ErrLockout) {
		t.Fatalf("a nologin key counted: %v", err)
	}
	// AllowGroups that leaves out every keyed account.
	deploy := []KeyedAccount{{User: "deploy", Keys: 1, Groups: []string{"deploy", "sudo"}}}
	off := map[string]string{"passwordauthentication": "no", "kbdinteractiveauthentication": "no"}
	off["allowgroups"] = "admins"
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: deploy}, off); !errors.Is(err, ErrLockout) {
		t.Fatalf("allow groups: %v", err)
	}
	off["allowgroups"] = "sudo"
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: deploy}, off); err != nil {
		t.Fatalf("a keyed account in the group was refused: %v", err)
	}
	delete(off, "allowgroups")
	off["denyusers"] = "dep*"
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: deploy}, off); !errors.Is(err, ErrLockout) {
		t.Fatalf("deny users with a wildcard: %v", err)
	}
	// AuthenticationMethods nobody can pass.
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: deploy}, map[string]string{
		"authenticationmethods": "publickey,password", "passwordauthentication": "no",
	}); !errors.Is(err, ErrLockout) {
		t.Fatalf("an impossible method list: %v", err)
	}
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, KeyedAccounts: deploy, Facts: pam}, map[string]string{
		"authenticationmethods": "publickey,keyboard-interactive:pam",
	}); err != nil {
		t.Fatalf("a key and PAM's second factor: %v", err)
	}
	// A list that needs a key, with nobody keyed.
	if err := guardSSHLockout(&SSHDConfig{Settings: settings, Facts: pam}, map[string]string{
		"authenticationmethods": "publickey",
	}); !errors.Is(err, ErrLockout) {
		t.Fatalf("keys required with nobody keyed: %v", err)
	}
}

func TestValidateNewDirectives(t *testing.T) {
	for key, cases := range map[string]map[string]bool{
		"authenticationmethods":        {"any": true, "publickey": true, "publickey,keyboard-interactive:pam publickey,password": true, "publickey,publickey": false, "telepathy": false, "": false},
		"maxstartups":                  {"10": true, "10:30:100": true, "0": false, "10:0:100": false, "10:30:5": false, "x": false},
		"clientalivecountmax":          {"3": true, "0": true, "101": false},
		"allowgroups":                  {"sudo admins": true, "sudo@host": false},
		"kbdinteractiveauthentication": {"no": true, "maybe": false},
	} {
		def, ok := sshDirectiveFor(key)
		if !ok {
			t.Fatalf("%s is not offered", key)
		}
		for value, ok := range cases {
			if err := validateSSHValue(def, value); (err == nil) != ok {
				t.Errorf("%s=%q: err=%v want ok=%v", key, value, err, ok)
			}
		}
	}
	// The old name reaches the same directive.
	if def, ok := sshDirectiveFor("challengeresponseauthentication"); !ok || def.Key != "kbdinteractiveauthentication" {
		t.Error("ChallengeResponseAuthentication is not KbdInteractiveAuthentication")
	}
}

// sshd -T prints a list one name per line (captured on Debian 13 and Fedora).
func TestVerifyDumpReadsListsAndPorts(t *testing.T) {
	dump := parseSSHDDump("Port 22\nPort 2222\nAllowUsers deploy\nAllowUsers ubuntu@192.0.2.0/24\nMaxStartups 10:30:10\nPasswordAuthentication no\n")
	if err := verifyDump(dump, map[string]string{
		"port": "2222 22", "allowusers": "ubuntu@192.0.2.0/24 deploy", "maxstartups": "10", "passwordauthentication": "no",
	}); err != nil {
		t.Fatal(err)
	}
	if err := verifyDump(dump, map[string]string{"port": "2222"}); !errors.Is(err, ErrSSHNotInForce) {
		t.Fatalf("a port still listening: %v", err)
	}
}

// A Match in an included file ends with that file (checked against Debian 13
// and Fedora's sshd): the next file's lines are global again.
func TestMatchEndsWithItsFile(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                 ubuntuMain,
		"/etc/ssh/sshd_config.d/10-match.conf": "Match User deploy\n  PasswordAuthentication yes\n",
		"/etc/ssh/sshd_config.d/20-site.conf":  "PasswordAuthentication no\n",
	})
	tree, err := sshHost{root: root}.readTree("/etc/ssh/sshd_config", nil)
	if err != nil {
		t.Fatal(err)
	}
	v, ok := tree.first("passwordauthentication")
	if !ok || v.Value != "no" || v.File != "/etc/ssh/sshd_config.d/20-site.conf" || v.Line != 1 {
		t.Fatalf("first = %+v", v)
	}
	if len(tree.Matches) != 1 || tree.Matches[0].Criteria != "User deploy" || tree.Matches[0].Line != 1 {
		t.Fatalf("matches = %+v", tree.Matches)
	}
}

func TestSELinuxPortPlan(t *testing.T) {
	listing := "SELinux Port Type              Proto    Port Number\n\nssh_port_t                     tcp      22\nhttp_port_t                    tcp      80, 81, 443, 8008-8009\n"
	se := selinux{
		mode:  func(context.Context) string { return "Enforcing" },
		ports: func(context.Context) (string, bool) { return listing, true },
	}
	need, err := se.plan(t.Context(), []string{"22", "2222"})
	if err != nil || strings.Join(need, ",") != "2222" {
		t.Fatalf("need=%v err=%v", need, err)
	}
	if r := parseSemanagePorts(listing)["http_port_t"]; len(r) != 4 || r[3] != (sePorts{8008, 8009}) {
		t.Fatalf("http = %+v", r)
	}
	se.ports = func(context.Context) (string, bool) { return "", false }
	if _, err := se.plan(t.Context(), []string{"2222"}); !errors.Is(err, ErrSELinuxPort) || !strings.Contains(err.Error(), "semanage port -a -t ssh_port_t -p tcp 2222") {
		t.Fatalf("enforcing without semanage: %v", err)
	}
	se.mode = func(context.Context) string { return "Permissive" }
	if need, err := se.plan(t.Context(), []string{"2222"}); err != nil || len(need) != 0 {
		t.Fatalf("permissive: %v %v", need, err)
	}
	// A port another type holds is taken over with -m.
	var calls []string
	se.label = func(_ context.Context, verb, port string) (string, error) {
		calls = append(calls, verb+" "+port)
		if verb == "-a" {
			return "ValueError: Port tcp/8008 already defined", errors.New("exit 1")
		}
		return "", nil
	}
	if err := se.apply(t.Context(), []string{"8008"}); err != nil || strings.Join(calls, ";") != "-a 8008;-m 8008" {
		t.Fatalf("calls=%v err=%v", calls, err)
	}
}

// Everything that reads text here is one pass: a configuration of 200,000
// lines and a key file of 50,000 are read in well under a second.
func TestSSHReadsAreLinear(t *testing.T) {
	var b strings.Builder
	b.WriteString(ubuntuMain)
	for i := 0; i < 200_000; i++ {
		b.WriteString("AcceptEnv LC_X\n")
	}
	root := writeHost(t, map[string]string{"/etc/ssh/sshd_config": b.String()})
	start := time.Now()
	if _, err := (sshHost{root: root}).readTree("/etc/ssh/sshd_config", nil); err != nil {
		t.Fatal(err)
	}
	line, _ := edKey(t, "k")
	var keys strings.Builder
	for i := 0; i < 50_000; i++ {
		keys.WriteString(line + "\n")
	}
	got := parseAuthorizedKeys(strings.NewReader(keys.String()), "/x")
	if len(got) != maxKeysPerAccount {
		t.Fatalf("keys = %d", len(got))
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("took %v", d)
	}
}
