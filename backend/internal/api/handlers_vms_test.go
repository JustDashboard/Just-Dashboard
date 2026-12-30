package api

import (
	"context"
	"encoding/base64"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
)

// Exercise the normal router and session middleware without ever probing
// the workstation's hypervisors or sending a real provider a credential.
type testVMManager struct {
	localVirtualMachines
	media   []vms.InstallMedium
	mu      sync.Mutex
	changes []vms.Change
	created []vms.CreateRequest
	create  func(context.Context) error
	connect func(context.Context, vms.Connection) (vms.Console, error)
	display func(context.Context, string, string, vms.Connection) (net.Conn, error)
}

func newVMClient(t *testing.T) (*client, *Server, *testVMManager) {
	t.Helper()
	c, s := newClient(t)
	fake := &testVMManager{
		localVirtualMachines: s.modules.vms,
		// The discovery cache shares this slice across inventory reads.
		media: []vms.InstallMedium{{ID: "iso-fixture", Name: "example.iso"}},
	}
	s.modules.vms = fake
	return c, s, fake
}

func (m *testVMManager) Inventory(_ context.Context, scope string) vms.Inventory {
	if scope != "" && scope != "fixture" {
		return vms.Inventory{Providers: []vms.Provider{}, Machines: []vms.Machine{}}
	}
	return vms.Inventory{
		Providers: []vms.Provider{{ID: "fixture", Name: "Example", Status: "ready", InstallMedia: m.media}},
		Machines: []vms.Machine{{
			Provider: "fixture", ID: "guest", Name: "Example", Console: "shell", Display: "vnc",
			SSH: []string{"192.0.2.3"}, KeySSH: []string{"192.0.2.3"}, Actions: []string{"start"},
		}},
	}
}
func (*testVMManager) Detail(_ context.Context, name, id string) (vms.Machine, error) {
	return vms.Machine{Provider: name, ID: id, Name: "Example", State: "running", TargetToken: "reviewed", Console: "shell", Display: "vnc", SSH: []string{"192.0.2.3"}, KeySSH: []string{"192.0.2.3"}}, nil
}
func (*testVMManager) ValidateCreate(context.Context, string, vms.CreateRequest) error { return nil }
func (m *testVMManager) Create(ctx context.Context, _ string, req vms.CreateRequest) error {
	m.mu.Lock()
	m.created = append(m.created, req)
	create := m.create
	m.mu.Unlock()
	if create != nil {
		return create(ctx)
	}
	return nil
}
func (m *testVMManager) Change(_ context.Context, _, _ string, c vms.Change) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.changes = append(m.changes, c)
	return nil
}
func (m *testVMManager) Connect(ctx context.Context, _, _ string, c vms.Connection, _, _ uint16) (vms.Console, error) {
	if m.connect == nil {
		return nil, fmt.Errorf("unexpected connection")
	}
	return m.connect(ctx, c)
}

func (m *testVMManager) OpenDisplay(ctx context.Context, provider, id string, opts vms.Connection) (net.Conn, error) {
	if m.display == nil {
		return nil, fmt.Errorf("unexpected graphical connection")
	}
	return m.display(ctx, provider, id, opts)
}

