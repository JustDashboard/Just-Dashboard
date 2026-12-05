package netsec

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"golang.org/x/crypto/ssh"
)

// SFTP-only accounts for backup partners (hub-link-protocol.md 7.9.3).
//
// A keeper gives each sender an account that can do one thing: SFTP inside a
// folder of its own. sshd is what enforces it, with a Match block per account
// in a drop-in of its own, 99-just-dashboard-peers.conf, beside the managed
// one the SSH settings page writes. Two files rather than one: a Match block
// captures every directive after it in the same file, and the settings page
// appends directives to its file, so the blocks live where nothing is ever
// appended. sshd ends a Match at the end of an included file (servconf.c:
// "Don't let included files clobber the containing file's Match state"), so
// the block captures nothing of sshd_config's own lines either.
//
// A host whose sshd_config does not include sshd_config.d gets no partner
// accounts: the blocks would have to go into sshd_config itself, beside lines
// a person edits.
//
// The block is checked twice: by `sshd -t`, the file put back when it fails,
// and then by asking sshd for the effective configuration of each account
// (`sshd -T -C user=…`), because an earlier Match or a global ForceCommand
// would win over ours and sshd -t would not say so. sshd answers for one
// connection, so it is asked for loopback and for connections from the
// tailnet to this server's tailnet address and SSH port, the way a sender
// really arrives: an earlier `Match Address 100.64.0.0/10` or `Match
// LocalAddress` block that wins only there is caught as well. The account's key is read
// only from the file the block names, so without the block in force the
// account has no key at all.

// peersDropIn is the drop-in of the partner accounts' blocks.
const peersDropIn = "99-just-dashboard-peers.conf"

// PeerAccess is one partner account as sshd confines it.
type PeerAccess struct {
	// User is the account, jdpeer-….
	User string
	// Chroot is the folder sshd shuts it in, root's and not writable by
	// anyone else, all the way up.
	Chroot string
	// Start is where its SFTP session starts, inside the chroot: /backups.
	Start string
	// KeysFile is the one file sshd reads its key from, outside the chroot.
	KeysFile string
}

var (
	// ErrNoSSHServer is a host with no SSH server the dashboard can manage.
	ErrNoSSHServer = errors.New("this server has no SSH server the dashboard can manage")
	// ErrNoDropIns is a host whose sshd_config does not include
	// sshd_config.d before it sets anything.
	ErrNoDropIns = errors.New("this server's sshd_config does not include sshd_config.d first, where the dashboard writes a backup partner's access")
	// ErrPeerRuleOverridden is a block sshd accepted but does not apply as
	// written, because something read before it wins.
	ErrPeerRuleOverridden = errors.New("sshd does not apply the backup partner's limits as written")
)

var (
	peerUserRe = regexp.MustCompile(`^jdpeer-[a-z0-9-]{1,25}$`)
	peerPathRe = regexp.MustCompile(`^/[A-Za-z0-9._/-]{1,255}$`)
	// sshdWriteMu keeps two changes to sshd's files from testing each
	// other's half: a rejected file is put back, and a test run while
	// another change is mid-way would blame and undo the wrong one.
	sshdWriteMu sync.Mutex
)

// PeerListen is where senders really connect: this server's tailnet address
// and the port sshd answers on. The zero value checks loopback only, for a
// removal on a server whose tailnet address cannot be read just then.
type PeerListen struct {
	Addr netip.Addr
	Port int
}

// sshdConn is one connection sshd is asked about with `sshd -T -C`.
type sshdConn struct {
	User, Host, Addr, LAddr string
	LPort                   int
}

func (c sshdConn) spec() string {
	// Older sshd asks for user, host and addr together.
	spec := "user=" + c.User + ",host=" + c.Host + ",addr=" + c.Addr
	if c.LAddr != "" {
		spec += ",laddr=" + c.LAddr + ",lport=" + strconv.Itoa(c.LPort)
	}
	return spec
}

// peerProbeAddrs are senders' addresses as sshd would see them: both ends of
// the tailnet's range, beside this server's own address, which a Match for
// "my tailnet" covers whatever its width.
var peerProbeAddrs = []netip.Addr{netip.MustParseAddr("100.64.0.1"), netip.MustParseAddr("100.127.255.254")}

