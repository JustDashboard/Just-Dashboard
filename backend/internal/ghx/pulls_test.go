package ghx

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// recordingService answers every gh call with reply and keeps the argv, so a
// test can say exactly what would have reached the binary.
func recordingService(t *testing.T, reply string) (*Service, *[][]string) {
	t.Helper()
	calls := &[][]string{}
	s := New()
	s.command = func(_ context.Context, dir, input string, args ...string) (string, error) {
		if dir != "" {
			t.Fatalf("a repository-addressed call ran in a checkout: %q", dir)
		}
		*calls = append(*calls, append([]string{}, args...))
		return reply, nil
	}
	return s, calls
}

// The list is where the "Test this pull request" button lives, so it has to
// carry what that decision needs: the exact head commit, whether the head is
// a fork, and the labels and merge state the row draws.
func TestPullRequestFoldsHeadForkLabelsAndMerged(t *testing.T) {
	raw := `{"number":9,"title":"Fix","url":"https://github.com/o/r/pull/9","state":"MERGED",
	  "headRefName":"fix","baseRefName":"main","author":{"login":"ann"},
	  "headRefOid":"` + reviewSHA + `","headRepository":{"name":"r-fork"},"headRepositoryOwner":{"login":"bob"},
	  "isCrossRepository":true,"updatedAt":"2026-09-25T00:29:18Z",
	  "labels":[{"name":"bug"},{"name":""},{"name":"ready"}],"mergedAt":"2026-09-25T01:00:00Z"}`
	var p ghPull
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		t.Fatal(err)
	}
	pr := p.pullRequest()
	if pr.HeadSHA != reviewSHA || pr.HeadRepository != "bob/r-fork" || !pr.Fork || !pr.Merged {
		t.Fatalf("fold = %+v", pr)
	}
	if strings.Join(pr.Labels, ",") != "bug,ready" || pr.UpdatedAt.IsZero() || pr.State != "merged" {
		t.Fatalf("fold = %+v", pr)
	}

	// A same-repository, still open request: not a fork, not merged, and a
	// deleted head repository leaves the name empty rather than "owner/".
	raw = `{"number":10,"state":"OPEN","headRepository":null,"headRepositoryOwner":{"login":"o"},"mergedAt":null}`
	p = ghPull{}
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		t.Fatal(err)
	}
	if pr := p.pullRequest(); pr.Fork || pr.Merged || pr.HeadRepository != "" || pr.Labels != nil {
		t.Fatalf("fold = %+v", pr)
	}
}

