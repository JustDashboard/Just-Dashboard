package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

const replacedID = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"

// replacedEngine is a daemon holding one running container with settings no
// request can carry (seccomp off, a ulimit), a name on its network, a stop
// timeout, and a link no spec can say; it records every change asked of it.
type replacedEngine struct {
	mu      sync.Mutex
	renamed bool
	calls   []string
	bodies  map[string]string
	// byName counts the reads of the container by its name before it is
	// set aside (after, the name is free and the replacement checks so).
	byName int
	// stopped is the container exited rather than running.
	stopped bool
}

func (e *replacedEngine) body(path string) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.bodies[path]
}

func replacementRouter(t *testing.T, role auth.Role) (http.Handler, *replacedEngine) {
	t.Helper()
	s, router := gatewayRouter(t, role, false)
	e := &replacedEngine{bodies: map[string]string{}}
	inspect := `{"Id":"` + replacedID + `","Name":"/web","Image":"sha256:img",
		"State":{"Status":"running","Running":true},
		"Config":{"Image":"alpine:3.20","StopTimeout":30,"Labels":{}},
		"HostConfig":{"NetworkMode":"net","Memory":67108864,"SecurityOpt":["seccomp=unconfined"],
			"Ulimits":[{"Name":"nofile","Soft":1024,"Hard":4096}],"Links":["/db:/web/db"],"RestartPolicy":{"Name":"unless-stopped"}},
		"NetworkSettings":{"Networks":{"net":{"Aliases":["api"],"NetworkID":"n1"}}},"Mounts":[]}`
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		body, _ := io.ReadAll(r.Body)
		e.mu.Lock()
		defer e.mu.Unlock()
		if r.Method != http.MethodGet {
			e.calls = append(e.calls, r.Method+" "+path+"?"+r.URL.RawQuery)
			e.bodies[path] = string(body)
		} else if path == "/containers/web/json" && !e.renamed {
			e.byName++
		}
		switch {
		case r.Method == http.MethodGet && (path == "/containers/"+replacedID+"/json" || (path == "/containers/web/json" && !e.renamed)):
			if e.stopped {
				_, _ = w.Write([]byte(strings.Replace(inspect, `"Status":"running","Running":true`, `"Status":"exited","Running":false`, 1)))
				return
			}
			_, _ = w.Write([]byte(inspect))
		case r.Method == http.MethodGet && (path == "/images/sha256:img/json" || path == "/images/alpine:3.21/json" || path == "/images/alpine:3.20/json"):
			_, _ = w.Write([]byte(`{"Id":"sha256:img","Config":{}}`))
		case r.Method == http.MethodGet && path == "/networks/net":
			_, _ = w.Write([]byte(`{"Id":"n1","Name":"net","Driver":"bridge"}`))
		case path == "/containers/"+replacedID+"/rename":
			e.renamed = true
			w.WriteHeader(http.StatusNoContent)
		case path == "/containers/"+replacedID+"/stop", path == "/containers/new/start":
			w.WriteHeader(http.StatusNoContent)
		case path == "/images/create":
			_, _ = w.Write([]byte(`{"status":"Image is up to date for alpine:3.20"}`))
		case path == "/containers/create":
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"Id":"new","Warnings":[]}`))
		case r.Method == http.MethodDelete && path == "/containers/"+replacedID:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
	original := s.modules.docker
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router, e
}

// The editor reads a container back as its replacement, previews the edit
// as that replacement, and is told what it cannot keep; the replacement then
// keeps what no request can carry exactly as the container had it.
func TestAReplacementKeepsWhatTheContainerHadAndSaysWhatItCannot(t *testing.T) {
	router, engine := replacementRouter(t, auth.RoleAdmin)

	rec := gwDo(router, http.MethodGet, "/docker/containers/web/spec", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("spec: %d %s", rec.Code, rec.Body.String())
	}
	var read map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &read); err != nil {
		t.Fatal(err)
	}
	if got, _ := json.Marshal(read["networkEndpoints"]); string(got) != `{"net":{"aliases":["api"]}}` {
		t.Fatalf("networkEndpoints = %s", got)
	}
	for _, serverOnly := range []string{"Kept", "Ulimits", "kept", "ulimits"} {
		if _, ok := read[serverOnly]; ok {
			t.Fatalf("the spec shows the server-only %s: %s", serverOnly, rec.Body.String())
		}
	}

	// The edit the editor sends back: a new tag, nothing else.
	read["image"] = "alpine:3.21"
	edited, _ := json.Marshal(read)

	plain := gwDo(router, http.MethodPost, "/docker/containers/preview", string(edited))
	var plainOut map[string]any
	_ = json.Unmarshal(plain.Body.Bytes(), &plainOut)
	if _, ok := plainOut["dropped"]; ok || strings.Contains(plain.Body.String(), "seccomp") {
		t.Fatalf("a preview that replaces nothing = %s", plain.Body.String())
	}
	preview := gwDo(router, http.MethodPost, "/docker/containers/preview?replacing=web", string(edited))
	var out struct {
		Run, Compose string
		Dropped      []string
	}
	if err := json.Unmarshal(preview.Body.Bytes(), &out); err != nil || preview.Code != http.StatusOK {
		t.Fatalf("preview: %d %s", preview.Code, preview.Body.String())
	}
	if !slices.Equal(out.Dropped, []string{"the link to the container db"}) {
		t.Fatalf("dropped = %q", out.Dropped)
	}
	for _, want := range []string{"--security-opt seccomp=unconfined", "--ulimit nofile=1024:4096", "--network name=net,alias=api", "--stop-timeout 30", "alpine:3.21"} {
		if !strings.Contains(out.Run, want) {
			t.Fatalf("run lacks %q:\n%s", want, out.Run)
		}
	}
	if missing := gwDo(router, http.MethodPost, "/docker/containers/preview?replacing=gone", string(edited)); missing.Code != http.StatusNotFound {
		t.Fatalf("replacing a container that is not there: %d %s", missing.Code, missing.Body.String())
	}

	rec = gwDo(router, http.MethodPost, "/docker/containers/web/recreate", `{"spec":`+string(edited)+`}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("recreate: %d %s", rec.Code, rec.Body.String())
	}
	var result dockerx.CreateResult
	_ = json.Unmarshal(rec.Body.Bytes(), &result)
	if !slices.Contains(result.Warnings, "The replacement could not keep the link to the container db.") {
		t.Fatalf("warnings = %q", result.Warnings)
	}
	var created struct {
		Image      string
		HostConfig struct {
			SecurityOpt []string
			Ulimits     []struct{ Name string }
		}
		NetworkingConfig struct {
			EndpointsConfig map[string]struct{ Aliases []string }
		}
	}
	if err := json.Unmarshal([]byte(engine.body("/containers/create")), &created); err != nil {
		t.Fatal(err)
	}
	if created.Image != "alpine:3.21" || !slices.Equal(created.HostConfig.SecurityOpt, []string{"seccomp=unconfined"}) ||
		len(created.HostConfig.Ulimits) != 1 || !slices.Equal(created.NetworkingConfig.EndpointsConfig["net"].Aliases, []string{"api"}) {
		t.Fatalf("created = %s", engine.body("/containers/create"))
	}
	engine.mu.Lock()
	calls := slices.Clone(engine.calls)
	engine.mu.Unlock()
	// Stopped with the minute it asked for, not Recreate's own ten seconds.
	if !slices.Contains(calls, "POST /containers/"+replacedID+"/stop?t=30") {
		t.Fatalf("calls = %q", calls)
	}
}

