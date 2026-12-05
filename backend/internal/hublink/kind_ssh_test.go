package hublink

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
	"golang.org/x/crypto/ssh"
)

// ssh.key.add, ssh.key.remove and the ssh key (hub-link-protocol.md 7.9.2,
// 7.8.5), against a host that keeps authorized_keys in memory. The rules a key
// line must meet, and who may hold one, are linuxusers' and proved there; the
// whole of it on a real sshd is the container run of the pull request.

type fakeSSH struct {
	mu       sync.Mutex
	noServer bool
	accounts map[string][]string // name → fingerprints, root and people only
	order    []string
	calls    []string
	// refuse is what the next AddKey or RemoveKey returns instead.
	refuse error
	reads  int
}

func newFakeSSH() *fakeSSH {
	return &fakeSSH{accounts: map[string][]string{"root": {}, "ion": {}}, order: []string{"root", "ion"}}
}

func (f *fakeSSH) KeyHolders(context.Context) ([]linuxusers.KeyHolder, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.noServer {
		return nil, linuxusers.ErrNoSSHServer
	}
	out := []linuxusers.KeyHolder{}
	for _, n := range f.order {
		out = append(out, linuxusers.KeyHolder{Name: n, Fingerprints: slices.Clone(f.accounts[n])})
	}
	return out, nil
}

func (f *fakeSSH) AddKey(_ context.Context, c accountlink.CommandContext, user, line string) (string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "add "+user+" as "+c.Actor)
	if err := f.refuse; err != nil {
		f.refuse = nil
		return "", false, err
	}
	keys, ok := f.accounts[user]
	if !ok {
		return "", false, linuxusers.ErrNotKeyHolder
	}
	k, err := linuxusers.ParseStrictKey(line)
	if err != nil {
		return "", false, err
	}
	if slices.Contains(keys, k.Fingerprint) {
		return k.Fingerprint, false, nil
	}
	f.accounts[user] = append(keys, k.Fingerprint)
	return k.Fingerprint, true, nil
}

func (f *fakeSSH) RemoveKey(_ context.Context, c accountlink.CommandContext, user, fp string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "remove "+user+" as "+c.Actor)
	if err := f.refuse; err != nil {
		f.refuse = nil
		return false, err
	}
	keys, ok := f.accounts[user]
	if !ok {
		return false, linuxusers.ErrNotKeyHolder
	}
	i := slices.Index(keys, fp)
	if i < 0 {
		return false, nil
	}
	f.accounts[user] = slices.Delete(keys, i, i+1)
	return true, nil
}

func (f *fakeSSH) called() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *fakeSSH) set(fn func(*fakeSSH)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func edLine(t *testing.T, comment string) string {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	p, _ := ssh.NewPublicKey(pub)
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(p))) + " " + comment
}

func fingerprintOf(t *testing.T, line string) string {
	t.Helper()
	k, err := linuxusers.ParseStrictKey(line)
	if err != nil {
		t.Fatal(err)
	}
	return k.Fingerprint
}

// newSSHEnv is a hub link linked at maintain that runs the ssh kinds over
// host, with its readings taken in line.
func newSSHEnv(t *testing.T, host *fakeSSH, opts ...envOption) *env {
	t.Helper()
	keys := NewSSHKeys(host)
	keys.spawn = func(fn func()) { fn() }
	e := newEnv(t, append([]envOption{func(o *Options) { o.SSH = keys }}, opts...)...)
	keys.now = e.clock
	e.link(accountlink.ScopeMaintain)
	return e
}