func vmResponse(t *testing.T, c *client, method, path, body string, want int, headers ...map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var h map[string]string
	if len(headers) > 0 {
		h = headers[0]
	}
	w := c.do(method, "/api/v1/"+path, body, h)
	if w.Code != want {
		t.Fatalf("%s /%s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
	}
	return w
}
func vmLogin(t *testing.T, s *Server, c *client) (*auth.Session, *auth.User) {
	t.Helper()
	_, token, _ := strings.Cut(c.cookie, "=")
	session, user, err := s.Auth.CheckSession(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	return session, user
}

func TestVMCreateAuditsFinalJobStatus(t *testing.T) {
	admin, s, manager := newVMClient(t)
	for _, tc := range []struct {
		name   string
		status jobs.Status
		code   string
		run    func(context.Context) error
	}{
		{"stopped", jobs.StatusCancelled, "vm_cancelled", func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }},
		{"timeout", jobs.StatusFailed, "vm_timeout", func(context.Context) error { return context.DeadlineExceeded }},
		{"panic", jobs.StatusFailed, "vm_provider_error", func(context.Context) error { panic("fixture failure") }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			manager.mu.Lock()
			manager.create = tc.run
			manager.mu.Unlock()
			w := vmResponse(t, admin, "POST", "vms/fixture", `{"name":"`+tc.name+`"}`, 202)
			var job jobs.Job
			decodeJSON(t, w.Body.Bytes(), &job)
			if tc.status == jobs.StatusCancelled {
				vmResponse(t, admin, "POST", "jobs/"+job.ID+"/cancel", "{}", 204)
			}
			if done := waitForJob(t, s, job.ID); done.Status != tc.status {
				t.Fatalf("unexpected job status %s", done.Status)
			}
			const where = "action='vm.create.result' AND target=?"
			target := "fixture/" + tc.name
			if auditCount(t, s, where, target) != 1 || auditCount(t, s, where+" AND success=0 AND json_extract(detail, '$.status')=? AND json_extract(detail, '$.code')=?", target, tc.status, tc.code) != 1 {
				t.Fatal("missing or inconsistent creation outcome")
			}
		})
	}
}

func TestVMRouterPermissionsAndAudit(t *testing.T) {
	admin, s, manager := newVMClient(t)
	limited := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-control", auth.RoleLimited)}
	reader := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-reader", auth.RoleReadOnly)}
	api := &client{t: t, h: admin.h}
	authHeader := map[string]string{"Authorization": "Bearer " + apiTokenFor(t, s, "tester")}
	const base = "vms/fixture/guest/"
	const body = `{"targetToken":"reviewed"}`
	for _, tc := range []struct {
		c   *client
		hdr map[string]string
	}{{reader, nil}, {limited, nil}, {api, authHeader}} {
		inv := vmResponse(t, tc.c, "GET", "vms", "", 200, tc.hdr)
		if strings.Contains(inv.Body.String(), "connectionDraft") || !strings.Contains(inv.Body.String(), `"guest"`) {
			t.Fatal("local viewer saw private accounts or lost local inventory")
		}
		scoped := vmResponse(t, tc.c, "GET", "vms?provider=aws", "", 200, tc.hdr)
		if strings.Contains(scoped.Body.String(), "connectionDraft") || strings.Contains(scoped.Body.String(), "aws") || strings.Contains(scoped.Body.String(), "guest") {
			t.Fatal("scoped inventory revealed a personal account or unrelated machine")
		}
		vmResponse(t, tc.c, "GET", "vms/aws/choices", "", 403, tc.hdr)
		vmResponse(t, tc.c, "GET", "vms/aws/other", "", 403, tc.hdr)
		vmResponse(t, tc.c, "PUT", "vms/aws/connection", "{}", 403, tc.hdr)
		vmResponse(t, tc.c, "POST", "vms/fixture", `{"name":"new"}`, 403, tc.hdr)
		vmResponse(t, tc.c, "POST", base+"resize", body, 403, tc.hdr)
		vmResponse(t, tc.c, "POST", base+"delete", body, 403, tc.hdr)
		vmResponse(t, tc.c, "GET", base+"console", "", 403, tc.hdr)
	}
	for _, tc := range []struct{ query, want, avoid string }{
		{"?provider=aws", "connectionDraft", "fixture"},
		{"?provider=fixture", "guest", "connectionDraft"},
		{"?local=1", "fixture", "connectionDraft"},
		{"?local=true", "fixture", "connectionDraft"},
		{"?local=false&provider=aws", "connectionDraft", "fixture"},
		{"?local=1&provider=aws", `"providers":[]`, "connectionDraft"},
	} {
		got := vmResponse(t, admin, "GET", "vms"+tc.query, "", 200).Body.String()
		if !strings.Contains(got, tc.want) || strings.Contains(got, tc.avoid) {
			t.Fatalf("unexpected inventory for %s", tc.query)
		}
	}
	vmResponse(t, admin, "GET", "vms?local=typo", "", 400)
	vmResponse(t, api, "POST", base+"start", body, 403, authHeader)
	vmResponse(t, admin, "POST", base+"start", body, 403, map[string]string{httpx.CSRFHeader: ""})
	vmResponse(t, reader, "POST", base+"start", body, 403)
	vmResponse(t, limited, "POST", base+"start", `{"action":"delete"}`, 400)
	vmResponse(t, limited, "POST", base+"start", "null", 400)
	vmResponse(t, limited, "POST", base+"start", body, 200)
	vmResponse(t, admin, "POST", base+"resize", `{"targetToken":"reviewed","cpus":2,"memoryMiB":4096}`, 200)
	vmResponse(t, admin, "POST", base+"force-stop", body, 200)
	if len(manager.changes) != 3 || manager.changes[0].Action != "start" || manager.changes[0].TargetToken != "reviewed" || manager.changes[1].CPUs != 2 || manager.changes[1].MemoryMiB != 4096 || manager.changes[2].Action != "force-stop" {
		t.Fatalf("wrong requests dispatched: %+v", manager.changes)
	}
	if auditCount(t, s, "action='vm.start' AND username='vm-control' AND success=1 AND target='fixture/guest'") != 1 || auditCount(t, s, "action='vm.force-stop' AND success=1") != 1 {
		t.Fatal("missing mutation audit")
	}
	w := vmResponse(t, admin, "POST", "vms/fixture", `{"name":"web","source":"base","sourceToken":"reviewed"}`, 202)
	var job jobs.Job
	decodeJSON(t, w.Body.Bytes(), &job)
	if waitForJob(t, s, job.ID).Status != jobs.StatusSucceeded || auditCount(t, s, "action='vm.create.result' AND target='fixture/web' AND success=1") != 1 {
		t.Fatal("creation completion missing")
	}
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if len(manager.created) != 1 || manager.created[0].Name != "web" || manager.created[0].SourceToken != "reviewed" {
		t.Fatal("unexpected creation")
	}
}

