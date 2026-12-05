package backuppeers

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"golang.org/x/crypto/ssh"
)

type fakeSettings struct {
	mu sync.Mutex
	m  map[string]string
}

func (f *fakeSettings) Setting(_ context.Context, key string) (string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	v, ok := f.m[key]
	return v, ok, nil
}

func (f *fakeSettings) SetSetting(_ context.Context, key, value string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.m[key] = value
	return nil
}

type fakeSSHD struct {
	supported error
	applyErr  error
	applied   [][]netsec.PeerAccess
	listens   []netsec.PeerListen
}

func (f *fakeSSHD) PeerAccessSupported() error { return f.supported }
func (f *fakeSSHD) ApplyPeerAccess(_ context.Context, l netsec.PeerListen, p []netsec.PeerAccess) error {
	f.listens = append(f.listens, l)
	if f.applyErr != nil {
		return f.applyErr
	}
	f.applied = append(f.applied, p)
	return nil
}
func (f *fakeSSHD) SSHPort(context.Context) (int, error) { return 2222, nil }
func (f *fakeSSHD) HostKeyEd25519(context.Context) (string, error) {
	return "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey", nil
}

func (f *fakeSSHD) last() []netsec.PeerAccess {
	if len(f.applied) == 0 {
		return nil
	}
	return f.applied[len(f.applied)-1]
}

type fakeAccounts struct {
	accounts map[string]Account
	calls    []string
	next     int
}

func (f *fakeAccounts) Lookup(name string) (Account, bool, error) {
	a, ok := f.accounts[name]
	return a, ok, nil
}

func (f *fakeAccounts) Ensure(_ context.Context, name, home, _ string) error {
	f.calls = append(f.calls, "ensure "+name)
	if a, ok := f.accounts[name]; ok {
		a.Home, a.Shell = home, "/usr/sbin/nologin"
		f.accounts[name] = a
		return nil
	}
	f.next++
	f.accounts[name] = Account{UID: 900 + f.next, GID: 900 + f.next, Home: home, Shell: "/usr/sbin/nologin"}
	return nil
}

func (f *fakeAccounts) Lock(_ context.Context, name string) error {
	f.calls = append(f.calls, "lock "+name)
	return nil
}

func (f *fakeAccounts) EndSessions(_ context.Context, name string) error {
	f.calls = append(f.calls, "end "+name)
	return nil
}

func (f *fakeAccounts) Delete(_ context.Context, name string) error {
	f.calls = append(f.calls, "delete "+name)
	delete(f.accounts, name)
	return nil
}

type keeperEnv struct {
	k        *Keeper
	sshd     *fakeSSHD
	accounts *fakeAccounts
	owners   map[string][2]int
}

const (
	own      = "7a0d3c1e-0000-4000-8000-000000000001"
	senderA  = "7a0d3c1e-0000-4000-8000-000000000002"
	senderA2 = "7A0D3C1E-ffff-4000-8000-000000000003"
	senderB  = "b0b0b0b0-0000-4000-8000-000000000004"
)

func newKeeperEnv(t *testing.T) *keeperEnv {
	t.Helper()
	e := &keeperEnv{
		sshd:     &fakeSSHD{},
		accounts: &fakeAccounts{accounts: map[string]Account{}},
		owners:   map[string][2]int{},
	}
	var mu sync.Mutex
	e.k = &Keeper{
		Root: filepath.Join(t.TempDir(), "peers"), KeysDir: filepath.Join(t.TempDir(), "keys"), Settings: &fakeSettings{m: map[string]string{}},
		SSHD: e.sshd, Accounts: e.accounts,
		Address: func(context.Context) (netip.Addr, error) { return netip.MustParseAddr("100.101.102.103"), nil },
		Chown: func(path string, uid, gid int) error {
			mu.Lock()
			e.owners[path] = [2]int{uid, gid}
			mu.Unlock()
			return nil
		},
		// Room enough, whatever the disk the tests run on has free.
		Statfs: func(string) (Space, error) { return Space{Total: 100 << 30, Avail: 50 << 30}, nil },
	}
	return e
}

