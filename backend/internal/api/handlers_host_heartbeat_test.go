package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
)

const testHeartbeatURL = "https://monitor.example/check/secret-path?token=private-query"

func TestHostHeartbeatRequiresAdminSealsAndForgetsURL(t *testing.T) {
	h := newHostAlertHarness(t)
	base := "/api/v1/system/alerts/heartbeat"
	save := `{"url":"` + testHeartbeatURL + `","enabled":true}`
	reader := &client{t: t, h: h.s.Routes(), cookie: signInAs(t, h.s, "reader", auth.RoleReadOnly)}
	for _, call := range []struct{ method, path string }{{"PUT", base}, {"POST", base + "/test"}, {"DELETE", base}} {
		if w := reader.do(call.method, call.path, save, nil); w.Code != http.StatusForbidden {
			t.Fatalf("reader %s: %d", call.method, w.Code)
		}
	}
	request := func(method, body string, want int) hostHeartbeatView {
		t.Helper()
		path := base
		if method == "POST" {
			path += "/test"
		}
		if method == "GET" {
			path = "/api/v1/system/alerts"
		}
		w := h.admin.do(method, path, body, nil)
		if w.Code != want || strings.Contains(w.Body.String(), "secret-path") || strings.Contains(w.Body.String(), "private-query") || strings.Contains(w.Body.String(), "monitor.example") {
			t.Fatalf("%s: status %d, wrong status or secret in response", method, w.Code)
		}
		var v hostHeartbeatView
		if method == "GET" {
			var alerts hostAlertsView
			if err := json.Unmarshal(w.Body.Bytes(), &alerts); err != nil {
				t.Fatal(err)
			}
			return alerts.Heartbeat
		}
		if want == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
				t.Fatal(err)
			}
		}
		return v
	}
	if v := request("GET", "", 200); v.Enabled || v.Configured || v.IntervalSeconds != 60 {
		t.Fatal(v)
	}
	request("POST", "{}", 409)
	request("PUT", `{"enabled":true}`, 400)
	request("PUT", `{"url":"https://monitor.example/secret-path"}`, 400)
	request("PUT", `{"url":"https://127.0.0.1/secret-path","enabled":true}`, 400)
	if v := request("PUT", save, 200); !v.Enabled || !v.Configured || v.LastAttempt != nil {
		t.Fatal(v)
	}
	sealed, _, err := h.s.Store.Setting(t.Context(), hostHeartbeatKey)
	if err != nil || sealed == "" || strings.Contains(sealed, "secret-path") {
		t.Fatal("URL not sealed")
	}
	plain, err := h.s.Sealer.Open(sealed)
	if err != nil || !strings.Contains(plain, "private-query") {
		t.Fatal("URL not retained")
	}
	// Rebuild from the store as on a restart.
	h.s.modules.hostHeartbeat = h.s.newHostHeartbeat()
	outcome := ""
	count := 0
	h.s.modules.hostHeartbeat.send = func(ctx context.Context, raw string) string {
		count++
		if raw != testHeartbeatURL {
			t.Error("wrong destination")
		}
		if _, ok := ctx.Deadline(); !ok {
			t.Error("unbounded ping")
		}
		return outcome
	}
	v := request("POST", "{}", 200)
	if v.LastSuccess == nil || v.LastAttempt == nil || v.Error != "" {
		t.Fatal(v)
	}
	outcome = "The monitor returned HTTP 503."
	if failed := request("POST", "{}", 200); failed.Error != outcome || failed.LastSuccess == nil || !failed.LastSuccess.Equal(*v.LastSuccess) {
		t.Fatal(failed)
	}
	if current := request("GET", "", 200); current.Error != outcome {
		t.Fatal(current)
	}
	if paused := request("PUT", `{"enabled":false}`, 200); paused.Enabled || !paused.Configured {
		t.Fatal(paused)
	}
	request("POST", "{}", 409)
	request("PUT", `{"enabled":true}`, 200)
	outcome = ""
	request("POST", "{}", 200)
	if count != 3 {
		t.Fatalf("sent %d pings", count)
	}
	if err := h.s.Store.SetSetting(t.Context(), hostHeartbeatKey, "stranded"); err != nil {
		t.Fatal(err)
	}
	if v := request("GET", "", 200); !v.Configured || v.Enabled || v.Error == "" {
		t.Fatal(v)
	}
	request("POST", "{}", 409)
	request("PUT", save, 200)
	if v := request("DELETE", "", 200); v.Enabled || v.Configured || v.LastSuccess != nil {
		t.Fatal(v)
	}
	request("POST", "{}", 409)
	if stored, _, err := h.s.Store.Setting(t.Context(), hostHeartbeatKey); err != nil || stored != "" || count != 3 {
		t.Fatal("delete kept the monitor")
	}
	for _, action := range []string{"save", "test", "delete"} {
		entries, _, err := h.s.Audit.List(t.Context(), audit.Filter{Action: "host.alerts.heartbeat." + action})
		if err != nil || len(entries) == 0 {
			t.Fatal(action, err)
		}
		b, _ := json.Marshal(entries)
		for _, secret := range []string{"secret-path", "private-query", "monitor.example"} {
			if strings.Contains(string(b), secret) {
				t.Fatalf("secret in %s audit", action)
			}
		}
	}
}