func TestListPullsInAddressesTheRepository(t *testing.T) {
	s, calls := recordingService(t, `[{"number":1,"state":"OPEN","headRefOid":"`+reviewSHA+`"}]`)
	pulls, err := s.ListPullsIn(context.Background(), "", "Wayy01/lampino", "open", 500)
	if err != nil {
		t.Fatal(err)
	}
	if len(pulls) != 1 || pulls[0].HeadSHA != reviewSHA {
		t.Fatalf("pulls = %+v", pulls)
	}
	want := "pr list --repo Wayy01/lampino --state open --limit 100 --json " + pullFields
	if got := strings.Join((*calls)[0], " "); got != want {
		t.Fatalf("argv = %q\nwant   %q", got, want)
	}
	if !strings.Contains(pullFields, "headRefOid") || !strings.Contains(pullFields, "isCrossRepository") {
		t.Fatalf("the list does not ask for the head commit and fork-ness: %s", pullFields)
	}
	for _, bad := range []struct{ repo, state string }{
		{"owner/repo/extra", "open"}, {"owner/repo?x=1", "open"}, {"Wayy01/lampino", "OPEN"}, {"Wayy01/lampino", "--all"},
	} {
		if _, err := s.ListPullsIn(context.Background(), "", bad.repo, bad.state, 10); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	if len(*calls) != 1 {
		t.Fatalf("a refused call still reached gh: %v", *calls)
	}
}

func TestViewPullInAddressesTheRepository(t *testing.T) {
	s, calls := recordingService(t, `{"number":7,"state":"OPEN","mergeable":"MERGEABLE","headRefOid":"`+reviewSHA+`"}`)
	pr, err := s.ViewPullIn(context.Background(), "", "Wayy01/lampino", 7)
	if err != nil {
		t.Fatal(err)
	}
	if pr.Number != 7 || pr.Mergeable != "mergeable" || pr.HeadSHA != reviewSHA {
		t.Fatalf("pull = %+v", pr)
	}
	want := "pr view 7 --repo Wayy01/lampino --json " + pullDetailFields
	if got := strings.Join((*calls)[0], " "); got != want {
		t.Fatalf("argv = %q\nwant   %q", got, want)
	}
	if _, err := s.ViewPullIn(context.Background(), "", "Wayy01/lampino", 0); err == nil {
		t.Fatal("accepted request number 0")
	}
	if _, err := s.ViewPullIn(context.Background(), "", "../lampino", 7); err == nil {
		t.Fatal("accepted a path as a repository")
	}
}

func TestMergePullPinsTheHeadCommit(t *testing.T) {
	const repository = "Wayy01/lampino"
	const url = "https://github.com/" + repository
	const current = `{"number":7,"url":"` + url + `/pull/7","state":"OPEN","baseRefName":"release","headRefOid":"` + reviewSHA + `"}`
	target := PullTarget{Repository: url, Base: "release", HeadSHA: reviewSHA}
	for _, tc := range []struct {
		method, flags string
		remove        bool
	}{
		{"squash", "--squash --delete-branch", true},
		{"merge", "--merge", false},
		{"rebase", "--rebase", false},
	} {
		s, calls := recordingService(t, current)
		if err := s.MergePullIn(t.Context(), repository, 7, tc.method, tc.remove, target); err != nil {
			t.Fatal(err)
		}
		if len(*calls) != 2 || strings.Join((*calls)[0], " ") != "pr view 7 --repo github.com/Wayy01/lampino --json "+pullDetailFields ||
			strings.Join((*calls)[1], " ") != "pr merge 7 --repo github.com/Wayy01/lampino "+tc.flags+" --match-head-commit "+reviewSHA {
			t.Fatalf("read and merge = %v", *calls)
		}
	}

	s, calls := recordingService(t, current)
	for _, sha := range []string{"", "abc123", "--match-head-commit", strings.Repeat("a", 41)} {
		bad := target
		bad.HeadSHA = sha
		if err := s.MergePullIn(t.Context(), repository, 7, "merge", false, bad); err == nil {
			t.Fatalf("accepted head %q", sha)
		}
		if _, err := s.MergePull(t.Context(), "checkout", 7, "merge", false, bad); err == nil {
			t.Fatalf("checkout accepted head %q", sha)
		}
	}
	for _, repo := range []string{"Wayy01/lampino/x", "another/lampino"} {
		if err := s.MergePullIn(t.Context(), repo, 7, "merge", false, target); err == nil {
			t.Fatalf("accepted repository %q", repo)
		}
	}
	for _, method := range []string{"", "fast-forward", "--admin"} {
		if err := s.MergePullIn(t.Context(), repository, 7, method, false, target); err == nil {
			t.Fatalf("accepted method %q", method)
		}
	}
	if len(*calls) != 0 {
		t.Fatalf("invalid target or method reached gh: %v", *calls)
	}
}

func TestDeploymentMergeRechecksTheReviewedPull(t *testing.T) {
	target := PullTarget{Repository: "https://github.com/acme/app", Base: "release", HeadSHA: reviewSHA}
	for _, tc := range []struct {
		field string
		value any
	}{
		{"baseRefName", "main"}, {"baseRefName", "Release"}, {"headRefOid", strings.Repeat("b", 40)},
		{"number", 8}, {"url", "https://github.com/acme/other/pull/7"},
		{"url", "https://github.example/acme/app/pull/7"}, {"url", ""}, {"state", "CLOSED"},
		{"isDraft", true}, {"mergeable", "CONFLICTING"},
	} {
		body := map[string]any{
			"number": 7, "url": target.Repository + "/pull/7", "state": "OPEN",
			"baseRefName": target.Base, "headRefOid": target.HeadSHA,
		}
		body[tc.field] = tc.value
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		s, calls := recordingService(t, string(raw))
		err = s.MergePullIn(t.Context(), "acme/app", 7, "merge", true, target)
		if err != ErrPullChanged || len(*calls) != 1 || (*calls)[0][1] != "view" {
			t.Fatalf("with %s = %v: err = %v, calls = %v", tc.field, tc.value, err, *calls)
		}
	}
}
