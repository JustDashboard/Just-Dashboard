package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink/hubstub"
)

// capabilityServer is hubServer with one test kind that names reboot, so the
// reboot capability is offered, linked at maintain.
func capabilityServer(t *testing.T) (*Server, *hubstub.Hub, *client) {
	t.Helper()
	s, hub, admin := hubServer(t, true)
	origin, err := hublink.ParseTestOrigin(hub.URL)
	if err != nil {
		t.Fatal(err)
	}
	s.modules.hubLink = hublink.New(hublink.Options{
		Store: s.Store, Sealer: s.Sealer, Audit: s.Audit, Enabled: true, TestOrigin: origin,
		Host: newAccountHost(s), Version: "test", Tailnet: stubTailnet{}, WhoIs: stubWhoIs{},
		TestKinds: []hublink.Kind{{Kind: accountlink.Kind{
			Name: "test.reboot", Scope: accountlink.ScopeMaintain, Capability: "reboot",
			Parse: func(map[string]any) (any, error) { return nil, nil },
			Run: func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error) {
				return accountlink.Answer{}, nil
			},
		}}},
	})
	admin.h = s.Routes()
	return s, hub, admin
}

func capabilitiesOf(t *testing.T, body string) []any {
	t.Helper()
	m := decodeMap(t, body)
	adminPart, _ := m["admin"].(map[string]any)
	link, _ := adminPart["link"].(map[string]any)
	caps, _ := link["capabilities"].([]any)
	return caps
}

