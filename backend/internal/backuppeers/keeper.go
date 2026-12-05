package backuppeers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"golang.org/x/crypto/ssh"
)

// The keeper's half. For each sender a hub pairs it with, a keeper holds:
//
//   - an account, jdpeer-…, with no password and no shell (AccountNames);
//   - a folder only that account can write, <Root>/<sender>/backups, inside
//     a chroot, <Root>/<sender>, that is root's and nobody else's;
//   - a key file, <KeysDir>/<account>, root's, holding exactly the
//     sender's public key with the restrict option, and read by sshd for
//     that account only. sshd opens it as the account, so it lives outside
//     the dashboard's data directory, which only root may enter;
//   - an sshd Match block (netsec.ApplyPeerAccess) that shuts the account in
//     SFTP inside its chroot, with every forward, tunnel and TTY off.
//
// Every step can be repeated, so a second accept answers the same, and the
// order makes each half-made state shut: the account exists before its
// folder is given to it, the block is in force before the key is written,
// and on removal the key goes first.

// DefaultRoot is where a keeper keeps senders' folders: a directory the
// dashboard owns, root's, on the host at the same path as in its container.
const DefaultRoot = "/var/lib/just-dashboard/peers"

// DefaultKeysDir holds the partners' key files: under /etc/ssh, which the
// container mounts at the host's path, and which every account may enter.
const DefaultKeysDir = "/etc/ssh/just-dashboard-peers"

// keptSetting holds the keeper's records.
const keptSetting = "backup.peers.kept"

// StartPath is where a sender's SFTP session starts, inside its chroot.
const StartPath = "/backups"

var (
	// ErrSelf is a sender id that is this server's own.
	ErrSelf = errors.New("the sender is this server itself: a server cannot keep its own backups as a partner")
	// ErrNoTailnet is a keeper that has no tailnet IPv4 address to give.
	ErrNoTailnet = errors.New("this server has no tailnet IPv4 address")
	// ErrWritesPaused is a new sender while partners' writes are paused
	// for the disk floor (space.go).
	ErrWritesPaused = errors.New("this server's disk is nearly full, so it takes no new backup partner until there is room again")
)

// notSupported marks what this host cannot do (no SSH server, no drop-ins,
// no tailnet address, no Ed25519 host key).
type notSupported struct{ error }

func (n notSupported) Unwrap() error { return n.error }

// NotSupported reports whether err is something this host cannot do.
func NotSupported(err error) bool {
	var n notSupported
	return errors.As(err, &n)
}

// keyOptions go before the sender's key in its file. restrict closes every
// forward, the agent, X11 and a TTY on the key itself; command="internal-sftp"
// makes SFTP the one thing it can run, so an operator's earlier Match that
// sets ForceCommand none (sshd -T is asked only about some connections, see
// netsec.PeerListen) still gives the key no shell and no command. A
// ForceCommand of the operator's own still wins over it: sshd puts the
// configured one first.
const keyOptions = `restrict,command="internal-sftp"`

// SSHD is what the keeper needs of the SSH server: netsec.Service.
type SSHD interface {
	PeerAccessSupported() error
	ApplyPeerAccess(ctx context.Context, listen netsec.PeerListen, peers []netsec.PeerAccess) error
	SSHPort(ctx context.Context) (int, error)
	HostKeyEd25519(ctx context.Context) (string, error)
}

// Accounts changes the host's accounts (HostAccounts).
type Accounts interface {
	// Lookup finds an account in the host's passwd.
	Lookup(name string) (Account, bool, error)
	// Ensure makes the account, or brings one this keeper made back to what
	// it should be: home, no shell, no password, not expired.
	Ensure(ctx context.Context, name, home, comment string) error
	// Lock stops new sign-ins and ends what the account has running.
	Lock(ctx context.Context, name string) error
	// Delete removes the account, leaving its home where it is.
	Delete(ctx context.Context, name string) error
	// EndSessions ends everything the account has running.
	EndSessions(ctx context.Context, name string) error
}

// Account is what the keeper reads of one.
type Account struct {
	UID, GID    int
	Home, Shell string
}

// Place is where a sender writes: the answer to backup.peer.accept.
type Place struct {
	Host    string
	Port    int
	User    string
	Path    string
	HostKey string
}

// record is one sender, as the keeper stores it.
type record struct {
	Sender string `json:"sender"`
	User   string `json:"user"`
	// Key is the sender's public key, "<type> <base64>".
	Key     string    `json:"key"`
	Since   time.Time `json:"since,omitzero"`
	Updated time.Time `json:"updated,omitzero"`
}

