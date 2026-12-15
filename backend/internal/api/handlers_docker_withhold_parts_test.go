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

const splitID = "c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"

// The secrets the second engine holds where the first one's do not reach:
// a client's password in the half of an argv the Engine keeps apart from the
// program, a start's error quoting the command, a share's password in a
// mount's driver options and in a volume's, a volume's and a network's
// labels and options, a health check's output quoting its header, and the
// daemon's labels, proxy and registry mirror.
var splitSecrets = []string{
	"s3cret-split", "s3cret-error", "s3cret-cifs", "s3cret-mountlabel",
	"s3cret-volume", "s3cret-vlabel", "s3cret-netlabel", "s3cret-netopt", "s3cret-image",
	"s3cret-health", "s3cret-daemon", "s3cret-proxy", "s3cret-mirror",
}

// splitRouter serves the Docker routes as role against an engine holding a
// container whose entrypoint is a client and whose command is its password.
func splitRouter(t *testing.T, role auth.Role) chi.Router {
	t.Helper()
	s, router := gatewayRouter(t, role, false)
	original := s.modules.docker
	s.modules.docker = dockerx.New(splitEngine(t))
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router
}

func splitEngine(t *testing.T) string {
	t.Helper()
	inspect := `{"Id":"` + splitID + `","Name":"/probe","Image":"sha256:split",
		"Path":"redis-cli","Args":["-h","cache","-a","s3cret-split","ping"],
		"State":{"Status":"exited","Running":false,"ExitCode":127,
			"Error":"exec: \"redis-cli --pass s3cret-error\": executable file not found",
			"Health":{"Status":"unhealthy","FailingStreak":1,"Log":[{"Start":"2026-12-09T00:00:00Z",
				"End":"2026-12-09T00:00:01Z","ExitCode":1,
				"Output":"> GET /health HTTP/1.1\n> Authorization: Bearer s3cret-health\n< HTTP/1.1 401"}]}},
		"Config":{"Image":"split:1","Env":["TZ=UTC"],
			"Entrypoint":["redis-cli"],"Cmd":["-h","cache","-a","s3cret-split","ping"]},
		"HostConfig":{"NetworkMode":"bridge","Mounts":[{"Type":"volume","Source":"nas","Target":"/data",
			"VolumeOptions":{"Labels":{"app.token":"s3cret-mountlabel"},"DriverConfig":{"Name":"local",
				"Options":{"type":"cifs","device":"//nas/share","o":"addr=nas,username=bob,password=s3cret-cifs"}}}}]},
		"NetworkSettings":{"Networks":{}},"Mounts":[]}`
	image := `{"Id":"sha256:split","RepoTags":["split:1"],"RepoDigests":[],"Config":{
		"Entrypoint":["redis-cli"],"Cmd":["-a","s3cret-image","ping"]}}`
	volume := `{"Name":"data","Driver":"local","Mountpoint":"/var/lib/docker/volumes/data/_data","Scope":"local",
		"Labels":{"app.token":"s3cret-vlabel","com.docker.compose.project":"shop"},
		"Options":{"type":"cifs","device":"//nas/share","o":"addr=nas,username=bob,password=s3cret-volume"}}`
	network := `{"Id":"n1","Name":"net","Driver":"bridge","Scope":"local","IPAM":{"Config":[]},
		"Labels":{"app.token":"s3cret-netlabel"},"Options":{"com.example.password":"s3cret-netopt"}}`
	info := `{"ID":"d1","Labels":["com.example.token=s3cret-daemon","env=prod"],
		"HttpProxy":"http://u:s3cret-proxy@proxy:3128","RegistryConfig":{
			"Mirrors":["https://u:s3cret-mirror@mirror.example.test/"],
			"IndexConfigs":{"docker.io":{"Name":"docker.io","Mirrors":["https://u:s3cret-mirror@mirror.example.test/"],
				"Secure":true,"Official":true}}}}`
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch path := strings.TrimPrefix(r.URL.Path, "/v1.47"); path {
		case "/containers/json":
			_, _ = w.Write([]byte(`[]`))
		case "/containers/" + splitID + "/json", "/containers/probe/json":
			_, _ = w.Write([]byte(inspect))
		case "/images/sha256:split/json", "/images/split:1/json":
			_, _ = w.Write([]byte(image))
		case "/images/sha256:split/history", "/images/split:1/history":
			_, _ = w.Write([]byte(`[]`))
		case "/volumes":
			_, _ = w.Write([]byte(`{"Volumes":[` + volume + `],"Warnings":[]}`))
		case "/volumes/data":
			_, _ = w.Write([]byte(volume))
		case "/networks":
			_, _ = w.Write([]byte(`[` + network + `]`))
		case "/networks/n1":
			_, _ = w.Write([]byte(network))
		case "/info":
			_, _ = w.Write([]byte(info))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
	return engine.URL
}

var splitReads = []string{
	"/docker/containers/probe",
	"/docker/containers/probe/raw",
	"/docker/containers/probe/spec",
	"/docker/images/split:1",
	"/docker/volumes/",
	"/docker/volumes/data",
	"/docker/networks/",
	"/docker/networks/n1",
	"/docker/info",
}

// A client named in one part of an argv and its password in the other (an
// entrypoint and its command, a program and its arguments) are read as the
// argv runs; so are a start's error, a health check's output, a mount's
// and a volume's driver options, and a volume's and a network's labels and
// options. An administrator reads every one.
func TestDockerReadsWithholdWhatTheirPartsSayTogether(t *testing.T) {
	admin := splitRouter(t, auth.RoleAdmin)
	seen := map[string]bool{}
	for _, path := range splitReads {
		rec := gwDo(admin, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("admin %s: %d %s", path, rec.Code, rec.Body.String())
		}
		for _, secret := range splitSecrets {
			if strings.Contains(rec.Body.String(), secret) {
				seen[secret] = true
			}
		}
	}
	for _, secret := range splitSecrets {
		if !seen[secret] {
			t.Errorf("no read gave an administrator %q: the engine does not hold what this test checks", secret)
		}
	}
	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		reader := splitRouter(t, role)
		for _, path := range splitReads {
			rec := gwDo(reader, http.MethodGet, path, "")
			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s: %d %s", role, path, rec.Code, rec.Body.String())
			}
			for _, secret := range splitSecrets {
				if strings.Contains(rec.Body.String(), secret) {
					t.Errorf("%s %s holds %q:\n%s", role, path, secret, rec.Body.String())
				}
			}
		}
	}

	reader := splitRouter(t, auth.RoleReadOnly)
	mask := dockerx.RedactedEnvValue
	var detail dockerx.ContainerDetail
	if err := json.Unmarshal(gwDo(reader, http.MethodGet, "/docker/containers/probe", "").Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	if detail.Command != "-h cache -a "+mask+" ping" || strings.Join(detail.Args, " ") != "-h cache -a "+mask+" ping" ||
		strings.Join(detail.Entrypoint, " ") != "redis-cli" {
		t.Errorf("command %q, args %q, entrypoint %q", detail.Command, detail.Args, detail.Entrypoint)
	}
	var raw map[string]any
	if err := json.Unmarshal(gwDo(reader, http.MethodGet, "/docker/containers/probe/raw", "").Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	if raw["Path"] != "redis-cli" {
		t.Errorf("path = %v", raw["Path"])
	}
	volume := raw["HostConfig"].(map[string]any)["Mounts"].([]any)[0].(map[string]any)["VolumeOptions"].(map[string]any)
	options := volume["DriverConfig"].(map[string]any)["Options"].(map[string]any)
	if options["o"] != "addr=nas,username=bob,password="+mask || options["device"] != "//nas/share" {
		t.Errorf("a mount's driver options = %v", options)
	}
	var vol dockerx.VolumeDetail
	if err := json.Unmarshal(gwDo(reader, http.MethodGet, "/docker/volumes/data", "").Body.Bytes(), &vol); err != nil {
		t.Fatal(err)
	}
	if vol.Options["o"] != "addr=nas,username=bob,password="+mask || vol.Labels["com.docker.compose.project"] != "shop" {
		t.Errorf("volume options %v, labels %v", vol.Options, vol.Labels)
	}
	var info struct {
		Labels    []string
		HTTPProxy string `json:"HttpProxy"`
	}
	if err := json.Unmarshal(gwDo(reader, http.MethodGet, "/docker/info", "").Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if strings.Join(info.Labels, ",") != "com.example.token="+mask+",env=prod" ||
		info.HTTPProxy != "http://u:"+mask+"@proxy:3128" {
		t.Errorf("daemon labels %q, proxy %q", info.Labels, info.HTTPProxy)
	}
}

// A container made from a specification read back below system.admin would
// run with the mask in place of each value it withheld, so creating one is
// refused as a replacement is.
func TestCreatingAContainerRefusesTheMask(t *testing.T) {
	limited := splitRouter(t, auth.RoleLimited)
	body := `{"image":"redis:7","command":["redis-server","--requirepass","` + dockerx.RedactedEnvValue + `"]}`
	rec := gwDo(limited, http.MethodPost, "/docker/containers/", body)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "The command") {
		t.Fatalf("create with the mask: %d %s", rec.Code, rec.Body.String())
	}
}
