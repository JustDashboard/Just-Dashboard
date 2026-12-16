package logdrain

import (
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const hubEndpoint = "https://hub.example.ts.net/api/ingest/v1/logs"

func saveHub(t *testing.T, s *Store, owner, token string) (int64, error) {
	t.Helper()
	tx, err := s.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	id, err := s.SetHubTx(t.Context(), tx, owner, hubEndpoint, token)
	if err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

func TestHubDrainNeverClaimsAManualDrain(t *testing.T) {
	s := newTestStore(t)
	ctx := t.Context()
	manual, err := s.Create(ctx, Write{Name: "Just Hub", Kind: KindHTTP, Endpoint: hubEndpoint, Streams: []string{StreamOutput}, Headers: headers(Header{"Authorization", "Bearer manual"})})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := saveHub(t, s, "one", "fixture"); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("name collision: %v", err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if removed, err := RemoveHubTx(ctx, tx, ""); err != nil || removed {
		t.Fatal("removed a manual drain")
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if d, err := s.get(ctx, manual.ID); err != nil || d.HubManaged || d.headers[0].Value != "Bearer manual" {
		t.Fatal("manual drain changed")
	}
	if err := s.Delete(ctx, manual.ID); err != nil {
		t.Fatal(err)
	}
	id, err := saveHub(t, s, "one", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := saveHub(t, s, "two", "second"); !errors.Is(err, ErrNameTaken) {
		t.Fatal("replaced another link's drain")
	}
	tx, err = s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if removed, err := RemoveHubTx(ctx, tx, "two"); err != nil || removed {
		t.Fatal("removed another link's drain")
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	d, err := s.get(ctx, id)
	if err != nil || !d.HubManaged || d.sealed == "" || strings.Contains(d.sealed, "fixture") || len(d.headers) != 1 || d.headers[0] != (Header{"Authorization", "Bearer fixture"}) {
		t.Fatal("the header was not sealed or did not survive")
	}
	if _, err := s.Update(ctx, id, Write{Name: "other", Kind: KindHTTP, Endpoint: "https://other.invalid", Streams: []string{StreamOutput}}); !errors.Is(err, ErrInvalid) {
		t.Fatal("a local write could redirect the token")
	}
}

func TestHubDrainChecksEachBatchAndDropsAStaleQueue(t *testing.T) {
	s := newTestStore(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	id, err := saveHub(t, s, "one", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(s, fakeCatalogue{}, &fakeContainers{}, nil, nil)
	if err := m.Test(ctx, id); err == nil {
		t.Fatal("no hub transport")
	}
	var calls atomic.Int32
	m.SetHubSender(func(owner string, req *http.Request) (int, error) {
		defer req.Body.Close()
		calls.Add(1)
		if owner != "one" || req.URL.String() != hubEndpoint || req.Header.Get("Authorization") != "Bearer fixture" || req.Header.Get("Content-Type") != "application/x-ndjson" {
			t.Error("wrong batch")
		}
		gz, err := gzip.NewReader(req.Body)
		if err != nil {
			return 0, err
		}
		body, err := io.ReadAll(gz)
		gz.Close()
		if err != nil || !strings.Contains(string(body), "a line") {
			t.Error("body was not a gzipped log line")
		}
		return 202, nil
	})
	if err := m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	ship := func() *shipper { m.mu.RLock(); defer m.mu.RUnlock(); return m.shippers[id] }
	line := Record{At: time.Now(), ProjectID: 1, Stream: StreamOutput, Message: "a line"}
	old := ship()
	old.offer(line)
	eventually(t, "first batch", func() bool { d, err := s.Get(ctx, id); return err == nil && d.Status.Shipped == 1 })
	// Even the same token is resealed. A new shipper must use that seal.
	if next, err := saveHub(t, s, "one", "fixture"); err != nil || next != id {
		t.Fatal("replace failed")
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if err := deliverBatch(ctx, old.client, KindHTTP, hubEndpoint, old.headers, []Record{line}, ""); err == nil {
		t.Fatal("stale credential delivered")
	}
	fresh := ship()
	fresh.offer(line)
	eventually(t, "second batch", func() bool { d, err := s.Get(ctx, id); return err == nil && d.Status.Shipped == 2 })
	// A terminal disconnect has no reference to the live manager.
	if err := s.Delete(ctx, id); err != nil {
		t.Fatal(err)
	}
	fresh.offer(line)
	if err := fresh.deliver(ctx); err == nil {
		t.Fatal("sent a removed drain's queue")
	}
	m.checkHubDrain(ctx)
	if ship() != nil || fresh.queued() != 0 || calls.Load() != 2 {
		t.Fatal("kept a stale queue or sent it")
	}
}

func TestHubDrainDoesNotReplayBeforeActivationOrDuringPause(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s := newTestStore(t)
	now := time.Now()
	s.now = func() time.Time { return now }
	m := NewManager(s, fakeCatalogue{}, &fakeContainers{}, nil, nil)
	// Route directly to exercise delayed output and request records even
	// when an unrelated reader has been following the source all along.
	m.ctx = ctx
	m.SetHubSender(func(_ string, req *http.Request) (int, error) {
		req.Body.Close()
		return 0, errors.New("keep queued")
	})
	id, err := saveHub(t, s, "one", "first")
	if err != nil {
		t.Fatal(err)
	}
	m.checkHubDrain(ctx)
	if m.shippers[id] == nil {
		t.Fatal("missed new Hub drain")
	}
	defer m.shutdown()
	offer := func(at time.Time) {
		m.route(Record{At: at, Stream: StreamOutput, Message: "delayed"})
		m.route(Record{At: at, Stream: StreamRequests, Request: &Request{Path: "/delayed"}})
	}
	offer(time.Time{})
	offer(now.Add(-time.Nanosecond))
	offer(now.Add(time.Nanosecond))
	if n := m.Queued()[id]; n != 2 {
		t.Fatalf("queued %d, want only the two live records", n)
	}
	// Credential rotation does not interrupt continuous consent.
	now = now.Add(time.Second)
	if _, err := saveHub(t, s, "one", "next"); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	offer(now.Add(-time.Millisecond))
	if n := m.Queued()[id]; n != 4 {
		t.Fatalf("rotation lost authorized records: %d", n)
	}
	// The pause and resume both commit before either reload reaches the manager.
	old := m.shippers[id]
	if _, err := s.SetEnabled(ctx, id, false); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Second)
	if _, err := s.SetEnabled(ctx, id, true); err != nil {
		t.Fatal(err)
	}
	m.checkHubDrain(ctx)
	if m.shippers[id] == old || m.Queued()[id] != 0 {
		t.Fatal("reused a queue across a missed pause")
	}
	offer(now.Add(-time.Millisecond))
	offer(now.Add(time.Millisecond))
	if n := m.Queued()[id]; n != 2 {
		t.Fatalf("resumed with %d records, want only two new records", n)
	}
}

func TestHubDrainReconcilesMissedReloadsAndBlocksPausedBatches(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s := newTestStore(t)
	m := NewManager(s, fakeCatalogue{}, &fakeContainers{}, nil, nil)
	m.ctx = ctx
	defer m.shutdown()
	var calls atomic.Int32
	m.SetHubSender(func(_ string, req *http.Request) (int, error) {
		req.Body.Close()
		calls.Add(1)
		return 202, nil
	})
	id, err := saveHub(t, s, "one", "first")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	old := m.shippers[id]
	if _, err := s.SetEnabled(ctx, id, false); err != nil {
		t.Fatal(err)
	}
	line := Record{At: time.Now(), Stream: StreamOutput, Message: "during pause"}
	if err := deliverBatch(ctx, old.client, KindHTTP, hubEndpoint, old.headers, []Record{line}, ""); err == nil || calls.Load() != 0 {
		t.Fatal("automatic delivery continued after pause")
	}
	if err := m.Test(ctx, id); err != nil || calls.Load() != 1 {
		t.Fatalf("explicit test during pause: %v", err)
	}
	m.checkHubDrain(ctx)
	if m.shippers[id] != nil {
		t.Fatal("still collecting after pause")
	}
	if _, err := saveHub(t, s, "one", "next"); err != nil {
		t.Fatal(err)
	}
	m.checkHubDrain(ctx)
	active := m.shippers[id]
	if active == nil || active.headers[0].Value != "Bearer next" {
		t.Fatal("missed activation")
	}
	if _, err := saveHub(t, s, "one", "rotated"); err != nil {
		t.Fatal(err)
	}
	m.checkHubDrain(ctx)
	if m.shippers[id] == active || m.shippers[id].headers[0].Value != "Bearer rotated" {
		t.Fatal("missed rotation")
	}
}

func TestUndatedOutputCanOnlyUseTheManualDrainFallback(t *testing.T) {
	output := Drain{Enabled: true, Streams: []string{StreamOutput}}
	manual := &shipper{drain: output}
	output.HubManaged = true
	hub := &shipper{drain: output, hubSinceNS: time.Now().Add(-time.Minute).UnixNano()}
	m := &Manager{shippers: map[int64]*shipper{1: manual, 2: hub}}
	before := time.Now()
	m.route(Record{Stream: StreamOutput, Message: "no timestamp"})
	if hub.queued() != 0 || manual.queued() != 1 || manual.queue[0].At.Before(before) || manual.queue[0].Message != "no timestamp" {
		t.Fatal("undated output was replayed to the Hub or lost by a manual drain")
	}
}

func TestHubDrainIsInertToTheManualReaderAfterRollback(t *testing.T) {
	s := newTestStore(t)
	ctx := t.Context()
	var id int64
	for _, token := range []string{"first", "rotated"} {
		next, err := saveHub(t, s, "one", token)
		if err != nil || (id != 0 && next != id) {
			t.Fatalf("setup or rotation: %d %v", next, err)
		}
		id = next
		// 0.9.22 reads only the ordinary columns and opens config_enc
		// as a manual drain, including when an edit keeps saved headers.
		var endpoint, streams, sealed string
		if err := s.db.QueryRowContext(ctx, `SELECT endpoint, streams_json, config_enc FROM deploy_log_drains WHERE id=?`, id).Scan(&endpoint, &streams, &sealed); err != nil {
			t.Fatal(err)
		}
		legacyHeaders, _ := s.open(sealed)
		if endpoint != "" || streams != "[]" || len(legacyHeaders) != 0 {
			t.Fatal("a previous version can read the destination, streams or credential")
		}
		row, err := s.get(ctx, id)
		if err != nil || row.Endpoint != hubEndpoint || !slices.Equal(row.Streams, []string{StreamOutput, StreamRequests}) ||
			len(row.headers) != 1 || row.headers[0] != (Header{"Authorization", "Bearer " + token}) {
			t.Fatal("the managed reader lost its destination, streams or header")
		}
		other := &drainRow{Drain: Drain{Kind: KindHTTP}, sealed: sealed, hubServerID: "two"}
		if h, err := s.openHub(other); err == nil || len(h) != 0 || other.Endpoint != "" {
			t.Fatal("a different link opened the managed credential")
		}
	}
	// A legacy edit must not turn a manually supplied credential into
	// the linked Hub's bearer token when the server upgrades again.
	manual, err := s.seal([]Header{{"Authorization", "Bearer manual"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE deploy_log_drains SET config_enc=? WHERE id=?`, manual, id); err != nil {
		t.Fatal(err)
	}
	row, err := s.get(ctx, id)
	if err != nil || len(row.headers) != 0 || row.Status.LastError == "" {
		t.Fatal("managed drain accepted a manual header")
	}
}
