package netsec

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakePeerEnv is a host's /etc/ssh in a temp folder, an sshd whose -t
// answer, effective configuration and reload a test decides.
type fakePeerEnv struct {
	dir       string
	testOK    bool
	reloadErr error
	reloads   int
	// override, when set, is a value sshd -T reports instead of the block's;
	// only for a connection from overrideFrom when that is set.
	override     map[string]string
	overrideFrom string
	// asked is every connection sshd -T was asked about.
	asked []string
	// seen is the drop-in as each sshd -t saw it.
	seen []string
}

func newFakePeerEnv(t *testing.T, includes bool) *fakePeerEnv {
	t.Helper()
	dir := t.TempDir()
	main := "Port 22\nSubsystem sftp internal-sftp\n"
	if includes {
		main = "Include /etc/ssh/sshd_config.d/*.conf\n" + main
	}
	if err := os.WriteFile(filepath.Join(dir, "sshd_config"), []byte(main), 0o644); err != nil {
		t.Fatal(err)
	}
	return &fakePeerEnv{dir: dir, testOK: true}
}

func (f *fakePeerEnv) env() peerEnv {
	return peerEnv{
		dir:  f.dir,
		sshd: func() (string, bool) { return "/usr/sbin/sshd", true },
		test: func(context.Context) (bool, string) {
			b, _ := os.ReadFile(filepath.Join(f.dir, "sshd_config.d", peersDropIn))
			f.seen = append(f.seen, string(b))
			if f.testOK {
				return true, ""
			}
			return false, "/etc/ssh/sshd_config.d/99-just-dashboard-peers.conf line 3: Bad configuration option"
		},
		effective: func(_ context.Context, c sshdConn) (map[string][]string, error) {
			user := c.User
			f.asked = append(f.asked, c.spec())
			// sshd -T for this user, as the block in the file says.
			b, _ := os.ReadFile(filepath.Join(f.dir, "sshd_config.d", peersDropIn))
			out := map[string][]string{"allowtcpforwarding": {"yes"}, "permittty": {"yes"}}
			in := false
			for _, line := range strings.Split(string(b), "\n") {
				fields := strings.Fields(line)
				if len(fields) < 2 {
					continue
				}
				if fields[0] == "Match" {
					in = fields[2] == user
					continue
				}
				if in {
					out[strings.ToLower(fields[0])] = fields[1:]
				}
			}
			for k, v := range f.override {
				if f.overrideFrom == "" || f.overrideFrom == c.Addr {
					out[k] = []string{v}
				}
			}
			return out, nil
		},
		reload: func(context.Context) error {
			f.reloads++
			return f.reloadErr
		},
	}
}

func (f *fakePeerEnv) file() (string, bool) {
	b, err := os.ReadFile(filepath.Join(f.dir, "sshd_config.d", peersDropIn))
	return string(b), err == nil
}

var peerA = PeerAccess{
	User: "jdpeer-7a0d3c1e", Chroot: "/var/lib/just-dashboard/peers/7a0d3c1e-0000-4000-8000-000000000002",
	Start: "/backups", KeysFile: "/etc/ssh/just-dashboard-peers/jdpeer-7a0d3c1e",
}

var peerB = PeerAccess{
	User: "jdpeer-b0b0b0b0", Chroot: "/var/lib/just-dashboard/peers/b0b0b0b0-1",
	Start: "/backups", KeysFile: "/etc/ssh/just-dashboard-peers/jdpeer-b0b0b0b0",
}

