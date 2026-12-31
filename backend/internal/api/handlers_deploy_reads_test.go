package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// A page polls a project and reads its last run without the log, which is most
// of the answer. A key's script goes on being answered with it, and each
// project in the list keeps its own run and its own count of variables.
func TestALastRunsLogIsForKeysAndNotForTheBrowser(t *testing.T) {
	b := newKeyBench(t)
	ids := map[string]int64{}
	for i, name := range []string{"alpha", "beta", "quiet"} {
		id, _ := seedDeployment(t, b.s, name)
		ids[name] = id
		if name == "quiet" {
			continue
		}
		for run := range 2 {
			if _, err := b.s.Store.DB.Exec(`INSERT INTO deploy_runs(project_id, started_at, status, trigger, actor, log) VALUES(?,?,?,?,?,?)`,
				id, 100+run, "success", "manual", fmt.Sprintf("%s-%d", name, run), "built "+name); err != nil {
				t.Fatal(err)
			}
		}
		for v := range i + 1 {
			if _, err := b.s.Store.DB.Exec(`INSERT INTO deploy_env(project_id, key, value_enc, updated_at) VALUES(?,?,'sealed',1)`, id, fmt.Sprintf("KEY_%d", v)); err != nil {
				t.Fatal(err)
			}
		}
	}
	check := func(who string, p *deploy.Project, log bool) {
		t.Helper()
		if p.Name == "quiet" {
			if p.LastRun != nil || p.EnvVarCount != 0 {
				t.Fatalf("%s: a project that never ran: %+v", who, p)
			}
			return
		}
		want := ""
		if log {
			want = "built " + p.Name
		}
		count := map[string]int{"alpha": 1, "beta": 2}[p.Name]
		if p.LastRun == nil || p.LastRun.ProjectID != p.ID || p.LastRun.Actor != p.Name+"-1" || p.LastRun.Log != want || p.EnvVarCount != count {
			t.Fatalf("%s: %s: %+v, last run %+v", who, p.Name, p, p.LastRun)
		}
	}
	for _, reader := range []struct {
		who  string
		log  bool
		read func(path string) []byte
	}{
		{"a session", false, func(path string) []byte { return b.inSession(http.MethodGet, path, nil).Body.Bytes() }},
		{"a key", true, func(path string) []byte { return b.call(b.ordinary, http.MethodGet, path, nil).Body.Bytes() }},
	} {
		var list []*deploy.Project
		if raw := reader.read("/api/v1/deploy/"); json.Unmarshal(raw, &list) != nil || len(list) != len(ids) {
			t.Fatalf("%s: the list: %s", reader.who, raw)
		}
		for _, p := range list {
			check(reader.who+"'s list", p, reader.log)
		}
		var one struct {
			Project *deploy.Project `json:"project"`
		}
		if raw := reader.read(fmt.Sprintf("/api/v1/deploy/%d", ids["alpha"])); json.Unmarshal(raw, &one) != nil || one.Project == nil {
			t.Fatalf("%s: the project: %s", reader.who, raw)
		} else if check(reader.who, one.Project, reader.log); one.Project.HookURL == "" {
			t.Fatalf("%s: the project's hook: %+v", reader.who, one.Project)
		}
	}
}
