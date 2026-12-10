package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// A restore in place puts a volume's files back where they are at every
// moment, as Back up… and the coverage read them: a bind volume's bound
// folder, not its mountpoint, where files written while no container runs
// are hidden under the bind the moment one starts. An archive of a bind
// volume's mountpoint, which Back up… took before it read the folder, is
// recorded as the volume and comes here. A share's, another mount's or
// memory's volume has no folder here, and the restore says where to put the
// archive instead of writing into an empty mountpoint.
func TestARestoreOfAVolumePutsItsFilesWhereTheyAlwaysAre(t *testing.T) {
	volumes := map[string]map[string]any{
		"plain":  {"Driver": "local", "Options": nil},
		"photos": {"Driver": "local", "Options": map[string]string{"type": "none", "o": "bind", "device": "/srv/photos"}},
		"media":  {"Driver": "local", "Options": map[string]string{"type": "nfs", "o": "addr=192.0.2.10", "device": ":/export/media"}},
		"cache":  {"Driver": "local", "Options": map[string]string{"type": "tmpfs", "device": "tmpfs"}},
		"cloud":  {"Driver": "example/plugin", "Options": nil},
	}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, name, ok := strings.Cut(r.URL.Path, "/volumes/")
		v, known := volumes[name]
		if r.Method != http.MethodGet || !ok || !known {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"no such volume"}`))
			return
		}
		body := map[string]any{"Name": name, "Driver": v["Driver"], "Options": v["Options"],
			"Mountpoint": "/var/lib/docker/volumes/" + name + "/_data", "Scope": "local"}
		_ = json.NewEncoder(w).Encode(body)
	}))
	t.Cleanup(engine.Close)
	docker := dockerx.New(engine.URL)
	t.Cleanup(func() { _ = docker.Close() })
	p := &backupVolumeProvisioner{docker: docker}

	for name, want := range map[string]string{
		"plain":  "/var/lib/docker/volumes/plain/_data",
		"photos": "/srv/photos",
	} {
		folder, exists, err := p.VolumeMountpoint(t.Context(), name)
		if err != nil || !exists || folder != want {
			t.Errorf("%s: (%q, %v, %v), want %q", name, folder, exists, err, want)
		}
	}
	// Each refusal is the plan's against that source (backups reads it by
	// ErrVolumeHasNoFolder), so it names the volume, where its files are and
	// where the archive can go.
	for name, where := range map[string]string{
		"media": "volume media keeps its files on a network share",
		"cache": "volume cache keeps its files in memory",
		"cloud": "volume cloud keeps its files with its driver",
	} {
		folder, _, err := p.VolumeMountpoint(t.Context(), name)
		if err == nil || folder != "" || !strings.Contains(err.Error(), where) {
			t.Errorf("%s: (%q, %v), want a refusal saying %q", name, folder, err, where)
			continue
		}
		if !errors.Is(err, backups.ErrVolumeHasNoFolder) {
			t.Errorf("%s: %v is not a volume with no folder here, so the plan fails whole", name, err)
		}
		if !strings.Contains(err.Error(), "into a directory") {
			t.Errorf("%s: %v does not say where the archive can go", name, err)
		}
		if _, _, err := p.EnsureVolume(t.Context(), name, nil); !errors.Is(err, backups.ErrVolumeHasNoFolder) {
			t.Errorf("%s: EnsureVolume answered %v", name, err)
		}
	}
	if _, exists, err := p.VolumeMountpoint(t.Context(), "gone"); err != nil || exists {
		t.Errorf("a missing volume: exists %v, %v", exists, err)
	}
}
