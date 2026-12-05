package hublink

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

const (
	peerSender = "5b1f9a20-0000-4000-8000-000000000001"
	peerKey    = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
)

// fakePeers is a BackupPeersHost that answers what a test sets and records
// what reached it.
type fakePeers struct {
	mu     sync.Mutex
	calls  []string
	actors []string
	err    error
	kept   []BackupPeerFact
	known  bool
}

func (f *fakePeers) record(c accountlink.CommandContext, call string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
	f.actors = append(f.actors, c.Actor)
	return f.err
}

func (f *fakePeers) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fakePeers) PeerOffer(_ context.Context, c accountlink.CommandContext) (string, error) {
	return peerKey + " jd-backup", f.record(c, "offer")
}

func (f *fakePeers) PeerAccept(_ context.Context, c accountlink.CommandContext, sender, key string) (PeerPlace, error) {
	if err := f.record(c, "accept "+sender+" "+key); err != nil {
		return PeerPlace{}, err
	}
	return PeerPlace{Host: "100.101.1.2", Port: 22, User: "jdpeer-5b1f9a20", Path: "/backups", HostKey: peerKey}, nil
}

func (f *fakePeers) PeerConnect(_ context.Context, c accountlink.CommandContext, a PeerConnectArgs) (int64, error) {
	b, _ := json.Marshal(a)
	return 12, f.record(c, "connect "+string(b))
}

func (f *fakePeers) PeerRemove(_ context.Context, c accountlink.CommandContext, peer string, keeper, purge bool) (bool, error) {
	b, _ := json.Marshal(map[string]any{"peer": peer, "keeper": keeper, "purge": purge})
	return false, f.record(c, "remove "+string(b))
}

func (f *fakePeers) PeersKept(context.Context) ([]BackupPeerFact, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.kept, f.known, nil
}

func newPeersEnv(t *testing.T, scope accountlink.Scope) (*env, *fakePeers) {
	t.Helper()
	peers := &fakePeers{}
	e := newEnv(t, func(o *Options) { o.BackupPeers = peers })
	e.link(scope)
	e.svc.Start(t.Context())
	return e, peers
}

func connectArgs(change func(map[string]any)) string {
	a := map[string]any{
		"keeper": peerSender, "jobId": 3, "host": "100.101.1.2", "port": 22,
		"user": "jdpeer-7a0d3c1e", "path": "/backups", "hostKey": peerKey,
	}
	if change != nil {
		change(a)
	}
	b, _ := json.Marshal(a)
	return string(b)
}

func TestTheBackupPeerKindsWaitForTheirCapability(t *testing.T) {
	e, peers := newPeersEnv(t, accountlink.ScopeMaintain)
	res := send(t, e, ulid(1), "backup.peer.offer", `{}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` {
		t.Fatalf("off = %+v (%s)", res, res.Data)
	}
	if len(peers.seen()) != 0 {
		t.Fatal("a refused command reached the host")
	}
}

func TestEachBackupPeerKindAnswersItsData(t *testing.T) {
	e, peers := newPeersEnv(t, accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil {
		t.Fatal(err)
	}
	for n, tc := range []struct{ kind, args, data, target string }{
		{"backup.peer.offer", `{}`, `{"publicKey":"` + peerKey + ` jd-backup"}`, ""},
		{"backup.peer.accept", `{"sender":"` + peerSender + `","publicKey":"` + peerKey + ` sender@box"}`,
			`{"host":"100.101.1.2","hostKey":"` + peerKey + `","path":"/backups","port":22,"user":"jdpeer-5b1f9a20"}`, peerSender},
		{"backup.peer.connect", connectArgs(nil), `{"jobId":12}`, "job 3 to " + peerSender},
		{"backup.peer.remove", `{"peer":"` + peerSender + `","role":"keeper","purge":true}`, `{"removed":false}`, peerSender},
	} {
		res := send(t, e, ulid(n+1), tc.kind, tc.args)
		if res.Status != "succeeded" || string(res.Data) != tc.data {
			t.Errorf("%s = %+v (%s)", tc.kind, res, res.Data)
			continue
		}
		rows := e.auditRows("hub.command." + tc.kind)
		if len(rows) != 1 || !rows[0].Success || rows[0].Actor != "hub:hub" || rows[0].Target != tc.target {
			t.Errorf("%s audit = %+v", tc.kind, rows)
		}
	}
	calls := peers.seen()
	if len(calls) != 4 || calls[1] != "accept "+peerSender+" "+peerKey+" sender@box" ||
		calls[3] != `remove {"keeper":true,"peer":"`+peerSender+`","purge":true}` {
		t.Fatalf("calls = %q", calls)
	}
	for _, a := range peers.actors {
		if a != "hub:hub" {
			t.Fatalf("actor = %q", a)
		}
	}
}

func TestBackupPeerArgumentsAreHeldToTheValuesRule(t *testing.T) {
	e, peers := newPeersEnv(t, accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil {
		t.Fatal(err)
	}
	bad := []struct{ kind, args string }{
		{"backup.peer.offer", `{"x":1}`},
		{"backup.peer.accept", `{"sender":"` + peerSender + `"}`},
		{"backup.peer.accept", `{"sender":"short","publicKey":"` + peerKey + `"}`},
		{"backup.peer.accept", `{"sender":"` + peerSender + `","publicKey":"command=\"sh\" ` + peerKey + `"}`},
		{"backup.peer.accept", `{"sender":"` + peerSender + `","publicKey":"` + peerKey + `\nssh-ed25519 AAAA"}`},
		{"backup.peer.accept", `{"sender":"` + peerSender + `","publicKey":"ssh-dss AAAAB3NzaC1kc3M="}`},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["host"] = "203.0.113.9" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["host"] = "fd7a:115c:a1e0::1" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["host"] = "keeper.example.test;rm" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["path"] = "/backups/../etc" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["path"] = "backups" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["port"] = 0 })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["port"] = 65536 })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["jobId"] = "3" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["user"] = "Root" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["hostKey"] = "not a key" })},
		{"backup.peer.connect", connectArgs(func(a map[string]any) { a["extra"] = true })},
		{"backup.peer.remove", `{"peer":"` + peerSender + `","role":"both","purge":false}`},
		{"backup.peer.remove", `{"peer":"` + peerSender + `","role":"keeper","purge":"yes"}`},
	}
	for n, tc := range bad {
		res := send(t, e, ulid(n+1), tc.kind, tc.args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
			t.Errorf("%s %s = %+v (%s)", tc.kind, tc.args, res, res.Data)
		}
	}
	if calls := peers.seen(); len(calls) != 0 {
		t.Fatalf("invalid arguments reached the host: %q", calls)
	}
	// A name is the host's to resolve: the kind passes it on.
	if res := send(t, e, ulid(50), "backup.peer.connect", connectArgs(func(a map[string]any) { a["host"] = "keeper.tail1234.ts.net" })); res.Status != "succeeded" {
		t.Fatalf("a name = %+v", res)
	}
}

