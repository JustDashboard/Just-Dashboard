package hublink

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// SSH keys everywhere (hub-link-protocol.md 7.9.2 and 7.8.5): ssh.key.add and
// ssh.key.remove put one public key on, or take one off, one account a person
// signs in to, and the ssh heartbeat key says by fingerprint which keys each
// such account accepts, so the hub can say truthfully where a key is.
//
// This is the strongest capability of protocol 2: a key is a shell, root
// included. The rules a key line must meet are therefore checked twice, at step
// 12 (Parse) and again right before the write (linuxusers.AddHolderKey), and a
// removal that would leave an account no other way in is refused.

// SSHHost is what the ssh kinds and the ssh key need of this server: the api
// package's hub_ssh.go, over linuxusers.
type SSHHost interface {
	// KeyHolders is root and every account a person signs in to, with its keys'
	// fingerprints; linuxusers.ErrNoSSHServer on a host with no SSH server.
	KeyHolders(ctx context.Context) ([]linuxusers.KeyHolder, error)
	// AddKey puts line, with no options, in user's authorized_keys, recorded as
	// done by c.Actor. added is false when the account already had the key.
	AddKey(ctx context.Context, c accountlink.CommandContext, user, line string) (fingerprint string, added bool, err error)
	// RemoveKey spends the destructive budget under c.Actor and takes the key
	// out. removed is false when the account did not have it.
	RemoveKey(ctx context.Context, c accountlink.CommandContext, user, fingerprint string) (removed bool, err error)
}

// The ssh key's limits (7.8.5).
const (
	maxSSHUsers = 20
	maxSSHKeys  = 50
	// sshEvery is how often the reading is taken again off the heartbeat's
	// path: a person may change keys on the Users page at any time, and one
	// reading is a passwd read, an `sshd -T` and a few small files.
	sshEvery = time.Minute
)

var linuxUserRule = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

// SSHUser is one entry of ssh.users.
type SSHUser struct {
	Name string   `json:"name"`
	Keys []string `json:"keys"`
}

// SSHFact is the ssh key's value.
type SSHFact struct {
	Users []SSHUser `json:"users"`
	// More counts what was left out: one for each account left out to fit,
	// because its keys could not be read or because its name breaks the
	// rule, and one for each key left out of an account that is listed.
	More int `json:"more"`
}

// SSHKeys is the feature: its host and the ssh key's last reading, shared by
// its kinds (which read again after they run) and its heartbeat key (which
// takes the last reading). One per Service.
type SSHKeys struct {
	host  SSHHost
	now   func() time.Time
	spawn func(func())

	mu      sync.Mutex
	fact    *SSHFact
	ok      bool
	at      time.Time
	failed  bool
	reading bool
	// gen counts the readings a command took; a background reading started
	// before one is older than it and is dropped.
	gen uint64
}

// NewSSHKeys makes the feature from its host; nil without one.
func NewSSHKeys(h SSHHost) *SSHKeys {
	if h == nil {
		return nil
	}
	return &SSHKeys{host: h, now: time.Now, spawn: func(fn func()) { go fn() }}
}

// sshKinds are ssh.key.add and ssh.key.remove (7.9.2); none without the feature.
func sshKinds(f *SSHKeys) []Kind {
	if f == nil {
		return nil
	}
	target := func(v any) string {
		a := v.(sshKeyArgs)
		return a.user + " " + a.fingerprint
	}
	return []Kind{
		{Kind: accountlink.Kind{
			Name: "ssh.key.add", Scope: accountlink.ScopeMaintain, Capability: "ssh.keys",
			Parse: parseSSHKeyAdd, Run: f.runAdd, Target: target,
		}},
		{Kind: accountlink.Kind{
			Name: "ssh.key.remove", Scope: accountlink.ScopeMaintain, Capability: "ssh.keys",
			Parse: parseSSHKeyRemove, Run: f.runRemove, Target: target,
		}},
	}
}

// sshKeyArgs are either kind's arguments after step 12.
type sshKeyArgs struct {
	user        string
	line        string
	fingerprint string
}

func sshUser(a map[string]any) (string, error) {
	user, ok := a["user"].(string)
	if !ok || !linuxUserRule.MatchString(user) {
		return "", errors.New(`user must be a Linux user name matching ^[a-z_][a-z0-9_-]{0,31}$`)
	}
	return user, nil
}

