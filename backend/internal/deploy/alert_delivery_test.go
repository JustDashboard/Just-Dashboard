package deploy

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

func alertChannel(t *testing.T, s *AutomationStore, name, url string) int64 {
	t.Helper()
	channel, _, err := s.CreateNotificationChannel(t.Context(), NotificationWrite{
		Name: name, URL: url, Enabled: true, Secret: "webhook-key", Headers: map[string]string{"X-Token": "private-header"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return channel.ID
}

// Reopen the on-disk store twice, once after the transition commit and once
// after the first send. No evaluator or in-memory retry state survives.
func TestAlertDeliverySurvivesRestartAndRetriesOnlyFailedChannels(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	now := time.Date(2026, 9, 7, 12, 0, 0, 0, time.UTC)
	var db *store.Store
	var d *NotificationDispatcher
	open := func(first bool) {
		t.Helper()
		sealer, err := auth.NewSealer(strings.Repeat("bc", 32))
		if err != nil {
			t.Fatal(err)
		}
		if first {
			db, err = storetest.Open(dir)
		} else {
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			db, err = store.Open(dir)
		}
		if err != nil {
			t.Fatal(err)
		}
		s := NewAutomationStore(db, sealer)
		s.now = func() time.Time { return now }
		d = NewNotificationDispatcher(s, nil, nil, nil)
	}
	open(true)
	defer func() {
		if db != nil {
			db.Close()
		}
	}()
	var good, flaky, late atomic.Int32
	var firstBody string
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Header.Get("X-JD-Signature-256") != SignNotification(body, "webhook-key") || r.Header.Get("X-Token") != "private-header" {
			t.Error("missing signature or headers")
		}
		if !strings.Contains(string(body), "private-reading") {
			t.Error("lost the original reading")
		}
		switch r.URL.Path {
		case "/ok":
			good.Add(1)
		case "/flaky":
			mu.Lock()
			defer mu.Unlock()
			if flaky.Add(1) == 1 {
				firstBody = string(body)
				http.Error(w, "remote-secret", http.StatusServiceUnavailable)
				return
			}
			if firstBody != string(body) {
				t.Error("retry changed the envelope")
			}
		default:
			late.Add(1)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	okID := alertChannel(t, d.store, "ok", server.URL+"/ok")
	badID := alertChannel(t, d.store, "flaky", server.URL+"/flaky")
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO host_alert_rules (id,kind,created_at,updated_at) VALUES(1,'cpu_high',1,1);
		INSERT INTO host_alert_events (id,rule_id,kind,subject,event,created_at) VALUES(1,1,'cpu_high','cpu','host.alert.firing',1)`); err != nil {
		t.Fatal(err)
	}
	envelope := NotificationEnvelope{Event: NotificationEventHostFiring, SentAt: now,
		Host: &HostAlertEnvelope{RuleID: 1, Kind: "cpu_high", Subject: "cpu", Detail: "private-reading", Since: now}}
	if err := d.QueueAlert(ctx, tx, envelope, nil, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	open(false)
	alertChannel(t, d.store, "late", server.URL+"/late")
	assertState := func(delivered, pending int) {
		t.Helper()
		var sent, failed, left int
		err := db.DB.QueryRow(`SELECT delivered,failed,(SELECT COUNT(*) FROM deploy_alert_outbox) FROM host_alert_events WHERE id=1`).Scan(&sent, &failed, &left)
		if err != nil || sent != delivered || left != pending || failed != 0 {
			t.Fatalf("delivered %d failed %d pending %d, err %v", sent, failed, left, err)
		}
	}
	assertState(0, 2)
	var sealed string
	if err := db.DB.QueryRow(`SELECT envelope_enc FROM deploy_alert_outbox LIMIT 1`).Scan(&sealed); err != nil || strings.Contains(sealed, "private-reading") {
		t.Fatalf("unsealed or missing queue payload: %v", err)
	}
	raw, err := d.store.sealer.Open(sealed)
	if err != nil || strings.Contains(raw, "webhook-key") || strings.Contains(raw, "private-header") || strings.Contains(raw, server.URL) {
		t.Fatal("queued message copied delivery credentials or destination")
	}
	d.DispatchAlerts(ctx)
	assertState(1, 1)
	open(false)
	now = now.Add(59 * time.Second)
	d.DispatchAlerts(ctx)
	log, err := d.store.NotificationDeliveries(ctx, badID, 50)
	if err != nil || len(log) != 1 || log[0].ResponseClass != "5xx" || log[0].NextAttemptAt == nil || !log[0].NextAttemptAt.Equal(now.Add(time.Second)) || log[0].AlertDeliveryID == 0 {
		t.Fatalf("retry history: %+v %v", log, err)
	}
	now = now.Add(time.Second)
	short, cancel := context.WithTimeout(ctx, time.Second)
	d.DispatchAlerts(short)
	cancel()
	assertState(1, 1)
	if flaky.Load() != 1 {
		t.Fatal("a partial dispatch budget consumed a retry")
	}
	var wg sync.WaitGroup
	for range 6 {
		wg.Go(func() { d.DispatchAlerts(ctx) })
	}
	wg.Wait()
	assertState(2, 0)
	now = now.Add(time.Hour)
	d.DispatchAlerts(ctx)
	if good.Load() != 1 || flaky.Load() != 2 || late.Load() != 0 {
		t.Fatalf("sends: %d good, %d flaky, %d new", good.Load(), flaky.Load(), late.Load())
	}
	log, err = d.store.NotificationDeliveries(ctx, badID, 50)
	if err != nil || len(log) != 2 || log[0].Attempt != 2 || log[0].Status != "delivered" || log[0].AlertDeliveryID != log[1].AlertDeliveryID || log[1].NextAttemptAt != nil {
		t.Fatalf("final history: %+v %v", log, err)
	}
	public, _ := json.Marshal(log)
	for _, forbidden := range []string{"private-reading", "remote-secret", "webhook-key", "private-header", server.URL} {
		if strings.Contains(string(public), forbidden) {
			t.Fatalf("delivery history leaked %q", forbidden)
		}
	}
	if log, err := d.store.NotificationDeliveries(ctx, okID, 50); err != nil || len(log) != 1 || log[0].Attempt != 1 {
		t.Fatalf("successful peer history %+v %v", log, err)
	}
}

func TestAlertDeliveryTrafficTransitionRollsBackAndPreservesOrder(t *testing.T) {
	f := newAutomationFixture(t)
	ctx := t.Context()
	d, received := trafficTestDispatcher(t, f.automation)
	alertChannel(t, f.automation, "ops", "http://127.0.0.1:1/ops")
	rule, err := f.automation.CreateTrafficAlert(ctx, f.projectID, f.environmentID, TrafficAlertWrite{Kind: "error_rate", Threshold: 1, WindowMinutes: 5})
	if err != nil {
		t.Fatal(err)
	}
	reading := &cannedRecord{exists: true, total: 100, held: 100, rate: 0.05}
	e := NewTrafficAlertEvaluator(f.automation, reading, d, nil, nil)
	if _, err := f.store.DB.Exec(`CREATE TRIGGER reject_alert BEFORE INSERT ON deploy_alert_outbox BEGIN SELECT RAISE(ABORT,'queue unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	out := e.Evaluate(ctx)
	stored, err := f.automation.trafficAlert(ctx, f.projectID, rule.ID)
	if err != nil || stored.State != "ok" || stored.FiredAt != nil || out[0].Changed || len(received()) != 0 {
		t.Fatalf("advanced on failed enqueue: %+v %+v %v", stored, out, err)
	}
	if _, err := f.store.DB.Exec(`DROP TRIGGER reject_alert`); err != nil {
		t.Fatal(err)
	}
	// Commit without dispatch, just as if the process stopped after each check.
	if !e.evaluateOne(ctx, *rule).Changed || e.evaluateOne(ctx, *rule).Changed {
		t.Fatal("did not claim the transition exactly once")
	}
	fired, err := f.automation.trafficAlert(ctx, f.projectID, rule.ID)
	if err != nil {
		t.Fatal(err)
	}
	reading.rate = 0
	if !e.evaluateOne(ctx, *fired).Changed {
		t.Fatal("missing recovery")
	}
	d.DispatchAlerts(ctx)
	if got := received(); len(got) != 1 || got[0].Event != NotificationEventTrafficFiring {
		t.Fatalf("first sweep %+v", got)
	}
	d.DispatchAlerts(ctx)
	if got := received(); len(got) != 2 || got[1].Event != NotificationEventTrafficRecovered {
		t.Fatalf("second sweep %+v", got)
	}
}

func TestAlertDeliveryBoundsInterruptedAttemptsAndDoesNotRetryTests(t *testing.T) {
	f := newAutomationFixture(t)
	now := f.automation.now()
	f.automation.now = func() time.Time { return now }
	ctx := t.Context()
	var sent atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent.Add(1)
		http.Error(w, "sensitive reply", http.StatusBadGateway)
	}))
	defer server.Close()
	id := alertChannel(t, f.automation, "ops", server.URL)
	rule, err := f.automation.CreateTrafficAlert(ctx, f.projectID, f.environmentID, TrafficAlertWrite{Kind: "error_rate", Threshold: 1, WindowMinutes: 5})
	if err != nil {
		t.Fatal(err)
	}
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	e := NewTrafficAlertEvaluator(f.automation, &cannedRecord{exists: true, total: 100, rate: 0.05}, d, nil, nil)
	if !e.evaluateOne(ctx, *rule).Changed {
		t.Fatal("missing transition")
	}
	var q int64
	if err := f.store.DB.QueryRow(`SELECT id FROM deploy_alert_outbox`).Scan(&q); err != nil {
		t.Fatal(err)
	}
	// Leave this claim pending, as a hard stop would.
	if a, err := d.claimAlert(ctx, q); err != nil || a == nil {
		t.Fatal("claim", err)
	}
	d.DispatchAlerts(ctx)
	if sent.Load() != 0 {
		t.Fatal("stole a live claim")
	}
	now = now.Add(notificationReservationTTL)
	d.DispatchAlerts(ctx)
	log, err := f.automation.NotificationDeliveries(ctx, id, 50)
	if err != nil || len(log) != 2 || log[1].ResponseClass != "interrupted" || log[0].NextAttemptAt == nil || !log[0].NextAttemptAt.Equal(now.Add(5*time.Minute)) {
		t.Fatalf("interrupted attempts %+v %v", log, err)
	}
	now = now.Add(5 * time.Minute)
	d.DispatchAlerts(ctx)
	for range 2 {
		if err := f.automation.DeliverNotification(ctx, nil, id, e.TestEnvelope(ctx, *rule)); err == nil || strings.Contains(err.Error(), "sensitive reply") {
			t.Fatalf("test error %v", err)
		}
	}
	now = now.Add(time.Hour)
	d.DispatchAlerts(ctx)
	log, err = f.automation.NotificationDeliveries(ctx, id, 50)
	// Test sends keep the existing run-zero sequence for this channel and
	// event. Only queued messages have their own retry counter.
	if err != nil || len(log) != 5 || sent.Load() != 4 ||
		log[0].AlertDeliveryID != 0 || log[1].AlertDeliveryID != 0 || log[0].Attempt != 5 || log[1].Attempt != 4 ||
		log[2].AlertDeliveryID != q || log[2].Attempt != 3 || log[3].Attempt != 2 || log[4].Attempt != 1 {
		t.Fatalf("attempt limit or test handling: %+v, %d sent, %v", log, sent.Load(), err)
	}
	for _, a := range log {
		if a.NextAttemptAt != nil || a.Status != "failed" {
			t.Fatalf("unfinished delivery %+v", a)
		}
	}
}

func TestAlertDeliveryInvalidatesStaleDestinationsAndRules(t *testing.T) {
	f := newAutomationFixture(t)
	ctx := t.Context()
	now := f.automation.now()
	f.automation.now = func() time.Time { return now }
	var sends atomic.Int32
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sends.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer hook.Close()
	edited := alertChannel(t, f.automation, "edit", hook.URL)
	paused := alertChannel(t, f.automation, "pause", hook.URL)
	deleted := alertChannel(t, f.automation, "delete", hook.URL)
	disabled := alertChannel(t, f.automation, "disabled", hook.URL)
	toggle := func(id int64, enabled bool) {
		t.Helper()
		if _, err := f.automation.SetNotificationChannelEnabled(ctx, id, enabled); err != nil {
			t.Fatal(err)
		}
	}
	toggle(disabled, false)
	in := TrafficAlertWrite{Kind: "error_rate", Threshold: 1, WindowMinutes: 5}
	rule, err := f.automation.CreateTrafficAlert(ctx, f.projectID, f.environmentID, in)
	if err != nil {
		t.Fatal(err)
	}
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	e := NewTrafficAlertEvaluator(f.automation, &cannedRecord{exists: true, total: 100, rate: 0.05}, d, nil, nil)
	e.Evaluate(ctx)
	if sends.Load() != 3 {
		t.Fatalf("first pass got %d sends", sends.Load())
	}
	// Every edit has the same wall-clock timestamp as the original send.
	toggle(paused, false)
	toggle(paused, true)
	toggle(disabled, true)
	if _, err := f.automation.UpdateNotificationChannel(ctx, edited, NotificationWrite{Name: "edit", URL: hook.URL + "/different", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := f.automation.DeleteNotificationChannel(ctx, deleted); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		d.DispatchAlerts(ctx)
		var pending int
		err := f.store.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM deploy_alert_outbox) +
			(SELECT COUNT(*) FROM deploy_notification_deliveries WHERE next_attempt_at<>0)`).Scan(&pending)
		if err != nil || pending != 0 || sends.Load() != 3 {
			t.Fatalf("stale sends: %d total, %d pending, %v", sends.Load(), pending, err)
		}
	}
	now = now.Add(time.Minute)
	check()
	in.Channels = []int64{edited}
	rule, err = f.automation.UpdateTrafficAlert(ctx, f.projectID, rule.ID, in)
	if err != nil || !e.evaluateOne(ctx, *rule).Changed {
		t.Fatal("missing transition", err)
	}
	rule, err = f.automation.UpdateTrafficAlert(ctx, f.projectID, rule.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	check()
	if !e.evaluateOne(ctx, *rule).Changed {
		t.Fatal("missing final transition")
	}
	now = now.Add(alertDeliveryLifetime)
	check()
}

func TestAlertDeliveryRejectsRedirectsWithoutForwardingHeaders(t *testing.T) {
	f := newAutomationFixture(t)
	ctx := t.Context()
	var forwarded atomic.Int32
	untrusted := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded.Add(1)
	}))
	defer untrusted.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Token") != "private-header" {
			t.Error("missing original credentials")
		}
		http.Redirect(w, r, untrusted.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	id := alertChannel(t, f.automation, "ops", redirect.URL)
	_, err := f.automation.CreateTrafficAlert(ctx, f.projectID, f.environmentID, TrafficAlertWrite{
		Kind: "error_rate", Threshold: 1, WindowMinutes: 5, Channels: []int64{id},
	})
	if err != nil {
		t.Fatal(err)
	}
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	e := NewTrafficAlertEvaluator(f.automation, &cannedRecord{exists: true, total: 100, rate: 0.05}, d, nil, nil)
	e.Evaluate(ctx)
	log, err := f.automation.NotificationDeliveries(ctx, id, 50)
	if err != nil || forwarded.Load() != 0 || len(log) != 1 || log[0].Status != "failed" || log[0].ResponseClass != "3xx" {
		t.Fatalf("redirect: %d forwarded, %+v, %v", forwarded.Load(), log, err)
	}
	for _, event := range []string{NotificationEventTest, NotificationEventHostFiring, NotificationEventTrafficFiring,
		NotificationEventDatabaseFiring, NotificationEventProxyFiring} {
		err := f.automation.DeliverNotification(ctx, nil, id, NotificationEnvelope{Event: event})
		if err == nil || err.Error() != "3xx" || forwarded.Load() != 0 {
			t.Fatalf("%s test send: %d forwarded, %v", event, forwarded.Load(), err)
		}
	}
}

func TestSMTPAcceptThenDisconnectDoesNotRetry(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		io.WriteString(conn, "220 localhost ready\r\n")
		scanner := bufio.NewScanner(conn)
		data := false
		for scanner.Scan() {
			line := scanner.Text()
			if data {
				if line == "." {
					io.WriteString(conn, "250 queued\r\n")
					return
				}
				continue
			}
			if line == "DATA" {
				data = true
				io.WriteString(conn, "354 send mail\r\n")
				continue
			}
			io.WriteString(conn, "250 ok\r\n")
		}
	}()
	cfg := NotificationConfig{SMTPHost: "127.0.0.1", SMTPPort: ln.Addr().(*net.TCPAddr).Port, SMTPSecurity: SMTPSecurityNone, From: "sender@example.invalid", To: []string{"recipient@example.invalid"}}
	if err := sendSMTPMail(t.Context(), cfg, []byte("Subject: fixture\r\n\r\nTest\r\n")); err != nil {
		t.Fatal(err)
	}
}