func newKey(t *testing.T) ssh.PublicKey {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	k, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestAcceptMakesAShutPlaceAndAnswersWhereToWrite(t *testing.T) {
	e := newKeeperEnv(t)
	key := newKey(t)
	place, err := e.k.Accept(t.Context(), own, senderA, key)
	if err != nil {
		t.Fatal(err)
	}
	want := Place{Host: "100.101.102.103", Port: 2222, User: "jdpeer-7a0d3c1e", Path: "/backups", HostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey"}
	if place != want {
		t.Fatalf("place = %+v, want %+v", place, want)
	}
	chroot := filepath.Join(e.k.Root, senderA)
	folder := filepath.Join(chroot, "backups")
	// The chroot and every directory above it inside the peers folder are
	// root's; only the folder is the account's, and only it can enter it.
	for path, owner := range map[string][2]int{e.k.Root: {0, 0}, chroot: {0, 0}, folder: {901, 901}, e.k.keysDir(): {0, 0}} {
		if e.owners[path] != owner {
			t.Fatalf("%s owned by %v, want %v", path, e.owners[path], owner)
		}
	}
	for path, mode := range map[string]os.FileMode{chroot: 0o755, folder: 0o700} {
		st, err := os.Stat(path)
		if err != nil || st.Mode().Perm() != mode {
			t.Fatalf("%s = %v %v", path, st.Mode(), err)
		}
	}
	keys, err := os.ReadFile(filepath.Join(e.k.KeysDir, "jdpeer-7a0d3c1e"))
	if err != nil || string(keys) != `restrict,command="internal-sftp" `+KeyText(key)+"\n" {
		t.Fatalf("keys file = %q %v", keys, err)
	}
	access := e.sshd.last()
	if len(access) != 1 || access[0] != (netsec.PeerAccess{User: "jdpeer-7a0d3c1e", Chroot: chroot, Start: "/backups", KeysFile: filepath.Join(e.k.KeysDir, "jdpeer-7a0d3c1e")}) {
		t.Fatalf("sshd = %+v", access)
	}
	if a := e.accounts.accounts["jdpeer-7a0d3c1e"]; a.Home != chroot {
		t.Fatalf("account = %+v", a)
	}
	if sender, ok, _ := e.k.Owner(t.Context(), "jdpeer-7a0d3c1e"); !ok || sender != senderA {
		t.Fatalf("owner = %q %v", sender, ok)
	}
	if dir, ok, _ := e.k.Folder(t.Context(), senderA); !ok || dir != folder {
		t.Fatalf("folder = %q %v", dir, ok)
	}
}

// sshd checks the blocks for the connection a sender makes: to this
// server's tailnet address and SSH port. A removal while the tailnet address
// cannot be read still goes ahead, checked for loopback.
func TestTheBlocksAreCheckedForTheTailnetConnection(t *testing.T) {
	e := newKeeperEnv(t)
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Accept(t.Context(), own, s, newKey(t)); err != nil {
			t.Fatal(err)
		}
	}
	want := netsec.PeerListen{Addr: netip.MustParseAddr("100.101.102.103"), Port: 2222}
	if got := e.sshd.listens[len(e.sshd.listens)-1]; got != want {
		t.Fatalf("accept checked %+v", got)
	}
	e.k.Address = func(context.Context) (netip.Addr, error) { return netip.Addr{}, ErrNoTailnet }
	if removed, err := e.k.Remove(t.Context(), senderA, false); err != nil || !removed {
		t.Fatalf("remove without the tailnet = %v %v", removed, err)
	}
	if got := e.sshd.listens[len(e.sshd.listens)-1]; got != (netsec.PeerListen{}) {
		t.Fatalf("remove checked %+v", got)
	}
}

func TestAcceptTwiceAnswersTheSameAndANewKeyReplacesTheOld(t *testing.T) {
	e := newKeeperEnv(t)
	key := newKey(t)
	first, err := e.k.Accept(t.Context(), own, senderA, key)
	if err != nil {
		t.Fatal(err)
	}
	again, err := e.k.Accept(t.Context(), own, senderA, key)
	if err != nil || again != first {
		t.Fatalf("again = %+v %v", again, err)
	}
	if n := len(e.accounts.accounts); n != 1 {
		t.Fatalf("%d accounts", n)
	}
	other := newKey(t)
	if p, err := e.k.Accept(t.Context(), own, senderA, other); err != nil || p != first {
		t.Fatalf("new key = %+v %v", p, err)
	}
	keys, _ := os.ReadFile(e.k.keysFile("jdpeer-7a0d3c1e"))
	if string(keys) != `restrict,command="internal-sftp" `+KeyText(other)+"\n" {
		t.Fatalf("keys = %q", keys)
	}
}

func TestASenderSharingTheFirstEightCharactersGetsTheLongerName(t *testing.T) {
	e := newKeeperEnv(t)
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	p, err := e.k.Accept(t.Context(), own, senderA2, newKey(t))
	if err != nil {
		t.Fatal(err)
	}
	if p.User != AccountNames(senderA2)[1] || !strings.HasPrefix(p.User, "jdpeer-7a0d3c1e-") || len(p.User) != len("jdpeer-7a0d3c1e-")+8 {
		t.Fatalf("second sender = %q", p.User)
	}
	if len(e.sshd.last()) != 2 {
		t.Fatalf("sshd = %+v", e.sshd.last())
	}
	// An account of that name made by somebody else is never taken over.
	e.accounts.accounts["jdpeer-b0b0b0b0"] = Account{UID: 1001, GID: 1001, Home: "/home/x", Shell: "/bin/bash"}
	p, err = e.k.Accept(t.Context(), own, senderB, newKey(t))
	if err != nil || p.User != AccountNames(senderB)[1] {
		t.Fatalf("taken name = %+v %v", p, err)
	}
	if a := e.accounts.accounts["jdpeer-b0b0b0b0"]; a.Home != "/home/x" {
		t.Fatalf("somebody's account was changed: %+v", a)
	}
	// Both names taken is unsafe, and nothing is made.
	e.accounts.accounts[AccountNames("c0c0c0c0-1")[0]] = Account{UID: 1002}
	e.accounts.accounts[AccountNames("c0c0c0c0-1")[1]] = Account{UID: 1003}
	if _, err := e.k.Accept(t.Context(), own, "c0c0c0c0-1", newKey(t)); !errors.Is(err, ErrNoFreeName) {
		t.Fatalf("no free name = %v", err)
	}
}

func TestAcceptRefusesItselfAndWhatTheHostCannotDo(t *testing.T) {
	e := newKeeperEnv(t)
	if _, err := e.k.Accept(t.Context(), own, own, newKey(t)); !errors.Is(err, ErrSelf) {
		t.Fatalf("self = %v", err)
	}
	e.sshd.supported = netsec.ErrNoSSHServer
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); !NotSupported(err) || !errors.Is(err, netsec.ErrNoSSHServer) {
		t.Fatalf("no sshd = %v", err)
	}
	e.sshd.supported = nil
	e.k.Address = func(context.Context) (netip.Addr, error) { return netip.Addr{}, ErrNoTailnet }
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); !NotSupported(err) {
		t.Fatalf("no tailnet = %v", err)
	}
	if len(e.accounts.accounts) != 0 || len(e.sshd.applied) != 0 {
		t.Fatalf("something was made: %+v %+v", e.accounts.accounts, e.sshd.applied)
	}
}