func TestVMRouterEscapedIdentifiersAndDisabledTerminal(t *testing.T) {
	c, s, _ := newVMClient(t)
	s.Cfg.TerminalEnable = false
	var inventory vms.Inventory
	decodeJSON(t, vmResponse(t, c, "GET", "vms?provider=fixture", "", 200).Body.Bytes(), &inventory)
	if len(inventory.Providers) != 1 || !inventory.Providers[0].ConsoleDisabled || len(inventory.Providers[0].InstallMedia) != 1 {
		t.Fatal("ISO picker must warn that the dashboard cannot complete the installation")
	}
	if len(inventory.Machines) != 1 {
		t.Fatal("disabling the terminal hid local inventory")
	}
	if m := inventory.Machines[0]; !m.ConsoleDisabled || m.Console != "" || m.Display != "" || m.SSH != nil || m.KeySSH != nil {
		t.Fatal("disabled terminal still advertised a console in inventory")
	}
	for _, raw := range []string{"install", "setup", "choices", "connection", "project/guest"} {
		id := "~" + base64.RawURLEncoding.EncodeToString([]byte(raw))
		w := vmResponse(t, c, "GET", "vms/fixture/"+id, "", 200)
		var m vms.Machine
		decodeJSON(t, w.Body.Bytes(), &m)
		if m.ID != id || m.KeySSH != nil || m.SSH != nil || m.Console != "" || m.Display != "" || !m.ConsoleDisabled {
			t.Fatalf("unsafe detail for %q: %+v", raw, m)
		}
	}
	vmResponse(t, c, "GET", "vms/fixture/guest/console", "", 503)
	s.Cfg.TerminalEnable = true
	vmResponse(t, c, "GET", "vms/fixture/guest/console", "", 403, map[string]string{"Origin": "https://other.invalid"})
}

