package api

import (
	"log/slog"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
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