func TestAHostRefusalTravelsWithItsWord(t *testing.T) {
	e, peers := newPeersEnv(t, accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil {
		t.Fatal(err)
	}
	peers.err = accountlink.RefuseWith(accountlink.ReasonUnsafe, "that is this server")
	res := send(t, e, ulid(1), "backup.peer.accept", `{"sender":"`+peerSender+`","publicKey":"`+peerKey+`"}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"unsafe"}` || !strings.Contains(res.Error, "that is this server") {
		t.Fatalf("unsafe = %+v (%s)", res, res.Data)
	}
	peers.err = accountlink.FailWith(accountlink.ReasonNotSupported, "no SSH server")
	res = send(t, e, ulid(2), "backup.peer.accept", `{"sender":"`+peerSender+`","publicKey":"`+peerKey+`"}`)
	if res.Status != "failed" || string(res.Data) != `{"reason":"not_supported"}` {
		t.Fatalf("not supported = %+v (%s)", res, res.Data)
	}
}

func TestBackupPeersIsSentAtOperateScopeWhileTheCapabilityIsOn(t *testing.T) {
	for _, tc := range []struct {
		scope accountlink.Scope
		on    bool
		known bool
		want  bool
	}{
		{accountlink.ScopeOperate, true, true, true},
		{accountlink.ScopeMaintain, true, true, true},
		{accountlink.ScopeOperate, false, true, false},
		{accountlink.ScopeObserve, true, true, false},
		{accountlink.ScopeOperate, true, false, false},
	} {
		peers := &fakePeers{known: tc.known, kept: []BackupPeerFact{
			{Sender: peerSender, User: "jdpeer-5b1f9a20", Bytes: 4096, Files: 2, LastWriteAt: vectorNow},
		}}
		e := newEnv(t, func(o *Options) { o.BackupPeers = peers })
		st := e.link(tc.scope)
		if tc.on {
			// Capabilities are turned on at maintain scope only; the key
			// still reads its own scope.
			if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil && tc.scope != accountlink.ScopeObserve {
				t.Fatal(err)
			}
		}
		out := map[string]json.RawMessage{}
		if err := e.svc.protocol2Extra(t.Context(), st, out); err != nil {
			t.Fatal(err)
		}
		got, ok := out["backupPeers"]
		if ok != tc.want {
			t.Errorf("%+v: backupPeers sent = %v (%s)", tc, ok, got)
			continue
		}
		if ok && string(got) != `[{"sender":"`+peerSender+`","user":"jdpeer-5b1f9a20","bytes":4096,"files":2,"lastWriteAt":`+jsonInt(vectorNow)+`}]` {
			t.Errorf("backupPeers = %s", got)
		}
	}
}

func jsonInt(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func TestKeepBackupPeersDropsWhatBreaksTheRules(t *testing.T) {
	in := []BackupPeerFact{
		{Sender: "bad", User: "jdpeer-x"},
		{Sender: peerSender, User: "Not A User"},
		{Sender: peerSender, User: "jdpeer-a", Bytes: -1},
		{Sender: peerSender, User: "jdpeer-b", LastWriteAt: -4},
	}
	for i := 0; i < 30; i++ {
		in = append(in, BackupPeerFact{Sender: peerSender, User: "jdpeer-c", Files: int64(i)})
	}
	out := keepBackupPeers(in)
	if len(out) != 31 || out[0].User != "jdpeer-b" || out[0].LastWriteAt != 0 {
		t.Fatalf("kept %d: %+v", len(out), out[:2])
	}
	if keepBackupPeers(nil) == nil {
		t.Fatal("nil out")
	}
}

// Senders past the 20 are counted, not silently gone: a hub reads a sender
// missing from a list with no count as a pairing that ended (7.8.1).
func TestBackupPeersPastTwentyAreCountedInBackupPeersMore(t *testing.T) {
	peers := &fakePeers{known: true}
	for i := 0; i < maxBackupPeers+3; i++ {
		peers.kept = append(peers.kept, BackupPeerFact{Sender: peerSender, User: "jdpeer-c", Files: int64(i)})
	}
	e := newEnv(t, func(o *Options) { o.BackupPeers = peers })
	st := e.link(accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil {
		t.Fatal(err)
	}
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(t.Context(), st, out); err != nil {
		t.Fatal(err)
	}
	var sent []BackupPeerFact
	if err := json.Unmarshal(out["backupPeers"], &sent); err != nil {
		t.Fatal(err)
	}
	if len(sent) != maxBackupPeers || sent[0].Files != 0 || sent[maxBackupPeers-1].Files != maxBackupPeers-1 {
		t.Fatalf("backupPeers kept %d, the oldest first: %+v", len(sent), sent)
	}
	if string(out["backupPeersMore"]) != "3" {
		t.Fatalf("backupPeersMore = %s, want 3", out["backupPeersMore"])
	}
}

func TestTheKeepersNameIsTheHubsFleetName(t *testing.T) {
	e, _ := newPeersEnv(t, accountlink.ScopeMaintain)
	if _, ok := e.svc.ServerName(t.Context(), peerSender); ok {
		t.Fatal("a name before any reply named it")
	}
	e.hub.setReply("fleet", []map[string]any{
		{"serverId": vectorServerID, "name": "box", "state": "online", "version": "0.8.5", "self": true},
		{"serverId": peerSender, "name": "keeper-box", "state": "online", "version": "0.8.5", "self": false},
	})
	// A manual heartbeat gives way to one the loop has in flight, whose reply
	// may have been written before the fleet was set: ask until one carries it.
	waitFor(t, "a reply that names the keeper", func() bool {
		if err := e.svc.Sync(t.Context()); err != nil {
			t.Fatal(err)
		}
		name, ok := e.svc.ServerName(t.Context(), peerSender)
		return ok && name == "keeper-box"
	})
}

// The dashboard's writer sends the vectors' backupPeers and backupJobs bytes
// for a keeper that is also a sender.
func TestVectorBackupPartnersAreWhatThisDashboardSends(t *testing.T) {
	var body map[string]json.RawMessage
	for _, c := range loadP2Vectors(t).Protocol2.HeartbeatBodies {
		if c.Name == "a keeper and a sender, with backups.partner on" {
			if err := json.Unmarshal([]byte(c.Body), &body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if body == nil {
		t.Fatal("the vectors have no backup partners body")
	}
	var facts []BackupPeerFact
	var jobs []BackupJobFact
	if json.Unmarshal(body["backupPeers"], &facts) != nil || json.Unmarshal(body["backupJobs"], &jobs) != nil {
		t.Fatal("unreadable vector")
	}
	peers := &fakePeers{known: true, kept: facts}
	e := newEnv(t, func(o *Options) {
		o.BackupPeers = peers
		o.BackupJobs = func(context.Context) ([]BackupJobFact, error) { return jobs, nil }
	})
	st := e.link(accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "backups.partner", true, "ion"); err != nil {
		t.Fatal(err)
	}
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(t.Context(), st, out); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"backupPeers", "backupJobs", "capabilities"} {
		if string(out[k]) != string(body[k]) {
			t.Errorf("%s = %s, want %s", k, out[k], body[k])
		}
	}
}

// A walk stopped at its bound and the disk floor's pause travel with the
// entry, the pause in words that keep the text rule.
func TestBackupPeersSayAPartialCountAndAPauseInWords(t *testing.T) {
	note := "Writes are paused: this server has 1.0 GB free for them, under its floor of 2.0 GB. They resume at 3.0 GB free."
	out := keepBackupPeers([]BackupPeerFact{
		{Sender: peerSender, User: "jdpeer-a", Bytes: 9, Files: 100000, Partial: true, Paused: note},
		{Sender: peerSender, User: "jdpeer-b", Paused: "line one\nline two"},
	})
	if len(out) != 2 || !out[0].Partial || out[0].Paused != note || out[1].Paused != "" {
		t.Fatalf("kept = %+v", out)
	}
	raw, _ := json.Marshal(out)
	if !strings.Contains(string(raw), `"partial":true,"paused":"Writes are paused`) || strings.Count(string(raw), "partial") != 1 {
		t.Fatalf("encoded = %s", raw)
	}
}