func TestAFailedFirstAcceptLeavesNothingBehind(t *testing.T) {
	e := newKeeperEnv(t)
	e.sshd.applyErr = netsec.ErrPeerRuleOverridden
	_, err := e.k.Accept(t.Context(), own, senderA, newKey(t))
	// An earlier Match that wins is "failed", not something the host
	// cannot do (7.9.3).
	if !errors.Is(err, netsec.ErrPeerRuleOverridden) || NotSupported(err) {
		t.Fatalf("err = %v", err)
	}
	if len(e.accounts.accounts) != 0 {
		t.Fatalf("account left: %+v", e.accounts.accounts)
	}
	if _, err := os.Stat(e.k.keysFile("jdpeer-7a0d3c1e")); !os.IsNotExist(err) {
		t.Fatalf("a key was written without the sshd block: %v", err)
	}
	if _, err := os.Stat(e.k.chroot(senderA)); !os.IsNotExist(err) {
		t.Fatalf("the folder stayed: %v", err)
	}
	if list, _ := e.k.List(t.Context()); len(list) != 0 {
		t.Fatalf("record stayed: %+v", list)
	}
}

// A folder kept from an earlier pairing is given to the new account by a
// first accept; when that accept fails, it goes back to root with the account.
func TestAFailedAcceptGivesAKeptFolderBackToRoot(t *testing.T) {
	e := newKeeperEnv(t)
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(e.k.folder(senderA), "a.tar.zst.age")
	if err := os.WriteFile(archive, []byte("ciphertext"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.k.Remove(t.Context(), senderA, false); err != nil {
		t.Fatal(err)
	}
	e.sshd.applyErr = netsec.ErrPeerRuleOverridden
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err == nil {
		t.Fatal("the accept did not fail")
	}
	if _, err := os.Stat(archive); err != nil {
		t.Fatalf("the kept archive went: %v", err)
	}
	if got := e.owners[e.k.folder(senderA)]; got != [2]int{0, 0} {
		t.Fatalf("the kept folder belongs to %v, not root", got)
	}
}

func TestRemoveTakesThePlaceApartAndPurgeDeletesTheFolder(t *testing.T) {
	e := newKeeperEnv(t)
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Accept(t.Context(), own, s, newKey(t)); err != nil {
			t.Fatal(err)
		}
	}
	archive := filepath.Join(e.k.folder(senderA), "a.tar.zst.age")
	if err := os.WriteFile(archive, []byte("ciphertext"), 0o600); err != nil {
		t.Fatal(err)
	}
	removed, err := e.k.Remove(t.Context(), senderA, false)
	if err != nil || !removed {
		t.Fatalf("remove = %v %v", removed, err)
	}
	if _, err := os.Stat(e.k.keysFile("jdpeer-7a0d3c1e")); !os.IsNotExist(err) {
		t.Fatal("the key stayed")
	}
	if got := strings.Join(e.accounts.calls, ","); !strings.Contains(got, "lock jdpeer-7a0d3c1e,delete jdpeer-7a0d3c1e") {
		t.Fatalf("calls = %s", got)
	}
	if last := e.sshd.last(); len(last) != 1 || last[0].User != "jdpeer-b0b0b0b0" {
		t.Fatalf("sshd = %+v", last)
	}
	// Without purge the folder stays for the owner, given to root.
	if _, err := os.Stat(archive); err != nil {
		t.Fatalf("archive gone: %v", err)
	}
	if e.owners[archive] != [2]int{0, 0} || e.owners[e.k.folder(senderA)] != [2]int{0, 0} {
		t.Fatalf("kept folder owners = %v %v", e.owners[archive], e.owners[e.k.folder(senderA)])
	}
	if dir, ok, _ := e.k.Folder(t.Context(), senderA); !ok || dir != e.k.folder(senderA) {
		t.Fatalf("kept folder = %q %v", dir, ok)
	}
	// Again: nothing there, until purge finds the kept folder.
	if removed, err := e.k.Remove(t.Context(), senderA, false); err != nil || removed {
		t.Fatalf("again = %v %v", removed, err)
	}
	if removed, err := e.k.Remove(t.Context(), senderA, true); err != nil || !removed {
		t.Fatalf("purge = %v %v", removed, err)
	}
	if _, err := os.Stat(e.k.chroot(senderA)); !os.IsNotExist(err) {
		t.Fatalf("purge left %v", err)
	}
	if removed, err := e.k.Remove(t.Context(), senderA, true); err != nil || removed {
		t.Fatalf("purge again = %v %v", removed, err)
	}
	// The other sender is untouched, and its folder is still there.
	if _, err := os.Stat(e.k.folder(senderB)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(e.k.Root); err != nil {
		t.Fatal("the peers directory went")
	}
}

func TestListReadsTheFoldersOffTheCallersPath(t *testing.T) {
	e := newKeeperEnv(t)
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	dir := e.k.folder(senderA)
	os.WriteFile(filepath.Join(dir, "one"), []byte("12345"), 0o600)
	os.MkdirAll(filepath.Join(dir, "sub"), 0o700)
	os.WriteFile(filepath.Join(dir, "sub", "two"), []byte("123"), 0o600)
	when := time.Unix(1764849000, 0)
	os.Chtimes(filepath.Join(dir, "sub", "two"), when, when.Add(time.Hour))
	os.Chtimes(filepath.Join(dir, "one"), when, when)
	// A link is never followed out of the folder.
	os.Symlink("/etc", filepath.Join(dir, "etc"))
	if err := e.k.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	list, err := e.k.List(t.Context())
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %+v %v", list, err)
	}
	got := list[0]
	if !got.Known || got.Bytes != 8 || got.Files != 2 || got.LastWriteAt == nil || got.LastWriteAt.Unix() != when.Add(time.Hour).Unix() || got.User != "jdpeer-7a0d3c1e" {
		t.Fatalf("kept = %+v", got)
	}
}

func TestParseKeyLineHoldsTheValuesRule(t *testing.T) {
	ed := KeyText(newKey(t))
	rsaKey := func(bits int) string {
		k, err := rsa.GenerateKey(rand.Reader, bits)
		if err != nil {
			t.Fatal(err)
		}
		pub, _ := ssh.NewPublicKey(&k.PublicKey)
		return KeyText(pub)
	}
	for _, tc := range []struct {
		line string
		ok   bool
	}{
		{ed, true},
		{ed + " jd-backup@web-1", true},
		{ed + " " + strings.Repeat("x", 128), true},
		{ed + " " + strings.Repeat("x", 129), false},
		{ed + " a‮b", false},
		{"restrict " + ed, false},
		{`command="x" ` + ed, false},
		{ed + "\n", false},
		{"ssh-dss AAAAB3NzaC1kc3MAAACBAP", false},
		{"ssh-ed25519 notbase64!", false},
		{"ecdsa-sha2-nistp256 " + strings.Fields(ed)[1], false},
		{rsaKey(3072), true},
		{rsaKey(2048), false},
		{strings.Repeat("a", 1025), false},
		{"", false},
	} {
		_, _, err := ParseKeyLine(tc.line)
		if (err == nil) != tc.ok {
			t.Errorf("%.60q: err = %v, want ok %v", tc.line, err, tc.ok)
		}
	}
}

func TestAccountNames(t *testing.T) {
	names := AccountNames("7A0D3C1E-0000-4000-8000-000000000001")
	if names[0] != "jdpeer-7a0d3c1e" || !strings.HasPrefix(names[1], "jdpeer-7a0d3c1e-") {
		t.Fatalf("names = %v", names)
	}
	if AccountNames("7a0d3c1e-0000-4000-8000-000000000001")[1] == names[1] {
		t.Fatal("ids that differ in case share a name")
	}
	for _, n := range names {
		if len(n) > 32 {
			t.Fatalf("%s is longer than a user name may be", n)
		}
	}
}

type fakeSealer struct{}

func (fakeSealer) Seal(p string) (string, error) { return "sealed:" + reverse(p), nil }
func (fakeSealer) Open(s string) (string, error) {
	if !strings.HasPrefix(s, "sealed:") {
		return "", errors.New("not sealed")
	}
	return reverse(strings.TrimPrefix(s, "sealed:")), nil
}

func reverse(s string) string {
	r := []rune(s)
	for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
		r[i], r[j] = r[j], r[i]
	}
	return string(r)
}

