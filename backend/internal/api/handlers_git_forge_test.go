package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/forgex"
)

func TestGitForgeChecksTheConnectionBeforeUsingOrReplacingIt(t *testing.T) {
	c, _, _, repo := gitFixture(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/base/api/v1/user":
			fmt.Fprint(w, `{"login":"ada"}`)
		case "/base/api/v1/repos/acme/app":
			fmt.Fprint(w, `{"default_branch":"stable"}`)
		default:
			t.Errorf("unexpected provider request: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer provider.Close()
	const root = "/api/v1/git/forge/"
	status := func() forgex.Config {
		t.Helper()
		w := c.do(http.MethodGet, gitPath(root, repo), "", nil)
		var got forgex.Config
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Revision == "" || strings.Contains(w.Body.String(), "token") {
			t.Fatalf("status = %d %s", w.Code, w.Body.String())
		}
		return got
	}
	empty := status()
	body := fmt.Sprintf(`{"kind":"gitea","url":%q,"project":"acme/app","token":"test-token"}`, provider.URL+"/base")
	w := c.do(http.MethodPost, gitPath(root+"account", repo, "expectedAccount", empty.Revision), body, nil)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "test-token") {
		t.Fatalf("setup = %d %s", w.Code, w.Body.String())
	}
	old := status()
	if !old.Configured || old.Kind != "gitea" || old.URL != provider.URL+"/base" || old.Project != "acme/app" || old.Login != "ada" || old.DefaultBranch != "stable" {
		t.Fatalf("connection = %+v", old)
	}
	// A client without a revision can still connect. Even replacing the token
	// under the same name must invalidate the first client's confirmation.
	w = c.do(http.MethodPost, gitPath(root+"account", repo), strings.Replace(body, "test-token", "replacement", 1), nil)
	if w.Code != http.StatusOK {
		t.Fatalf("legacy setup = %d %s", w.Code, w.Body.String())
	}
	current := status()
	before := calls.Load()
	for _, action := range []struct{ route, body string }{
		{"account", body},
		{"disconnect", "{}"},
		{"requests/7/action", `{"action":"approve","sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`},
	} {
		w := c.do(http.MethodPost, gitPath(root+action.route, repo, "expectedAccount", old.Revision), action.body, nil)
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "forge_account_changed") {
			t.Fatalf("stale %s = %d %s", action.route, w.Code, w.Body.String())
		}
	}
	if calls.Load() != before || status() != current {
		t.Fatal("a stale action contacted the provider or changed the connection")
	}
	w = c.do(http.MethodPost, gitPath(root+"disconnect", repo, "expectedAccount", current.Revision), "{}", nil)
	if w.Code != http.StatusOK || status().Configured {
		t.Fatalf("disconnect = %d %s", w.Code, w.Body.String())
	}
}
