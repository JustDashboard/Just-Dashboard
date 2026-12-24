package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
)

// memoryRecord is a request record with one live file that only grows, which
// is enough to prove the observer asks for the environment's own route and
// reports what the store says about it.
type memoryRecord struct {
	data  []byte
	asked string
	fail  error
}

func (m *memoryRecord) Read(_ context.Context, identity string, offset, limit int64, fn func(string)) (accesslog.FileStat, accesslog.FileStat, int64, error) {
	if m.fail != nil {
		return accesslog.FileStat{}, accesslog.FileStat{}, offset, m.fail
	}
	if len(m.data) == 0 {
		return accesslog.FileStat{}, accesslog.FileStat{}, offset, nil
	}
	stat := accesslog.FileStat{Exists: true, Identity: "1", Size: int64(len(m.data)), Modified: time.Now()}
	if identity != "" && identity != "1" {
		return accesslog.FileStat{}, stat, offset, nil
	}
	if limit <= 0 || offset >= stat.Size {
		return stat, stat, offset, nil
	}
	end := stat.Size
	if end-offset > limit {
		end = offset + limit
	}
	return stat, stat, offset + accesslog.ConsumeLines(m.data[offset:end], end-offset == limit, fn), nil
}

func (m *memoryRecord) Rolled(context.Context) ([]accesslog.FileStat, error) { return nil, nil }

func storeOver(record *memoryRecord, facts accesslog.Facts) *accesslog.Store {
	return accesslog.NewStore(func(_ context.Context, route string) (accesslog.Reader, accesslog.Facts, error) {
		record.asked = route
		if record.fail != nil {
			return nil, accesslog.Facts{}, record.fail
		}
		return record, facts, nil
	})
}

func caddyLine(at time.Time, method, uri string, status int, seconds float64) string {
	return fmt.Sprintf(`{"ts":%q,"msg":"handled request","request":{"method":%q,"host":"app.example.com",`+
		`"uri":%q,"remote_ip":"198.51.100.7","headers":{"User-Agent":["curl/8.5.0"]}},`+
		`"status":%d,"size":120,"duration":%v}`+"\n",
		at.Format(time.RFC3339Nano), method, uri, status, seconds)
}

var caddyFacts = accesslog.Facts{Driver: "docker-caddy", Format: accesslog.FormatCaddyJSON, Latency: true, Container: "c4ddy"}

func TestObserveRequestsReadsTheEnvironmentsOwnRoute(t *testing.T) {
	now := time.Now().UTC().Add(-time.Minute)
	record := &memoryRecord{data: []byte(
		caddyLine(now, "GET", "/", 200, 0.012) +
			caddyLine(now.Add(time.Second), "POST", "/api/save", 500, 0.900) +
			"a line of something else entirely\n")}
	window := ObserveRequests(context.Background(), storeOver(record, caddyFacts), 42, accesslog.Filter{Limit: 10})
	if window.Status != "available" {
		t.Fatalf("status = %q, reason %q", window.Status, window.Reason)
	}
	if record.asked != "just-dashboard-env-42.conf" {
		t.Fatalf("read %q, want the environment's own route file", record.asked)
	}
	if window.Summary.Total != 2 {
		t.Fatalf("total = %d: the unparseable line must be skipped, not counted", window.Summary.Total)
	}
	if window.Summary.Classes["5xx"] != 1 {
		t.Fatalf("classes = %v", window.Summary.Classes)
	}
	if !window.Latency || window.Driver != "docker-caddy" {
		t.Fatalf("driver facts lost: %+v", window)
	}
	if window.Ingress != "c4ddy" || window.ErrorLog != "" {
		t.Fatalf("the ingress whose output says why a request failed = %q / %q", window.Ingress, window.ErrorLog)
	}
	if len(window.Entries) != 2 || window.Entries[0].Path != "/api/save" {
		t.Fatalf("rows wrong (newest first): %+v", window.Entries)
	}
	if !window.Complete || !window.Coverage.Exists || window.Coverage.Held != 2 || window.Coverage.Cursor != 2 {
		t.Fatalf("coverage = %+v", window.Coverage)
	}
}

func TestObserveRequestsExplainsAnAbsentRecord(t *testing.T) {
	window := ObserveRequests(context.Background(), storeOver(&memoryRecord{}, caddyFacts), 1, accesslog.Filter{})
	if window.Status != "unavailable" {
		t.Fatalf("status = %q", window.Status)
	}
	// "Nothing has asked for it" and "the ingress is broken" are different
	// sentences, and a page that renders both as an empty table teaches the
	// operator to distrust it.
	if !strings.Contains(window.Reason, "No request has been recorded") {
		t.Fatalf("reason = %q", window.Reason)
	}
	// The driver is still known, so the page can say what would record it.
	if window.Driver != "docker-caddy" {
		t.Fatalf("driver = %q", window.Driver)
	}
}

