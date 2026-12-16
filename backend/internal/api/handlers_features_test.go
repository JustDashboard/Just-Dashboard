package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
)

func TestFeatureDefaultsAreSeparateFromSavedWorkspaces(t *testing.T) {
	c, s := newClient(t)
	s.modules.fileIndex = files.NewNameIndex(s.modules.hostFiles, s.Cfg.DataDir, time.Hour)
	const path = "/api/v1/dashboard/features"
	read := func() featureDefaults {
		t.Helper()
		w := c.do(http.MethodGet, path, "", nil)
		var state featureDefaults
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &state) != nil {
			t.Fatalf("read %d %s", w.Code, w.Body.String())
		}
		return state
	}
	if got := read(); got.Profile != "full" || !got.Index {
		t.Fatalf("upgrade changed defaults: %+v", got)
	}
	s.Cfg.InstallProfile = "essentials"
	if got := read(); got.Profile != "essentials" || got.Index || s.indexEnabled(t.Context()) {
		t.Fatalf("new install: %+v", got)
	}
	for _, body := range []string{`{}`, `{"profile":"full"}`, `{"profile":"custom:git,git","index":true}`, `{"profile":"custom:root","index":true}`} {
		if w := c.do(http.MethodPut, path, body, nil); w.Code != 400 {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
	body := `{"profile":"custom:deploy,proxy","index":true}`
	if w := c.do(http.MethodPut, path, body, nil); w.Code != 200 {
		t.Fatalf("save: %d %s", w.Code, w.Body.String())
	}
	if got := read(); got.Profile != "custom:deploy,proxy" || !s.indexEnabled(t.Context()) {
		t.Fatalf("saved: %+v", got)
	}
	if w := c.do(http.MethodPut, "/api/v1/account/workspace", `{"hiddenSections":["deploy","extra-views"]}`, nil); w.Code != 200 {
		t.Fatalf("workspace %d %s", w.Code, w.Body.String())
	}
	if got := read(); got.Profile != "custom:deploy,proxy" || !got.Index {
		t.Fatalf("personal save changed defaults: %+v", got)
	}
	s.modules.fileIndex = nil
	if got := read(); got.Index {
		t.Fatal("JD_FILES_INDEX=false must win")
	}
	if w := c.do(http.MethodPut, path, body, nil); w.Code != 400 {
		t.Fatalf("index unavailable: %d", w.Code)
	}
}

func TestFeatureDefaultsRequireLocalAdministrator(t *testing.T) {
	s := testServer(t)
	const path = "/api/v1/dashboard/features"
	body := `{"profile":"full","index":false}`
	for _, role := range []auth.Role{auth.RoleReadOnly, auth.RoleLimited} {
		c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "defaults-"+string(role), role)}
		if w := c.do(http.MethodGet, path, "", nil); w.Code != 200 {
			t.Fatalf("first sign-in: %d", w.Code)
		}
		if w := c.do(http.MethodPut, path, body, nil); w.Code != 403 {
			t.Fatalf("%s write = %d", role, w.Code)
		}
	}
	signInAs(t, s, "local-admin", auth.RoleAdmin)
	key := &client{t: t, h: s.Routes()}
	bearer := map[string]string{"Authorization": "Bearer " + apiTokenFor(t, s, "local-admin")}
	if w := key.do(http.MethodPut, path, body, bearer); w.Code != 403 {
		t.Fatalf("API key write = %d", w.Code)
	}
}
