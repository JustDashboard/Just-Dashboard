package hublink

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The published vectors (docs/internal/backend/hub-link-vectors.json, protocol
// section 12) run against the code this dashboard signs and verifies with. The
// hub's tests carry the same file; Ed25519 is deterministic, so a match on both
// sides is two implementations agreeing byte for byte.

type vectors struct {
	Keys []struct {
		Role, SeedHex, PublicKey, Fingerprint, Kid string
	}
	CanonicalJSON []struct {
		Name, Input, Canonical, Sha256 string
	} `json:"canonicalJson"`
	RejectedArgs []struct {
		Name, Input string
	}
	RequestSignatures []struct {
		Name, Method, PathWithQuery, Body, BodySha256, XJdServer, SeedHex, PublicKey, SignedString, Signature string
		UnixTime, Sequence                                                                                    int64
	}
	CommandSignatures []struct {
		Name, Source, ServerID, CommandID, Kind, Scope, Args, CanonicalArgs, ArgsSha256 string
		Kid, SignerSeedHex, SignedString, Signature, VerifyServerID, VerifyPublicKey    string
		Expect                                                                          string
		ExpiresAt                                                                       int64
	}
	HelloBodies map[string]string
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile("../../../docs/internal/backend/hub-link-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Keys) != 3 || len(v.RequestSignatures) == 0 || len(v.CommandSignatures) == 0 || len(v.HelloBodies) != 3 {
		t.Fatalf("the vectors file is not the one this test reads: %d keys", len(v.Keys))
	}
	return v
}

func TestVectorKeysAndFingerprints(t *testing.T) {
	for _, k := range loadVectors(t).Keys {
		key := seedKey(t, k.SeedHex)
		if got := pubB64(key); got != k.PublicKey {
			t.Errorf("%s public key = %s, want %s", k.Role, got, k.PublicKey)
		}
		if got := accountlink.Fingerprint(key.Public().(ed25519.PublicKey)); got != k.Fingerprint {
			t.Errorf("%s fingerprint = %s, want %s", k.Role, got, k.Fingerprint)
		}
		if k.Kid != "" && !kidPattern.MatchString(k.Kid) {
			t.Errorf("%s kid %q does not match the hub's kid pattern", k.Role, k.Kid)
		}
	}
}

func TestVectorCanonicalArguments(t *testing.T) {
	v := loadVectors(t)
	for _, c := range v.CanonicalJSON {
		got, err := accountlink.CanonicalArgs(json.RawMessage(c.Input))
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		sum := sha256.Sum256(got)
		if string(got) != c.Canonical || hex.EncodeToString(sum[:]) != c.Sha256 {
			t.Errorf("%s: canonical = %s (%x), want %s (%s)", c.Name, got, sum, c.Canonical, c.Sha256)
		}
	}
	for _, c := range v.RejectedArgs {
		if got, err := accountlink.CanonicalArgs(json.RawMessage(c.Input)); err == nil {
			t.Errorf("%s: %q was accepted as %s", c.Name, c.Input, got)
		}
	}
}

func TestVectorRequestSignatures(t *testing.T) {
	for _, c := range loadVectors(t).RequestSignatures {
		key := seedKey(t, c.SeedHex)
		sum := sha256.Sum256([]byte(c.Body))
		if hex.EncodeToString(sum[:]) != c.BodySha256 {
			t.Errorf("%s: body hash differs", c.Name)
		}
		if got := accountlink.RequestMessage(c.Method, c.PathWithQuery, []byte(c.Body), c.UnixTime, c.Sequence); got != c.SignedString {
			t.Errorf("%s: signed string = %q, want %q", c.Name, got, c.SignedString)
		}
		if got := accountlink.SignRequest(key, c.Method, c.PathWithQuery, []byte(c.Body), c.UnixTime, c.Sequence); got != c.Signature {
			t.Errorf("%s: signature = %s, want %s", c.Name, got, c.Signature)
		}
		// The fake hub's own reading of the signed string, which the other
		// tests verify every request with, agrees too.
		if got := signedString(c.Method, c.PathWithQuery, []byte(c.Body), c.UnixTime, c.Sequence); got != c.SignedString {
			t.Errorf("%s: the fake hub's signed string = %q", c.Name, got)
		}
		if strings.HasPrefix(c.PathWithQuery, "/api/hub/v1/") == strings.HasPrefix(c.PathWithQuery, "/api/link/v1/") {
			t.Errorf("%s: %s is under neither link's base path", c.Name, c.PathWithQuery)
		}
	}
}

func TestVectorCommandSignaturesAsTheDashboardChecksThem(t *testing.T) {
	v := loadVectors(t)
	for _, c := range v.CommandSignatures {
		canonical, err := accountlink.CanonicalArgs(json.RawMessage(c.Args))
		if err != nil || string(canonical) != c.CanonicalArgs {
			t.Errorf("%s: canonical args = %s, %v", c.Name, canonical, err)
			continue
		}
		if got := accountlink.CommandMessage(c.ServerID, c.CommandID, c.Kind, canonical, c.ExpiresAt); got != c.SignedString {
			t.Errorf("%s: signed string = %q, want %q", c.Name, got, c.SignedString)
		}
		sig := ed25519.Sign(seedKey(t, c.SignerSeedHex), []byte(c.SignedString))
		if got := base64.StdEncoding.EncodeToString(sig); got != c.Signature {
			t.Errorf("%s: signature = %s, want %s", c.Name, got, c.Signature)
		}
	}
}

// Every hub-link command case, delivered through the real connector to a
// server linked as the vectors' server with the vectors' hub key: the valid
// ones run, and the ones signed for another server or by a key that was never
// pinned are refused, recorded in the audit log and never reach the host.
func TestVectorCommandsThroughTheConnector(t *testing.T) {
	v := loadVectors(t)
	e := newEnv(t)
	st := e.link(accountlink.ScopeMaintain)
	if st.ServerID != vectorServerID || st.SiteKeys[0].PublicKey != pubB64(seedKey(t, vectorHubSeed)) {
		t.Fatalf("not linked as the vectors' server: %+v", st)
	}
	e.svc.Start(t.Context())
	want := map[string]string{}
	for _, c := range v.CommandSignatures {
		if c.Source != "hub-link" {
			continue
		}
		e.hub.queueCommands(accountlink.Command{
			ID: c.CommandID, Kind: c.Kind, Args: json.RawMessage(c.Args), IssuedBy: "owner", IssuedAt: c.ExpiresAt - 600,
			ExpiresAt: c.ExpiresAt, Kid: c.Kid, Signature: c.Signature,
		})
		want[c.CommandID] = map[string]string{"valid": "succeeded", "refused": "refused"}[c.Expect]
	}
	for id, status := range want {
		waitFor(t, "the result of "+id, func() bool { _, ok := e.hub.result(id); return ok })
		res, _ := e.hub.result(id)
		if res.Status != status {
			t.Errorf("%s: %s (%s), want %s", id, res.Status, res.Error, status)
		}
		if status == "refused" && !strings.Contains(res.Error, "does not verify") {
			t.Errorf("%s was refused for another reason: %s", id, res.Error)
		}
	}
	calls := e.host.called()
	if len(calls) != 5 {
		t.Errorf("host calls = %+v, want the five valid commands that reach it", calls)
	}
	for _, call := range calls {
		if call.Actor != "hub:hub" {
			t.Errorf("%s ran as %q", call.Method, call.Actor)
		}
	}
	refusedAudits := 0
	for _, row := range e.auditRows("hub.command.") {
		if !row.Success && strings.Contains(row.Detail, "does not verify") {
			refusedAudits++
		}
	}
	if refusedAudits != 2 {
		t.Fatalf("refused commands audited = %d, want 2", refusedAudits)
	}
}

func TestVectorHelloBodies(t *testing.T) {
	for state, body := range loadVectors(t).HelloBodies {
		if got := string(HelloBody(state)); got != body {
			t.Errorf("hello %s = %s, want %s", state, got, body)
		}
	}
}

// ------------------------------------------------------------- protocol 2 --

// p2Entry is one entry of the vectors' protocol2 lists.
type p2Entry struct {
	Name, Scope, Body, Stored, Note string
}

type p2Vectors struct {
	Protocol2 struct {
		SiteCheck       siteCheckVectors
		HeartbeatBodies []p2Entry `json:"heartbeatBodies"`
		Results         []p2Entry
		Jobs            []p2Entry
		// CommandSignatures has the shape of the top-level list.
		CommandSignatures []struct {
			Name, Source, ServerID, CommandID, Kind, Scope, Args, CanonicalArgs, ArgsSha256 string
			Kid, SignerSeedHex, SignedString, Signature, VerifyServerID, VerifyPublicKey    string
			Expect                                                                          string
			ExpiresAt                                                                       int64
		} `json:"commandSignatures"`
	}
}

func loadP2Vectors(t *testing.T) p2Vectors {
	t.Helper()
	raw, err := os.ReadFile("../../../docs/internal/backend/hub-link-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v p2Vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	p := v.Protocol2
	if len(p.HeartbeatBodies) == 0 || len(p.Results) == 0 || len(p.Jobs) == 0 || len(p.CommandSignatures) == 0 {
		t.Fatal("the vectors file has no protocol2 section this test can read")
	}
	return v
}

// sameJSON reports whether two JSON texts hold the same value, key order aside.
func sameJSON(t *testing.T, a, b string) bool {
	t.Helper()
	var x, y any
	if err := json.Unmarshal([]byte(a), &x); err != nil {
		t.Fatalf("%s: %v", a, err)
	}
	if err := json.Unmarshal([]byte(b), &y); err != nil {
		t.Fatalf("%s: %v", b, err)
	}
	return reflect.DeepEqual(x, y)
}

// The rules of hub-link-protocol.md 7.8 as a hub reads them: what fails is
// dropped and the rest kept. It is the reference the stored forms are checked
// against, written from the spec rather than from this dashboard's writer.
var (
	p2CapabilityName = regexp.MustCompile(`^[a-z][a-z0-9.]{0,31}$`)
	p2KindName       = regexp.MustCompile(`^[a-z][a-z0-9.]{0,63}$`)
	p2ULID           = regexp.MustCompile(`^[0-9A-HJKMNP-TV-Z]{26}$`)
)

func p2Int(v any, lo, hi int64) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	return i, err == nil && i >= lo && i <= hi
}

func p2Text(v any, lo, hi int) bool {
	s, ok := v.(string)
	return ok && len(s) >= lo && len(s) <= hi && utf8.ValidString(s)
}

// p2Data keeps an object's fields that a result may carry: no floats, no
// nulls, and a reason only from the closed list.
func p2Data(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	out := map[string]any{}
	for k, x := range m {
		if k == "reason" {
			if s, ok := x.(string); !ok || !accountlink.KnownReason(s) {
				continue
			}
		}
		if p2Value(x) {
			out[k] = x
		}
	}
	return out, true
}

func p2Value(v any) bool {
	switch x := v.(type) {
	case string, bool:
		return true
	case json.Number:
		_, err := x.Int64()
		return err == nil
	case []any:
		for _, e := range x {
			if !p2Value(e) {
				return false
			}
		}
		return true
	case map[string]any:
		for _, e := range x {
			if !p2Value(e) {
				return false
			}
		}
		return true
	}
	return false
}

func p2Job(v any) (map[string]any, bool) {
	j, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	state, _ := j["state"].(string)
	id, _ := j["commandId"].(string)
	kind, _ := j["kind"].(string)
	if !p2ULID.MatchString(id) || !p2KindName.MatchString(kind) || !slices.Contains([]string{JobRunning, JobSucceeded, JobFailed}, state) {
		return nil, false
	}
	if _, ok := p2Int(j["startedAt"], 1, 1<<53-1); !ok {
		return nil, false
	}
	if _, has := j["finishedAt"]; has || state != JobRunning {
		if _, ok := p2Int(j["finishedAt"], 1, 1<<53-1); !ok {
			return nil, false
		}
	}
	if p, has := j["phase"]; has && !p2Text(p, 1, 64) {
		delete(j, "phase")
	}
	if e, has := j["error"]; has && !p2Text(e, 1, 1000) {
		delete(j, "error")
	}
	if d, has := j["data"]; has {
		raw, _ := json.Marshal(d)
		if kept, ok := p2Data(d); ok && len(raw) <= 1<<10 {
			j["data"] = kept
		} else {
			delete(j, "data")
		}
	}
	return j, true
}

// p2Stored is the hub's stored form of a heartbeat's protocol 2 keys.
func p2Stored(t *testing.T, body string) string {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(body))
	dec.UseNumber()
	var in map[string]any
	if err := dec.Decode(&in); err != nil {
		t.Fatal(err)
	}
	out := map[string]any{}
	if l, ok := in["protocolVersions"].([]any); ok && len(l) >= 1 && len(l) <= 8 {
		prev, good := int64(0), true
		for _, x := range l {
			n, ok := p2Int(x, 1, 255)
			good = good && ok && n > prev
			prev = n
		}
		if good {
			out["protocolVersions"] = l
		}
	}
	if l, ok := in["capabilities"].([]any); ok && len(l) <= 16 {
		kept := []any{}
		for _, x := range l {
			if s, ok := x.(string); ok && p2CapabilityName.MatchString(s) && !slices.Contains(kept, x) {
				kept = append(kept, x)
			}
		}
		out["capabilities"] = kept
	}
	if l, ok := in["jobs"].([]any); ok {
		kept := []any{}
		for _, x := range l {
			if j, ok := p2Job(x); ok && len(kept) < maxJobsListed {
				kept = append(kept, j)
			}
		}
		out["jobs"] = kept
	}
	if raw, ok := in["backupJobs"]; ok {
		b, _ := json.Marshal(raw)
		var facts []BackupJobFact
		if json.Unmarshal(b, &facts) == nil {
			out["backupJobs"] = keepBackupJobs(facts)
		}
	}
	if kept, ok := p2SSH(in["ssh"]); ok {
		out["ssh"] = kept
	}
	if l, ok := in["backupPeers"].([]any); ok {
		out["backupPeers"] = p2BackupPeers(l)
	}
	if kept, ok := p2Apps(in["apps"]); ok {
		out["apps"] = kept
	}
	for _, more := range []string{"jobsMore", "backupJobsMore", "backupPeersMore"} {
		if _, ok := p2Int(in[more], 1, 1<<53-1); ok {
			out[more] = in[more]
		}
	}
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// p2BackupPeers is 7.8.4 as a hub reads it, element by element.
func p2BackupPeers(l []any) []any {
	kept := []any{}
	for _, x := range l {
		e, ok := x.(map[string]any)
		if !ok || len(kept) == maxBackupPeers {
			continue
		}
		sender, _ := e["sender"].(string)
		user, _ := e["user"].(string)
		_, bytesOK := p2Int(e["bytes"], 0, 1<<53-1)
		_, filesOK := p2Int(e["files"], 0, 1<<53-1)
		if !serverIDRule.MatchString(sender) || !linuxNameRule.MatchString(user) || !bytesOK || !filesOK {
			continue
		}
		if _, has := e["lastWriteAt"]; has {
			if _, ok := p2Int(e["lastWriteAt"], 1, 1<<53-1); !ok {
				delete(e, "lastWriteAt")
			}
		}
		kept = append(kept, e)
	}
	return kept
}

func TestVectorProtocol2HeartbeatBodiesAndTheirStoredForms(t *testing.T) {
	v := loadP2Vectors(t)
	for _, c := range append(slices.Clone(v.Protocol2.HeartbeatBodies), v.Protocol2.Jobs...) {
		if _, ok := accountlink.ParseScope(c.Scope); !ok {
			t.Errorf("%s: scope %q", c.Name, c.Scope)
		}
		if got := p2Stored(t, c.Body); !sameJSON(t, got, c.Stored) {
			t.Errorf("%s: stored = %s, want %s", c.Name, got, c.Stored)
		}
	}
}

// What this dashboard writes is what the vectors say, byte for byte per key:
// the first heartbeat body, and every job whose stored form is its body.
func TestVectorProtocol2BodiesAreWhatThisDashboardSends(t *testing.T) {
	v := loadP2Vectors(t)
	every := v.Protocol2.HeartbeatBodies[0]
	var want map[string]json.RawMessage
	if err := json.Unmarshal([]byte(every.Body), &want); err != nil {
		t.Fatal(err)
	}
	var facts []BackupJobFact
	if err := json.Unmarshal(want["backupJobs"], &facts); err != nil {
		t.Fatal(err)
	}
	var jobs []wireJob
	if err := json.Unmarshal(want["jobs"], &jobs); err != nil {
		t.Fatal(err)
	}
	var caps []string
	if err := json.Unmarshal(want["capabilities"], &caps); err != nil {
		t.Fatal(err)
	}
	var kinds []Kind
	for _, c := range caps {
		kinds = append(kinds, Kind{Kind: accountlink.Kind{
			Name: "test." + c, Scope: accountlink.ScopeObserve, Capability: c,
			Parse: func(map[string]any) (any, error) { return nil, nil },
			Run: func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error) {
				return accountlink.Answer{}, nil
			},
		}})
	}
	e := newEnv(t, func(o *Options) {
		o.TestKinds = kinds
		o.BackupJobs = func(context.Context) ([]BackupJobFact, error) { return facts, nil }
	})
	scope, _ := accountlink.ParseScope(every.Scope)
	st := e.link(scope)
	ctx := t.Context()
	for _, c := range caps {
		if _, err := e.svc.SetCapability(ctx, c, true, "ion"); err != nil {
			t.Fatal(err)
		}
	}
	// The jobs, oldest first, at the times the vectors give.
	for i := len(jobs) - 1; i >= 0; i-- {
		w := jobs[i]
		e.mu.Lock()
		e.now = time.Unix(w.StartedAt, 0).UTC()
		e.mu.Unlock()
		j, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: w.CommandID, Kind: w.Kind, ServerID: st.ServerID}, w.Phase, nil)
		if err != nil {
			t.Fatal(err)
		}
		if w.State == JobSucceeded {
			e.mu.Lock()
			e.now = time.Unix(w.FinishedAt, 0).UTC()
			e.mu.Unlock()
			var data map[string]any
			_ = json.Unmarshal(w.Data, &data)
			if err := j.Succeed(ctx, data); err != nil {
				t.Fatal(err)
			}
		}
	}
	e.mu.Lock()
	e.now = time.Unix(vectorNow, 0).UTC()
	e.mu.Unlock()
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(ctx, st, out); err != nil {
		t.Fatal(err)
	}
	for k, raw := range want {
		if string(out[k]) != string(raw) {
			t.Errorf("%s = %s, want %s", k, out[k], raw)
		}
	}
	if len(out) != len(want) {
		t.Errorf("sent %d keys, the vector has %d", len(out), len(want))
	}

	for _, c := range v.Protocol2.Jobs {
		if c.Body != c.Stored {
			continue
		}
		var w struct{ Jobs []wireJob }
		if err := json.Unmarshal([]byte(c.Body), &w); err != nil {
			t.Fatal(err)
		}
		if raw, _ := json.Marshal(map[string]any{"jobs": w.Jobs}); string(raw) != c.Body {
			t.Errorf("%s: this dashboard writes %s, want %s", c.Name, raw, c.Body)
		}
	}
}