// Keeper makes and removes senders' places on this host.
type Keeper struct {
	Root     string
	KeysDir  string
	Settings Settings
	SSHD     SSHD
	Accounts Accounts
	// Address is this server's tailnet IPv4 address.
	Address func(ctx context.Context) (netip.Addr, error)
	// Chown, Now and Statfs are for tests; os.Lchown, time.Now and
	// statfs(2) by default.
	Chown  func(path string, uid, gid int) error
	Now    func() time.Time
	Statfs func(path string) (Space, error)
	// Log hears when partners' writes pause or resume for the disk floor,
	// and why a check of it failed; nil says nothing.
	Log *slog.Logger

	mu    sync.Mutex
	usage usage
	pmu   sync.Mutex
	pause pause
}

func (k *Keeper) now() time.Time {
	if k.Now != nil {
		return k.Now().UTC()
	}
	return time.Now().UTC()
}

func (k *Keeper) chown(path string, uid, gid int) error {
	if k.Chown != nil {
		return k.Chown(path, uid, gid)
	}
	return os.Lchown(path, uid, gid)
}

func (k *Keeper) chroot(sender string) string { return filepath.Join(k.Root, sender) }
func (k *Keeper) folder(sender string) string {
	return filepath.Join(k.Root, sender, filepath.Base(StartPath))
}
func (k *Keeper) keysDir() string             { return k.KeysDir }
func (k *Keeper) keysFile(user string) string { return filepath.Join(k.keysDir(), user) }

func (k *Keeper) access(r record) netsec.PeerAccess {
	return netsec.PeerAccess{User: r.User, Chroot: k.chroot(r.Sender), Start: StartPath, KeysFile: k.keysFile(r.User)}
}

func (k *Keeper) accessOf(recs []record) []netsec.PeerAccess {
	out := make([]netsec.PeerAccess, 0, len(recs))
	for _, r := range recs {
		out = append(out, k.access(r))
	}
	return out
}

func (k *Keeper) load(ctx context.Context) ([]record, error) {
	raw, ok, err := k.Settings.Setting(ctx, keptSetting)
	if err != nil || !ok || raw == "" {
		return []record{}, err
	}
	var recs []record
	if err := json.Unmarshal([]byte(raw), &recs); err != nil {
		return nil, errors.New("the stored backup partners are malformed")
	}
	return recs, nil
}

func (k *Keeper) save(ctx context.Context, recs []record) error {
	raw, err := json.Marshal(recs)
	if err != nil {
		return err
	}
	return k.Settings.SetSetting(ctx, keptSetting, string(raw))
}

func find(recs []record, sender string) (int, bool) {
	for i, r := range recs {
		if r.Sender == sender {
			return i, true
		}
	}
	return -1, false
}

// Accept makes, or makes again, the place for sender's backups, with key as
// the one way in. own is this server's id on the link.
func (k *Keeper) Accept(ctx context.Context, own, sender string, key ssh.PublicKey) (Place, error) {
	if !SenderIDRule.MatchString(sender) {
		return Place{}, fmt.Errorf("%q is not a server id", sender)
	}
	if sender == own {
		return Place{}, ErrSelf
	}
	if err := k.SSHD.PeerAccessSupported(); err != nil {
		return Place{}, notSupported{err}
	}
	addr, err := k.Address(ctx)
	if err != nil || !addr.Is4() {
		return Place{}, notSupported{ErrNoTailnet}
	}
	port, err := k.SSHD.SSHPort(ctx)
	if err != nil {
		return Place{}, notSupported{err}
	}
	hostKey, err := k.SSHD.HostKeyEd25519(ctx)
	if err != nil {
		return Place{}, notSupported{err}
	}

	k.mu.Lock()
	defer k.mu.Unlock()
	recs, err := k.load(ctx)
	if err != nil {
		return Place{}, err
	}
	i, existing := find(recs, sender)
	// A keeper that keeps nobody has nothing for the floor's check to hold,
	// so it is read here too: a new account is never made on a disk already
	// under it.
	if !existing && (k.pause.on || k.underFloor()) {
		return Place{}, ErrWritesPaused
	}
	if !existing {
		name, err := k.freeName(recs, sender)
		if err != nil {
			return Place{}, err
		}
		now := k.now()
		recs = append(recs, record{Sender: sender, User: name, Since: now, Updated: now})
		i = len(recs) - 1
		// The name is reserved before anything is made on the host, so a
		// retry after a crash finds the account it made as its own.
		if err := k.save(ctx, recs); err != nil {
			return Place{}, err
		}
	}
	rec := recs[i]
	listen := netsec.PeerListen{Addr: addr, Port: port}
	if err := k.provision(ctx, listen, rec, recs, key); err != nil {
		if !existing {
			k.unprovision(ctx, listen, rec, slices.Delete(slices.Clone(recs), i, i+1))
			recs = slices.Delete(recs, i, i+1)
			_ = k.save(ctx, recs)
		}
		return Place{}, err
	}
	if text := KeyText(key); rec.Key != text {
		recs[i].Key, recs[i].Updated = text, k.now()
		if err := k.save(ctx, recs); err != nil {
			return Place{}, err
		}
	}
	k.usage.stale()
	return Place{Host: addr.String(), Port: port, User: rec.User, Path: StartPath, HostKey: hostKey}, nil
}

