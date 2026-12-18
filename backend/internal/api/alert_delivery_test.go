package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// Fail at the last write, after the evaluator has advanced state. The next
// pass over the same input must still have a transition to tell.
func rejectAlertQueue(t *testing.T, s *Server, check func()) {
	t.Helper()
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER reject_alert BEFORE INSERT ON deploy_alert_outbox
		BEGIN SELECT RAISE(ABORT,'queue unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := s.Store.DB.Exec(`DROP TRIGGER reject_alert`); err != nil {
			t.Error(err)
		}
	}()
	check()
}

func TestAlertDeliveryRollsBackProxyAndDatabaseTransitions(t *testing.T) {
	s := testServer(t)
	hook := newAlertWebhook(t, s)
	ctx := t.Context()
	a := s.modules.proxyExtras.alerts
	a.url = func() string { return "https://dash.example.test" }
	rule, err := a.CreateRule(ctx, proxyAlertWrite{Kind: proxyAlertCertExpired})
	if err != nil {
		t.Fatal(err)
	}
	a.observe = func(context.Context, []proxyAlertRule, time.Time) map[int64]proxyAlertReading {
		reading := newProxyAlertReading()
		reading.Firing = []proxyAlertFinding{{Subject: "app", Level: proxyAlertFiringLevel, Label: "app", Detail: "expired"}}
		return map[int64]proxyAlertReading{rule.ID: reading}
	}
	db := s.modules.dbAlerts
	if _, err := db.CreateRule(ctx, dbAlertWrite{Kind: dbx.AlertBackupFailed}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO backup_jobs(id,name,sources,target_kind,database_dumps,created_at)
		VALUES(1,'nightly','[]','local','[7]',1);
		INSERT INTO backup_runs(job_id,started_at,status,log) VALUES(1,2,'failed','FAILED: out of space')`); err != nil {
		t.Fatal(err)
	}
	pass := func() {
		a.Evaluate(ctx)
		db.Evaluate(ctx, nil, nil)
	}
	rejectAlertQueue(t, s, func() {
		pass()
		var n int
		if err := s.Store.DB.QueryRow(`SELECT (SELECT count(*) FROM proxy_alert_state)+(SELECT count(*) FROM proxy_alert_events)
			+(SELECT count(*) FROM db_alert_state)+(SELECT count(*) FROM db_alert_events)`).Scan(&n); err != nil || n != 0 || len(hook.received()) != 0 {
			t.Fatalf("advanced on failed enqueue: %d rows, %v", n, err)
		}
	})
	pass()
	pass()
	if got := hook.received(); len(got) != 2 || got[0].Event != deploy.NotificationEventProxyFiring || got[1].Event != deploy.NotificationEventDatabaseFiring {
		t.Fatalf("expected both firings exactly once: %+v", got)
	}
}

func TestAlertDeliveryMutesCancelOutstandingMessages(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	var sends atomic.Int32
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sends.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer hook.Close()
	if _, _, err := s.modules.deployAutomation.CreateNotificationChannel(ctx, deploy.NotificationWrite{Name: "outage", Enabled: true, URL: hook.URL}); err != nil {
		t.Fatal(err)
	}
	a := s.modules.hostAlerts
	a.server = nil
	a.url = nil
	rule, err := a.CreateRule(ctx, hostAlertWrite{Kind: hostAlertBackupFailed})
	if err != nil {
		t.Fatal(err)
	}
	a.observe = func(context.Context, []hostAlertRule, time.Time) map[int64]hostAlertReading {
		reading := newHostAlertReading()
		reading.Firing = []hostAlertFinding{{Subject: "job:1", Label: "backup", Detail: "out of space"}}
		return map[int64]hostAlertReading{rule.ID: reading}
	}
	a.Evaluate(ctx)
	history, err := a.History(ctx, 10)
	if err != nil || len(history) != 1 || history[0].Delivered != 0 || history[0].Failed != 0 || history[0].Pending != 1 {
		t.Fatalf("history: %+v %v", history, err)
	}
	for _, muted := range []bool{true, false} {
		if err := a.SetMuted(ctx, rule.ID, "job:1", muted); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Store.DB.Exec(`UPDATE deploy_alert_outbox SET due_at=0`); err != nil {
		t.Fatal(err)
	}
	s.modules.notifications.DispatchAlerts(ctx)
	history, err = a.History(ctx, 10)
	if err != nil || len(history) != 1 || history[0].Pending != 0 || history[0].Failed != 1 || sends.Load() != 1 {
		t.Fatalf("retry survived mute: history %+v sends %d %v", history, sends.Load(), err)
	}
}
