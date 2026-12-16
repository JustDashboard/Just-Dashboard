package api

import (
	"net/http"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink/hubstub"
)

// Exercise initHubLink's real registry. The usual hubServer fixture
// intentionally replaces it with a build that registers no feature hosts.
func TestHubSiteCheckSwitchIsOffOnAnInstalledServer(t *testing.T) {
	hub := hubstub.New(t)
	cfg := testServerConfig(t)
	cfg.HubLinkTestOrigin = hub.URL
	s := newTestServer(t, cfg, nil)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "site-check-admin", auth.RoleAdmin)}
	const route = "/api/v1/dashboard/hub"
	if w := admin.do(http.MethodPost, route, `{"url":"`+hub.URL+`","scope":"operate"}`, nil); w.Code != http.StatusOK {
		t.Fatalf("connect = %d %s", w.Code, w.Body)
	}
	hub.Approve()
	if _, err := s.modules.hubLink.Poll(t.Context()); err != nil {
		t.Fatal(err)
	}
	check := func(body string, on bool) {
		t.Helper()
		for _, v := range capabilitiesOf(t, body) {
			c := v.(map[string]any)
			if c["name"] == "site.check" {
				if c["words"] != "Check public sites for the hub" || c["on"] != on {
					t.Errorf("site.check = %+v, want on=%t", c, on)
				}
				return
			}
		}
		t.Fatal("the server did not offer site.check")
	}
	check(admin.do(http.MethodGet, route, "", nil).Body.String(), false)
	check(admin.do(http.MethodPut, route+"/capabilities/site.check", `{"on":true}`, nil).Body.String(), true)
	check(admin.do(http.MethodPut, route+"/capabilities/site.check", `{"on":false}`, nil).Body.String(), false)
}
