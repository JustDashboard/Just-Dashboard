package api

import (
	"context"
	"fmt"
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
	channel, _, err := s.modules.deployAutomation.CreateNotificationChannel(ctx, deploy.NotificationWrite{Name: "outage", Enabled: true, URL: hook.URL})
	if err != nil {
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
	// Before the retry is due and without a sweep, both histories agree.
	log, err := s.modules.deployAutomation.NotificationDeliveries(ctx, channel.ID, 10)
	if err != nil || len(log) != 1 || log[0].Status != "failed" || log[0].NextAttemptAt != nil {
		t.Fatalf("retry still scheduled: %+v %v", log, err)
	}
	history, err = a.History(ctx, 10)
	if err != nil || len(history) != 1 || history[0].Pending != 0 || history[0].Failed != 1 || sends.Load() != 1 {
		t.Fatalf("retry survived mute: history %+v sends %d %v", history, sends.Load(), err)
	}
}

// Make the other edit win exactly between the handler's read and write,
// during validation. The stale write omitted enabled and would re-enable
// the rule and keep state from the wrong terms.
func TestAlertDeliveryConcurrentRuleEdits(t *testing.T) {
	s := testServer(t)
	hook := newAlertWebhook(t, s)
	admin := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	for _, tc := range []struct {
		path, table, kind string
		channels          *func(context.Context) ([]deploy.NotificationChannel, error)
	}{
		{"system", "host_alert_rules", hostAlertBackupFailed, &s.modules.hostAlerts.channels},
		{"proxy", "proxy_alert_rules", proxyAlertCertExpired, &s.modules.proxyExtras.alerts.channels},
		{"databases", "db_alert_rules", dbx.AlertBackupFailed, &s.modules.dbAlerts.channels},
	} {
		t.Run(tc.path, func(t *testing.T) {
			res, err := s.Store.DB.Exec("INSERT INTO "+tc.table+"(kind,created_at,updated_at) VALUES(?,1,1)", tc.kind)
			if err != nil {
				t.Fatal(err)
			}
			id, err := res.LastInsertId()
			if err != nil {
				t.Fatal(err)
			}
			original := *tc.channels
			defer func() { *tc.channels = original }()
			*tc.channels = func(ctx context.Context) ([]deploy.NotificationChannel, error) {
				if _, err := s.Store.DB.ExecContext(ctx, "UPDATE "+tc.table+" SET enabled=0, revision=revision+1 WHERE id=?", id); err != nil {
					return nil, err
				}
				return original(ctx)
			}
			path := fmt.Sprintf("/api/v1/%s/alerts/rules/%d", tc.path, id)
			body := fmt.Sprintf(`{"kind":%q,"channels":[%d]}`, tc.kind, hook.id)
			w := admin.do(http.MethodPut, path, body, nil)
			if w.Code != http.StatusConflict {
				t.Fatalf("stale edit: %d %s", w.Code, w.Body.String())
			}
			var enabled, revision int
			err = s.Store.DB.QueryRow("SELECT enabled,revision FROM "+tc.table+" WHERE id=?", id).Scan(&enabled, &revision)
			if err != nil || enabled != 0 || revision != 2 {
				t.Fatalf("overwrote newer rule: enabled=%d revision=%d err=%v", enabled, revision, err)
			}
		})
	}
}

// A mute remains subject-specific after the page has pruned both events.
// An edit to the rule then retires the other subject, even without history.
func TestAlertDeliveryMuteAndEditAfterHistoryPruning(t *testing.T) {
	s := testServer(t)
	hook := newAlertWebhook(t, s)
	ctx := t.Context()
	a := s.modules.proxyExtras.alerts
	rule, err := a.CreateRule(ctx, proxyAlertWrite{Kind: proxyAlertCertExpired})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i, subject := range []string{"one", "two"} {
		if _, err := tx.Exec(`INSERT INTO proxy_alert_state(rule_id,subject,level) VALUES(?,?,'7')`, rule.ID, subject); err != nil {
			t.Fatal(err)
		}
		message := deploy.NotificationEnvelope{Event: deploy.NotificationEventProxyFiring,
			Proxy: &deploy.ProxyAlertEnvelope{RuleID: rule.ID, Subject: subject}}
		if err := s.modules.notifications.QueueAlert(ctx, tx, message, []int64{hook.id}, rule.revision, int64(i+1)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, mute := range []bool{true, false} {
		if err := a.SetMuted(ctx, rule.ID, "one", mute); err != nil {
			t.Fatal(err)
		}
	}
	var n, history int
	err = s.Store.DB.QueryRow(`SELECT count(*), coalesce(max(history_id),0) FROM deploy_alert_outbox`).Scan(&n, &history)
	if err != nil || n != 1 || history != 2 {
		t.Fatalf("mute left %d messages, latest event %d: %v", n, history, err)
	}
	if _, err := a.UpdateRule(ctx, rule.ID, proxyAlertWrite{Kind: proxyAlertCertExpired, Channels: []int64{hook.id}}); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.DB.QueryRow(`SELECT count(*) FROM deploy_alert_outbox`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("edited rule left %d messages: %v", n, err)
	}
}
