package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// A run that wrote nothing still has a log. Only a client asking for log=false
// should see the field left out, whether it reads one project or a list.
func TestProjectReadsIncludeRunLogsUnlessAskedOtherwise(t *testing.T) {
	b := newKeyBench(t)
	ids, latest := map[string]int64{}, map[string]int64{}
	logs := map[string]string{"alpha": "built alpha", "beta": ""}
	for i, name := range []string{"alpha", "beta", "quiet"} {
		id, _ := seedDeployment(t, b.s, name)
		ids[name] = id
		if name == "quiet" {
			continue
		}
		// An immediate retry can start in the very same second. A later
		// insertion with an earlier timestamp must not displace it either.
		for _, attempt := range []struct {
			started     int
			status, log string
		}{
			{100, "failed", "earlier attempt"},
			{100, "running", logs[name]},
			{99, "failed", "older start"},
		} {
			result, err := b.s.Store.DB.Exec(`INSERT INTO deploy_runs(project_id, started_at, status, trigger, actor, log) VALUES(?,?,?,?,?,?)`,
				id, attempt.started, attempt.status, "manual", name, attempt.log)
			if err != nil {
				t.Fatal(err)
			}
			if attempt.status == "running" {
				latest[name], err = result.LastInsertId()
				if err != nil {
					t.Fatal(err)
				}
			}
		}
		for v := range i + 1 {
			if _, err := b.s.Store.DB.Exec(`INSERT INTO deploy_env(project_id, key, value_enc, updated_at) VALUES(?,?,'sealed',1)`, id, fmt.Sprintf("KEY_%d", v)); err != nil {
				t.Fatal(err)
			}
		}
	}
	store := b.s.modules.deployStore
	if _, err := store.Archive(t.Context(), ids["beta"]); err != nil {
		t.Fatal(err)
	}

	// Omitting the field on the wire must also save the store from loading
	// the output on either of the dashboard's polling paths.
	facts, err := store.LastRunFacts(t.Context(), ids["alpha"])
	if err != nil || facts == nil || facts.ID != latest["alpha"] || facts.Log != "" {
		t.Fatalf("last run without output: %+v, %v", facts, err)
	}
	projects, err := store.List(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range projects {
		if p.LastRun != nil && p.LastRun.Log != "" {
			t.Fatalf("project list loaded %s's log", p.Name)
		}
	}

	type run struct {
		ID, ProjectID int64
		Status        string
		Log           json.RawMessage
	}
	type project struct {
		ID            int64
		Name, HookURL string
		EnvVarCount   int
		LastRun       *run
	}
	assistant := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.RemoteAddr = "127.0.0.1:5555"
		person := &httpx.Principal{Kind: "session", User: b.admin, Role: auth.RoleAdmin}
		w := httptest.NewRecorder()
		b.h.ServeHTTP(w, req.WithContext(httpx.WithAssistant(req.Context(), person)))
		return w
	}
	for _, reader := range []struct {
		who  string
		read func(string) *httptest.ResponseRecorder
	}{
		{"session", func(path string) *httptest.ResponseRecorder { return b.inSession(http.MethodGet, path, nil) }},
		{"API key", func(path string) *httptest.ResponseRecorder { return b.call(b.ordinary, http.MethodGet, path, nil) }},
		{"deploy key", func(path string) *httptest.ResponseRecorder { return b.call(b.deploy, http.MethodGet, path, nil) }},
		{"assistant", assistant},
	} {
		for _, query := range []string{"", "log=false", "log=true"} {
			name := query
			if name == "" {
				name = "default"
			}
			t.Run(reader.who+"/"+name, func(t *testing.T) {
				read := func(path string, into any) {
					t.Helper()
					w := reader.read("/api/v1/deploy/" + path)
					if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), into) != nil {
						t.Fatalf("GET %s: %d %s", path, w.Code, w.Body)
					}
				}
				check := func(p project) {
					t.Helper()
					count := map[string]int{"alpha": 1, "beta": 2}[p.Name]
					if p.ID == 0 || p.ID != ids[p.Name] || p.EnvVarCount != count {
						t.Fatalf("unexpected project: %+v", p)
					}
					if p.Name == "quiet" {
						if p.LastRun != nil {
							t.Fatalf("project that never ran: %+v", p.LastRun)
						}
						return
					}
					last := p.LastRun
					if last == nil || last.ID != latest[p.Name] || last.ProjectID != p.ID || last.Status != "running" {
						t.Fatalf("%s: wrong last run: %+v", p.Name, last)
					}
					want := ""
					if query != "log=false" {
						want = fmt.Sprintf("%q", logs[p.Name])
					}
					if string(last.Log) != want {
						t.Fatalf("%s: raw lastRun.log = %q, want %q", p.Name, last.Log, want)
					}
				}
				var list []project
				read("?"+query, &list)
				if len(list) != len(ids) {
					t.Fatalf("project list: %+v", list)
				}
				for _, p := range list {
					check(p)
				}
				var archived []project
				read("?view=archived&"+query, &archived)
				if len(archived) != 1 || archived[0].Name != "beta" {
					t.Fatalf("archive: %+v", archived)
				}
				check(archived[0])
				var one struct{ Project project }
				read(fmt.Sprintf("%d?%s", ids["alpha"], query), &one)
				check(one.Project)
				if one.Project.HookURL == "" {
					t.Fatal("missing hook URL")
				}
			})
		}
	}

	var page struct{ Runs []run }
	w := b.inSession(http.MethodGet, fmt.Sprintf("/api/v1/deploy/%d/runs?limit=1", ids["alpha"]), nil)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Runs) != 1 ||
		page.Runs[0].ID != latest["alpha"] || string(page.Runs[0].Log) != `"built alpha"` {
		t.Fatalf("legacy history must start with the same run and include its log: %d %s", w.Code, w.Body)
	}
	for _, path := range []string{"?log=no", "?view=archived&log=", fmt.Sprintf("%d?log=true&log=false", ids["alpha"])} {
		if w := b.inSession(http.MethodGet, "/api/v1/deploy/"+path, nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want a refusal: %s", path, w.Code, w.Body)
		}
	}
}