func TestVectorProtocol2Results(t *testing.T) {
	for _, c := range loadP2Vectors(t).Protocol2.Results {
		dec := json.NewDecoder(strings.NewReader(c.Body))
		dec.UseNumber()
		var in map[string]any
		if err := dec.Decode(&in); err != nil {
			t.Fatal(err)
		}
		if d, has := in["data"]; has {
			if kept, ok := p2Data(d); ok && len(kept) > 0 {
				in["data"] = kept
			} else {
				delete(in, "data")
			}
		}
		got, _ := json.Marshal(in)
		if !sameJSON(t, string(got), c.Stored) {
			t.Errorf("%s: stored = %s, want %s", c.Name, got, c.Stored)
		}
		// This dashboard writes the ones the hub keeps whole, and refuses to
		// write the others.
		var res accountlink.CommandResult
		if err := json.Unmarshal([]byte(c.Body), &res); err != nil {
			t.Fatal(err)
		}
		var data map[string]any
		if len(res.Data) > 0 {
			if err := json.Unmarshal(res.Data, &data); err != nil {
				t.Fatal(err)
			}
		}
		enc, err := accountlink.EncodeData(data, 8<<10)
		if _, isReason := data["reason"]; isReason && !accountlink.KnownReason(fmt.Sprint(data["reason"])) {
			// A reason outside the list is never set: RefuseWith and FailWith
			// leave it out.
			continue
		}
		switch {
		case c.Body == c.Stored && (err != nil || string(enc) != string(res.Data)):
			t.Errorf("%s: this dashboard writes data %s (%v), want %s", c.Name, enc, err, res.Data)
		case c.Body != c.Stored && err == nil:
			t.Errorf("%s: this dashboard would send data the hub drops: %s", c.Name, enc)
		}
		if raw, _ := json.Marshal(res); c.Body == c.Stored && string(raw) != c.Body {
			t.Errorf("%s: this dashboard writes %s, want %s", c.Name, raw, c.Body)
		}
	}
}

