package logdrain

import (
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net/http"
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