func TestACapabilityIsTurnedOnAndOffOnlyByAnAdministratorInTheBrowser(t *testing.T) {
	s, hub, admin := capabilityServer(t)
	const on, off = `{"on":true}`, `{"on":false}`
	route := "/api/v1/dashboard/hub/capabilities/reboot"

	// Nothing to turn on before a link.
	if w := admin.do(http.MethodPut, route, on, nil); w.Code != http.StatusConflict || linkErrorCode(t, w.Body.String()) != "not_linked" {
		t.Fatalf("before a link = %d %s", w.Code, w.Body)
	}
	admin.do(http.MethodPost, "/api/v1/dashboard/hub", `{"url":"`+hub.URL+`","scope":"maintain"}`, nil)
	hub.Approve()
	if _, err := s.modules.hubLink.Poll(t.Context()); err != nil {
		t.Fatal(err)
	}

	// The status offers the one capability a kind names, off.
	w := admin.do(http.MethodGet, "/api/v1/dashboard/hub", "", nil)
	caps := capabilitiesOf(t, w.Body.String())
	if len(caps) != 1 {
		t.Fatalf("capabilities = %s", w.Body)
	}
	c := caps[0].(map[string]any)
	if c["name"] != "reboot" || c["on"] != false || c["words"] != "Reboot this server" || c["honest"] == "" {
		t.Fatalf("offered = %+v", c)
	}

	for _, bad := range []struct {
		path, body string
		code       int
	}{
		{"/api/v1/dashboard/hub/capabilities/ssh.keys", on, http.StatusNotFound},
		{"/api/v1/dashboard/hub/capabilities/root", on, http.StatusNotFound},
		{route, `{}`, http.StatusBadRequest},
		{route, `{"on":"yes"}`, http.StatusBadRequest},
	} {
		if w := admin.do(http.MethodPut, bad.path, bad.body, nil); w.Code != bad.code {
			t.Errorf("PUT %s %s = %d %s", bad.path, bad.body, w.Code, w.Body)
		}
	}

	// Only an administrator's own session.
	for _, role := range []auth.Role{auth.RoleReadOnly, auth.RoleLimited} {
		c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "hub-"+string(role), role)}
		if w := c.do(http.MethodPut, route, on, nil); w.Code != http.StatusForbidden {
			t.Errorf("as %s = %d", role, w.Code)
		}
	}
	user, err := s.Auth.UserByID(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	_, secret, err := s.Auth.CreateAPIToken(t.Context(), user, "hub", auth.RoleAdmin, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	key := &client{t: t, h: s.Routes()}
	if w := key.do(http.MethodPut, route, on, map[string]string{"Authorization": "Bearer " + secret}); w.Code != http.StatusForbidden ||
		linkErrorCode(t, w.Body.String()) != "session_required" {
		t.Errorf("with a key = %d %s", w.Code, w.Body)
	}
	if got, _ := s.modules.hubLink.CapabilitiesOn(t.Context()); len(got) != 0 {
		t.Fatalf("turned on by someone who may not: %v", got)
	}

	// On, then off: each answers the status and is audited with who.
	w = admin.do(http.MethodPut, route, on, nil)
	if w.Code != 200 {
		t.Fatalf("on = %d %s", w.Code, w.Body)
	}
	if c := capabilitiesOf(t, w.Body.String())[0].(map[string]any); c["on"] != true || c["by"] != "hub-admin" || c["since"] == nil {
		t.Fatalf("after on = %+v", c)
	}
	if got, _ := s.modules.hubLink.CapabilitiesOn(t.Context()); len(got) != 1 || got[0] != "reboot" {
		t.Fatalf("on = %v", got)
	}
	if e := lastAudit(t, s, "hub.capability.on"); e.Username != "hub-admin" || e.Target != "reboot" || !e.Success {
		t.Fatalf("hub.capability.on audit = %+v", e)
	}
	if w := admin.do(http.MethodPut, route, off, nil); w.Code != 200 || capabilitiesOf(t, w.Body.String())[0].(map[string]any)["on"] != false {
		t.Fatalf("off = %d %s", w.Code, w.Body)
	}
	if e := lastAudit(t, s, "hub.capability.off"); e.Username != "hub-admin" || e.Target != "reboot" {
		t.Fatalf("hub.capability.off audit = %+v", e)
	}

	// On again, then unlinked: off.
	admin.do(http.MethodPut, route, on, nil)
	if w := admin.do(http.MethodDelete, "/api/v1/dashboard/hub", "", nil); w.Code != 200 {
		t.Fatalf("disconnect = %d %s", w.Code, w.Body)
	}
	if got, _ := s.modules.hubLink.CapabilitiesOn(t.Context()); len(got) != 0 {
		t.Fatalf("after unlink: %v", got)
	}
	if strings.Contains(admin.do(http.MethodGet, "/api/v1/dashboard/hub", "", nil).Body.String(), `"capabilities"`) {
		t.Fatal("an unlinked server still lists capabilities")
	}
}

// With no kind naming one, the status carries no capabilities at all.
func TestNoCapabilityIsOfferedWithoutAKindThatNamesIt(t *testing.T) {
	s, hub, admin := hubServer(t, true)
	admin.do(http.MethodPost, "/api/v1/dashboard/hub", `{"url":"`+hub.URL+`","scope":"maintain"}`, nil)
	hub.Approve()
	if _, err := s.modules.hubLink.Poll(t.Context()); err != nil {
		t.Fatal(err)
	}
	if w := admin.do(http.MethodGet, "/api/v1/dashboard/hub", "", nil); strings.Contains(w.Body.String(), `"capabilities"`) {
		t.Fatalf("status = %s", w.Body)
	}
	if w := admin.do(http.MethodPut, "/api/v1/dashboard/hub/capabilities/reboot", `{"on":true}`, nil); w.Code != http.StatusNotFound {
		t.Fatalf("PUT = %d %s", w.Code, w.Body)
	}
}

// backupJobs reads each job's newest successful run and newest finished
// restore test from the backup tables, and leaves imported jobs out.
func TestTheBackupJobFactsComeFromTheBackupTables(t *testing.T) {
	s := testServer(t)
	read := s.hubBackupJobs()
	if read == nil {
		t.Fatal("no backup store")
	}
	db := s.Store.DB
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(t.Context(), q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO backup_jobs(id, name, sources, target_kind, encrypt, recovery_json, created_at) VALUES
		(3, 'site', '[]', 'sftp', 1, '{"image":"alpine"}', 1), (4, 'mail', '[]', 'local', 0, 'null', 1),
		(5, 'other', '[]', 's3', 1, 'null', 1)`)
	exec(`UPDATE backup_jobs SET imported = 1 WHERE id = 5`)
	exec(`UPDATE backup_jobs SET peer = '7a0d3c1e-0000-4000-8000-000000000003', source_job_id = 4 WHERE id = 3`)
	exec(`INSERT INTO backup_runs(id, job_id, started_at, status, size_bytes) VALUES
		(10, 3, 100, 'success', 5000), (11, 3, 200, 'success', 7000), (12, 3, 300, 'failed', 1)`)
	exec(`INSERT INTO backup_restore_tests(run_id, state, owner_key, workspace, record_json) VALUES
		(10, 'passed', 'k', 'w', '{"endedAt":"2026-12-01T10:00:00Z"}'),
		(11, 'cleanup_failed', 'k', 'w', '{"endedAt":"2026-12-02T10:00:00Z"}'),
		(11, 'running', 'k', 'w', '{}')`)
	facts, err := read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(facts) != 2 {
		t.Fatalf("facts = %+v", facts)
	}
	byID := map[int64]hublink.BackupJobFact{}
	for _, f := range facts {
		byID[f.ID] = f
	}
	site, mail := byID[3], byID[4]
	if site.Target != "sftp" || !site.Encrypted || !site.Recovery || site.Bytes == nil || *site.Bytes != 7000 ||
		site.Verified != "failed" || site.VerifiedAt != time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC).Unix() ||
		site.Peer != "7a0d3c1e-0000-4000-8000-000000000003" || site.SourceJobID != 4 {
		t.Fatalf("site = %+v", site)
	}
	if mail.Target != "local" || mail.Encrypted || mail.Recovery || mail.Bytes != nil || mail.Verified != "" || mail.Peer != "" {
		t.Fatalf("mail = %+v", mail)
	}
}
