package api

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logsx"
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

// eve.json is read only inside the log roots, at the path the check judged:
// its links resolved once and that resolved path judged and handed back, so
// a link swapped in after the check is not what the reader opens (it takes
// every level without following a link).
func TestEveLogPathHandsBackThePathItJudged(t *testing.T) {
	s := &Server{}
	logs, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	elsewhere, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.modules.logs = logsx.New([]string{logs})
	if err := os.MkdirAll(filepath.Join(logs, "real"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(logs, "real", "eve.json"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(logs, "real"), filepath.Join(logs, "suricata")); err != nil {
		t.Fatal(err)
	}
	got, err := s.eveLogPath(filepath.Join(logs, "suricata", "eve.json"))
	if err != nil || got != filepath.Join(logs, "real", "eve.json") {
		t.Fatalf("inside the roots through a link: %q, %v", got, err)
	}
	if err := os.WriteFile(filepath.Join(elsewhere, "eve.json"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(elsewhere, "eve.json"), filepath.Join(logs, "out.json")); err != nil {
		t.Fatal(err)
	}
	if got, err := s.eveLogPath(filepath.Join(logs, "out.json")); err == nil {
		t.Fatalf("a link out of the roots was allowed as %q", got)
	} else if !strings.Contains(err.Error(), "out.json") {
		t.Fatalf("the refusal must name the path asked for: %v", err)
	}
	// Not written yet: judged, and handed back, as named.
	missing := filepath.Join(logs, "suricata", "later", "eve.json")
	if got, err := s.eveLogPath(missing); err != nil || got != missing {
		t.Fatalf("not written yet: %q, %v", got, err)
	}
}

// The path handed back is the one judged even while the account that owns
// /var/log/suricata swaps it between a folder inside the roots and one
// outside: judged and then resolved again, a swap in between handed back a
// path outside them. The swap is a rename, as an attacker's would be, so
// every resolution sees one link or the other.
func TestEveLogPathNeverHandsBackAPathOutsideTheRootsWhileALinkIsSwapped(t *testing.T) {
	s := &Server{}
	logs, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	elsewhere, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.modules.logs = logsx.New([]string{logs})
	for _, dir := range []string{filepath.Join(logs, "real"), elsewhere} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "eve.json"), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(logs, "suricata")
	if err := os.Symlink(filepath.Join(logs, "real"), link); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		targets := []string{elsewhere, filepath.Join(logs, "real")}
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			next := filepath.Join(logs, "next")
			_ = os.Remove(next)
			if os.Symlink(targets[i%2], next) == nil {
				_ = os.Rename(next, link)
			}
		}
	}()
	defer func() { close(stop); <-done }()
	allowed := 0
	for deadline := time.Now().Add(400 * time.Millisecond); time.Now().Before(deadline); {
		got, err := s.eveLogPath(filepath.Join(link, "eve.json"))
		if err != nil {
			continue
		}
		allowed++
		if !strings.HasPrefix(got, logs+string(os.PathSeparator)) {
			t.Fatalf("handed back %q, outside the roots %q", got, logs)
		}
	}
	if allowed == 0 {
		t.Fatal("no call was allowed while the link pointed inside the roots")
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

// A release that is refused is audited under the same action and name as one
// that works: the entry is set before cscli is asked. Set only after a
// release that worked, a refused one left no entry naming what was tried.
func TestCrowdSecReleaseRefusedIsAuditedByItsNumber(t *testing.T) {
	bareHostForTest(t)
	c, s := newClient(t)
	if w := c.do(http.MethodDelete, "/api/v1/security/crowdsec/decisions/7", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	entry := lastAudit(t, s, "crowdsec.decision.delete")
	if entry.Success || entry.Target != "7" || !strings.Contains(entry.Detail, `"id":7`) {
		t.Fatalf("audit = %+v", entry)
	}
}

// The release's audit lookup has a deadline of its own, ten seconds, so a
// slow list leaves the release most of the request's thirty. Given the
// request's own deadline, a list that hung would take the release's time.
func TestCrowdSecReleaseLookupHasItsOwnDeadline(t *testing.T) {
	bareHostForTest(t)
	c, s := newClient(t)
	old := crowdsecReleaseLookup
	t.Cleanup(func() { crowdsecReleaseLookup = old })
	var left time.Duration
	crowdsecReleaseLookup = func(_ *Server, ctx context.Context) (bool, []netsec.CrowdSecDecision, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Error("the lookup has no deadline")
		}
		left = time.Until(deadline)
		return true, []netsec.CrowdSecDecision{{ID: 7, Value: "203.0.113.9", Scope: "Ip", Origin: "cscli"}}, nil
	}
	if w := c.do(http.MethodDelete, "/api/v1/security/crowdsec/decisions/7", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	if left <= 0 || left > 10*time.Second {
		t.Fatalf("the lookup had %s left, want at most ten seconds", left)
	}
	// What the lookup read names the release in the audit.
	if entry := lastAudit(t, s, "crowdsec.decision.delete"); entry.Target != "203.0.113.9" {
		t.Fatalf("audit = %+v", entry)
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