func TestObserveRequestsWithoutAProxy(t *testing.T) {
	window := ObserveRequests(context.Background(), nil, 1, accesslog.Filter{})
	if window.Status != "unavailable" || window.Reason == "" {
		t.Fatalf("a missing proxy must explain itself: %+v", window)
	}
	if window.Entries == nil || window.Summary.Classes == nil {
		t.Fatal("the empty answer still has to be renderable without a nil check per field")
	}
}

func TestObserveRequestsReportsAReadFailure(t *testing.T) {
	record := &memoryRecord{fail: errors.New("docker exec: connection refused to /var/run/docker.sock")}
	window := ObserveRequests(context.Background(), storeOver(record, caddyFacts), 3, accesslog.Filter{})
	if window.Status != "unavailable" {
		t.Fatalf("status = %q", window.Status)
	}
	if strings.Contains(window.Reason, "docker.sock") {
		t.Fatalf("reason leaked the transport error: %q", window.Reason)
	}
}

func TestObserveRequestsCarriesTheNginxFacts(t *testing.T) {
	now := time.Now().UTC()
	line := fmt.Sprintf("198.51.100.4 - - [%s] \"GET / HTTP/1.1\" 200 12 \"-\" \"curl\"\n", now.Format("02/Jan/2006:15:04:05 -0700"))
	facts := accesslog.Facts{Driver: "nginx", Format: accesslog.FormatCombined, Latency: false, ErrorLog: "/var/log/nginx/just-dashboard-env-9.conf.error.log"}
	window := ObserveRequests(context.Background(), storeOver(&memoryRecord{data: []byte(line)}, facts), 9, accesslog.Filter{Limit: 5})
	if window.Status != "available" || window.Latency || window.Format != "nginx-combined" {
		t.Fatalf("nginx window: %+v", window)
	}
	// Where nginx says why a request failed travels with the window, so a
	// 502 row can read it without knowing how the site was rendered.
	if window.ErrorLog != facts.ErrorLog || window.Ingress != "" {
		t.Fatalf("error source = %q / %q", window.ErrorLog, window.Ingress)
	}
	if window.Summary.Latency != nil {
		t.Fatal("combined carries no durations; a latency block would be zeros presented as measurements")
	}
}

func TestObserveRunTrafficComparesEitherSideOfActivation(t *testing.T) {
	at := time.Now().UTC().Add(-10 * time.Minute)
	var data []byte
	// Twenty fast, clean requests before; twenty slower ones with failures after.
	for i := 0; i < 20; i++ {
		data = append(data, caddyLine(at.Add(-time.Duration(20-i)*time.Minute), "GET", "/", 200, 0.02)...)
	}
	for i := 0; i < 20; i++ {
		status := 200
		if i%4 == 0 {
			status = 500
		}
		data = append(data, caddyLine(at.Add(time.Duration(i)*20*time.Second), "GET", "/", status, 0.400)...)
	}
	record := &memoryRecord{data: data}
	snapshot := RunSnapshot{Run: EngineRun{ID: 9, EnvironmentID: 7, CandidateReleaseID: 11},
		Steps: []RunStep{{ID: 1, Key: StepActivate, Attempt: 1, State: StepPassed, EndedAt: &at,
			Evidence: json.RawMessage(`{"releaseId":11}`)}}}
	traffic := ObserveRunTraffic(context.Background(), storeOver(record, caddyFacts), snapshot, time.Now().UTC())
	if traffic.Status != "available" || traffic.Before == nil || traffic.After == nil {
		t.Fatalf("traffic = %+v", traffic)
	}
	if record.asked != "just-dashboard-env-7.conf" {
		t.Fatalf("asked %q, want the run's environment route", record.asked)
	}
	if traffic.Before.Requests != 20 || traffic.After.Requests != 20 {
		t.Fatalf("counts before %d after %d", traffic.Before.Requests, traffic.After.Requests)
	}
	if traffic.Before.ErrorRate != 0 || traffic.After.ErrorRate != 0.25 {
		t.Fatalf("error rates before %v after %v", traffic.Before.ErrorRate, traffic.After.ErrorRate)
	}
	if traffic.Before.P95 == nil || traffic.After.P95 == nil || *traffic.After.P95 <= *traffic.Before.P95 {
		t.Fatalf("p95 before %v after %v: the release made it slower and the reading must say so", traffic.Before.P95, traffic.After.P95)
	}
	// The window after is cut at now for a recent release.
	if until, _ := time.Parse(time.RFC3339, traffic.After.Until); until.After(time.Now().Add(time.Second)) {
		t.Fatalf("after-window runs into the future: %s", traffic.After.Until)
	}
}