// parseSSHKeyAdd is step 12 of ssh.key.add: exactly user and key, the key one
// line that meets linuxusers.ParseStrictKey.
func parseSSHKeyAdd(a map[string]any) (any, error) {
	if _, ok := a["key"]; len(a) != 2 || !ok {
		return nil, errors.New("ssh.key.add takes exactly user and key")
	}
	user, err := sshUser(a)
	if err != nil {
		return nil, err
	}
	line, ok := a["key"].(string)
	if !ok {
		return nil, errors.New("key must be a public key line")
	}
	k, err := linuxusers.ParseStrictKey(line)
	if err != nil {
		return nil, err
	}
	return sshKeyArgs{user: user, line: line, fingerprint: k.Fingerprint}, nil
}

// parseSSHKeyRemove is step 12 of ssh.key.remove: exactly user and fingerprint.
func parseSSHKeyRemove(a map[string]any) (any, error) {
	if _, ok := a["fingerprint"]; len(a) != 2 || !ok {
		return nil, errors.New("ssh.key.remove takes exactly user and fingerprint")
	}
	user, err := sshUser(a)
	if err != nil {
		return nil, err
	}
	fp, ok := a["fingerprint"].(string)
	if !ok || !linuxusers.ValidFingerprint(fp) {
		return nil, errors.New(`fingerprint must match ^SHA256:[A-Za-z0-9+/]{43}$`)
	}
	return sshKeyArgs{user: user, fingerprint: fp}, nil
}

func (f *SSHKeys) runAdd(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	a := v.(sshKeyArgs)
	// Read again whatever happened, so the heartbeat the engine sends after
	// the result says where the key is now (7.9.2).
	defer f.refresh(ctx)
	fp, added, err := f.host.AddKey(ctx, c, a.user, a.line)
	if err != nil {
		return accountlink.Answer{}, sshReason(err, a.user)
	}
	out := fmt.Sprintf("Added the key %s to %s", fp, a.user)
	if !added {
		out = fmt.Sprintf("%s already has the key %s", a.user, fp)
	}
	return accountlink.Answer{Output: out, Data: map[string]any{"fingerprint": fp, "added": added}}, nil
}

func (f *SSHKeys) runRemove(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	a := v.(sshKeyArgs)
	defer f.refresh(ctx)
	removed, err := f.host.RemoveKey(ctx, c, a.user, a.fingerprint)
	if err != nil {
		return accountlink.Answer{}, sshReason(err, a.user)
	}
	out := fmt.Sprintf("Removed the key %s from %s", a.fingerprint, a.user)
	if !removed {
		out = fmt.Sprintf("%s does not have the key %s", a.user, a.fingerprint)
	}
	return accountlink.Answer{Output: out, Data: map[string]any{"removed": removed}}, nil
}

// sshReason gives an error from the host its word (7.3.2). A failure that
// already has one (a spent budget) keeps it; one with none is a plain failure.
func sshReason(err error, user string) error {
	switch {
	case accountlink.ReasonOf(err) != "":
		return err
	case errors.Is(err, linuxusers.ErrNoSSHServer):
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server has no SSH server")
	case errors.Is(err, linuxusers.ErrHomeNotOwned):
		// Checked before ErrNotFound, which it is wrapped in: the hub reads
		// not_found, and a person reads why.
		return accountlink.RefuseWith(accountlink.ReasonNotFound,
			"%s has no home directory of its own on this server, so its SSH keys are not managed from the hub", user)
	case errors.Is(err, linuxusers.ErrNotFound):
		return accountlink.RefuseWith(accountlink.ReasonNotFound,
			"%s is not an account people sign in to over SSH on this server", user)
	case errors.Is(err, linuxusers.ErrUnusableKey):
		return accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", err.Error())
	case errors.Is(err, linuxusers.ErrOnlyWayIn), errors.Is(err, linuxusers.ErrLastWayIn):
		return accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s", err.Error())
	}
	return err
}

// sshKey is the ssh entry of keyRegistry (7.8.5): maintain scope, only while
// ssh.keys is on, from the last reading. Absent until the first reading, after
// one that failed, and on a host with no SSH server.
func sshKey(f *SSHKeys) HeartbeatKey {
	return HeartbeatKey{
		Name: "ssh", Scope: accountlink.ScopeMaintain, Capability: "ssh.keys", Halve: halveSSH,
		Read: func(context.Context, accountlink.State) (any, bool, error) {
			if f == nil {
				return nil, false, nil
			}
			fact, ok := f.get()
			if !ok || fact == nil {
				return nil, false, nil
			}
			return fact, true, nil
		},
	}
}