func TestPeerAccessWritesAMatchBlockPerAccountInItsOwnDropIn(t *testing.T) {
	f := newFakePeerEnv(t, true)
	if err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{peerB, peerA}); err != nil {
		t.Fatal(err)
	}
	got, ok := f.file()
	if !ok || f.reloads != 1 {
		t.Fatalf("file %v, reloads %d", ok, f.reloads)
	}
	want := `# Written by Just Dashboard for backup partners. Each account below can
# only use SFTP inside its own folder. Removing a partner in Just Hub
# removes its block; editing this file by hand is undone on the next change.

Match User jdpeer-7a0d3c1e
	ChrootDirectory /var/lib/just-dashboard/peers/7a0d3c1e-0000-4000-8000-000000000002
	ForceCommand internal-sftp -d /backups
	AuthorizedKeysFile /etc/ssh/just-dashboard-peers/jdpeer-7a0d3c1e
	PasswordAuthentication no
	PubkeyAuthentication yes
	AllowTcpForwarding no
	AllowStreamLocalForwarding no
	AllowAgentForwarding no
	GatewayPorts no
	X11Forwarding no
	PermitTunnel no
	PermitTTY no

Match User jdpeer-b0b0b0b0
	ChrootDirectory /var/lib/just-dashboard/peers/b0b0b0b0-1
	ForceCommand internal-sftp -d /backups
	AuthorizedKeysFile /etc/ssh/just-dashboard-peers/jdpeer-b0b0b0b0
	PasswordAuthentication no
	PubkeyAuthentication yes
	AllowTcpForwarding no
	AllowStreamLocalForwarding no
	AllowAgentForwarding no
	GatewayPorts no
	X11Forwarding no
	PermitTunnel no
	PermitTTY no
`
	if got != want {
		t.Fatalf("drop-in:\n%s", got)
	}
	// The settings page's drop-in is a different file: nothing it appends
	// can land under these blocks.
	if peersDropIn == managedDropIn {
		t.Fatal("the blocks share the settings page's file")
	}
	// The same again changes nothing and reloads nothing.
	if err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{peerA, peerB}); err != nil || f.reloads != 1 {
		t.Fatalf("again: %v, reloads %d", err, f.reloads)
	}
	// None left removes the file.
	if err := f.env().apply(t.Context(), PeerListen{}, nil); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.file(); ok {
		t.Fatal("an empty drop-in stayed")
	}
}

func TestPeerAccessPutsThePreviousFileBackOnEveryFailure(t *testing.T) {
	for name, tc := range map[string]struct {
		set  func(f *fakePeerEnv)
		want error
	}{
		"sshd -t":    {func(f *fakePeerEnv) { f.testOK = false }, ErrSSHInvalid},
		"overridden": {func(f *fakePeerEnv) { f.override = map[string]string{"forcecommand": "none"} }, ErrPeerRuleOverridden},
		"reload":     {func(f *fakePeerEnv) { f.reloadErr = errors.New("no unit") }, nil},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFakePeerEnv(t, true)
			if err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{peerA}); err != nil {
				t.Fatal(err)
			}
			before, _ := f.file()
			tc.set(f)
			err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{peerA, peerB})
			if err == nil || (tc.want != nil && !errors.Is(err, tc.want)) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if after, _ := f.file(); after != before {
				t.Fatalf("the file was not put back:\n%s", after)
			}
		})
	}
}

// A block that holds for loopback but loses, for a sender's connection, to an
// earlier Match on the tailnet's addresses is refused and put back: sshd is
// asked about the connection a sender really makes.
func TestPeerAccessIsCheckedForTheConnectionASenderMakes(t *testing.T) {
	listen := PeerListen{Addr: netip.MustParseAddr("100.101.1.2"), Port: 2222}
	for _, from := range []string{"100.101.1.2", "100.64.0.1", "100.127.255.254"} {
		f := newFakePeerEnv(t, true)
		f.override, f.overrideFrom = map[string]string{"chrootdirectory": "none"}, from
		err := f.env().apply(t.Context(), listen, []PeerAccess{peerA})
		if !errors.Is(err, ErrPeerRuleOverridden) || !strings.Contains(err.Error(), from) {
			t.Fatalf("overridden from %s = %v", from, err)
		}
		if _, ok := f.file(); ok {
			t.Fatalf("the file stayed after a check from %s failed", from)
		}
	}
	f := newFakePeerEnv(t, true)
	if err := f.env().apply(t.Context(), listen, []PeerAccess{peerA}); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"user=jdpeer-7a0d3c1e,host=localhost,addr=127.0.0.1",
		"user=jdpeer-7a0d3c1e,host=100.101.1.2,addr=100.101.1.2,laddr=100.101.1.2,lport=2222",
		"user=jdpeer-7a0d3c1e,host=100.64.0.1,addr=100.64.0.1,laddr=100.101.1.2,lport=2222",
		"user=jdpeer-7a0d3c1e,host=100.127.255.254,addr=100.127.255.254,laddr=100.101.1.2,lport=2222",
	}
	if strings.Join(f.asked, "\n") != strings.Join(want, "\n") {
		t.Fatalf("asked:\n%s", strings.Join(f.asked, "\n"))
	}
}

