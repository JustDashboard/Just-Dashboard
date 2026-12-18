package api

import (
	"context"
	"log/slog"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
	"github.com/go-chi/chi/v5"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	monitor := func() *hostHeartbeat { return (&Server{Store: f.Store, Sealer: f.Sealer}).newHostHeartbeat() }
	cfg := hostHeartbeatConfig{URL: "https://example.test/ping/fixture", Enabled: true}
	if _, err := monitor().save(ctx, &cfg); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	if got, _ := monitor().readLocked(ctx); got != cfg {
		t.Fatal("heartbeat lost")
	}
}

func TestOfflineMasterKeyRotationKeepsDatabaseHistory(t *testing.T) {
	f := rotationtest.New(t)
	server := func() *Server { return &Server{Store: f.Store, Sealer: f.Sealer, Log: slog.Default()} }
	id := saveOpsConnection(t, server(), "shop", dbx.DriverPostgres, "postgres://old.example/shop")
	connection := func() *dbConnRecord {
		t.Helper()
		rec, err := scanDBConn(f.Store.DB.QueryRow(`SELECT `+dbConnColumns+` FROM db_connections WHERE id=?`, id).Scan)
		if err != nil {
			t.Fatal(err)
		}
		return rec
	}
	// The two targets share a connection id and a statement id. The earlier
	// target must stay separate even after more than one key change.
	earlier := databaseMetricIdentity(connection())
	saveSample(t, server(), id, 20*time.Minute, `{"previous":true}`)
	saveInterval(t, server(), connection(), 20*time.Minute, 100, false,
		map[string]string{"q": "SELECT old FROM shop"}, statementRunOf("q", 10, 100, 1, -1, nil))
	const dsn = "postgres://current.example/shop"
	sealed, err := f.Sealer.Seal(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Store.DB.Exec(`UPDATE db_connections SET dsn_enc=? WHERE id=?`, sealed, id); err != nil {
		t.Fatal(err)
	}
	saveSample(t, server(), id, time.Minute, `{"current":true}`)
	saveInterval(t, server(), connection(), time.Minute, 12, false,
		map[string]string{"q": "SELECT current FROM shop"}, statementRunOf("q", 3, 12, 1, -1, nil))

	for range 2 {
		before := connection()
		f.Rotate(t)
		s, rec := server(), connection()
		if opened, err := f.Sealer.Open(rec.dsnEnc); err != nil || opened != dsn || rec.dsnEnc == before.dsnEnc {
			t.Fatal("saved target was not resealed")
		}
		route := chi.NewRouteContext()
		route.URLParams.Add("id", strconv.FormatInt(id, 10))
		ctx := context.WithValue(t.Context(), chi.RouteCtxKey, route)
		reply := httptest.NewRecorder()
		if err := s.handleDBStatsHistory(reply, httptest.NewRequestWithContext(ctx, "GET", "/", nil)); err != nil {
			t.Fatal(err)
		}
		var report struct{ Samples []databaseMetricSample }
		decodeOps(t, reply, &report)
		if len(report.Samples) != 1 || string(report.Samples[0].Stats) != `{"current":true}` {
			t.Fatal("current target's metric history changed")
		}
		window, err := s.readStatementWindow(ctx, rec, 1, statementTrendPoints, "")
		if err != nil {
			t.Fatal(err)
		}
		q := window.tallies["q"]
		if window.facts.Intervals != 1 || window.facts.TotalMs != 12 || q == nil || q.query != "SELECT current FROM shop" || q.all.Calls != 3 {
			t.Fatal("current target's statement intervals, shapes or samples changed")
		}
		for _, table := range []string{"db_metric_samples", "db_statement_intervals", "db_statement_shapes"} {
			var n int
			if err := f.Store.DB.QueryRow("SELECT count(*) FROM "+table+" WHERE connection_id=? AND identity=?", id, earlier).Scan(&n); err != nil || n != 1 {
				t.Fatalf("earlier target history changed in %s: count %d, error %v", table, n, err)
			}
		}
	}
}

// The transcript and its capability are both inside the sealed document.
func TestOfflineMasterKeyRotationKeepsComposeHistory(t *testing.T) {
	f := rotationtest.New(t)
	now := time.Now().UTC()
	job := jobs.Job{ID: "fixture-1", Kind: composeFamily("shop") + "restart", Target: "shop", Title: "Restart shop", Capability: auth.CapSystemAdmin,
		Status: jobs.StatusSucceeded, StartedAt: now.Add(-time.Minute), EndedAt: &now, Lines: 1}
	rec := composeRecord{Job: job, Lines: []jobs.Line{{Seq: 1, Text: "private compose output"}}}
	before := &Server{Store: f.Store, Sealer: f.Sealer}
	if err := before.saveComposeJob(rec); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	after := &Server{Store: f.Store, Sealer: f.Sealer, Log: slog.Default()}
	after.modules.jobs = jobs.New(after.Log)
	if err := after.restoreComposeJobs(); err != nil {
		t.Fatal(err)
	}
	got, lines, ok := after.modules.jobs.Get(job.ID)
	if !ok || got.Capability != auth.CapSystemAdmin || got.Status != jobs.StatusSucceeded || len(lines) != 1 || lines[0].Text != rec.Lines[0].Text {
		t.Fatal("saved Compose job or its access restriction changed during rotation")
	}
}
