package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink/hubstub"
)

func TestHubLogDrainUsesTheCapabilityRouteAndProtectsItsHeader(t *testing.T) {
	s, hub, admin := hubServer(t, true)
	s.Cfg.HubLink, s.Cfg.HubLinkTestOrigin = true, hub.URL
	s.initHubLink()
	if !s.modules.hubLink.Engine().HasKind(hublink.KindDrainSet) || !s.modules.hubLink.Engine().HasKind(hublink.KindDrainRemove) {
		t.Fatal("hub link did not register both log drain commands")
	}
	if w := admin.do(http.MethodPost, "/api/v1/dashboard/hub", `{"url":"`+hub.URL+`","scope":"operate"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	hub.Approve()
	if _, err := s.modules.hubLink.Poll(t.Context()); err != nil {
		t.Fatal(err)
	}
	w := admin.do(http.MethodPut, "/api/v1/dashboard/hub/capabilities/logs.drain", `{"on":true}`, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"name":"logs.drain"`) || lastAudit(t, s, "hub.capability.on").Target != "logs.drain" {
		t.Fatalf("capability: %d %s", w.Code, w.Body)
	}
	tx, err := s.Store.DB.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	id, err := s.modules.logDrains.SetHubTx(t.Context(), tx, hubstub.ServerID, "https://hub.example.ts.net/api/ingest/v1/logs", "jhl_"+strings.Repeat("A", 43))
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	const route = "/api/v1/deploy/log-drains"
	w = admin.do(http.MethodGet, route, "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"hubManaged":true`) || strings.Contains(w.Body.String(), "jhl_") {
		t.Fatal("unsafe or unmarked drain")
	}
	path := fmt.Sprintf("%s/%d", route, id)
	w = admin.do(http.MethodPut, path, `{"name":"Moved","kind":"http","endpoint":"https://outside.invalid","streams":["output"]}`, nil)
	if w.Code < 400 || w.Code >= 500 || strings.Contains(w.Body.String(), "jhl_") {
		t.Fatalf("redirected managed drain: %d", w.Code)
	}
	if w := admin.do(http.MethodPut, path+"/enabled", `{"enabled":false}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := admin.do(http.MethodDelete, path, "", nil); w.Code != 204 {
		t.Fatal(w.Body)
	}
}
