package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

const usedImageID = "sha256:" + "ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12"

// imageEngine is a Docker engine holding one image with two names, made into
// the containers given; it records every removal it is asked for.
func imageEngine(t *testing.T, containers string) (string, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var removed []string
	image := `{"Id":"` + usedImageID + `","RepoTags":["tools/backup:2","tools/backup:previous"],"RepoDigests":[],"Config":{}}`
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		switch {
		case r.Method == http.MethodDelete && strings.HasPrefix(path, "/images/"):
			mu.Lock()
			removed = append(removed, path+"?"+r.URL.RawQuery)
			mu.Unlock()
			_, _ = w.Write([]byte(`[{"Untagged":"tools/backup:2"},{"Deleted":"` + usedImageID + `"}]`))
		case path == "/images/"+usedImageID+"/json":
			_, _ = w.Write([]byte(image))
		case path == "/containers/json":
			_, _ = w.Write([]byte(containers))
		case path == "/images/json":
			_, _ = w.Write([]byte(`[]`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
	return engine.URL, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), removed...)
	}
}

func imageRouterOn(t *testing.T, engine string) http.Handler {
	t.Helper()
	s, router := gatewayRouter(t, auth.RoleAdmin, false)
	original := s.modules.docker
	s.modules.docker = dockerx.New(engine)
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router
}

// A forced removal is how an image with two names goes whole, and Docker's
// force would also take an image a stopped container was made from, leaving
// that container unable to start. The server refuses it while any container
// uses the image, so no client can strand one, and lets it through when none
// does.
func TestAForcedImageRemovalIsRefusedWhileAContainerUsesIt(t *testing.T) {
	stopped := `[{"Id":"c1","Names":["/nightly"],"Image":"tools/backup:2","ImageID":"` + usedImageID + `","State":"exited"}]`
	engine, removed := imageEngine(t, stopped)
	router := imageRouterOn(t, engine)

	rec := gwDo(router, http.MethodDelete, "/docker/images/"+usedImageID+"?force=true", "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("forced removal of an image in use: %d %s", rec.Code, rec.Body.String())
	}
	if code, message := gwErr(rec); code != "in_use" || !strings.Contains(message, "1 container was made from this image") {
		t.Fatalf("refusal = %s %q", code, message)
	}
	if got := removed(); len(got) != 0 {
		t.Fatalf("the engine was asked to remove it: %v", got)
	}

	// A container whose image the listing left empty is nobody's user.
	nobody := `[{"Id":"c2","Names":["/odd"],"Image":"","ImageID":"","State":"exited"}]`
	engine, removed = imageEngine(t, nobody)
	router = imageRouterOn(t, engine)
	rec = gwDo(router, http.MethodDelete, "/docker/images/"+usedImageID+"?force=true", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("forced removal of an image nothing uses: %d %s", rec.Code, rec.Body.String())
	}
	if got := removed(); len(got) != 1 || !strings.Contains(got[0], "force=1") {
		t.Fatalf("removals = %v", got)
	}
}
