package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/go-chi/chi/v5"
)

const withheldID = "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3"

// The secrets the engine below holds, each in a place the environment's
// redaction never read: the command, the entrypoint, the arguments, the
// health check, a label, an annotation, a log option, an image's history.
var withheldSecrets = []string{
	"s3cret-requirepass", "s3cret-entry", "s3cret-health", "$apr1$label",
	"s3cret-annotation", "s3cret-splunk", "s3cret-url", "s3cret-env", "s3cret-history",
	"s3cret-build", "s3cret-onbuild", "s3cret-legacy", "s3cret-escaped",
}

// withholdRouter serves the Docker routes as role against an engine holding
// one container that carries a credential everywhere it can.
func withholdRouter(t *testing.T, role auth.Role) chi.Router {
	t.Helper()
	s, router := gatewayRouter(t, role, false)
	original := s.modules.docker
	s.modules.docker = dockerx.New(withholdEngine(t))
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router
}

// withholdEngine is a Docker engine holding that container; its address.
func withholdEngine(t *testing.T) string {
	t.Helper()
	labels := `{"traefik.http.middlewares.auth.basicauth.users":"admin:$apr1$label",
		"com.docker.compose.project":"shop","org.opencontainers.image.authors":"Example Team",
		"app.upstream":"https://svc:s3cret-url@upstream.example.test"}`
	inspect := `{"Id":"` + withheldID + `","Name":"/cache","Image":"sha256:img",
		"Path":"docker-entrypoint.sh","Args":["redis-server","--requirepass","s3cret-requirepass","--port","6379"],
		"State":{"Status":"running","Running":true,"StartedAt":"2026-12-01T00:00:00Z"},
		"Config":{"Image":"redis:7","Labels":` + labels + `,
			"Env":["REDIS_PASSWORD=s3cret-env","TZ=UTC"],
			"Entrypoint":["docker-entrypoint.sh","--token=s3cret-entry"],
			"Cmd":["redis-server","--requirepass","s3cret-requirepass","--port","6379"],
			"Healthcheck":{"Test":["CMD-SHELL","redis-cli -a s3cret-health ping"]}},
		"HostConfig":{"NetworkMode":"net","Annotations":{"app.token":"s3cret-annotation"},
			"LogConfig":{"Type":"splunk","Config":{"splunk-token":"s3cret-splunk","splunk-url":"https://splunk.example.test"}},
			"RestartPolicy":{"Name":"unless-stopped"}},
		"NetworkSettings":{"Networks":{"net":{"NetworkID":"n1"}}},"Mounts":[]}`
	listed := `[{"Id":"` + withheldID + `","Names":["/cache"],"Image":"redis:7","ImageID":"sha256:img",
		"Command":"docker-entrypoint.sh redis-server --requirepass s3cret-requirepass --port 6379",
		"State":"running","Status":"Up 2 hours","Labels":` + labels + `,"Ports":[],"Mounts":[],
		"NetworkSettings":{"Networks":{"net":{"NetworkID":"n1"}}}}]`
	image := `{"Id":"sha256:img","RepoTags":["redis:7"],"RepoDigests":[],"Config":{
		"Env":["PATH=/usr/bin","ADMIN_TOKEN=s3cret-env"],"Cmd":["redis-server","--requirepass","s3cret-requirepass"],
		"Labels":{"app.webhook.secret":"s3cret-url"},"OnBuild":["RUN ./configure --password s3cret-onbuild",
			"ENV OLD_PASSWORD old s3cret-legacy","ENV SECRET_PHRASE=first\\ s3cret-escaped"]},
		"ContainerConfig":{"Env":["BUILD_TOKEN=s3cret-build"],"Cmd":["/bin/sh","-c","redis-cli -a s3cret-build ping"]}}`
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch path := strings.TrimPrefix(r.URL.Path, "/v1.47"); path {
		case "/containers/json":
			_, _ = w.Write([]byte(listed))
		case "/containers/" + withheldID + "/json", "/containers/cache/json":
			_, _ = w.Write([]byte(inspect))
		case "/images/json":
			_, _ = w.Write([]byte(`[{"Id":"sha256:img","RepoTags":["redis:7"],"Labels":{"app.webhook.secret":"s3cret-url"}}]`))
		case "/images/sha256:img/json", "/images/redis:7/json":
			_, _ = w.Write([]byte(image))
		case "/images/sha256:img/history", "/images/redis:7/history":
			_, _ = w.Write([]byte(`[{"Id":"sha256:img","CreatedBy":"/bin/sh -c #(nop)  ENV DB_PASSWORD=s3cret-history","Tags":[]}]`))
		case "/networks/net":
			_, _ = w.Write([]byte(`{"Id":"n1","Name":"net","Driver":"bridge"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
	return engine.URL
}

var withheldReads = []string{
	"/docker/containers/",
	"/docker/containers/cache",
	"/docker/containers/cache/raw",
	"/docker/containers/cache/spec",
	"/docker/images/",
	"/docker/images/redis:7",
	"/docker/images/redis:7/raw",
}

// Below system.admin a credential on a container's command line, in its
// health check, a label, an annotation or a log option, and in an image's
// command, labels or history, is withheld by the server on every read that
// carries it, as the environment's is; an administrator reads every one.
func TestEveryDockerReadWithholdsCredentialsBelowAnAdministrator(t *testing.T) {
	admin := withholdRouter(t, auth.RoleAdmin)
	seen := map[string]bool{}
	for _, path := range withheldReads {
		rec := gwDo(admin, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("admin %s: %d %s", path, rec.Code, rec.Body.String())
		}
		for _, secret := range withheldSecrets {
			if strings.Contains(rec.Body.String(), inJSON(secret)) {
				seen[secret] = true
			}
		}
	}
	for _, secret := range withheldSecrets {
		if !seen[secret] {
			t.Errorf("no read gave an administrator %q: the engine does not hold what this test checks", secret)
		}
	}

	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		reader := withholdRouter(t, role)
		for _, path := range withheldReads {
			rec := gwDo(reader, http.MethodGet, path, "")
			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s: %d %s", role, path, rec.Code, rec.Body.String())
			}
			for _, secret := range withheldSecrets {
				if strings.Contains(rec.Body.String(), inJSON(secret)) {
					t.Errorf("%s %s holds %q:\n%s", role, path, secret, rec.Body.String())
				}
			}
			// What carries no credential is read as it is.
			if strings.HasPrefix(path, "/docker/containers/") && !strings.HasSuffix(path, "/spec") {
				for _, kept := range []string{"Example Team", "--port", "6379", "splunk.example.test"} {
					if path != "/docker/containers/cache/raw" && kept == "splunk.example.test" {
						continue
					}
					if !strings.Contains(rec.Body.String(), kept) {
						t.Errorf("%s %s lost %q:\n%s", role, path, kept, rec.Body.String())
					}
				}
			}
		}
	}
}

// The detail's fields are each read, and the mask is what stands in place
// of each credential, so the page can say it was withheld.
func TestTheDetailBelowAnAdministratorShowsTheMaskInPlace(t *testing.T) {
	reader := withholdRouter(t, auth.RoleReadOnly)
	var detail dockerx.ContainerDetail
	rec := gwDo(reader, http.MethodGet, "/docker/containers/cache", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	mask := dockerx.RedactedEnvValue
	if detail.Command != "redis-server --requirepass "+mask+" --port 6379" {
		t.Errorf("command = %q", detail.Command)
	}
	if got := strings.Join(detail.Args, " "); got != "redis-server --requirepass "+mask+" --port 6379" {
		t.Errorf("args = %q", got)
	}
	if got := strings.Join(detail.Entrypoint, " "); got != "docker-entrypoint.sh --token="+mask {
		t.Errorf("entrypoint = %q", got)
	}
	if detail.Labels["traefik.http.middlewares.auth.basicauth.users"] != mask ||
		detail.Labels["app.upstream"] != "https://svc:"+mask+"@upstream.example.test" ||
		detail.Labels["com.docker.compose.project"] != "shop" {
		t.Errorf("labels = %v", detail.Labels)
	}

	var raw map[string]any
	rec = gwDo(reader, http.MethodGet, "/docker/containers/cache/raw", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	check := raw["Config"].(map[string]any)["Healthcheck"].(map[string]any)["Test"].([]any)
	if check[1] != "redis-cli -a "+mask+" ping" {
		t.Errorf("health check = %v", check)
	}
	host := raw["HostConfig"].(map[string]any)
	logging := host["LogConfig"].(map[string]any)["Config"].(map[string]any)
	if logging["splunk-token"] != mask || logging["splunk-url"] != "https://splunk.example.test" {
		t.Errorf("log options = %v", logging)
	}
	if annotations := host["Annotations"].(map[string]any); annotations["app.token"] != mask {
		t.Errorf("annotations = %v", annotations)
	}

	var spec dockerx.ContainerSpec
	rec = gwDo(reader, http.MethodGet, "/docker/containers/cache/spec", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
		t.Fatal(err)
	}
	if field := dockerx.MaskedField(&spec); field == "" {
		t.Fatalf("the spec read back holds no mask: %s", rec.Body.String())
	}
}

// The live listing is one value every reader's socket is sent: a reader
// below system.admin gets a copy with the credentials withheld, and an
// administrator on the same feed still reads them.
func TestTheContainerStreamWithholdsCredentialsBelowAnAdministrator(t *testing.T) {
	s := testServer(t)
	original := s.modules.docker
	s.modules.docker = dockerx.New(withholdEngine(t))
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	srv := httptest.NewServer(s.Routes())
	t.Cleanup(srv.Close)
	first := func(cookie string) string {
		t.Helper()
		url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/docker/containers/stream"
		conn, resp, err := websocket.DefaultDialer.Dial(url, http.Header{"Cookie": {cookie}})
		if err != nil {
			status := 0
			if resp != nil {
				status = resp.StatusCode
			}
			t.Fatalf("could not open the stream (%d): %v", status, err)
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		for {
			kind, data := readFrame(t, conn)
			if kind == "containers" {
				return string(data)
			}
		}
	}
	reader := first(signInAs(t, s, "stream-reader", auth.RoleReadOnly))
	if !strings.Contains(reader, "--port 6379") || !strings.Contains(reader, inJSON(dockerx.RedactedEnvValue)) {
		t.Fatalf("reader's listing = %s", reader)
	}
	admin := first(signIn(t, s))
	for _, secret := range []string{"s3cret-requirepass", "$apr1$label", "s3cret-url"} {
		if strings.Contains(reader, inJSON(secret)) {
			t.Errorf("the reader's listing holds %q", secret)
		}
		if !strings.Contains(admin, inJSON(secret)) {
			t.Errorf("the administrator's listing lost %q: %s", secret, admin)
		}
	}
}

// inJSON is s as it appears inside a JSON string.
func inJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b[1 : len(b)-1])
}

// The ports page and its history name each socket's owner by its command
// line, read below system.admin as the processes page reads it.
func TestAPortsOwnerCommandLineIsWithheldBelowAnAdministrator(t *testing.T) {
	read := func(role auth.Role) string {
		listeners := []proxysvc.Listener{{Port: 8080, Cmdline: "/usr/bin/app --api-key s3cret-port --port 8080"}}
		withholdListenerCmdlines(specRequest(t, role), listeners)
		return listeners[0].Cmdline
	}
	if got := read(auth.RoleAdmin); got != "/usr/bin/app --api-key s3cret-port --port 8080" {
		t.Fatalf("administrator's owner = %q", got)
	}
	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		if got := read(role); got != "/usr/bin/app --api-key "+dockerx.RedactedEnvValue+" --port 8080" {
			t.Fatalf("%s owner = %q", role, got)
		}
	}
}

func TestContainerSummaryKeepsOnlySafeProductLabels(t *testing.T) {
	_, router := ownStackRouterAs(t, t.TempDir(), auth.RoleReadOnly, func(*Server) []ownStackContainer {
		return []ownStackContainer{{
			ID: "db", Name: "shop-db-1", Image: "app:1", Project: "shop", Service: "db", Mounts: []string{"/private/mount"},
			Labels: map[string]string{
				"org.opencontainers.image.title":  "postgres",
				"org.opencontainers.image.source": "https://user:private-password@example.org/shop",
				"private.token":                   "private-token",
			},
		}}
	})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/docker/containers/?view=summary", nil))
	var out []dockerx.Container
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || len(out) != 1 {
		t.Fatalf("summary: %d %s", rec.Code, rec.Body.String())
	}
	got := out[0]
	if got.Name != "shop-db-1" || got.Image != "app:1" || got.State != "running" || got.ComposeStack != "shop" || got.ComposeSvc != "db" ||
		got.Labels["org.opencontainers.image.title"] != "postgres" || len(got.Labels) != 2 || strings.Contains(rec.Body.String(), "private") ||
		strings.Contains(rec.Body.String(), `"command"`) {
		t.Fatalf("unexpected summary: %s", rec.Body.String())
	}
}
