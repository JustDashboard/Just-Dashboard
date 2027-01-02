package api

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/ghx"
)

// Both repositories have #7 at the very same commit. A changed CLI default
// and a retarget within one repository must both stop a stale confirmation.
func TestGitHubPullActionsRefuseStaleReviews(t *testing.T) {
	c, s, _, path := gitFixture(t)
	const root = "/api/v1/git/github/pulls"
	head := strings.Repeat("a", 40)
	repository, base := "acme/app", "release"
	fake := newFakeGitHub(&fakePull{Number: 7, Title: "Reviewed", State: "OPEN", Head: "topic", HeadSHA: head, Owner: "ada", Fork: true})
	s.modules.github = ghx.NewWithRunner(func(ctx context.Context, dir, input string, args ...string) (string, error) {
		if dir != path {
			t.Errorf("used the wrong account: %q", dir)
		}
		out, err := fake.run(ctx, dir, input, args...)
		out = strings.ReplaceAll(out, "acme/app", repository)
		return strings.ReplaceAll(out, `"baseRefName":"main"`, `"baseRefName":"`+base+`"`), err
	})
	for _, repo := range []string{"acme/app", "ada/app"} {
		repository = repo
		for _, route := range []string{root, root + "/7"} {
			read := c.do(http.MethodGet, gitPath(route, path), "", nil)
			if read.Code != http.StatusOK || !strings.Contains(read.Body.String(), "https://github.com/"+repo+"/pull/7") {
				t.Fatalf("read %s: %d %s", route, read.Code, read.Body.String())
			}
		}
	}
	target := fmt.Sprintf(`"repository":"https://github.com/acme/app","base":"release","headSha":%q`, head)
	mutations := map[string]string{
		"merge":    `{"method":"merge",` + target + `}`,
		"review":   `{"event":"APPROVE",` + target + `}`,
		"checkout": `{` + target + `}`,
	}
	checkRefused := func(action, body string, status int) {
		t.Helper()
		res := c.do(http.MethodPost, gitPath(root+"/7/"+action, path), body, nil)
		if res.Code != status || (status == http.StatusConflict && !strings.Contains(res.Body.String(), "pull_request_changed")) {
			t.Fatalf("%s to %s@%s: %d %s", action, repository, base, res.Code, res.Body.String())
		}
	}
	for action, body := range mutations {
		checkRefused(action, body, http.StatusConflict)
	}
	checkRefused("comment", `{"repository":"https://github.com/acme/app","body":"Private draft"}`, http.StatusConflict)
	repository, base = "acme/app", "main"
	for action, body := range mutations {
		checkRefused(action, body, http.StatusConflict)
	}
	base = "release"
	for _, body := range []string{`{}`, `{"method":"squash"}`, `{` + target + `,"extra":true}`, `{` + target + `} {}`, fmt.Sprintf(`{"headSha":%q}`, head)} {
		checkRefused("merge", body, http.StatusBadRequest)
	}
	if len(fake.called("pr merge")) > 0 || len(fake.called("pr checkout")) > 0 || len(fake.stdin) > 0 {
		t.Fatalf("a refused request wrote to GitHub: %v", fake.calls)
	}
}
