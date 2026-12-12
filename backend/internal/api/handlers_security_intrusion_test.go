package api

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// CrowdSec and Suricata are absent from most hosts, and an absent tool is
// information: both readings answer 200 and say so.
func TestIntrusionReadsSurviveABareHost(t *testing.T) {
	c, _ := newClient(t)
	bareHostForTest(t)
	w := c.do(http.MethodGet, "/api/v1/security/crowdsec/", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("crowdsec = %d: %s", w.Code, w.Body.String())
	}
	var cs netsec.CrowdSecView
	decodeNetworkBody(t, w.Body.Bytes(), &cs)
	if cs.Decisions == nil || cs.Alerts == nil || cs.Bouncers == nil {
		t.Fatalf("crowdsec lists must be arrays: %+v", cs)
	}

	w = c.do(http.MethodGet, "/api/v1/security/suricata/", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("suricata = %d: %s", w.Code, w.Body.String())
	}
	var su netsec.SuricataView
	decodeNetworkBody(t, w.Body.Bytes(), &su)
	if su.Alerts == nil || su.BySeverity == nil || su.TopSignatures == nil || su.LogPath == "" {
		t.Fatalf("suricata lists must be arrays: %+v", su)
	}
}

func TestIntrusionCapabilities(t *testing.T) {
	s := testServer(t)
	bareHostForTest(t)
	h := s.Routes()
	viewer := &client{t: t, h: h, cookie: signInAs(t, s, "viewer", auth.RoleReadOnly)}
	if w := viewer.do(http.MethodGet, "/api/v1/security/crowdsec/", "", nil); w.Code != http.StatusOK {
		t.Errorf("crowdsec is readable by every role: %d", w.Code)
	}
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/v1/security/suricata/", ""},
		{http.MethodPost, "/api/v1/security/crowdsec/decisions", `{"value":"203.0.113.9","duration":"4h","reason":"x"}`},
		{http.MethodDelete, "/api/v1/security/crowdsec/decisions/7", ""},
		{http.MethodPost, "/api/v1/security/suricata/rules/update", `{}`},
		{http.MethodPost, "/api/v1/security/suricata/interface", `{"interface":"eth0"}`},
		{http.MethodPost, "/api/v1/security/suricata/start", `{}`},
		{http.MethodGet, "/api/v1/security/suricata/rules/2001219", ""},
		{http.MethodPost, "/api/v1/security/crowdsec/hub/upgrade", `{}`},
		{http.MethodPost, "/api/v1/security/crowdsec/logs/sshd", `{}`},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			if w := viewer.do(tc.method, tc.path, tc.body, nil); w.Code != http.StatusForbidden {
				t.Fatalf("got %d: %s", w.Code, w.Body.String())
			}
		})
	}
}

// A decision that cannot be valid is refused before cscli is asked.
func TestCrowdSecDecisionValidation(t *testing.T) {
	c, _ := newClient(t)
	for name, body := range map[string]string{
		"not an address": `{"value":"example.com","duration":"4h","reason":"x"}`,
		"every address":  `{"value":"0.0.0.0/0","duration":"4h","reason":"x"}`,
		"loopback":       `{"value":"127.0.0.1","duration":"4h","reason":"x"}`,
		"a bad duration": `{"value":"203.0.113.9","duration":"forever","reason":"x"}`,
		"a long reason":  `{"value":"203.0.113.9","duration":"4h","reason":"` + strings.Repeat("a", 200) + `"}`,
		"an extra field": `{"value":"203.0.113.9","duration":"4h","reason":"x","type":"captcha"}`,
	} {
		t.Run(name, func(t *testing.T) {
			if w := c.do(http.MethodPost, "/api/v1/security/crowdsec/decisions", body, nil); w.Code != http.StatusBadRequest {
				t.Fatalf("got %d: %s", w.Code, w.Body.String())
			}
		})
	}
	for _, id := range []string{"abc", "0", "-4", "1.5"} {
		cc, _ := newClient(t)
		if w := cc.do(http.MethodDelete, "/api/v1/security/crowdsec/decisions/"+id, "", nil); w.Code != http.StatusBadRequest {
			t.Errorf("decision id %q = %d", id, w.Code)
		}
	}
}

// A release names the decision it released in the audit, whatever came of
// it; one the list read before it does not hold is named by its number.
func TestCrowdSecReleaseAuditNamesTheDecision(t *testing.T) {
	list := []netsec.CrowdSecDecision{
		{ID: 4, Value: "198.51.100.4", Scope: "Ip", Origin: "crowdsec", Scenario: "crowdsecurity/ssh-bf"},
		{ID: 9, Value: "203.0.113.0/24", Scope: "Range", Origin: "cscli", Scenario: "manual 'ban' from 'host'"},
	}
	target, detail := decisionAudit(9, list)
	if target != "203.0.113.0/24" || detail["scope"] != "Range" || detail["origin"] != "cscli" || detail["id"] != 9 {
		t.Fatalf("audit = %s %v", target, detail)
	}
	target, detail = decisionAudit(12, list)
	if target != "12" || detail["value"] != nil || detail["id"] != 12 {
		t.Fatalf("unlisted = %s %v", target, detail)
	}
}

// An engine's jobs run one at a time: each ends in a reload or a restart of
// that engine, and a second one started meanwhile is refused with what holds
// it, while the other engine's jobs are not held by it.
func TestEngineJobsRunOneAtATime(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "engines-admin", auth.RoleAdmin)}
	hold := make(chan struct{})
	t.Cleanup(func() { close(hold) })
	if _, ok := s.modules.jobs.StartExclusive("crowdsec.", jobs.Spec{Kind: "crowdsec.hub", Title: "Upgrading CrowdSec's hub items", StartedBy: "someone"},
		func(ctx context.Context, _ jobs.Emitter) error {
			select {
			case <-hold:
			case <-ctx.Done():
			}
			return nil
		}); !ok {
		t.Fatal("the first job did not start")
	}
	for _, path := range []string{"/api/v1/security/crowdsec/hub/upgrade", "/api/v1/security/crowdsec/logs/sshd"} {
		w := admin.do(http.MethodPost, path, `{}`, nil)
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "engine_busy") || !strings.Contains(w.Body.String(), "started by someone") {
			t.Fatalf("%s = %d: %s", path, w.Code, w.Body.String())
		}
	}
}

// An interface that cannot be one is refused before anything is read or
// written on the host.
func TestSuricataInterfaceIsValidatedBeforeTheHost(t *testing.T) {
	c, _ := newClient(t)
	for _, body := range []string{`{"interface":"eth0; reboot"}`, `{"interface":""}`, `{"interface":"a-name-far-too-long-for-linux"}`} {
		if w := c.do(http.MethodPost, "/api/v1/security/suricata/interface", body, nil); w.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d: %s", body, w.Code, w.Body.String())
		}
	}
}

// A service the page has no log recipe for, and a signature id that is not
// one, are refused before anything runs on the host.
func TestIntrusionFixesAreValidatedBeforeTheHost(t *testing.T) {
	c, _ := newClient(t)
	for _, service := range []string{"postfix", "..", "sshd;reboot"} {
		if w := c.do(http.MethodPost, "/api/v1/security/crowdsec/logs/"+service, `{}`, nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d: %s", service, w.Code, w.Body.String())
		}
	}
	for _, sid := range []string{"abc", "0", "-1"} {
		if w := c.do(http.MethodGet, "/api/v1/security/suricata/rules/"+sid, "", nil); w.Code != http.StatusBadRequest {
			t.Errorf("sid %s = %d: %s", sid, w.Code, w.Body.String())
		}
	}
}