// A spec read back below system.admin shows a mask in place of each
// credential, in its environment, its command line, its health check, its
// labels and its log options; sent back, it would replace the container's
// real value, and the old container goes with the replacement. It is refused
// before anything is changed.
func TestAReplacementRefusesTheMaskForAValue(t *testing.T) {
	router, engine := replacementRouter(t, auth.RoleAdmin)
	mask := dockerx.RedactedEnvValue
	for field, names := range map[string]string{
		`"env":[{"name":"DB_PASSWORD","value":"` + mask + `"}]`:                                   "DB_PASSWORD",
		`"command":["redis-server","--requirepass","` + mask + `"]`:                               "The command",
		`"entrypoint":["/entry.sh","--token=` + mask + `"]`:                                       "The entrypoint",
		`"health":{"test":["CMD-SHELL","redis-cli -a ` + mask + ` ping"]}`:                        "The health check",
		`"labels":[{"name":"traefik.http.middlewares.a.basicauth.users","value":"` + mask + `"}]`: "Label traefik.http.middlewares.a.basicauth.users",
		`"logging":{"driver":"splunk","options":{"splunk-token":"` + mask + `"}}`:                 "Log option splunk-token",
	} {
		spec := `{"spec":{"name":"web","image":"alpine:3.21","limits":{},"networks":["net"],` + field + `}}`
		rec := gwDo(router, http.MethodPost, "/docker/containers/web/recreate", spec)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), names) {
			t.Fatalf("recreate with a mask in %s: %d %s", names, rec.Code, rec.Body.String())
		}
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if len(engine.calls) != 0 {
		t.Fatalf("the container was touched: %q", engine.calls)
	}
}

