package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
)

// Docker lists another project's proxy first. The dashboard's project has a
// custom name and an override that an in-app rebuild could not preserve.
func TestDashboardProjectWithComposeOverrides(t *testing.T) {
	s := &Server{Cfg: testServerConfig(t)}
	var restarts atomic.Int32
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `[
				{"Id":"other","Names":["/a-proxy"],"State":"running","Labels":{
					"com.docker.compose.project":"a","com.docker.compose.service":"proxy"}},
				{"Id":"backend","Names":["/panel-backend"],"State":"running","Labels":{
					"com.docker.compose.project":"panel","com.docker.compose.service":"backend",
					"com.docker.compose.project.config_files":"compose.yaml,override.yaml"},
					"Mounts":[{"Type":"bind","Destination":%q}]},
				{"Id":"ours","Names":["/panel-proxy"],"State":"running","Labels":{
					"com.docker.compose.project":"panel","com.docker.compose.service":"proxy"}}
			]`, s.Cfg.DataDir)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/restart"):
			if !strings.HasSuffix(r.URL.Path, "/containers/ours/restart") {
				t.Errorf("restarted the wrong container: %s", r.URL.Path)
			}
			restarts.Add(1)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close() })
	s.modules.selfUpdate = selfupdate.New(selfupdate.Options{DataDir: s.Cfg.DataDir, List: s.listSiblings})

	if loc, err := s.modules.selfUpdate.Location(t.Context()); err == nil || loc != nil || !strings.Contains(err.Error(), "multiple Compose files") {
		t.Fatalf("automatic recreation got location %+v, error %v", loc, err)
	}
	t.Run("renewal restarts only the dashboard proxy", func(t *testing.T) {
		if err := s.restartProxy(t.Context()); err != nil || restarts.Load() != 1 {
			t.Fatalf("restarts = %d, error = %v", restarts.Load(), err)
		}
	})
	t.Run("unknown project leaves every proxy alone", func(t *testing.T) {
		unknown := &Server{Cfg: testServerConfig(t)}
		unknown.modules.docker = s.modules.docker
		before := restarts.Load()
		if err := unknown.restartProxy(t.Context()); err == nil || restarts.Load() != before {
			t.Fatalf("restarts = %d, error = %v", restarts.Load()-before, err)
		}
	})
	t.Run("only the dashboard frontend is refused", func(t *testing.T) {
		if err := s.refuseTailnetShare(dockerx.Container{ComposeStack: "panel", ComposeSvc: "frontend"}); err == nil {
			t.Error("allowed a tailnet share of the dashboard's frontend")
		}
		if err := s.refuseTailnetShare(dockerx.Container{ComposeStack: "a", ComposeSvc: "frontend"}); err != nil {
			t.Errorf("refused another project's frontend: %v", err)
		}
	})
}
