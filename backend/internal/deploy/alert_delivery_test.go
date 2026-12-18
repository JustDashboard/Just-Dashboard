package deploy

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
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

// A single channel fails its first send, then accepts every message.
type alertRetryTransport struct{ events []string }

func (r *alertRetryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req.Body.Close()
	r.events = append(r.events, req.Header.Get("X-JD-Event"))
	status := http.StatusNoContent
	if len(r.events) == 1 {
		status = http.StatusServiceUnavailable
	}
	return &http.Response{StatusCode: status, Body: http.NoBody}, nil
}

func TestAlertDeliveryRecoveryDuringBackoff(t *testing.T) {
	for _, writer := range []string{"direct", "queued"} {
		t.Run(writer, func(t *testing.T) {
			ctx := t.Context()
			dir := t.TempDir()
			st, err := storetest.Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { st.Close() }()
			sealer, err := auth.NewSealer(strings.Repeat("bc", 32))
			if err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			receiver := &alertRetryTransport{}
			dispatcher := func() *NotificationDispatcher {
				s := NewAutomationStore(st, sealer)
				s.now = func() time.Time { return now }
				return NewNotificationDispatcher(s, nil, nil, nil).WithHTTPClient(&http.Client{Transport: receiver})
			}
			d := dispatcher()
			channel := alertChannel(t, d.store, "ops", "https://example.invalid")
			queueHostAlerts(t, d, channel, 1)
			d.DispatchAlerts(ctx)
			log, err := d.store.NotificationDeliveries(ctx, channel, 10)
			if err != nil || len(log) != 1 || log[0].NextAttemptAt == nil {
				t.Fatalf("no retry scheduled: %+v, %v", log, err)
			}

			const recovery = `INSERT INTO host_alert_events(rule_id,kind,subject,event,delivered,failed,test,created_at)
				VALUES(1,'disk_filling','/disk/0','host.alert.recovered',?,0,0,1)`
			want := []string{NotificationEventHostFiring}
			if writer == "direct" {
				if err := st.Close(); err != nil {
					t.Fatal(err)
				}
				legacy, err := sql.Open("sqlite", filepath.Join(dir, store.DatabaseFile))
				if err != nil {
					t.Fatal(err)
				}
				_, err = legacy.Exec(recovery, 1)
				legacy.Close()
				if err != nil {
					t.Fatal(err)
				}
				reopened, err := store.Open(dir)
				if err != nil {
					t.Fatal(err)
				}
				st = reopened
				d = dispatcher()
			} else {
				tx, err := st.DB.BeginTx(ctx, nil)
				if err != nil {
					t.Fatal(err)
				}
				defer tx.Rollback()
				if _, err := tx.Exec(recovery, 0); err != nil {
					t.Fatal(err)
				}
				message := NotificationEnvelope{Event: NotificationEventHostRecovered, Host: &HostAlertEnvelope{RuleID: 1, Subject: "/disk/0"}}
				if err := d.QueueAlert(ctx, tx, message, nil, 1, 2); err != nil {
					t.Fatal(err)
				}
				if err := tx.Commit(); err != nil {
					t.Fatal(err)
				}
				want = append(want, NotificationEventHostFiring, NotificationEventHostRecovered)
			}
			d.DispatchAlerts(ctx)
			if len(receiver.events) != 1 {
				t.Fatalf("sent during backoff: %v", receiver.events)
			}
			now = now.Add(time.Minute)
			d.DispatchAlerts(ctx)
			d.DispatchAlerts(ctx)
			var pending, scheduled, failed int
			err = st.DB.QueryRow(`SELECT (SELECT count(*) FROM deploy_alert_outbox),
				(SELECT count(*) FROM deploy_notification_deliveries WHERE next_attempt_at>0),
				(SELECT failed FROM host_alert_events WHERE id=1)`).Scan(&pending, &scheduled, &failed)
			if err != nil || pending != 0 || scheduled != 0 || failed != boolToInt(writer == "direct") || !slices.Equal(receiver.events, want) {
				t.Fatalf("sent %v, pending %d scheduled %d failed %d: %v", receiver.events, pending, scheduled, failed, err)
			}
		})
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
	toggle(edited, true)
	if log, err := f.automation.NotificationDeliveries(ctx, edited, 1); err != nil || len(log) != 1 || log[0].NextAttemptAt == nil {
		t.Fatalf("idempotent enable cancelled retry: %+v %v", log, err)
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
		var pending int
		err := f.store.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM deploy_alert_outbox) +
			(SELECT COUNT(*) FROM deploy_notification_deliveries WHERE next_attempt_at<>0)`).Scan(&pending)
		if err != nil || pending != 0 || sends.Load() != 3 {
			t.Fatalf("stale sends: %d total, %d pending, %v", sends.Load(), pending, err)
		}
	}
	check() // no sweep, retry still a minute away
	now = now.Add(time.Minute)
	d.DispatchAlerts(ctx)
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
	d.DispatchAlerts(ctx)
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

func queueHostAlerts(t *testing.T, d *NotificationDispatcher, channel int64, count int) {
	t.Helper()
	ctx := t.Context()
	tx, err := d.store.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT OR IGNORE INTO host_alert_rules (id,kind,created_at,updated_at) VALUES(1,'disk_filling',1,1)`); err != nil {
		t.Fatal(err)
	}
	for i := range count {
		subject := fmt.Sprintf("/disk/%d", i)
		res, err := tx.Exec(`INSERT INTO host_alert_events(rule_id,kind,subject,event,created_at)
			VALUES(1,'disk_filling',?,'host.alert.firing',1)`, subject)
		if err != nil {
			t.Fatal(err)
		}
		history, err := res.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		message := NotificationEnvelope{Event: NotificationEventHostFiring, Host: &HostAlertEnvelope{RuleID: 1, Subject: subject}}
		if err := d.QueueAlert(ctx, tx, message, []int64{channel}, 1, history); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestAlertDeliveryBlockedChannelCannotStarvePeerOrRescheduleAfterPause(t *testing.T) {
	f := newAutomationFixture(t)
	ctx := t.Context()
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	entered := make(chan string, 2)
	release := make(chan struct{})
	var unblock sync.Once
	resume := func() { unblock.Do(func() { close(release) }) }
	var slow, healthy atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			if slow.Add(1) == 1 {
				entered <- "slow"
			}
			<-release
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if healthy.Add(1) == 1 {
			entered <- "healthy"
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	blocked := alertChannel(t, f.automation, "blocked", server.URL+"/slow")
	peer := alertChannel(t, f.automation, "healthy", server.URL+"/ok")
	queueHostAlerts(t, d, blocked, 55) // more than an entire dispatch batch
	queueHostAlerts(t, d, peer, 1)
	var workers sync.WaitGroup
	workers.Go(func() { d.DispatchAlerts(ctx) })
	defer func() {
		resume()
		workers.Wait()
	}()
	for range 2 {
		select {
		case <-entered:
		case <-time.After(4 * time.Second):
			t.Fatalf("blocked channel held up a peer: slow=%d healthy=%d", slow.Load(), healthy.Load())
		}
	}
	// No second pass may spend the other slots on this same provider.
	d.DispatchAlerts(ctx)
	if _, err := f.automation.SetNotificationChannelEnabled(ctx, blocked, false); err != nil {
		t.Fatal(err)
	}
	resume()
	workers.Wait()
	log, err := f.automation.NotificationDeliveries(ctx, blocked, 50)
	if err != nil || slow.Load() != 1 || healthy.Load() != 1 || len(log) != 1 || log[0].Status != "failed" || log[0].NextAttemptAt != nil {
		t.Fatalf("paused while sending: slow=%d healthy=%d log=%+v err=%v", slow.Load(), healthy.Load(), log, err)
	}
	var pending, delivered, failed int
	err = f.store.DB.QueryRow(`SELECT (SELECT count(*) FROM deploy_alert_outbox),sum(delivered),sum(failed) FROM host_alert_events`).
		Scan(&pending, &delivered, &failed)
	if err != nil || pending != 0 || delivered != 1 || failed != 1 {
		t.Fatalf("pending=%d delivered=%d failed=%d err=%v", pending, delivered, failed, err)
	}
}

func TestAlertDeliveryRotatesPastSaturatedWorkers(t *testing.T) {
	f := newAutomationFixture(t)
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	entered := make(chan string, 2*alertConcurrency+1)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- r.URL.Path
		<-release
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	for i := range alertConcurrency + 1 {
		name := fmt.Sprintf("receiver-%d", i)
		id := alertChannel(t, f.automation, name, server.URL+"/"+name)
		queueHostAlerts(t, d, id, 2)
	}
	// End each claim window with every slot still in use. The next pass
	// must include the channel beyond the first group, despite the backlog.
	var workers sync.WaitGroup
	defer func() {
		close(release)
		workers.Wait()
	}()
	seen := make(map[string]bool)
	for range 2 {
		ctx, cancel := context.WithCancel(t.Context())
		workers.Go(func() { d.DispatchAlerts(ctx) })
		for range alertConcurrency {
			select {
			case path := <-entered:
				seen[path] = true
			case <-time.After(4 * time.Second):
				cancel()
				t.Fatal("did not use the available workers")
			}
		}
		cancel()
		workers.Wait()
		if len(entered) != 0 {
			t.Fatal("more sends than available slots")
		}
	}
	if len(seen) != alertConcurrency+1 {
		t.Fatalf("a later recipient never got a turn: %v", seen)
	}
}

func TestAlertDeliveryRuleEditRetiresFutureAndInFlightRetries(t *testing.T) {
	f := newAutomationFixture(t)
	ctx := t.Context()
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer hook.Close()
	id := alertChannel(t, f.automation, "ops", hook.URL)
	d := NewNotificationDispatcher(f.automation, nil, nil, nil)
	queueHostAlerts(t, d, id, 2)
	first, err := d.claimAlert(ctx, 1)
	if err != nil || first == nil {
		t.Fatal("first claim", err)
	}
	if err := d.sendAlert(ctx, first); err != nil {
		t.Fatal(err)
	}
	second, err := d.claimAlert(ctx, 2)
	if err != nil || second == nil {
		t.Fatal("second claim", err)
	}
	if _, err := f.store.DB.Exec(`UPDATE host_alert_rules SET enabled=0,revision=revision+1 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	check := func(failed, leased int) {
		t.Helper()
		var n, left, active, scheduled int
		err := f.store.DB.QueryRow(`SELECT sum(failed),(SELECT count(*) FROM deploy_alert_outbox),
			(SELECT count(*) FROM deploy_alert_outbox WHERE cancelled=0),
			(SELECT count(*) FROM deploy_notification_deliveries WHERE next_attempt_at<>0)
			FROM host_alert_events`).Scan(&n, &left, &active, &scheduled)
		if err != nil || n != failed || left != leased || active != 0 || scheduled != 0 {
			t.Fatalf("failed=%d leases=%d active=%d scheduled=%d err=%v", n, left, active, scheduled, err)
		}
	}
	check(1, 1)
	if err := d.sendAlert(ctx, second); err != nil {
		t.Fatal(err)
	}
	check(2, 0)
}
