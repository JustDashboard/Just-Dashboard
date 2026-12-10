package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// The credentials the volumes below hold, each in a shape a driver option
// or a label really takes: a CIFS share's `o`, a Ceph `secret=`, an rclone
// plugin's option named for its password, a URL's password in a device, a
// cluster volume's context, a label named for a token, a UNC device's
// user:password.
var volumeSecrets = []string{
	"s3cret-cifs", "s3cret-ceph", "s3cret-sftp", "s3cret-url", "s3cret-context", "s3cret-label",
	"s3cret-unc", "s3cret-status", "s3cret-status-url", "s3cret-status-deep",
	"s3cret-status-object", "s3cret-status-list", "482193",
}

// volumeRawRouter serves the Docker routes as role against an engine holding
// those volumes, and none other.
func volumeRawRouter(t *testing.T, role auth.Role) chi.Router {
	t.Helper()
	s, router := gatewayRouter(t, role, false)
	original := s.modules.docker
	s.modules.docker = dockerx.New(volumeRawEngine(t))
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router
}

func volumeRawEngine(t *testing.T) string {
	t.Helper()
	volumes := map[string]string{
		"media": `{"Name":"media","Driver":"local","Mountpoint":"/var/lib/docker/volumes/media/_data",
			"CreatedAt":"2026-12-01T00:00:00Z","Scope":"local",
			"Labels":{"com.docker.compose.project":"shop","com.example.webhook.token":"s3cret-label"},
			"Options":{"type":"cifs","device":"//192.0.2.10/media",
				"o":"addr=192.0.2.10,username=backup,password=s3cret-cifs,vers=3.0"}}`,
		"ceph": `{"Name":"ceph","Driver":"local","Mountpoint":"/var/lib/docker/volumes/ceph/_data",
			"CreatedAt":"2026-12-01T00:00:00Z","Scope":"local","Labels":null,
			"Options":{"type":"ceph","device":"198.51.100.4:/","o":"name=admin,secret=s3cret-ceph"}}`,
		"unc": `{"Name":"unc","Driver":"local","Mountpoint":"/var/lib/docker/volumes/unc/_data",
			"CreatedAt":"2026-12-01T00:00:00Z","Scope":"local","Labels":null,
			"Options":{"type":"cifs","device":"//backup:s3cret-unc@192.0.2.10/media","o":"vers=3.0"}}`,
		"remote": `{"Name":"remote","Driver":"rclone","Mountpoint":"","CreatedAt":"2026-12-01T00:00:00Z",
			"Scope":"global","Labels":{},
			"Options":{"type":"sftp","sftp-host":"203.0.113.7","sftp-user":"backup","sftp-pass":"s3cret-sftp",
				"remote":"https://backup:s3cret-url@dav.example.com/files"},
			"Status":{"password":"s3cret-status","endpoint":"https://backup:s3cret-status-url@dav.example.com",
				"session":{"auth":{"token":"s3cret-status-deep"},"retries":3},"hosts":["203.0.113.7"],
				"credentials":{"user":"backup","key":"s3cret-status-object"},"tokens":["s3cret-status-list"],
				"api_key":482193,"token_expired":false,"secret":null},
			"ClusterVolume":{"ID":"c1","Info":{"VolumeContext":{"token":"s3cret-context","zone":"a"}}}}`,
	}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		if name, ok := strings.CutPrefix(path, "/volumes/"); ok {
			if doc, found := volumes[name]; found {
				_, _ = w.Write([]byte(doc))
				return
			}
		}
		if path == "/containers/json" {
			_, _ = w.Write([]byte(`[]`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"message":"no such volume"}`))
	}))
	t.Cleanup(engine.Close)
	return engine.URL
}

var volumeReads = []string{
	"/docker/volumes/media", "/docker/volumes/media/raw",
	"/docker/volumes/ceph", "/docker/volumes/ceph/raw",
	"/docker/volumes/remote", "/docker/volumes/remote/raw",
	"/docker/volumes/unc", "/docker/volumes/unc/raw",
}

// An administrator reads a volume's inspect document as the Engine wrote it;
// below one, the raw read withholds every credential the typed read does, in
// the options, the labels and a cluster volume's context, and keeps the rest.
func TestTheVolumeRawReadWithholdsWhatTheTypedReadDoes(t *testing.T) {
	admin := volumeRawRouter(t, auth.RoleAdmin)
	seen := map[string]bool{}
	for _, path := range volumeReads {
		rec := gwDo(admin, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("admin %s: %d %s", path, rec.Code, rec.Body.String())
		}
		for _, secret := range volumeSecrets {
			if strings.Contains(rec.Body.String(), inJSON(secret)) {
				seen[secret] = true
			}
		}
	}
	for _, secret := range volumeSecrets {
		if !seen[secret] {
			t.Errorf("no read gave an administrator %q: the engine does not hold what this test checks", secret)
		}
	}

	var doc map[string]any
	rec := gwDo(admin, http.MethodGet, "/docker/volumes/media/raw", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc["Name"] != "media" || doc["Driver"] != "local" || doc["Scope"] != "local" {
		t.Errorf("the document is not the Engine's: %v", doc)
	}

	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		reader := volumeRawRouter(t, role)
		for _, path := range volumeReads {
			rec := gwDo(reader, http.MethodGet, path, "")
			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s: %d %s", role, path, rec.Code, rec.Body.String())
			}
			for _, secret := range volumeSecrets {
				if strings.Contains(rec.Body.String(), inJSON(secret)) {
					t.Errorf("%s %s holds %q:\n%s", role, path, secret, rec.Body.String())
				}
			}
		}

		var raw map[string]any
		rec := gwDo(reader, http.MethodGet, "/docker/volumes/media/raw", "")
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatal(err)
		}
		mask := dockerx.RedactedEnvValue
		options := raw["Options"].(map[string]any)
		// Only the password part of `o` is withheld: the share's address and
		// its user are what a reader comes to the page to see.
		if options["o"] != "addr=192.0.2.10,username=backup,password="+mask+",vers=3.0" ||
			options["device"] != "//192.0.2.10/media" || options["type"] != "cifs" {
			t.Errorf("%s options = %v", role, options)
		}
		labels := raw["Labels"].(map[string]any)
		if labels["com.docker.compose.project"] != "shop" || labels["com.example.webhook.token"] != mask {
			t.Errorf("%s labels = %v", role, labels)
		}

		rec = gwDo(reader, http.MethodGet, "/docker/volumes/remote/raw", "")
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatal(err)
		}
		options = raw["Options"].(map[string]any)
		if options["sftp-pass"] != mask || options["sftp-user"] != "backup" ||
			options["remote"] != "https://backup:"+mask+"@dav.example.com/files" {
			t.Errorf("%s plugin options = %v", role, options)
		}
		context := raw["ClusterVolume"].(map[string]any)["Info"].(map[string]any)["VolumeContext"].(map[string]any)
		if context["token"] != mask || context["zone"] != "a" {
			t.Errorf("%s cluster context = %v", role, context)
		}

		// What the driver reports is read as labels at every depth, and the
		// rest of it, numbers and lists included, is kept.
		status := raw["Status"].(map[string]any)
		session := status["session"].(map[string]any)
		if status["password"] != mask || status["endpoint"] != "https://backup:"+mask+"@dav.example.com" ||
			session["auth"].(map[string]any)["token"] != mask || session["retries"] != float64(3) ||
			status["hosts"].([]any)[0] != "203.0.113.7" {
			t.Errorf("%s driver status = %v", role, status)
		}
		// A key named for a credential is withheld whole whatever it holds:
		// an object whose own keys say nothing, a list, a number. A yes or no
		// and a null hold none.
		if status["credentials"] != mask || status["tokens"] != mask || status["api_key"] != mask ||
			status["token_expired"] != false || status["secret"] != nil {
			t.Errorf("%s driver status under credential keys = %v", role, status)
		}

		// A share's address and user stay; only the password is withheld.
		rec = gwDo(reader, http.MethodGet, "/docker/volumes/unc/raw", "")
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatal(err)
		}
		if device := raw["Options"].(map[string]any)["device"]; device != "//backup:"+mask+"@192.0.2.10/media" {
			t.Errorf("%s UNC device = %v", role, device)
		}
	}
}

// A volume the Engine does not have is a 404 on both reads, not a 500.
func TestAnUnknownVolumeIsNotFoundOnTheRawRead(t *testing.T) {
	router := volumeRawRouter(t, auth.RoleAdmin)
	for _, path := range []string{"/docker/volumes/missing", "/docker/volumes/missing/raw"} {
		if rec := gwDo(router, http.MethodGet, path, ""); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
	}
}