func TestObserveRunTrafficWithoutAnActivation(t *testing.T) {
	snapshot := RunSnapshot{Run: EngineRun{ID: 9, EnvironmentID: 7, CandidateReleaseID: 11}}
	traffic := ObserveRunTraffic(context.Background(), storeOver(&memoryRecord{}, caddyFacts), snapshot, time.Now())
	if traffic.Status != "unavailable" || !strings.Contains(traffic.Reason, "activation") {
		t.Fatalf("traffic = %+v", traffic)
	}
}

func TestObserveTrafficPulseDrawsTheLastHour(t *testing.T) {
	now := time.Now().UTC()
	var data []byte
	for i := 0; i < 30; i++ {
		data = append(data, caddyLine(now.Add(-time.Duration(59-i)*time.Minute), "GET", "/ro", 200, 0.01)...)
	}
	record := &memoryRecord{data: data}
	pulse := ObserveTrafficPulse(context.Background(), storeOver(record, caddyFacts), 3, now)
	if pulse.Status != "available" || len(pulse.Points) != 60 || pulse.Pages != 30 {
		t.Fatalf("pulse = %+v", pulse)
	}
	total := 0
	for _, p := range pulse.Points {
		total += p
	}
	if total != 30 {
		t.Fatalf("the points must hold every request of the hour: %d", total)
	}
	if pulse.PerMinute != 0.5 {
		t.Fatalf("perMinute = %v", pulse.PerMinute)
	}
	// Nothing recorded: unavailable, and still renderable.
	empty := ObserveTrafficPulse(context.Background(), storeOver(&memoryRecord{}, caddyFacts), 4, now)
	if empty.Status != "unavailable" || empty.Points == nil {
		t.Fatalf("empty pulse = %+v", empty)
	}
}

// historyRecord answers every window with a fixed coverage, as the store does
// once a request history is attached.
type historyRecord struct{ coverage accesslog.Coverage }

func (h historyRecord) Window(context.Context, string, accesslog.Filter) (accesslog.Window, error) {
	return accesslog.Window{Result: &accesslog.Result{Entries: []accesslog.Entry{}}, Coverage: h.coverage}, nil
}

// The page reads where the history begins, how long it keeps, and whether it
// is recording, from coverage.history; a history with nothing kept yet says
// so by leaving out its start.
func TestObserveRequestsCarriesTheHistory(t *testing.T) {
	from := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		history accesslog.History
		want    string
	}{
		{accesslog.History{From: &from, Days: 30, Recording: true}, `{"from":"2026-11-20T08:00:00Z","days":30,"recording":true}`},
		{accesslog.History{Days: 30}, `{"days":30,"recording":false}`},
	} {
		history := tc.history
		window := ObserveRequests(context.Background(), historyRecord{accesslog.Coverage{Exists: true, Complete: true, History: &history}}, 7, accesslog.Filter{})
		raw, err := json.Marshal(window)
		if err != nil {
			t.Fatal(err)
		}
		var shape struct {
			Complete bool `json:"complete"`
			Coverage struct {
				History json.RawMessage `json:"history"`
			} `json:"coverage"`
		}
		if err := json.Unmarshal(raw, &shape); err != nil {
			t.Fatal(err)
		}
		if string(shape.Coverage.History) != tc.want || !shape.Complete {
			t.Fatalf("coverage.history = %s (complete %v), want %s", shape.Coverage.History, shape.Complete, tc.want)
		}
	}
}

func TestTrafficTargetsMatchFleetWithOneStatement(t *testing.T) {
	store, driver := countingFleet(t, 5)
	for _, query := range []string{
		`UPDATE deploy_projects SET archived_at=1 WHERE name='scale-000'`,
		`UPDATE deploy_environments SET archived_at=1 WHERE project_id=(SELECT id FROM deploy_projects WHERE name='scale-001')`,
		`UPDATE deploy_environments SET slug='staging', kind='staging' WHERE project_id=(SELECT id FROM deploy_projects WHERE name='scale-002')`,
		`UPDATE deploy_environments SET live_release_id=0 WHERE project_id=(SELECT id FROM deploy_projects WHERE name='scale-003')`,
	} {
		if _, err := store.db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	fleet, err := store.Fleet(t.Context(), QueueBudget{})
	if err != nil {
		t.Fatal(err)
	}
	driver.reset()
	targets, err := store.TrafficTargets(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(targets) != 2 || len(targets) != len(fleet.Deployments) || driver.count.Load() != 1 {
		t.Fatalf("got %v in %d statements for %d cards", targets, driver.count.Load(), len(fleet.Deployments))
	}
	for i, summary := range fleet.Deployments {
		if targets[i].ProjectID != summary.ID || targets[i].EnvironmentID != summary.EnvironmentID {
			t.Fatalf("pulse for %s targets %v", summary.Name, targets[i])
		}
	}
}