// read takes one reading. A host with no SSH server is an answer: nil, known.
func (f *SSHKeys) read(ctx context.Context) (*SSHFact, error) {
	var holders []linuxusers.KeyHolder
	err := safego.Try(nil, "hub link ssh reading", func() error {
		var err error
		holders, err = f.host.KeyHolders(ctx)
		return err
	})
	if errors.Is(err, linuxusers.ErrNoSSHServer) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return keepSSH(holders), nil
}

// store keeps a reading taken at; the caller holds mu.
func (f *SSHKeys) store(at time.Time, fact *SSHFact, err error) {
	f.at, f.failed = at, err != nil
	if err != nil {
		// What is not known now is not sent, rather than an older answer
		// that reads as current.
		f.fact, f.ok = nil, false
		return
	}
	f.fact, f.ok = fact, true
}

// get returns the last reading, and starts the next in the background when it
// is due, as the fleet fields do (fleet.go).
func (f *SSHKeys) get() (*SSHFact, bool) {
	now := f.now()
	f.mu.Lock()
	due := f.at.IsZero() || now.Before(f.at) || now.Sub(f.at) >= sshEvery ||
		(f.failed && now.Sub(f.at) >= readRetry)
	start := due && !f.reading
	if start {
		f.reading = true
	}
	gen := f.gen
	f.mu.Unlock()
	if start {
		f.spawn(func() {
			ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
			defer cancel()
			fact, err := f.read(ctx)
			f.mu.Lock()
			defer f.mu.Unlock()
			f.reading = false
			if f.gen != gen {
				return
			}
			f.store(now, fact, err)
		})
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.fact, f.ok
}

// refresh takes a reading now, after a command, newer than any reading still
// under way.
func (f *SSHKeys) refresh(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), readTimeout)
	defer cancel()
	fact, err := f.read(ctx)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gen++
	f.store(f.now(), fact, err)
}

// keepSSH keeps what the rules of 7.8.5 allow: a fingerprint that breaks its
// rule is dropped, and past 20 accounts or 50 keys of one account the rest is
// counted in more. An account whose keys could not be read, or whose name the
// wire cannot carry (useradd elsewhere takes "first.last"), is counted there
// too and not listed: a hub that sees more above 0 knows the list is not
// whole, rather than reading a key such an account holds as on no account
// here. Never nil.
func keepSSH(holders []linuxusers.KeyHolder) *SSHFact {
	fact := &SSHFact{Users: []SSHUser{}}
	for _, h := range holders {
		if !linuxUserRule.MatchString(h.Name) || h.Unread || len(fact.Users) == maxSSHUsers {
			fact.More++
			continue
		}
		u := SSHUser{Name: h.Name, Keys: []string{}}
		for _, fp := range h.Fingerprints {
			if !linuxusers.ValidFingerprint(fp) {
				continue
			}
			if len(u.Keys) == maxSSHKeys {
				fact.More++
				continue
			}
			u.Keys = append(u.Keys, fp)
		}
		fact.Users = append(fact.Users, u)
	}
	return fact
}

// halveSSH is ssh's Halve in the shared budget (7.8.1). Whole accounts go
// before any key of an account that stays listed: a key cut from a listed
// account reads as "not there" to the hub, an account cut reads as "not known".
// The last accounts go first, so root, listed first, stays longest. Nothing is
// changed in place: the value is the reading every heartbeat shares.
func halveSSH(v any) (any, int) {
	f := v.(*SSHFact)
	switch {
	case len(f.Users) > 1:
		keep := len(f.Users) / 2
		cut := len(f.Users) - keep
		return &SSHFact{Users: f.Users[:keep:keep], More: f.More + cut}, cut
	case len(f.Users) == 1 && len(f.Users[0].Keys) > 0:
		keys := f.Users[0].Keys
		keep := len(keys) / 2
		cut := len(keys) - keep
		return &SSHFact{Users: []SSHUser{{Name: f.Users[0].Name, Keys: keys[:keep:keep]}}, More: f.More + cut}, cut
	}
	return v, 0
}
