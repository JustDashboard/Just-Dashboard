package ghx

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestPullSourceGuardsThePush(t *testing.T) {
	valid := NewPull{Title: "Fix", Head: "main", Base: "main", HeadOwner: "Ada"}
	for _, tc := range []struct {
		name, login, fork string
		ok                bool
	}{
		{"writable fork", "ada", `{"parent":{"full_name":"OWNER/repo"},"permissions":{"push":true}}`, true},
		{"another account", "ben", `{"parent":{"full_name":"owner/repo"},"permissions":{"push":true}}`, false},
		{"unrelated repository", "ada", `{"parent":{"full_name":"someone/repo"},"permissions":{"push":true}}`, false},
		{"no push permission", "ada", `{"parent":{"full_name":"owner/repo"},"permissions":{"push":false}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := reviewService(t, func(endpoint, input string) (string, error) {
				if input != "" {
					t.Fatal("preflight tried to write")
				}
				switch endpoint {
				case "user":
					return `{"login":"` + tc.login + `"}`, nil
				case "repos/Ada/repo":
					return tc.fork, nil
				default:
					t.Fatal(endpoint)
					return "", nil
				}
			})
			dest, err := s.CheckPullSource(t.Context(), "checkout", valid)
			if (err == nil) != tc.ok {
				t.Fatal(err)
			}
			if tc.ok && (!dest.Matches("git@github.example:ada/repo.git") || dest.Matches("https://github.example/owner/repo")) {
				t.Fatal("a reviewed fork may publish only to the fork")
			}
			if tc.ok && (!dest.MatchesBase("git@github.example:owner/repo.git") || dest.MatchesBase("https://github.example/ada/repo")) {
				t.Fatal("a reviewed fork must compare against its parent")
			}
		})
	}
}

func TestPullDestinationMatchesTheReviewedRepository(t *testing.T) {
	s := reviewService(t, func(string, string) (string, error) {
		t.Fatal("a same-repository push should not contact a fork")
		return "", nil
	})
	req := NewPull{Title: "Fix", Head: "topic", Base: "main", Review: &PullReview{Repository: "https://github.example/owner/repo"}}
	dest, err := s.CheckPullSource(t.Context(), "checkout", req)
	if err != nil {
		t.Fatal(err)
	}
	for _, remote := range []string{
		"https://github.example/owner/repo", "https://***@github.example/owner/repo.git/",
		"git@github.example:owner/repo.git", "ssh://git@github.example:2222/OWNER/repo.git",
	} {
		if !dest.Matches(remote) {
			t.Errorf("rejected %q", remote)
		}
	}
	for _, remote := range []string{
		"", "file:///owner/repo", "https://github.example/other/repo",
		"https://other.example/owner/repo", "https://github.example@other.example/owner/repo",
		"git@github.example:owner/repo2.git", "git@github.example:owner/repo.git\nother",
		"https://github.example/owner/repo?access_token=secret", "https://github.example/owner/repo#secret",
	} {
		if dest.Matches(remote) {
			t.Errorf("accepted %q", remote)
		}
	}
	req.Review.Repository = "https://github.example/other/repo"
	if _, err := s.CheckPullSource(t.Context(), "checkout", req); err == nil {
		t.Fatal("accepted a comparison for a different target")
	}
}

func TestPullSourceQualifiesOnlyAValidatedFork(t *testing.T) {
	calls := 0
	s := NewWithRunner(func(_ context.Context, dir, input string, args ...string) (string, error) {
		calls++
		if dir != "checkout" || !slices.Equal(args, []string{"pr", "create", "--repo", "github.com/owner/repo", "--title", "Fix", "--body", "", "--base", "main", "--head", "Ada:main"}) {
			t.Fatal(dir, args)
		}
		return "https://github.com/owner/repo/pull/7", nil
	})
	dest := &PullDestination{base: &checkoutRepo{host: "github.com", Repo: &Repo{
		NameWithOwner: "owner/repo", URL: "https://github.com/owner/repo",
	}}, source: "Ada/repo"}
	req := NewPull{Title: "Fix", Head: "main", Base: "main"}
	if _, err := s.CreatePull(t.Context(), "checkout", req, dest); err == nil {
		t.Fatal("accepted the same branch")
	}
	for _, bad := range []string{"../owner", "-other", "Ada:other", "a/b", "name?query"} {
		req.HeadOwner = bad
		if _, err := s.CreatePull(t.Context(), "checkout", req, dest); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	req.HeadOwner = "Ada"
	if _, err := s.CreatePull(t.Context(), "checkout", req, dest); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatal(calls)
	}
}

func TestPullCreationRetainsTheVerifiedBaseAcrossPublication(t *testing.T) {
	const target = "https://github.example/acme/.github"
	for _, owner := range []string{"", "Ada"} {
		req := NewPull{Title: "Fix", Head: "topic", Base: "main", HeadOwner: owner,
			Review: &PullReview{Repository: target, BaseRef: "upstream/main"}}
		current := "acme/.github"
		s := NewWithRunner(func(_ context.Context, dir, _ string, args ...string) (string, error) {
			if dir != "checkout" {
				t.Fatalf("lost checkout owner: %q", dir)
			}
			switch {
			case args[0] == "repo":
				return fmt.Sprintf(`{"nameWithOwner":%q,"url":"https://github.example/%s","viewerPermission":"WRITE"}`, current, current), nil
			case args[0] == "api" && args[3] == "user":
				return `{"login":"ada"}`, nil
			case args[0] == "api" && args[3] == "repos/Ada/.github":
				return `{"parent":{"full_name":"acme/.github"},"permissions":{"push":true}}`, nil
			case args[0] == "pr" && args[1] == "create":
				selector := "github.example/" + current
				if i := slices.Index(args, "--repo"); i >= 0 {
					selector = args[i+1]
				}
				return "https://" + selector + "/pull/17", nil
			default:
				t.Fatalf("unexpected command %v", args)
				return "", nil
			}
		})
		dest, err := s.CheckPullSource(t.Context(), "checkout", req)
		if err != nil {
			t.Fatal(err)
		}
		// The publication changed the CLI default. Both repos have main and topic.
		current = "another/.github"
		pull, err := s.CreatePull(t.Context(), "checkout", req, dest)
		if err != nil || pull.Number != 17 || pull.URL != target+"/pull/17" {
			t.Fatalf("creation from %q = %+v, %v", owner, pull, err)
		}
	}
}

func TestPullCreationRejectsUnverifiedResultsAndLocalBases(t *testing.T) {
	const repo = "https://github.com/acme/app"
	result := ""
	s := NewWithRunner(func(_ context.Context, _, _ string, args ...string) (string, error) {
		if args[0] == "repo" {
			return `{"nameWithOwner":"acme/app","url":"https://github.com/acme/app","defaultBranchRef":{"name":"main"}}`, nil
		}
		if !strings.HasPrefix(strings.Join(args, " "), "pr create --repo github.com/acme/app ") {
			t.Fatal(args)
		}
		return result, nil
	})
	req := NewPull{Title: "Fix", Head: "topic", Base: "main", Review: &PullReview{Repository: repo, BaseRef: "main"}}
	dest, err := s.CheckPullSource(t.Context(), "checkout", req)
	if err != nil {
		t.Fatal(err)
	}
	for _, result = range []string{
		"", "https://other.example/acme/app/pull/1", "https://github.com/elsewhere/app/pull/1",
		repo + "/issues/1", repo + "/pull/0", repo + "/pull/1?token=fixture-secret", repo + "/pull/1/files",
	} {
		if pull, err := s.CreatePull(t.Context(), "checkout", req, dest); err == nil || pull != nil || strings.Contains(err.Error(), "fixture-secret") {
			t.Fatalf("unverified result %q = %+v, %v", result, pull, err)
		}
	}
	req.HeadOwner = "Ada"
	if _, err := s.CheckPullSource(t.Context(), "checkout", req); err == nil {
		t.Fatal("accepted a local comparison against a fork's parent")
	}
	req.HeadOwner, req.Base, req.Review.BaseRef = "", "other", "other"
	if _, err := s.CheckPullSource(t.Context(), "checkout", req); err == nil {
		t.Fatal("accepted a local branch other than the verified default")
	}
}