// A kind of protocol 2 is signed as every kind is; a build with no kind of
// that name refuses it at step 10, and never runs it.
func TestVectorProtocol2CommandSignatures(t *testing.T) {
	v := loadP2Vectors(t)
	e := newEnv(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	for _, c := range v.Protocol2.CommandSignatures {
		canonical, err := accountlink.CanonicalArgs(json.RawMessage(c.Args))
		if err != nil || string(canonical) != c.CanonicalArgs {
			t.Errorf("%s: canonical args = %s, %v", c.Name, canonical, err)
			continue
		}
		sum := sha256.Sum256(canonical)
		if hex.EncodeToString(sum[:]) != c.ArgsSha256 {
			t.Errorf("%s: args hash differs", c.Name)
		}
		if got := accountlink.CommandMessage(c.ServerID, c.CommandID, c.Kind, canonical, c.ExpiresAt); got != c.SignedString {
			t.Errorf("%s: signed string = %q, want %q", c.Name, got, c.SignedString)
		}
		key := seedKey(t, c.SignerSeedHex)
		if pubB64(key) != c.VerifyPublicKey || c.ServerID != vectorServerID {
			t.Errorf("%s: not signed by the vectors' hub for the vectors' server", c.Name)
		}
		if got := base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(c.SignedString))); got != c.Signature {
			t.Errorf("%s: signature = %s, want %s", c.Name, got, c.Signature)
		}
		if _, registered := e.svc.kind(c.Kind); registered {
			continue
		}
		e.hub.queueCommands(accountlink.Command{
			ID: c.CommandID, Kind: c.Kind, Args: json.RawMessage(c.Args), IssuedBy: "owner", IssuedAt: c.ExpiresAt - 600,
			ExpiresAt: c.ExpiresAt, Kid: c.Kid, Signature: c.Signature,
		})
		waitFor(t, "the result of "+c.CommandID, func() bool { _, ok := e.hub.result(c.CommandID); return ok })
		if res, _ := e.hub.result(c.CommandID); res.Status != "refused" || !strings.Contains(res.Error, "not one this dashboard runs") || len(res.Data) != 0 {
			t.Errorf("%s: %+v", c.Name, res)
		}
	}
	if calls := e.host.called(); len(calls) != 0 {
		t.Fatalf("a kind this build does not run reached the host: %+v", calls)
	}
}