func TestVMCloudConnectionDraftIsBoundToOpeningSession(t *testing.T) {
	admin, s, _ := newVMClient(t)
	other := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-other", auth.RoleAdmin)}
	draft := func(c *client) string {
		t.Helper()
		w := vmResponse(t, c, "GET", "vms", "", 200)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("private inventory can be cached")
		}
		var inv vms.Inventory
		decodeJSON(t, w.Body.Bytes(), &inv)
		for _, p := range inv.Providers {
			if p.ID == "aws" && p.Status == "disconnected" && p.ConnectionDraft != "" {
				return p.ConnectionDraft
			}
		}
		t.Fatal("missing connection draft")
		return ""
	}
	a, b := draft(admin), draft(other)
	if a == b || draft(admin) != a {
		t.Fatal("draft did not follow original session")
	}
	if w := vmResponse(t, admin, "GET", "vms?local=1", "", 200); strings.Contains(w.Body.String(), "connectionDraft") {
		t.Fatal("command search included personal clouds")
	}
	const path = "vms/aws/connection"
	const private = "unlabelled-private-example"
	body := fmt.Sprintf(`{"credentials":{"unexpected":%q},"draft":%q}`, private, a)
	vmResponse(t, other, "PUT", path, body, 409)
	vmResponse(t, admin, "PUT", path, `{"credentials":{}}`, 409)
	for _, invalid := range []string{body, `{"unlabelled-private-example":1}`, `{"credentials":{"invalid":true}}`} {
		if w := vmResponse(t, admin, "PUT", path, invalid, 400); strings.Contains(w.Body.String(), private) {
			t.Fatal("response echoed a key")
		}
	}
	if auditCount(t, s, "detail LIKE ? OR target LIKE ?", "%"+private+"%", "%"+private+"%") != 0 {
		t.Fatal("pasted credential reached audit")
	}
	var n int
	if err := s.Store.DB.QueryRow("SELECT COUNT(*) FROM vm_connections").Scan(&n); err != nil || n != 0 {
		t.Fatal("invalid connection persisted", err)
	}
	_, user := vmLogin(t, s, admin)
	p := httpx.Principal{User: user, Kind: "session", Role: auth.RoleAdmin}
	if vmCloudOwner(&p) != user.ID {
		t.Fatal("owner missing")
	}
	p.HubSession = true
	if vmCloudOwner(&p) != 0 {
		t.Fatal("delegated hub got personal access")
	}
	p.HubSession, p.Assistant = false, true
	if vmCloudOwner(&p) != 0 {
		t.Fatal("assistant got personal access")
	}
}

func TestVMPrivateJobsAreVisibleOnlyToCurrentOwner(t *testing.T) {
	admin, s, _ := newVMClient(t)
	other := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-second", auth.RoleAdmin)}
	sess, user := vmLogin(t, s, admin)
	_, second := vmLogin(t, s, other)
	s.hubSockets.every = 25 * time.Millisecond
	finish := make(chan struct{})
	defer close(finish)
	spec := jobs.Spec{Kind: "vms.create.aws", Title: "My VM", Target: "private-guest", OwnerID: user.ID, Capability: auth.CapSystemAdmin}
	runner := func(ctx context.Context, out jobs.Emitter) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-finish:
			return nil
		}
	}
	job, started := s.modules.jobs.StartExclusive(spec.Kind, spec, runner)
	if !started {
		t.Fatal("first job refused")
	}
	if _, ok := s.modules.jobs.StartExclusive(spec.Kind, spec, runner); ok {
		t.Fatal("same-owner creation raced")
	}
	spec.OwnerID = second.ID
	spec.Target = "personal-second"
	if _, ok := s.modules.jobs.StartExclusive(spec.Kind, spec, runner); !ok {
		t.Fatal("one owner blocked another")
	}
	path := "jobs/" + job.ID
	for _, c := range []*client{admin, other} {
		w := vmResponse(t, c, "GET", "jobs/", "", 200)
		if strings.Contains(w.Body.String(), "private-guest") != (c == admin) || strings.Contains(w.Body.String(), "personal-second") != (c == other) || strings.Contains(strings.ToLower(w.Body.String()), "ownerid") {
			t.Fatal("jobs crossed account boundaries")
		}
	}
	vmResponse(t, admin, "GET", path, "", 200)
	vmResponse(t, other, "GET", path, "", 403)
	vmResponse(t, other, "GET", path+"/stream", "", 403)
	vmResponse(t, other, "POST", path+"/cancel", "{}", 403)
	srv := httptest.NewServer(admin.h)
	defer srv.Close()
	conn := dialJobStream(t, srv, admin.cookie, job.ID, 0)
	defer conn.Close()
	if _, msg, err := conn.ReadMessage(); err != nil || !strings.Contains(string(msg), job.ID) {
		t.Fatal("missing job stream", err)
	}
	if err := s.Auth.RevokeSession(t.Context(), sess.ID); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, err := conn.ReadMessage(); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatalf("revoked stream remained open: %v", err)
	}
	if live, _, ok := s.modules.jobs.Get(job.ID); !ok || live.Status != jobs.StatusRunning {
		t.Fatal("ending viewer also ended the job")
	}
}