// A replacement that keeps what widens the container's reach of the host is
// an administrator's, as creating it was.
func TestAuthoriseSpecGatesKeptHostAccessAndGPUs(t *testing.T) {
	s := testServer(t)
	for name, spec := range map[string]dockerx.ContainerSpec{
		"seccomp off":  {Image: "alpine", Kept: &dockerx.KeptSettings{SecurityOpt: []string{"seccomp=unconfined"}}},
		"host PIDs":    {Image: "alpine", Kept: &dockerx.KeptSettings{PidMode: "host"}},
		"a runtime":    {Image: "alpine", Kept: &dockerx.KeptSettings{Runtime: "nvidia"}},
		"the GPUs":     {Image: "alpine", GPUs: &dockerx.GPURequest{Count: -1}},
		"extra groups": {Image: "alpine", Kept: &dockerx.KeptSettings{GroupAdd: []string{"999"}}},
	} {
		if err := s.authoriseSpec(specRequest(t, auth.RoleLimited), &spec); err == nil || !strings.Contains(err.Error(), "administrator") {
			t.Errorf("%s: %v", name, err)
		}
		if err := s.authoriseSpec(specRequest(t, auth.RoleAdmin), &spec); err != nil {
			t.Errorf("%s for an administrator: %v", name, err)
		}
	}
	narrowing := dockerx.ContainerSpec{Image: "alpine", Kept: &dockerx.KeptSettings{SecurityOpt: []string{"no-new-privileges"}, IpcMode: "shareable"}}
	if err := s.authoriseSpec(specRequest(t, auth.RoleLimited), &narrowing); err != nil {
		t.Fatalf("what narrows or shares nothing of the host: %v", err)
	}
}

// A replacement asked for by name reads and replaces the one container the
// name resolved to first: the name is looked up once, so a rename in between
// cannot make it replace one container with another's settings.
func TestAReplacementByNameResolvesTheNameOnce(t *testing.T) {
	router, engine := replacementRouter(t, auth.RoleAdmin)
	rec := gwDo(router, http.MethodPost, "/docker/containers/web/recreate", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("recreate: %d %s", rec.Code, rec.Body.String())
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.byName != 1 || !slices.Contains(engine.calls, "POST /containers/"+replacedID+"/stop?t=30") {
		t.Fatalf("read by name %d times; calls %q", engine.byName, engine.calls)
	}
}

// The Docker page's replacement changes a container and not whether it runs:
// a stopped one is read back as not starting, replaced, and left created,
// with nothing to stop. Asked for without an edit (Update), the same.
func TestAReplacementOfAStoppedContainerLeavesItStopped(t *testing.T) {
	for _, body := range []string{"", `{"pullLatest":true}`, "edited"} {
		router, engine := replacementRouter(t, auth.RoleAdmin)
		engine.stopped = true
		read := gwDo(router, http.MethodGet, "/docker/containers/web/spec", "")
		if read.Code != http.StatusOK || !strings.Contains(read.Body.String(), `"start":false`) {
			t.Fatalf("spec: %d %s", read.Code, read.Body.String())
		}
		if body == "edited" {
			body = `{"spec":` + strings.Replace(read.Body.String(), `"image":"alpine:3.20"`, `"image":"alpine:3.21"`, 1) + `}`
		}
		rec := gwDo(router, http.MethodPost, "/docker/containers/web/recreate", body)
		var result dockerx.CreateResult
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || rec.Code != http.StatusOK || result.Started {
			t.Fatalf("%s: %d %s", body, rec.Code, rec.Body.String())
		}
		engine.mu.Lock()
		calls := strings.Join(engine.calls, "\n")
		engine.mu.Unlock()
		if strings.Contains(calls, "/start") || strings.Contains(calls, "/stop") || !strings.Contains(calls, "POST /containers/create") {
			t.Fatalf("%s: calls %s", body, calls)
		}
	}
}
