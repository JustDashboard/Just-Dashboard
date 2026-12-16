package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

func TestInventoryWriterChecksTheRunningRelease(t *testing.T) {
	s, h := newHubAppsBench(t)
	_, env := seedLiveImageDeployment(t, s, "x")
	id := strings.Repeat("a", 64)
	var release int64
	db := s.Store.DB
	if err := db.QueryRow("SELECT live_release_id FROM deploy_environments WHERE id=?", env).Scan(&release); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO deploy_release_runtimes(release_id, environment_id, kind, runtime_id, state, created_at, updated_at) VALUES(?,?,'container',?,'live',1,1)`, release, env, id); err != nil {
		t.Fatal(err)
	}
	var mode atomic.Value
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/containers/"+id+"/json") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		kind := mode.Load().(string)
		health, rid, cid := "healthy", release, id
		switch kind {
		case "unhealthy":
			health = "unhealthy"
		case "wrong release":
			rid++
		case "wrong container":
			cid = strings.Repeat("b", 64)
		case "changed during read":
			if _, err := db.Exec("UPDATE deploy_release_runtimes SET state='stopped' WHERE release_id=?", release); err != nil {
				t.Error(err)
			}
		}
		fmt.Fprintf(w, `{"Id":%q,"Config":{"Labels":{"io.just-dashboard.managed":"true","io.just-dashboard.environment-id":"%d","io.just-dashboard.release-id":"%d"}},"State":{"Running":%t,"Status":"running","Paused":%t,"Restarting":%t,"Health":{"Status":%q}}}`, cid, env, rid, kind != "stopped", kind == "paused", kind == "restarting", health)
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close() })
	ctx := t.Context()
	for _, kind := range []string{"healthy", "paused", "unhealthy", "stopped", "restarting", "wrong release", "wrong container", "healthy", "changed during read"} {
		mode.Store(kind)
		if err := h.ConfirmInventoryWriter(ctx, "shop", "Production"); (err == nil) != (kind == "healthy") {
			t.Errorf("%s: %v", kind, err)
		}
	}
	if err := h.ConfirmInventoryWriter(ctx, "shop", "Production"); err == nil {
		t.Error("accepted a stopped runtime")
	}
}
