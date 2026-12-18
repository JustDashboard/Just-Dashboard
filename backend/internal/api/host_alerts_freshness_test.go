package api

import (
	"net/http"
	"testing"
	"time"
)

func TestHostAlertsReportMissingAndStalePasses(t *testing.T) {
	h := newHostAlertHarness(t)
	if w := h.admin.do(http.MethodPost, "/api/v1/system/alerts/rules", `{"kind":"container_down"}`, nil); w.Code != http.StatusCreated {
		t.Fatal(w.Body.String())
	}
	check := func(want bool) {
		t.Helper()
		view, err := h.s.hostAlertsView(t.Context())
		if err != nil || len(view.Rules) != 1 || (view.Rules[0].Unjudged != "") != want {
			t.Fatalf("want unjudged=%v, got %+v, %v", want, view, err)
		}
	}
	check(true)
	h.a.lastPass.Store(h.now.Add(-time.Minute).Unix())
	check(true)
	h.a.lastPass.Store(h.now.Unix())
	h.now = h.now.Add(h.a.interval)
	check(false)
	h.now = h.now.Add(h.a.interval)
	check(true)
	h.a.lastPass.Store(h.now.Unix())
	check(false)
}