func TestVMAssistantReadsOmitReviewValues(t *testing.T) {
	admin, s, _ := newVMClient(t)
	session, user := vmLogin(t, s, admin)
	person := &httpx.Principal{User: user, SessionID: session.ID, Kind: "session", Role: user.Role, Elevated: true}
	asAssistant := func(router http.Handler) *client {
		return &client{t: t, h: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			router.ServeHTTP(w, r.WithContext(httpx.WithAssistant(r.Context(), person)))
		})}
	}
	installer := vmInstallerRouter(vmTestInstaller(s, vmTestHost()))
	offer := readVMSetup(t, &client{t: t, h: installer, cookie: admin.cookie}, "incus")
	if offer.Plan == "" {
		t.Fatal("missing installation review for the person")
	}
	setup := readVMSetup(t, asAssistant(installer), "incus")
	if setup.Plan != "" || setup.Reason != offer.Reason || len(setup.Additions) == 0 {
		t.Error("the assistant must see the setup information without the installation approval")
	}

	assistant := asAssistant(admin.h)
	for _, tc := range []struct{ path, visible, review string }{
		{"vms", "example.iso", "iso-fixture"},
		{"vms/fixture/guest", "Example", "reviewed"},
	} {
		got := vmResponse(t, assistant, "GET", tc.path, "", 200).Body.String()
		if !strings.Contains(got, tc.visible) || strings.Contains(got, tc.review) {
			t.Errorf("assistant read of %s lost metadata or included the review value", tc.path)
		}
		if !strings.Contains(vmResponse(t, admin, "GET", tc.path, "", 200).Body.String(), tc.review) {
			t.Errorf("person lost the review value on %s", tc.path)
		}
	}
}

func TestVMAssistantCatalogueKeepsLocalReadsAndExcludesMutations(t *testing.T) {
	_, s, _ := newVMClient(t)
	routes := s.apiCatalogue().byKey
	for _, key := range []string{"GET /vms/{provider}/{id}", "GET /vms/{provider}/setup"} {
		if route := routes[key]; route == nil || route.Excluded != "" {
			t.Errorf("missing local read %s", key)
		}
	}
	for _, key := range []string{"POST /vms/{provider}/{id}/start", "POST /vms/{provider}/{id}/restore", "POST /vms/{provider}", "POST /vms/{provider}/install", "GET /vms/{provider}/{id}/console", "GET /vms/libvirt/{id}/display", "PUT /vms/{provider}/connection", "GET /vms/{provider}/choices", "DELETE /vms/{provider}/connection"} {
		if route := routes[key]; route == nil || route.Excluded == "" {
			t.Errorf("missing VM assistant exclusion for %s", key)
		}
	}
}