func TestPeerAccessNeedsAnSSHServerThatReadsDropInsFirst(t *testing.T) {
	f := newFakePeerEnv(t, false)
	if err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{peerA}); !errors.Is(err, ErrNoDropIns) {
		t.Fatalf("no include = %v", err)
	}
	f = newFakePeerEnv(t, true)
	e := f.env()
	e.sshd = func() (string, bool) { return "", false }
	if err := e.apply(t.Context(), PeerListen{}, []PeerAccess{peerA}); !errors.Is(err, ErrNoSSHServer) {
		t.Fatalf("no sshd = %v", err)
	}
	if _, ok := f.file(); ok {
		t.Fatal("a file was written")
	}
}

func TestPeerAccessRefusesValuesSshdWouldReadAsMore(t *testing.T) {
	f := newFakePeerEnv(t, true)
	for _, p := range []PeerAccess{
		{User: "root", Chroot: peerA.Chroot, Start: "/backups", KeysFile: peerA.KeysFile},
		{User: peerA.User, Chroot: "/var/lib/x\nMatch all", Start: "/backups", KeysFile: peerA.KeysFile},
		{User: peerA.User, Chroot: "/var/lib/../etc", Start: "/backups", KeysFile: peerA.KeysFile},
		{User: peerA.User, Chroot: peerA.Chroot, Start: "/backups -R", KeysFile: peerA.KeysFile},
	} {
		if err := f.env().apply(t.Context(), PeerListen{}, []PeerAccess{p}); err == nil {
			t.Errorf("%+v was accepted", p)
		}
	}
}

func TestADirectiveIsNeverAddedInsideAMatchBlock(t *testing.T) {
	in := "PermitRootLogin yes\n\nMatch User backup\n\tPasswordAuthentication yes\n\tX11Forwarding yes\n"
	got := applyDirectives(in, map[string]string{"passwordauthentication": "no", "port": "2222"}, true)
	want := "PermitRootLogin yes\n\n# Set by Just Dashboard\nPasswordAuthentication no\nPort 2222\n\nMatch User backup\n\tPasswordAuthentication yes\n\tX11Forwarding yes\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
	// A global value that is there is replaced where it stands, and one with
	// an equals sign or a tab is still the same keyword.
	got = applyDirectives("PasswordAuthentication=yes\nX11Forwarding\tyes\nMatch all\n\tX11Forwarding yes\n",
		map[string]string{"passwordauthentication": "no", "x11forwarding": "no"}, false)
	want = "PasswordAuthentication no\nX11Forwarding no\nMatch all\n\tX11Forwarding yes\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestTheEd25519HostKeyIsReadWithoutItsComment(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "rsa.pub"), []byte("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQC root@box\n"), 0o644)
	line := "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
	os.WriteFile(filepath.Join(dir, "ed.pub"), []byte(line+" root@my-real-host\n"), 0o644)
	got, err := ed25519HostKey([]string{filepath.Join(dir, "rsa"), "relative", filepath.Join(dir, "ed")})
	if err != nil || got != line {
		t.Fatalf("host key = %q %v", got, err)
	}
	if _, err := ed25519HostKey([]string{filepath.Join(dir, "rsa")}); err == nil {
		t.Fatal("no ed25519 key answered one")
	}
}
