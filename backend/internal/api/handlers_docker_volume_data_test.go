package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

func TestVolumeRemoveChecksTheReviewedIdentityAndKeepsBodylessClients(t *testing.T) {
	const identity = `{"expected":{"name":"archive","driver":"local","createdAt":"2026-12-01T10:00:00Z",
		"mountpoint":"/volumes/archive","scope":"local","mountType":"","dataPath":"/volumes/archive"}}`
	var inspections, removals atomic.Int32
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.TrimPrefix(r.URL.Path, "/v1.47") != "/volumes/archive" {
			t.Errorf("unexpected Engine route %s", r.URL)
		}
		switch r.Method {
		case http.MethodGet:
			inspections.Add(1)
			_, _ = w.Write([]byte(`{"Name":"archive","Driver":"local","CreatedAt":"2026-12-01T10:00:00Z",
				"Mountpoint":"/volumes/archive","Scope":"local"}`))
		case http.MethodDelete:
			removals.Add(1)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Engine method %s", r.Method)
		}
	}))
	t.Cleanup(engine.Close)
	s, router := gatewayRouter(t, auth.RoleAdmin, false)
	original := s.modules.docker
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() {
		_ = s.modules.docker.Close()
		s.modules.docker = original
	})
	s.mountDockerRoutes(router)
	remove := func(body string) *httptest.ResponseRecorder {
		return gwDo(router, http.MethodDelete, "/docker/volumes/archive", body)
	}
	for _, invalid := range []string{`{"expected":null}`, `{"expected":{"name":"archive"}}`, `{"expect":{}}`} {
		if rec := remove(invalid); rec.Code != http.StatusBadRequest {
			t.Fatalf("invalid identity: %d %s", rec.Code, rec.Body.String())
		}
	}
	rec := remove(strings.Replace(identity, "10:00:00Z", "09:00:00Z", 1))
	if code, _ := gwErr(rec); rec.Code != http.StatusConflict || code != "volume_changed" || removals.Load() != 0 {
		t.Fatalf("replacement: %d %s, %d removals", rec.Code, rec.Body.String(), removals.Load())
	}
	for _, body := range []string{identity, ""} {
		if rec := remove(body); rec.Code != http.StatusNoContent {
			t.Fatalf("remove: %d %s", rec.Code, rec.Body.String())
		}
	}
	if inspections.Load() != 2 || removals.Load() != 2 {
		t.Fatalf("Engine saw %d inspections and %d removals", inspections.Load(), removals.Load())
	}
}

// A bind volume's page opens the folder its files are in, for every reader:
// the options that name it are masked below system.admin, so the folder is
// sent on its own, and a share's password is not. The list sends the same
// folder, so Open in Files is one place from the list's menu and the page's.
func TestVolumeInspectSendsWhereItsFilesAreToEveryReader(t *testing.T) {
	volumes := map[string]string{
		"shop": `{"Name":"shop","Driver":"local","Mountpoint":"/var/lib/docker/volumes/shop/_data","Scope":"local",
			"Options":{"type":"none","o":"bind","device":"/srv/shop/uploads"}}`,
		"plain": `{"Name":"plain","Driver":"local","Mountpoint":"/var/lib/docker/volumes/plain/_data","Scope":"local"}`,
		"nas": `{"Name":"nas","Driver":"local","Mountpoint":"/var/lib/docker/volumes/nas/_data","Scope":"local",
			"Options":{"type":"cifs","device":"//nas.example.com/share","o":"username=bob,password=s3cret-share"}}`,
	}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		switch {
		case path == "/containers/json":
			_, _ = w.Write([]byte(`[]`))
		case path == "/volumes":
			list := make([]string, 0, len(volumes))
			for _, doc := range volumes {
				list = append(list, doc)
			}
			_, _ = w.Write([]byte(`{"Volumes":[` + strings.Join(list, ",") + `]}`))
		case strings.HasPrefix(path, "/volumes/") && volumes[strings.TrimPrefix(path, "/volumes/")] != "":
			_, _ = w.Write([]byte(volumes[strings.TrimPrefix(path, "/volumes/")]))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)

	want := map[string]string{
		"shop":  "/srv/shop/uploads",
		"plain": "/var/lib/docker/volumes/plain/_data",
		"nas":   "",
	}
	for _, role := range []auth.Role{auth.RoleAdmin, auth.RoleReadOnly} {
		s, router := gatewayRouter(t, role, false)
		original := s.modules.docker
		s.modules.docker = dockerx.New(engine.URL)
		s.mountDockerRoutes(router)
		for name, path := range want {
			rec := gwDo(router, http.MethodGet, "/docker/volumes/"+name, "")
			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s: %d %s", role, name, rec.Code, rec.Body.String())
			}
			var detail dockerx.VolumeDetail
			if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
				t.Fatal(err)
			}
			if detail.DataPath != path {
				t.Errorf("%s %s: dataPath = %q, want %q", role, name, detail.DataPath, path)
			}
			if role != auth.RoleAdmin && strings.Contains(rec.Body.String(), "s3cret-share") {
				t.Errorf("%s %s holds the share's password:\n%s", role, name, rec.Body.String())
			}
		}
		rec := gwDo(router, http.MethodGet, "/docker/volumes/", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s list: %d %s", role, rec.Code, rec.Body.String())
		}
		var list []dockerx.VolumeDetail
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		if len(list) != len(want) {
			t.Fatalf("%s list: %d volumes, want %d", role, len(list), len(want))
		}
		for _, volume := range list {
			if volume.DataPath != want[volume.Name] {
				t.Errorf("%s list %s: dataPath = %q, want %q", role, volume.Name, volume.DataPath, want[volume.Name])
			}
		}
		_ = s.modules.docker.Close()
		s.modules.docker = original
	}
}