func argsJSON(t *testing.T, m map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func sshOf(t *testing.T, e *env) (SSHFact, bool) {
	t.Helper()
	raw, ok := lastBeat(t, e)["ssh"]
	if !ok {
		return SSHFact{}, false
	}
	var f SSHFact
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f, true
}

func TestSSHKeysAreAddedAndRemovedAndTheHeartbeatSaysWhere(t *testing.T) {
	host := newFakeSSH()
	e := newSSHEnv(t, host)
	ctx := t.Context()
	e.svc.Start(ctx)
	res := send(t, e, ulid(1), "ssh.key.add", argsJSON(t, map[string]any{"user": "ion", "key": edLine(t, "x")}))
	if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` {
		t.Fatalf("with the switch off: %+v %s", res, res.Data)
	}
	if lastHas(t, e, "ssh") {
		t.Fatal("ssh was sent while ssh.keys is off")
	}
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "ssh", `{"users":[{"name":"root","keys":[]},{"name":"ion","keys":[]}],"more":0}`)

	line := edLine(t, "owner@laptop")
	fp := fingerprintOf(t, line)
	args := argsJSON(t, map[string]any{"user": "ion", "key": line})
	res = send(t, e, ulid(2), "ssh.key.add", args)
	if res.Status != "succeeded" || !sameJSON(t, string(res.Data), fmt.Sprintf(`{"fingerprint":%q,"added":true}`, fp)) {
		t.Fatalf("add: %+v %s", res, res.Data)
	}
	// The heartbeat after the result already has it: the kind read again.
	beatWith(t, e, "ssh", fmt.Sprintf(`{"users":[{"name":"root","keys":[]},{"name":"ion","keys":[%q]}],"more":0}`, fp))

	res = send(t, e, ulid(3), "ssh.key.add", args)
	if res.Status != "succeeded" || !sameJSON(t, string(res.Data), fmt.Sprintf(`{"fingerprint":%q,"added":false}`, fp)) {
		t.Fatalf("add again: %+v %s", res, res.Data)
	}

	rm := argsJSON(t, map[string]any{"user": "ion", "fingerprint": fp})
	res = send(t, e, ulid(4), "ssh.key.remove", rm)
	if res.Status != "succeeded" || string(res.Data) != `{"removed":true}` {
		t.Fatalf("remove: %+v %s", res, res.Data)
	}
	beatWith(t, e, "ssh", `{"users":[{"name":"root","keys":[]},{"name":"ion","keys":[]}],"more":0}`)
	res = send(t, e, ulid(5), "ssh.key.remove", rm)
	if res.Status != "succeeded" || string(res.Data) != `{"removed":false}` {
		t.Fatalf("remove again: %+v %s", res, res.Data)
	}
	if got := host.called(); len(got) != 4 || got[0] != "add ion as hub:hub" || got[2] != "remove ion as hub:hub" {
		t.Fatalf("host calls = %v", got)
	}
	adds, removes := e.auditRows("hub.command.ssh.key.add"), e.auditRows("hub.command.ssh.key.remove")
	if len(adds) != 3 || len(removes) != 2 || adds[1].Target != "ion "+fp || !adds[1].Success || adds[1].Actor != "hub:hub" {
		t.Fatalf("audit: %+v %+v", adds, removes)
	}

	// Turned off, ssh is no longer sent, and the key stays.
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", false, "ion"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "capabilities", "[]")
	if lastHas(t, e, "ssh") {
		t.Fatal("ssh was sent after ssh.keys was turned off")
	}
}

// lastHas reports whether the newest heartbeat carried key.
func lastHas(t *testing.T, e *env, key string) bool {
	t.Helper()
	bodies := e.hub.heartbeatBodies()
	if len(bodies) == 0 {
		return false
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(bodies[len(bodies)-1], &m); err != nil {
		t.Fatal(err)
	}
	_, ok := m[key]
	return ok
}

func TestSSHKeyArgumentsAreHeldToTheRulesAtStep12(t *testing.T) {
	host := newFakeSSH()
	e := newSSHEnv(t, host)
	if _, err := e.svc.SetCapability(t.Context(), "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	e.svc.Start(t.Context())
	good := edLine(t, "ok")
	weak, _ := rsa.GenerateKey(rand.Reader, 2048)
	weakPub, _ := ssh.NewPublicKey(&weak.PublicKey)
	weakLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(weakPub)))
	n := 10
	for name, args := range map[string]string{
		"options":                argsJSON(t, map[string]any{"user": "ion", "key": `command="/bin/sh" ` + good}),
		"restrict":               argsJSON(t, map[string]any{"user": "ion", "key": "restrict " + good}),
		"a weak RSA key":         argsJSON(t, map[string]any{"user": "ion", "key": weakLine}),
		"a certificate type":     argsJSON(t, map[string]any{"user": "ion", "key": "ssh-ed25519-cert-v01@openssh.com " + strings.Fields(good)[1]}),
		"a second line":          argsJSON(t, map[string]any{"user": "ion", "key": good + "\n" + edLine(t, "b")}),
		"a NUL":                  argsJSON(t, map[string]any{"user": "ion", "key": good + "\x00"}),
		"a user that is no name": argsJSON(t, map[string]any{"user": "Ion", "key": good}),
		"a path for a user":      argsJSON(t, map[string]any{"user": "../root", "key": good}),
		"a number for a key":     `{"user":"ion","key":7}`,
		"an extra key":           argsJSON(t, map[string]any{"user": "ion", "key": good, "options": "no-pty"}),
		"no key":                 `{"user":"ion"}`,
	} {
		n++
		res := send(t, e, ulid(n), "ssh.key.add", args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
			t.Errorf("%s: %+v %s", name, res, res.Data)
		}
	}
	for name, args := range map[string]string{
		"an MD5 fingerprint":  `{"user":"ion","fingerprint":"MD5:00:11"}`,
		"a short fingerprint": `{"user":"ion","fingerprint":"SHA256:abc"}`,
		"a key for a print":   argsJSON(t, map[string]any{"user": "ion", "fingerprint": good}),
		"an extra key":        argsJSON(t, map[string]any{"user": "ion", "fingerprint": fingerprintOf(t, good), "all": true}),
	} {
		n++
		res := send(t, e, ulid(n), "ssh.key.remove", args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
			t.Errorf("%s: %+v %s", name, res, res.Data)
		}
	}
	if calls := host.called(); len(calls) != 0 {
		t.Fatalf("a refused command reached the host: %v", calls)
	}
}

func TestSSHKeyRefusalsSayWhyInAWord(t *testing.T) {
	host := newFakeSSH()
	e := newSSHEnv(t, host)
	if _, err := e.svc.SetCapability(t.Context(), "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	e.svc.Start(t.Context())
	line := edLine(t, "x")
	fp := fingerprintOf(t, line)
	add := argsJSON(t, map[string]any{"user": "postgres", "key": line})
	rm := argsJSON(t, map[string]any{"user": "ion", "fingerprint": fp})
	budget := accountlink.FailWith(accountlink.ReasonBudget, "too many destructive actions; try again shortly")
	for i, c := range []struct {
		kind, args string
		err        error
		status     string
		reason     string
	}{
		{"ssh.key.add", add, nil, "refused", "not_found"},
		{"ssh.key.add", add, linuxusers.ErrNoSSHServer, "refused", "not_supported"},
		{"ssh.key.add", add, fmt.Errorf("%w: %w", linuxusers.ErrNotFound, linuxusers.ErrHomeNotOwned), "refused", "not_found"},
		{"ssh.key.remove", rm, fmt.Errorf("%w: %w", linuxusers.ErrNotFound, linuxusers.ErrHomeNotOwned), "refused", "not_found"},
		{"ssh.key.remove", rm, fmt.Errorf("%w: ion would have none", linuxusers.ErrOnlyWayIn), "refused", "unsafe"},
		{"ssh.key.remove", rm, fmt.Errorf("%w: nobody else", linuxusers.ErrLastWayIn), "refused", "unsafe"},
		{"ssh.key.remove", rm, budget, "failed", "budget"},
		{"ssh.key.add", argsJSON(t, map[string]any{"user": "ion", "key": line}), errors.New("disk full"), "failed", ""},
	} {
		host.set(func(f *fakeSSH) { f.refuse = c.err })
		res := send(t, e, ulid(20+i), c.kind, c.args)
		want := ""
		if c.reason != "" {
			want = `{"reason":"` + c.reason + `"}`
		}
		if res.Status != c.status || string(res.Data) != want {
			t.Errorf("%d %s (%v): %+v %s", i, c.kind, c.err, res, res.Data)
		}
		if errors.Is(c.err, linuxusers.ErrHomeNotOwned) && !strings.Contains(res.Error, "no home directory of its own") {
			t.Errorf("%d %s: the sentence does not say why: %q", i, c.kind, res.Error)
		}
	}
}

func TestTheSSHKeyIsSentOnlyAtMaintainWithAnSSHServer(t *testing.T) {
	host := newFakeSSH()
	host.set(func(f *fakeSSH) { f.accounts["ion"] = []string{"SHA256:" + strings.Repeat("A", 43)} })
	e := newSSHEnv(t, host)
	ctx := t.Context()
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	if _, sent := sshOf(t, e); !sent {
		t.Fatal("ssh was not sent at maintain")
	}
	if err := e.svc.SetScope(ctx, accountlink.ScopeOperate); err != nil {
		t.Fatal(err)
	}
	e.advance(time.Minute)
	if _, sent := sshOf(t, e); sent {
		t.Fatal("ssh was sent at operate")
	}
	if err := e.svc.SetScope(ctx, accountlink.ScopeMaintain); err != nil {
		t.Fatal(err)
	}
	host.set(func(f *fakeSSH) { f.noServer = true })
	e.advance(2 * time.Minute)
	if _, sent := sshOf(t, e); sent {
		t.Fatal("ssh was sent on a host with no SSH server")
	}
}

func TestTheSSHReadingIsTakenOffTheHeartbeatsPath(t *testing.T) {
	host := newFakeSSH()
	keys := NewSSHKeys(host)
	now := time.Unix(1764850000, 0)
	keys.now = func() time.Time { return now }
	var pending []func()
	keys.spawn = func(fn func()) { pending = append(pending, fn) }
	if _, ok := keys.get(); ok || len(pending) != 1 {
		t.Fatalf("the first heartbeat waited for the reading, or none was started (%d)", len(pending))
	}
	// A command reads again while the background reading is under way: the
	// older reading, finishing after, does not replace the newer.
	host.set(func(f *fakeSSH) { f.accounts["ion"] = []string{"SHA256:" + strings.Repeat("B", 43)} })
	keys.refresh(context.Background())
	host.set(func(f *fakeSSH) { f.accounts["ion"] = nil })
	pending[0]()
	f, ok := keys.get()
	if !ok || len(f.Users) != 2 || len(f.Users[1].Keys) != 1 {
		t.Fatalf("after a command and an older reading: %+v %v", f, ok)
	}
	if len(pending) != 1 {
		t.Fatal("a reading was started while a fresh one was there")
	}
	now = now.Add(sshEvery)
	keys.get()
	if len(pending) != 2 {
		t.Fatal("no reading was started once the last was a minute old")
	}
}

func TestTheSSHKeyKeepsToItsLimits(t *testing.T) {
	fp := func(i int) string { return fmt.Sprintf("SHA256:%043d", i) }
	var holders []linuxusers.KeyHolder
	for i := 0; i < 25; i++ {
		h := linuxusers.KeyHolder{Name: fmt.Sprintf("user%02d", i), Fingerprints: []string{fp(i)}}
		if i == 0 {
			h.Name = "root"
			for k := 1; k < 60; k++ {
				h.Fingerprints = append(h.Fingerprints, fp(1000+k))
			}
			h.Fingerprints = append(h.Fingerprints, "MD5:00", "SHA256:short")
		}
		holders = append(holders, h)
	}
	holders = append([]linuxusers.KeyHolder{{Name: "Bad Name", Fingerprints: []string{fp(1)}}}, holders...)
	f := keepSSH(holders)
	// The name the wire cannot carry is counted, as is every account past 20
	// and every key past 50.
	if len(f.Users) != 20 || f.Users[0].Name != "root" || len(f.Users[0].Keys) != 50 || f.More != 1+5+10 {
		t.Fatalf("kept %d users, root with %d keys, more %d", len(f.Users), len(f.Users[0].Keys), f.More)
	}
	raw, _ := json.Marshal(keepSSH(nil))
	if string(raw) != `{"users":[],"more":0}` {
		t.Fatalf("none = %s", raw)
	}
	// An account whose keys could not be read is counted, never listed as
	// having none: the hub then knows the list is not whole.
	raw, _ = json.Marshal(keepSSH([]linuxusers.KeyHolder{{Name: "root", Fingerprints: []string{fp(1)}}, {Name: "ion", Unread: true}}))
	if string(raw) != `{"users":[{"name":"root","keys":["`+fp(1)+`"]}],"more":1}` {
		t.Fatalf("an unread account = %s", raw)
	}

	// Halving cuts accounts first, the last first, and keys only of the one
	// account left; it never changes the reading it was given.
	v, n := halveSSH(f)
	h := v.(*SSHFact)
	if n != 10 || len(h.Users) != 10 || h.More != 26 || len(f.Users) != 20 {
		t.Fatalf("halved = %d users, more %d, cut %d", len(h.Users), h.More, n)
	}
	for len(h.Users) > 1 {
		v, _ = halveSSH(h)
		h = v.(*SSHFact)
	}
	if h.Users[0].Name != "root" || len(h.Users[0].Keys) != 50 {
		t.Fatalf("the last account standing = %+v", h.Users[0])
	}
	v, n = halveSSH(h)
	if h2 := v.(*SSHFact); n != 25 || len(h2.Users[0].Keys) != 25 || len(f.Users[0].Keys) != 50 {
		t.Fatalf("keys halved: %d cut, %d left", n, len(h2.Users[0].Keys))
	}
	if _, n := halveSSH(&SSHFact{Users: []SSHUser{{Name: "root", Keys: []string{}}}}); n != 0 {
		t.Fatal("an empty account was cut")
	}
}

func TestTheSSHKeyFitsTheSharedBudget(t *testing.T) {
	host := newFakeSSH()
	host.set(func(f *fakeSSH) {
		f.order = nil
		for i := 0; i < 20; i++ {
			name := fmt.Sprintf("user%02d", i)
			f.order = append(f.order, name)
			for k := 0; k < 50; k++ {
				f.accounts[name] = append(f.accounts[name], fmt.Sprintf("SHA256:%043d", i*100+k))
			}
		}
	})
	e := newSSHEnv(t, host)
	ctx := t.Context()
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	st, _, _ := e.svc.Linked(ctx)
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(ctx, st, out); err != nil {
		t.Fatal(err)
	}
	if n := len(out["jobs"]) + len(out["ssh"]); n > maxSharedBytes {
		t.Fatalf("shared keys = %d bytes", n)
	}
	var f SSHFact
	if err := json.Unmarshal(out["ssh"], &f); err != nil {
		t.Fatal(err)
	}
	listed := 0
	for _, u := range f.Users {
		listed += len(u.Keys)
	}
	// Whole accounts went, each counted once; every listed one has all its keys.
	if len(f.Users) == 0 || len(f.Users) == 20 || f.More != 20-len(f.Users) || listed != 50*len(f.Users) {
		t.Fatalf("%d users with %d keys, more %d", len(f.Users), listed, f.More)
	}
}

func TestTheSSHKindsAreTheHubLinksOnly(t *testing.T) {
	e := newSSHEnv(t, newFakeSSH())
	for _, k := range []string{"ssh.key.add", "ssh.key.remove"} {
		if !e.svc.engine.HasKind(k) {
			t.Errorf("the hub link does not run %s", k)
		}
	}
	// No ssh host, no kinds and no capability: the build offers nothing.
	bare := newEnv(t)
	if bare.svc.engine.HasKind("ssh.key.add") || bare.svc.isOffered("ssh.keys") {
		t.Fatal("ssh.keys was offered with no host")
	}
	account := accountlink.New(accountlink.Options{Store: e.st, Sealer: e.sealer, Audit: e.audit, Host: e.host, Version: "0.9.2"})
	if account.HasKind("ssh.key.add") || account.HasKind("ssh.key.remove") {
		t.Fatal("an account link runs the ssh kinds")
	}
}

// p2SSH is the hub's reading of the ssh key (7.8.5), from the spec: an account
// whose name breaks its rule is dropped, as is a fingerprint that breaks its
// own; more is required.
func p2SSH(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	more, ok := p2Int(m["more"], 0, 1<<53-1)
	users, uok := m["users"].([]any)
	if !ok || !uok {
		return nil, false
	}
	kept := []any{}
	for _, x := range users {
		u, ok := x.(map[string]any)
		name, _ := u["name"].(string)
		keys, kok := u["keys"].([]any)
		if !ok || !kok || !linuxUserRule.MatchString(name) || len(kept) == maxSSHUsers {
			continue
		}
		fps := []any{}
		for _, k := range keys {
			if s, ok := k.(string); ok && linuxusers.ValidFingerprint(s) && len(fps) < maxSSHKeys {
				fps = append(fps, s)
			}
		}
		kept = append(kept, map[string]any{"name": name, "keys": fps})
	}
	return map[string]any{"users": kept, "more": json.Number(fmt.Sprint(more))}, true
}

// The ssh vectors are what this dashboard sends and answers: the heartbeat
// body whose stored form is itself, and the results of the two signed
// commands, run through the connector.
func TestTheSSHVectorsAreWhatThisDashboardSendsAndRuns(t *testing.T) {
	v := loadP2Vectors(t)
	var body p2Entry
	for _, c := range v.Protocol2.HeartbeatBodies {
		if c.Name == "the ssh key, as this dashboard sends it" {
			body = c
		}
	}
	var want map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body.Body), &want); err != nil || body.Body != body.Stored {
		t.Fatalf("the vector %q: %v", body.Name, err)
	}
	var fact SSHFact
	if err := json.Unmarshal(want["ssh"], &fact); err != nil {
		t.Fatal(err)
	}
	host := newFakeSSH()
	host.set(func(f *fakeSSH) {
		f.order, f.accounts = nil, map[string][]string{}
		for _, u := range fact.Users {
			f.order = append(f.order, u.Name)
			f.accounts[u.Name] = slices.Clone(u.Keys)
		}
	})
	e := newSSHEnv(t, host, func(o *Options) {
		o.BackupJobs = func(context.Context) ([]BackupJobFact, error) { return nil, nil }
	})
	ctx := t.Context()
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", true, "ion"); err != nil {
		t.Fatal(err)
	}
	st, _, _ := e.svc.Linked(ctx)
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(ctx, st, out); err != nil {
		t.Fatal(err)
	}
	for k, raw := range want {
		if string(out[k]) != string(raw) {
			t.Errorf("%s = %s, want %s", k, out[k], raw)
		}
	}

	// The signed commands, against an account that has the vector's key.
	results := map[string]string{}
	for _, c := range v.Protocol2.Results {
		results[c.Name] = c.Body
	}
	e.svc.Start(ctx)
	// The removal first, so the account does not have the key yet.
	sigs := slices.Clone(v.Protocol2.CommandSignatures)
	slices.Reverse(sigs)
	for _, c := range sigs {
		if !strings.HasPrefix(c.Kind, "ssh.key.") {
			continue
		}
		e.hub.queueCommands(accountlink.Command{
			ID: c.CommandID, Kind: c.Kind, Args: json.RawMessage(c.Args), IssuedBy: "owner", IssuedAt: c.ExpiresAt - 600,
			ExpiresAt: c.ExpiresAt, Kid: c.Kid, Signature: c.Signature,
		})
		waitFor(t, "the result of "+c.CommandID, func() bool { _, ok := e.hub.result(c.CommandID); return ok })
		res, _ := e.hub.result(c.CommandID)
		name := map[string]string{"ssh.key.add": "ssh.key.add, added", "ssh.key.remove": "ssh.key.remove, not there"}[c.Kind]
		var vec accountlink.CommandResult
		if err := json.Unmarshal([]byte(results[name]), &vec); err != nil {
			t.Fatal(err)
		}
		if res.Status != vec.Status || res.Output != vec.Output || string(res.Data) != string(vec.Data) {
			t.Errorf("%s: %+v %s, want %+v %s", c.Kind, res, res.Data, vec, vec.Data)
		}
	}
}