// freeName is the first of the sender's names that no other sender has and
// no account of the host already holds.
func (k *Keeper) freeName(recs []record, sender string) (string, error) {
	for _, name := range AccountNames(sender) {
		if slices.ContainsFunc(recs, func(r record) bool { return r.User == name }) {
			continue
		}
		if _, found, err := k.Accounts.Lookup(name); err != nil {
			return "", err
		} else if found {
			continue
		}
		return name, nil
	}
	return "", ErrNoFreeName
}

// provision makes every part of rec's place on the host, in the order that
// keeps a half-made one shut.
func (k *Keeper) provision(ctx context.Context, listen netsec.PeerListen, rec record, recs []record, key ssh.PublicKey) error {
	if k.KeysDir == "" {
		return errors.New("the keeper has no directory for its key files")
	}
	for _, dir := range []string{k.Root, k.keysDir(), k.chroot(rec.Sender)} {
		if err := k.ensureDir(dir, 0o755, 0, 0); err != nil {
			return err
		}
	}
	if err := k.Accounts.Ensure(ctx, rec.User, k.chroot(rec.Sender), "Just Dashboard backup partner"); err != nil {
		return fmt.Errorf("make the account %s: %w", rec.User, err)
	}
	acct, found, err := k.Accounts.Lookup(rec.User)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("the account %s was made but cannot be found", rec.User)
	}
	if err := k.ensureDir(k.folder(rec.Sender), 0o700, acct.UID, acct.GID); err != nil {
		return err
	}
	if err := k.SSHD.ApplyPeerAccess(ctx, listen, k.accessOf(recs)); err != nil {
		// A host without the SSH server or drop-ins it needs cannot do this;
		// a block sshd rejects, or applies otherwise than written, is a
		// failure the spec gives no word (7.9.3: "failed").
		if errors.Is(err, netsec.ErrNoSSHServer) || errors.Is(err, netsec.ErrNoDropIns) {
			return notSupported{err}
		}
		return err
	}
	// The key's own options (keyOptions) hold even where an operator's
	// earlier Match wins over the block; without the block sshd does not
	// read this file at all.
	// While writes are paused for the disk floor the file holds no key, and
	// the next check that finds room writes it (space.go).
	return writeRootFile(k.keysFile(rec.User), k.keyLine(KeyText(key)), k.chown)
}

// unprovision takes back what a failed first accept made. Best effort: what
// is left is shut, and the next accept or remove finishes it.
func (k *Keeper) unprovision(ctx context.Context, listen netsec.PeerListen, rec record, remaining []record) {
	_ = os.Remove(k.keysFile(rec.User))
	_ = k.SSHD.ApplyPeerAccess(ctx, listen, k.accessOf(remaining))
	if _, found, _ := k.Accounts.Lookup(rec.User); found {
		_ = k.Accounts.Delete(ctx, rec.User)
	}
	// Only empty folders: a first accept wrote nothing into them. A folder
	// kept from an earlier pairing is not empty, and provision gave it to the
	// account just deleted: it goes back to root, as Remove left it, so no
	// later account given the same uid owns it.
	if err := os.Remove(k.folder(rec.Sender)); err != nil && !os.IsNotExist(err) {
		_ = k.giveToRoot(k.folder(rec.Sender))
	}
	_ = os.Remove(k.chroot(rec.Sender))
}

