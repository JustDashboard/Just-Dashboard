package ghx

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestCheckoutPullWritesRecheckTheWholeTarget(t *testing.T) {
	const repository = "https://github.com/acme/app"
	target := PullTarget{Repository: repository, Base: "release", HeadSHA: reviewSHA}
	for _, tc := range []struct {
		name, field string
		value       any
	}{
		{"another default", "default", "ada/app"},
		{"foreign repository", "url", "https://github.com/ada/app/pull/7"},
		{"different host", "url", "https://github.example/acme/app/pull/7"},
		{"different number", "number", 8},
		{"different number in the URL", "url", repository + "/pull/8"},
		{"missing URL", "url", ""},
		{"same commit retargeted", "baseRefName", "main"},
		{"different head", "headRefOid", strings.Repeat("a", 40)},
		{"closed", "state", "CLOSED"},
		{"merged", "state", "MERGED"},
		{"draft", "isDraft", true},
		{"conflicts", "mergeable", "CONFLICTING"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := NewWithRunner(func(_ context.Context, dir, input string, args ...string) (string, error) {
				if dir != "checkout" || input != "" {
					t.Fatalf("unexpected owner or write: %q %q", dir, input)
				}
				cmd := strings.Join(args, " ")
				switch {
				case strings.HasPrefix(cmd, "repo view "):
					if tc.field == "default" {
						return `{"nameWithOwner":"ada/app","url":"https://github.com/ada/app"}`, nil
					}
					return `{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}`, nil
				case strings.HasPrefix(cmd, "pr view 7 --repo github.com/acme/app --json "):
					body := map[string]any{
						"url": repository + "/pull/7", "number": 7, "state": "OPEN",
						"headRefOid": reviewSHA, "baseRefName": "release",
					}
					body[tc.field] = tc.value
					data, err := json.Marshal(body)
					return string(data), err
				default:
					t.Fatalf("stale target reached gh: %s", cmd)
					return "", nil
				}
			})
			if _, err := s.MergePull(t.Context(), "checkout", 7, "squash", true, target); !errors.Is(err, ErrPullChanged) {
				t.Fatalf("merge with a stale target = %v", err)
			}
			// Drafts and conflicts block a merge, but can still be reviewed and tried.
			if tc.field == "isDraft" || tc.field == "mergeable" {
				return
			}
			if err := s.ReviewPull(t.Context(), "checkout", 7, ReviewRequest{PullTarget: target, Event: "APPROVE"}); err == nil {
				t.Fatal("approved a stale target")
			}
			if err := s.CheckoutPull(t.Context(), "checkout", 7, target); err == nil {
				t.Fatal("checked out a stale target")
			}
		})
	}
}

func TestCheckoutListRefusesAnInconsistentTarget(t *testing.T) {
	for _, tc := range []struct{ repo, list string }{
		{`{"nameWithOwner":"acme/app","url":"https://github.com/ada/app"}`, `[]`},
		{`{"nameWithOwner":"acme/app","url":"https://token@github.com/acme/app"}`, `[]`},
		{`{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}`, `[{"url":"https://github.com/ada/app/pull/7","number":7}]`},
		{`{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}`, `[{"url":"https://github.com/acme/app/pull/8","number":7}]`},
	} {
		s := NewWithRunner(func(_ context.Context, _, _ string, args ...string) (string, error) {
			if args[0] == "repo" {
				return tc.repo, nil
			}
			if !strings.HasPrefix(strings.Join(args, " "), "pr list --repo github.com/acme/app ") {
				t.Fatal(args)
			}
			return tc.list, nil
		})
		if _, _, err := s.ListPulls(t.Context(), "checkout", "open", 30); err == nil {
			t.Fatalf("accepted target mismatch: %+v", tc)
		}
	}
}

func TestCheckoutListsAndReviewsDotRepositories(t *testing.T) {
	const repo = "https://github.com/acme/.github"
	const item = `{"number":7,"url":"https://github.com/acme/.github/pull/7","state":"OPEN","baseRefName":"main","headRefOid":"` + reviewSHA + `"}`
	reviews := 0
	s := NewWithRunner(func(_ context.Context, _, input string, args ...string) (string, error) {
		cmd := strings.Join(args, " ")
		switch {
		case strings.HasPrefix(cmd, "repo view "):
			return `{"nameWithOwner":"acme/.github","url":"https://github.com/acme/.github"}`, nil
		case strings.HasPrefix(cmd, "pr list --repo github.com/acme/.github "):
			return "[" + item + "]", nil
		case strings.HasPrefix(cmd, "pr view 7 --repo github.com/acme/.github "):
			return item, nil
		case strings.HasPrefix(cmd, "api --hostname github.com repos/acme/.github/pulls/7/reviews ") && input != "":
			reviews++
			return "{}", nil
		default:
			t.Fatal(args)
			return "", nil
		}
	})
	if _, pulls, err := s.ListPulls(t.Context(), "checkout", "open", 10); err != nil || len(pulls) != 1 {
		t.Fatalf("listing = %+v, %v", pulls, err)
	}
	req := ReviewRequest{PullTarget: PullTarget{Repository: repo, Base: "main", HeadSHA: reviewSHA}, Event: "APPROVE"}
	if err := s.ReviewPull(t.Context(), "checkout", 7, req); err != nil || reviews != 1 {
		t.Fatalf("reviews = %d, %v", reviews, err)
	}
}

func TestCheckoutMergeAndCommentsStayOnTheirEnterpriseHost(t *testing.T) {
	var writes []string
	s := NewWithRunner(func(_ context.Context, dir, input string, args ...string) (string, error) {
		if dir != "checkout" {
			t.Fatal("lost checkout owner")
		}
		cmd := strings.Join(args, " ")
		switch {
		case strings.HasPrefix(cmd, "repo view "):
			return `{"nameWithOwner":"owner/repo","url":"https://github.example/owner/repo"}`, nil
		case strings.HasPrefix(cmd, "pr view 7 --repo github.example/owner/repo --json "):
			return `{"number":7,"url":"https://github.example/owner/repo/pull/7","state":"OPEN","baseRefName":"main","headRefOid":"` + reviewSHA + `"}`, nil
		default:
			writes = append(writes, cmd)
			return "", nil
		}
	})
	target := reviewTarget()
	repo, err := s.MergePull(t.Context(), "checkout", 7, "squash", true, target)
	if err != nil || repo.PublicName() != "" {
		t.Fatalf("Enterprise merge = %+v, %v", repo, err)
	}
	if err := s.CheckoutPull(t.Context(), "checkout", 7, target); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CommentCheckoutIssue(t.Context(), "checkout", "https://github.com/owner/repo", 7, "Comment"); !errors.Is(err, ErrPullChanged) {
		t.Fatalf("foreign comment = %v", err)
	}
	if _, err := s.CommentCheckoutIssue(t.Context(), "checkout", target.Repository, 7, "Comment"); err != nil {
		t.Fatal(err)
	}
	if len(writes) != 3 || writes[0] != "pr merge 7 --repo github.example/owner/repo --squash --delete-branch --match-head-commit "+reviewSHA ||
		writes[1] != "pr checkout 7 --repo github.example/owner/repo" ||
		writes[2] != "api --hostname github.example repos/owner/repo/issues/7/comments --method POST --input -" {
		t.Fatalf("commands = %v", writes)
	}
}