// conns are the connections a partner account is checked for.
func (l PeerListen) conns(user string) []sshdConn {
	out := []sshdConn{{User: user, Host: "localhost", Addr: "127.0.0.1"}}
	if !l.Addr.IsValid() || l.Port < 1 || l.Port > 65535 {
		return out
	}
	addrs := append([]netip.Addr{l.Addr}, peerProbeAddrs...)
	for _, a := range addrs {
		out = append(out, sshdConn{User: user, Host: a.String(), Addr: a.String(), LAddr: l.Addr.String(), LPort: l.Port})
	}
	return out
}

func (p PeerAccess) valid() error {
	if !peerUserRe.MatchString(p.User) {
		return fmt.Errorf("%q is not a partner account", p.User)
	}
	for _, path := range []string{p.Chroot, p.Start, p.KeysFile} {
		if !peerPathRe.MatchString(path) || filepath.Clean(path) != path || strings.Contains(path, "..") {
			return fmt.Errorf("%q is not a path sshd can be given here", path)
		}
	}
	return nil
}

// peerBlock is the Match block of one account. Every way out of SFTP is
// closed by name: a shell (ForceCommand), the filesystem (ChrootDirectory),
// TCP and socket forwarding, the agent, X11, tunnels and a TTY.
func peerBlock(p PeerAccess) string {
	lines := []string{
		"Match User " + p.User,
		"\tChrootDirectory " + p.Chroot,
		"\tForceCommand internal-sftp -d " + p.Start,
		"\tAuthorizedKeysFile " + p.KeysFile,
		"\tPasswordAuthentication no",
		"\tPubkeyAuthentication yes",
		"\tAllowTcpForwarding no",
		"\tAllowStreamLocalForwarding no",
		"\tAllowAgentForwarding no",
		"\tGatewayPorts no",
		"\tX11Forwarding no",
		"\tPermitTunnel no",
		"\tPermitTTY no",
	}
	return strings.Join(lines, "\n") + "\n"
}

// peersFileContent is the whole drop-in for these accounts, in a stable
// order; empty for none.
func peersFileContent(peers []PeerAccess) string {
	if len(peers) == 0 {
		return ""
	}
	sorted := append([]PeerAccess(nil), peers...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].User < sorted[j].User })
	var b strings.Builder
	b.WriteString("# Written by Just Dashboard for backup partners. Each account below can\n")
	b.WriteString("# only use SFTP inside its own folder. Removing a partner in Just Hub\n")
	b.WriteString("# removes its block; editing this file by hand is undone on the next change.\n")
	for _, p := range sorted {
		b.WriteString("\n")
		b.WriteString(peerBlock(p))
	}
	return b.String()
}

// peerEnv is what the partner accounts' sshd work touches on the host, so a
// test can give its own.
type peerEnv struct {
	dir string
	// sshd finds sshd; test runs `sshd -t`; effective runs `sshd -T -C`;
	// reload asks the daemon to read its files again.
	sshd      func() (string, bool)
	test      func(ctx context.Context) (bool, string)
	effective func(ctx context.Context, c sshdConn) (map[string][]string, error)
	reload    func(ctx context.Context) error
}

func hostPeerEnv() peerEnv {
	return peerEnv{
		dir: sshConfigDir, sshd: sshdBinary, test: sshdTest, reload: reloadSSH,
		effective: func(ctx context.Context, c sshdConn) (map[string][]string, error) {
			bin, ok := sshdBinary()
			if !ok {
				return nil, ErrNoSSHServer
			}
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			out, err := hostexec.CommandOnHost(ctx, bin, "-T", "-C", c.spec()).CombinedOutput()
			if err != nil {
				return nil, fmt.Errorf("sshd -T: %s", strings.TrimSpace(string(out)))
			}
			return parseSSHDDump(string(out)), nil
		},
	}
}

// PeerAccessSupported says whether partner accounts can be made here: an SSH
// server, and an sshd_config that includes sshd_config.d first.
func (s *Service) PeerAccessSupported() error {
	return hostPeerEnv().supported()
}

func (e peerEnv) supported() error {
	if _, ok := e.sshd(); !ok {
		return ErrNoSSHServer
	}
	if !includesDropIns(e.dir) {
		return ErrNoDropIns
	}
	return nil
}

// ApplyPeerAccess makes the partner accounts' drop-in say exactly peers:
// written, tested with `sshd -t`, each account's effective configuration
// checked for loopback and for a sender's connection to listen, and sshd
// reloaded. Any failure puts the previous file back, so sshd keeps reading
// what it read before.
func (s *Service) ApplyPeerAccess(ctx context.Context, listen PeerListen, peers []PeerAccess) error {
	return hostPeerEnv().apply(ctx, listen, peers)
}