// Remove takes sender's place apart: its key, its account and its sshd
// block, and with purge its folder. Without purge the folder stays for the
// owner, given to root so no later account that reuses the number can read
// it. It reports whether there was anything to remove.
func (k *Keeper) Remove(ctx context.Context, sender string, purge bool) (bool, error) {
	if !SenderIDRule.MatchString(sender) {
		return false, fmt.Errorf("%q is not a server id", sender)
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	recs, err := k.load(ctx)
	if err != nil {
		return false, err
	}
	removed := false
	if i, ok := find(recs, sender); ok {
		rec := recs[i]
		remaining := slices.Delete(slices.Clone(recs), i, i+1)
		if err := os.Remove(k.keysFile(rec.User)); err != nil && !os.IsNotExist(err) {
			return false, err
		}
		if _, found, err := k.Accounts.Lookup(rec.User); err != nil {
			return false, err
		} else if found {
			if err := k.Accounts.Lock(ctx, rec.User); err != nil {
				return false, fmt.Errorf("lock the account %s: %w", rec.User, err)
			}
		}
		if err := k.SSHD.ApplyPeerAccess(ctx, k.listen(ctx), k.accessOf(remaining)); err != nil {
			return false, err
		}
		if _, found, err := k.Accounts.Lookup(rec.User); err == nil && found {
			if err := k.Accounts.Delete(ctx, rec.User); err != nil {
				return false, fmt.Errorf("remove the account %s: %w", rec.User, err)
			}
		}
		if err := k.save(ctx, remaining); err != nil {
			return false, err
		}
		removed = true
	}
	chroot := k.chroot(sender)
	if _, err := os.Lstat(chroot); err == nil {
		if purge {
			// Through the path rules, rooted at the peers directory: only
			// ever a folder under it, never the directory itself.
			if err := files.New([]string{k.Root}).Delete(chroot, true); err != nil {
				return removed, err
			}
			removed = true
		} else if removed {
			if err := k.giveToRoot(k.folder(sender)); err != nil {
				return removed, err
			}
			if err := k.retireTransfer(sender); err != nil {
				return removed, err
			}
		}
	}
	k.usage.stale()
	return removed, nil
}

// Folder is the folder sender's backups are kept in on this host, while it
// is a sender here or its folder was kept after it stopped being one. A lane
// that moves an app onto this server (hub 0.8) reads the sender's archives
// from it. The sender's account writes in it and can make links there that
// point anywhere on this host: a reader opens what it finds without
// following a link (os.Lstat, O_NOFOLLOW) and never as root through one.
func (k *Keeper) Folder(ctx context.Context, sender string) (string, bool, error) {
	if !SenderIDRule.MatchString(sender) {
		return "", false, nil
	}
	recs, err := k.load(ctx)
	if err != nil {
		return "", false, err
	}
	dir := k.folder(sender)
	if _, ok := find(recs, sender); ok {
		return dir, true, nil
	}
	if st, err := os.Lstat(dir); err == nil && st.IsDir() {
		return dir, true, nil
	}
	return "", false, nil
}

// Owner is the sender an account was made for, if it is one of this
// keeper's.
func (k *Keeper) Owner(ctx context.Context, user string) (string, bool, error) {
	if !IsAccountName(user) {
		return "", false, nil
	}
	recs, err := k.load(ctx)
	if err != nil {
		return "", false, err
	}
	for _, r := range recs {
		if r.User == user {
			return r.Sender, true, nil
		}
	}
	return "", false, nil
}

// listen is where senders connect, for checking the remaining accounts'
// blocks on a removal: what can be read now, or loopback only. A removal must
// not wait on the tailnet being up.
func (k *Keeper) listen(ctx context.Context) netsec.PeerListen {
	addr, err := k.Address(ctx)
	if err != nil || !addr.Is4() {
		return netsec.PeerListen{}
	}
	port, err := k.SSHD.SSHPort(ctx)
	if err != nil {
		return netsec.PeerListen{}
	}
	return netsec.PeerListen{Addr: addr, Port: port}
}

// ensureDir makes dir, or holds one that is there to mode and owner. A link
// in its place is refused: sshd and the sender would follow it.
func (k *Keeper) ensureDir(dir string, mode os.FileMode, uid, gid int) error {
	st, err := os.Lstat(dir)
	switch {
	case os.IsNotExist(err):
		if err := os.Mkdir(dir, mode); err != nil {
			return err
		}
	case err != nil:
		return err
	case !st.IsDir():
		return fmt.Errorf("%s is not a directory", dir)
	}
	if err := os.Chmod(dir, mode); err != nil {
		return err
	}
	return k.chown(dir, uid, gid)
}

// giveToRoot makes everything under dir root's, without following a link.
func (k *Keeper) giveToRoot(dir string) error {
	return filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		return k.chown(path, 0, 0)
	})
}

// writeRootFile writes a file root's and readable by all, through a
// temporary name, so sshd never reads half of it.
func writeRootFile(path, content string, chown func(string, int, int) error) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".jd-key-*")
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
	if err := chown(tmp.Name(), 0, 0); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
