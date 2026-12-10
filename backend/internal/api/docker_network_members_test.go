package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// Attaching and detaching are recorded with the network and the container
// both named, so the trail says who was moved off what; a refused detach
// never reaches the Engine, and the network's inspect marks the members the
// page offers no detach for.
func TestNetworkMembershipChangesAreAuditedWithBothNames(t *testing.T) {
	s, fake, router, _ := networkDependencyRouter(t)
	audited := httpx.AuditMutations(s.Audit)(router)

	if rec := gwDo(audited, http.MethodPost, "/docker/networks/lab/connect", `{"container":"jd-frontend","aliases":["web"]}`); rec.Code != http.StatusNoContent {
		t.Fatalf("attach: %d %s", rec.Code, rec.Body.String())
	}
	if rec := gwDo(audited, http.MethodPost, "/docker/networks/lab/disconnect", `{"container":"api"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("detach: %d %s", rec.Code, rec.Body.String())
	}
	rec := gwDo(audited, http.MethodPost, "/docker/networks/lab/disconnect", `{"container":"just-dashboard-ingress"}`)
	if code, message := gwErr(rec); rec.Code != http.StatusConflict || code != "network_conflict" || !strings.Contains(message, "shared public Caddy") {
		t.Fatalf("the shared ingress is refused on the server, with its reason: %d %s", rec.Code, rec.Body.String())
	}
	if changed := fake.changed(); len(changed) != 2 {
		t.Fatalf("only the two allowed changes reached the Engine: %v", changed)
	}
	for _, want := range []struct{ action, container string }{
		{"docker.network.connect", "jd-frontend"},
		{"docker.network.disconnect", "api"},
	} {
		var target, detail string
		if err := s.Store.DB.QueryRow(`SELECT target, detail FROM audit_log WHERE action = ? AND success = 1 ORDER BY id DESC LIMIT 1`, want.action).Scan(&target, &detail); err != nil {
			t.Fatalf("%s was not audited: %v", want.action, err)
		}
		if target != "lab" || !strings.Contains(detail, `"container":"`+want.container+`"`) || !strings.Contains(detail, `"id":"n-lab"`) {
			t.Fatalf("%s must name the network and the container: target=%q detail=%s", want.action, target, detail)
		}
	}

	var detail dockerx.NetworkDetail
	rec = gwDo(router, http.MethodGet, "/docker/networks/lab", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &detail) != nil {
		t.Fatalf("inspect: %d %s", rec.Code, rec.Body.String())
	}
	guarded := map[string]bool{}
	for _, m := range detail.Members {
		guarded[m.Name] = m.Ingress || m.Dashboard
	}
	if !guarded["just-dashboard-ingress"] || guarded["api"] {
		t.Fatalf("the inspect marks the member a detach is refused for: %+v", detail.Members)
	}
}
