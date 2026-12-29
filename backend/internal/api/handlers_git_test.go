package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/ghx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/gitx"
)

// gitFixture is a server whose git roots hold one real repository with a
// commit, so the routes can be driven end to end rather than against a mock
// that would pass while the argv was wrong.
func gitFixture(t *testing.T) (*client, *Server, string, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	c, s := newClient(t)
	root := t.TempDir()
	repo := filepath.Join(root, "project")
	if err := os.Mkdir(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = append(os.Environ(),
			"GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@e",
			"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@e")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	git("init", "-q", "-b", "main")
	git("config", "user.name", "t")
	git("config", "user.email", "t@e")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	git("add", "-A")
	git("commit", "-qm", "first")
	s.modules.git = gitx.New([]string{root})
	return c, s, root, repo
}

func gitPath(base, repo string, extra ...string) string {
	q := url.Values{"path": {repo}}
	for i := 0; i+1 < len(extra); i += 2 {
		q.Set(extra[i], extra[i+1])
	}
	return base + "?" + q.Encode()
}

// Every read route answers for a repository inside the roots.
func TestGitReadRoutesAnswer(t *testing.T) {
	c, _, _, repo := gitFixture(t)
	if err := os.WriteFile(filepath.Join(repo, "café.txt"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/api/v1/git/status", "/api/v1/git/log", "/api/v1/git/branches", "/api/v1/git/tags",
		"/api/v1/git/stashes", "/api/v1/git/remotes", "/api/v1/git/graph", "/api/v1/git/diff",
	} {
		t.Run(path, func(t *testing.T) {
			w := c.do(http.MethodGet, gitPath(path, repo), "", nil)
			if w.Code != http.StatusOK {
				t.Fatalf("got %d: %s", w.Code, strings.TrimSpace(w.Body.String()))
			}
		})
	}
	w := c.do(http.MethodGet, gitPath("/api/v1/git/status", repo), "", nil)
	var st gitx.Status
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if len(st.Files) != 1 || st.Files[0].Path != "café.txt" || st.Identity.Name != "t" {
		t.Fatalf("status = %+v", st)
	}
	w = c.do(http.MethodGet, gitPath("/api/v1/git/commit", repo, "ref", "HEAD"), "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"changes"`) {
		t.Fatalf("commit detail = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodGet, "/api/v1/git/roots", "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"roots"`) {
		t.Fatalf("roots = %d %s", w.Code, w.Body.String())
	}
}

// The roots are the boundary: a real repository outside them is refused on
// every route, reads included.
func TestGitRoutesRefuseARepositoryOutsideTheRoots(t *testing.T) {
	c, _, _, _ := gitFixture(t)
	outside := t.TempDir()
	if err := os.Mkdir(filepath.Join(outside, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	w := c.do(http.MethodGet, gitPath("/api/v1/git/status", outside), "", nil)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "outside_roots") {
		t.Fatalf("status outside the roots = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, "/api/v1/git/init", `{"path":"`+outside+`"}`, nil)
	if w.Code != http.StatusForbidden {
		t.Fatalf("init outside the roots = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, "/api/v1/git/clone",
		`{"url":"https://example.invalid/r.git","parent":"`+outside+`"}`, nil)
	if w.Code != http.StatusForbidden {
		t.Fatalf("clone outside the roots = %d %s", w.Code, w.Body.String())
	}
}

// Git mutations keep their destructive capability but use ordinary confirmation.
func TestGitDestructiveRoutesDoNotRequirePhrases(t *testing.T) {
	c, _, _, repo := gitFixture(t)
	actions := []struct{ path, body string }{
		{"/api/v1/git/discard", `{"file":"a.txt"}`},
		{"/api/v1/git/reset", `{"ref":"HEAD","hard":true}`},
		{"/api/v1/git/stash/drop", `{"index":0}`},
		{"/api/v1/git/pull/discard", ``},
	}
	for _, tc := range actions {
		w := c.do(http.MethodPost, gitPath(tc.path, repo), tc.body, nil)
		if strings.Contains(w.Body.String(), "confirmation") {
			t.Errorf("%s asked for a phrase: %d %s", tc.path, w.Code, w.Body.String())
		}
	}
	// A mixed reset moves the pointer and leaves the tree alone: no phrase.
	w := c.do(http.MethodPost, gitPath("/api/v1/git/reset", repo), `{"ref":"HEAD","hard":false}`, nil)
	if strings.Contains(w.Body.String(), "confirmation") {
		t.Errorf("a mixed reset asked for a phrase: %s", w.Body.String())
	}
	for _, tc := range []struct{ path, body string }{
		{"/api/v1/git/branch/delete", `{"ref":"nope"}`},
		{"/api/v1/git/tag/delete", `{"name":"nope"}`},
		{"/api/v1/git/remote/delete", `{"name":"nope"}`},
		{"/api/v1/git/branch/delete-remote", `{"remote":"origin","ref":"nope"}`},
		{"/api/v1/git/match-remote", `{}`},
	} {
		w := c.do(http.MethodPost, gitPath(tc.path, repo), tc.body, nil)
		if strings.Contains(w.Body.String(), "confirmation") {
			t.Errorf("%s asked for a phrase, but the commits survive: %s", tc.path, w.Body.String())
		}
	}
}

// A readonly account reads and does nothing else; limited controls but cannot
// destroy. The UI hiding a button is only an affordance.
func TestGitRoutesHonourCapabilities(t *testing.T) {
	c, s, _, repo := gitFixture(t)
	readonly := &client{t: t, h: c.h, cookie: signInAs(t, s, "reader", auth.RoleReadOnly)}
	if w := readonly.do(http.MethodGet, gitPath("/api/v1/git/log", repo), "", nil); w.Code != http.StatusOK {
		t.Fatalf("readonly log = %d", w.Code)
	}
	for _, path := range []string{
		"/api/v1/git/fetch", "/api/v1/git/stage", "/api/v1/git/commit", "/api/v1/git/tag",
		"/api/v1/git/merge", "/api/v1/git/identity", "/api/v1/git/clone", "/api/v1/git/init",
		"/api/v1/git/pull/stash", "/api/v1/git/pull/own",
	} {
		if w := readonly.do(http.MethodPost, gitPath(path, repo), `{}`, nil); w.Code != http.StatusForbidden {
			t.Errorf("readonly %s = %d, want 403", path, w.Code)
		}
	}
	limited := &client{t: t, h: c.h, cookie: signInAs(t, s, "limited", auth.RoleLimited)}
	for _, path := range []string{
		"/api/v1/git/discard", "/api/v1/git/reset", "/api/v1/git/stash/drop",
		"/api/v1/git/branch/delete", "/api/v1/git/tag/delete", "/api/v1/git/remote/delete",
		"/api/v1/git/pull/discard", "/api/v1/git/match-remote",
	} {
		if w := limited.do(http.MethodPost, gitPath(path, repo), `{}`, nil); w.Code != http.StatusForbidden {
			t.Errorf("limited %s = %d, want 403", path, w.Code)
		}
	}
}

// A pull refused for local work answers with the files in the way rather
// than with git's paragraph, so the page can offer stash or discard; stashing
// then lets the same pull through.
func TestGitPullBlockedAnswersWithTheFilesInTheWay(t *testing.T) {
	c, _, root, repo := gitFixture(t)
	source := filepath.Join(root, "source")
	run := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@e",
			"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@e")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run(root, "clone", "-q", repo, source)
	if err := os.WriteFile(filepath.Join(source, "a.txt"), []byte("remote\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(source, "commit", "-qam", "remote edit")
	run(repo, "remote", "add", "origin", source)
	run(repo, "fetch", "-q", "origin")
	run(repo, "branch", "-q", "--set-upstream-to=origin/main")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("local\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	w := c.do(http.MethodPost, gitPath("/api/v1/git/pull", repo), "", nil)
	var refused struct {
		Error   struct{ Code string }
		Blocked struct{ Changed []string }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &refused); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusConflict || refused.Error.Code != "pull_blocked" ||
		len(refused.Blocked.Changed) != 1 || refused.Blocked.Changed[0] != "a.txt" {
		t.Fatalf("pull = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/pull/stash", repo), "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("pull/stash = %d %s", w.Code, w.Body.String())
	}
	if b, _ := os.ReadFile(filepath.Join(repo, "a.txt")); string(b) != "remote\n" {
		t.Errorf("a.txt after stash and pull = %q", b)
	}
}

// The write routes run against the real repository: a tag, an identity, a
// remote and a stash round-trip through the API and show up in the reads.
func TestGitWriteRoutesRoundTrip(t *testing.T) {
	c, _, root, repo := gitFixture(t)
	w := c.do(http.MethodPost, gitPath("/api/v1/git/tag", repo), `{"name":"v1","message":"one"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("tag = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodGet, gitPath("/api/v1/git/tags", repo), "", nil)
	if !strings.Contains(w.Body.String(), `"v1"`) {
		t.Fatalf("tags after create = %s", w.Body.String())
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/identity", repo), `{"name":"Ada","email":"ada@example.com"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("identity = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/remote", repo), `{"name":"origin","url":"https://example.invalid/r.git"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("remote add = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/remote", repo), `{"name":"evil","url":"/etc"}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("a local path as a remote = %d, want 400", w.Code)
	}
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/stash", repo), `{"message":"parked"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("stash = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodGet, gitPath("/api/v1/git/stashes", repo), "", nil)
	if !strings.Contains(w.Body.String(), `"parked"`) {
		t.Fatalf("stashes = %s", w.Body.String())
	}
	w = c.do(http.MethodPost, gitPath("/api/v1/git/stash/drop", repo), `{"index":0}`,
		map[string]string{"X-Confirm": "drop stash"})
	if w.Code != http.StatusOK {
		t.Fatalf("stash drop with the phrase = %d %s", w.Code, w.Body.String())
	}
	// A new repository can be started in an empty directory under a root.
	fresh := filepath.Join(root, "fresh")
	if err := os.Mkdir(fresh, 0o755); err != nil {
		t.Fatal(err)
	}
	w = c.do(http.MethodPost, "/api/v1/git/init", `{"path":"`+fresh+`"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("init = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodGet, "/api/v1/git/", "", nil)
	if !strings.Contains(w.Body.String(), `"`+fresh+`"`) {
		t.Fatalf("the new repository is not in the list: %s", w.Body.String())
	}
}

// Deleting a checkout is one of the typed-phrase routes: the phrase is its
// directory name, a refusal (a root, worktrees attached) is answered before
// any phrase is asked for, and the preview says what would be lost.
func TestGitRepositoryDeleteTakesItsNameAndRefusesProtectedCheckouts(t *testing.T) {
	c, s, root, repo := gitFixture(t)
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	w := c.do(http.MethodGet, gitPath("/api/v1/git/removal", repo), "", nil)
	var rm gitx.Removal
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &rm) != nil {
		t.Fatalf("removal = %d %s", w.Code, w.Body.String())
	}
	if rm.Name != "project" || rm.Changes != 1 || rm.Unpushed != 1 || rm.Protected != "" {
		t.Fatalf("removal preview = %+v", rm)
	}

	body := `{"path":"` + repo + `"}`
	limited := &client{t: t, h: c.h, cookie: signInAs(t, s, "limited", auth.RoleLimited)}
	if w := limited.do(http.MethodPost, "/api/v1/git/repository/delete", body, nil); w.Code != http.StatusForbidden {
		t.Errorf("limited delete = %d, want 403", w.Code)
	}
	if w := c.do(http.MethodPost, "/api/v1/git/repository/delete", body, nil); w.Code != http.StatusPreconditionRequired {
		t.Errorf("delete without the phrase = %d %s, want 428", w.Code, w.Body.String())
	}
	if w := c.do(http.MethodPost, "/api/v1/git/repository/delete", body,
		map[string]string{"X-Confirm": "other"}); w.Code != http.StatusPreconditionFailed {
		t.Errorf("delete with the wrong phrase = %d %s, want 412", w.Code, w.Body.String())
	}

	// A repository with a worktree attached is refused before the phrase.
	tree := filepath.Join(repo, ".worktrees", "task")
	cmd := exec.Command("git", "worktree", "add", "-q", "-b", "task", tree)
	cmd.Dir = repo
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("worktree add: %v %s", err, out)
	}
	w = c.do(http.MethodPost, "/api/v1/git/repository/delete", body, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "protected") {
		t.Fatalf("delete with a worktree attached = %d %s, want 409", w.Code, w.Body.String())
	}
	// The worktree goes on its own name, through the repository.
	w = c.do(http.MethodPost, "/api/v1/git/repository/delete", `{"path":"`+tree+`"}`,
		map[string]string{"X-Confirm": "task"})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"removed":true`) {
		t.Fatalf("delete worktree = %d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, "/api/v1/git/repository/delete", body,
		map[string]string{"X-Confirm": "project"})
	if w.Code != http.StatusOK {
		t.Fatalf("delete with the phrase = %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(repo); !os.IsNotExist(err) {
		t.Errorf("the checkout is still on disk: %v", err)
	}
	// A root is never a checkout to delete.
	if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	w = c.do(http.MethodPost, "/api/v1/git/repository/delete", `{"path":"`+root+`"}`,
		map[string]string{"X-Confirm": filepath.Base(root)})
	if w.Code != http.StatusConflict {
		t.Errorf("delete a root = %d %s, want 409", w.Code, w.Body.String())
	}
}

func TestGitPullCreationRechecksWhatWasReviewed(t *testing.T) {
	t.Setenv("GIT_ALLOW_PROTOCOL", "file")
	c, s, _, repo := gitFixture(t)
	s.modules.github = ghx.NewWithRunner(func(_ context.Context, dir, input string, args ...string) (string, error) {
		if dir != repo || input != "" || len(args) < 2 || args[0] != "repo" || args[1] != "view" {
			t.Fatalf("unexpected provider command %v", args)
		}
		return `{"nameWithOwner":"org/project","url":"https://example.invalid/org/project","viewerPermission":"WRITE"}`, nil
	})
	main := gitOut(t, repo, "rev-parse", "main")
	runGit(t, repo, "remote", "add", "origin", "https://example.invalid/org/project.git")
	runGit(t, repo, "checkout", "-b", "topic")
	runGit(t, repo, "commit", "--allow-empty", "-m", "Review this")
	head := gitOut(t, repo, "rev-parse", "HEAD")
	request, err := json.Marshal(ghx.NewPull{
		Title: "Reviewed", Head: "topic", Base: "main",
		Review: &ghx.PullReview{Repository: "https://example.invalid/org/project", BaseRef: "main", BaseSHA: main, HeadSHA: head},
	})
	if err != nil {
		t.Fatal(err)
	}
	check := func(reason string) {
		t.Helper()
		res := c.do(http.MethodPost, gitPath("/api/v1/git/github/pulls", repo), string(request), nil)
		if res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), reason) {
			t.Fatalf("%s: %d %s", reason, res.Code, res.Body.String())
		}
	}
	runGit(t, repo, "commit", "--allow-empty", "-m", "Changed while the dialog was open")
	check("comparison changed")
	runGit(t, repo, "remote", "set-url", "--push", "origin", "git@example.invalid:other/project.git")
	check("push destination")
}

// The fixture has no remote. A response about git push means the guard ran too late.
func TestGitPullCreationRefusesInvalidRequestsBeforePush(t *testing.T) {
	c, _, _, repo := gitFixture(t)
	for _, tc := range []struct{ body, reason string }{
		{`{"title":"Fix","head":"main","base":"main"}`, "different source"},
		{`{"title":"Fix","head":"other","base":"main"}`, "source branch"},
		{`{"title":"Fix","head":"main","base":"--flag"}`, "branch name"},
		{`{"title":"","head":"main","base":"feature"}`, "title"},
	} {
		res := c.do(http.MethodPost, gitPath("/api/v1/git/github/pulls", repo), tc.body, nil)
		if res.Code < 400 || res.Code >= 500 || !strings.Contains(res.Body.String(), tc.reason) {
			t.Fatalf("%s: %d %s", tc.body, res.Code, res.Body.String())
		}
	}
}