func TestTheSenderKeyIsMadeOnceAndKeptSealed(t *testing.T) {
	settings := &fakeSettings{m: map[string]string{}}
	k := &SenderKeys{Settings: settings, Sealer: fakeSealer{}}
	if _, err := k.Private(t.Context()); !errors.Is(err, ErrNoSenderKey) {
		t.Fatalf("before offer = %v", err)
	}
	pub, err := k.Offer(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if again, err := k.Offer(t.Context()); err != nil || again != pub {
		t.Fatalf("second offer = %q %v", again, err)
	}
	if _, comment, err := ParseKeyLine(pub); err != nil || comment != "jd-backup" || !strings.HasPrefix(pub, "ssh-ed25519 ") {
		t.Fatalf("public = %q %v", pub, err)
	}
	stored := settings.m["backup.peers.sender-key"]
	if !strings.HasPrefix(stored, "sealed:") || strings.Contains(stored, "PRIVATE KEY") {
		t.Fatalf("stored in the clear: %.60q", stored)
	}
	private, err := k.Private(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.ParsePrivateKey([]byte(private))
	if err != nil || KeyText(signer.PublicKey())+" jd-backup" != pub {
		t.Fatalf("private does not match: %v", err)
	}
}

// The key file sshd reads holds the sender's key with restrict and a forced
// internal-sftp of its own, as an accept writes it and as a resume after the
// disk floor writes it back: a Match of the operator's that drops the block's
// ForceCommand still leaves the key nothing but SFTP.
func TestTheKeyLineRunsOnlySFTP(t *testing.T) {
	e := newKeeperEnv(t)
	space := Space{Total: 100 << 30, Avail: 50 << 30}
	e.k.Statfs = func(string) (Space, error) { return space, nil }
	key := newKey(t)
	if _, err := e.k.Accept(t.Context(), own, senderA, key); err != nil {
		t.Fatal(err)
	}
	check := func(when string) {
		t.Helper()
		raw, err := os.ReadFile(e.k.keysFile("jdpeer-7a0d3c1e"))
		if err != nil {
			t.Fatal(err)
		}
		got, _, options, rest, err := ssh.ParseAuthorizedKey(raw)
		if err != nil || len(rest) != 0 {
			t.Fatalf("%s: %q does not parse as one line: %v", when, raw, err)
		}
		if KeyText(got) != KeyText(key) || strings.Join(options, ",") != `restrict,command="internal-sftp"` {
			t.Fatalf("%s: options %q, key %s", when, options, KeyText(got))
		}
	}
	check("accepted")
	space.Avail = 1 << 30
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	space.Avail = 50 << 30
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	check("resumed")
}