func (e peerEnv) apply(ctx context.Context, listen PeerListen, peers []PeerAccess) error {
	for _, p := range peers {
		if err := p.valid(); err != nil {
			return err
		}
	}
	if err := e.supported(); err != nil {
		return err
	}
	sshdWriteMu.Lock()
	defer sshdWriteMu.Unlock()
	path := filepath.Join(e.dir, "sshd_config.d", peersDropIn)
	original, existed := readFileOrEmpty(path)
	content := peersFileContent(peers)
	if content == original && (existed || content == "") {
		// Already so; still confirm sshd applies it, which costs no reload.
		return e.verify(ctx, listen, peers)
	}
	restore := func() { restoreSSHFile(path, original, existed) }
	if content == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
	} else if err := writePeersFile(path, content); err != nil {
		return err
	}
	if ok, out := e.test(ctx); !ok {
		restore()
		return fmt.Errorf("%w: %s", ErrSSHInvalid, clipLine(out))
	}
	if err := e.verify(ctx, listen, peers); err != nil {
		restore()
		return err
	}
	if err := e.reload(ctx); err != nil {
		restore()
		return fmt.Errorf("sshd did not reload: %w", err)
	}
	return nil
}

// verify asks sshd how it would treat each account, on every connection
// listen names, and refuses anything but what its block says.
func (e peerEnv) verify(ctx context.Context, listen PeerListen, peers []PeerAccess) error {
	for _, p := range peers {
		for _, c := range listen.conns(p.User) {
			if err := e.verifyConn(ctx, p, c); err != nil {
				return err
			}
		}
	}
	return nil
}

func (e peerEnv) verifyConn(ctx context.Context, p PeerAccess, c sshdConn) error {
	values, err := e.effective(ctx, c)
	if err != nil {
		return err
	}
	want := map[string]string{
		"chrootdirectory":            p.Chroot,
		"forcecommand":               "internal-sftp -d " + p.Start,
		"authorizedkeysfile":         p.KeysFile,
		"passwordauthentication":     "no",
		"allowtcpforwarding":         "no",
		"allowstreamlocalforwarding": "no",
		"allowagentforwarding":       "no",
		"gatewayports":               "no",
		"x11forwarding":              "no",
		"permittunnel":               "no",
		"permittty":                  "no",
	}
	keys := make([]string, 0, len(want))
	for k := range want {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if got := strings.Join(values[k], " "); got != want[k] {
			return fmt.Errorf("%w: for %s from %s, %s is %q", ErrPeerRuleOverridden, p.User, c.Addr, k, got)
		}
	}
	return nil
}

// writePeersFile writes the drop-in through a temporary file, root's and
// readable by all, as sshd's own files are.
func writePeersFile(path, content string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".jd-sshd-peers-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func clipLine(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		return s[:300] + "…"
	}
	return s
}

// SSHPort is the port SSH answers on here, as the settings page reads it.
func (s *Service) SSHPort(ctx context.Context) (int, error) {
	cfg := s.SSHDStatus(ctx)
	if !cfg.Available {
		return 0, ErrNoSSHServer
	}
	var port int
	if _, err := fmt.Sscanf(first(cfg.Ports, "22"), "%d", &port); err != nil || port < 1 || port > 65535 {
		return 0, fmt.Errorf("sshd's port %q is not a number", first(cfg.Ports, "22"))
	}
	return port, nil
}

// HostKeyEd25519 is the SSH server's Ed25519 host key, as "ssh-ed25519
// <base64>" without the comment (which names the machine). It reads the keys
// sshd says it loads, and the usual file when it does not say.
func (s *Service) HostKeyEd25519(ctx context.Context) (string, error) {
	paths := []string{}
	if bin, ok := sshdBinary(); ok {
		runCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		out, err := hostexec.CommandOnHost(runCtx, bin, "-T").Output()
		cancel()
		if err == nil {
			paths = append(paths, parseSSHDDump(string(out))["hostkey"]...)
		}
	}
	paths = append(paths, filepath.Join(sshConfigDir, "ssh_host_ed25519_key"))
	return ed25519HostKey(paths)
}

func ed25519HostKey(paths []string) (string, error) {
	for _, p := range paths {
		if !filepath.IsAbs(p) {
			continue
		}
		raw, err := os.ReadFile(p + ".pub")
		if err != nil {
			continue
		}
		key, _, _, _, err := ssh.ParseAuthorizedKey(raw)
		if err != nil || key.Type() != ssh.KeyAlgoED25519 {
			continue
		}
		return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key))), nil
	}
	return "", errors.New("this SSH server has no Ed25519 host key")
}
