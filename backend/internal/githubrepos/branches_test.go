package githubrepos

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const sha40 = "0123456789abcdef0123456789abcdef01234567"

func TestBranchesMarkTheDefaultAndReadTheNextLink(t *testing.T) {
	fake := newFake(t)
	fake.on("GET /repos/octo-org/widgets/branches?page=2&per_page=100", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", `<https://api.github.com/repos/octo-org/widgets/branches?page=3&per_page=100>; rel="next"`)
		_, _ = w.Write([]byte(`[{"name":"main","commit":{"sha":"` + sha40 + `"},"protected":true},{"name":"feature/x","commit":{"sha":"` + sha40 + `"},"protected":false}]`))
	})
	page, err := testAccess(t, fake).Branches(context.Background(), 2)
	if err != nil {
		t.Fatal(err)
	}
	if !page.HasMore || len(page.Branches) != 2 {
		t.Fatalf("page = %+v", page)
	}
	if b := page.Branches[0]; !b.Default || !b.Protected || b.SHA != sha40 {
		t.Fatalf("main = %+v", b)
	}
	if page.Branches[1].Default {
		t.Fatalf("feature/x marked default")
	}
}

func TestBranchesFirstPageCarriesADefaultListedLater(t *testing.T) {
	fake := newFake(t)
	next := `<https://api.github.com/repos/octo-org/widgets/branches?page=2&per_page=100>; rel="next"`
	fake.on("GET /repos/octo-org/widgets/branches?page=1&per_page=100", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", next)
		_, _ = w.Write([]byte(`[{"name":"alpha","commit":{"sha":"` + sha40 + `"},"protected":false}]`))
	})
	fake.json("GET /repos/octo-org/widgets/branches/main", 200, `{"name":"main","commit":{"sha":"`+sha40+`"},"protected":true}`)
	page, err := testAccess(t, fake).Branches(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Branches) != 2 || !page.HasMore {
		t.Fatalf("page = %+v", page)
	}
	if b := page.Branches[0]; b.Name != "main" || !b.Default || !b.Protected || b.SHA != sha40 {
		t.Fatalf("first = %+v", b)
	}

	// Listed on the page, or on the only page, it is not read again.
	fake = newFake(t)
	fake.on("GET /repos/octo-org/widgets/branches?page=1&per_page=100", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", next)
		_, _ = w.Write([]byte(`[{"name":"main","commit":{"sha":"` + sha40 + `"},"protected":false}]`))
	})
	if page, err := testAccess(t, fake).Branches(context.Background(), 1); err != nil || len(page.Branches) != 1 || fake.callCount() != 1 {
		t.Fatalf("listed: page = %+v, err = %v, calls = %d", page, err, fake.callCount())
	}
	fake = newFake(t)
	fake.json("GET /repos/octo-org/widgets/branches?page=1&per_page=100", 200, `[]`)
	if page, err := testAccess(t, fake).Branches(context.Background(), 1); err != nil || len(page.Branches) != 0 || fake.callCount() != 1 {
		t.Fatalf("empty: page = %+v, err = %v, calls = %d", page, err, fake.callCount())
	}

	// A default GitHub will not answer for leaves the page as it was listed.
	fake = newFake(t)
	fake.on("GET /repos/octo-org/widgets/branches?page=1&per_page=100", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", next)
		_, _ = w.Write([]byte(`[{"name":"alpha","commit":{"sha":"` + sha40 + `"},"protected":false}]`))
	})
	fake.json("GET /repos/octo-org/widgets/branches/main", 404, `{"message":"Branch not found"}`)
	if page, err := testAccess(t, fake).Branches(context.Background(), 1); err != nil || len(page.Branches) != 1 || page.Branches[0].Name != "alpha" {
		t.Fatalf("unanswered: page = %+v, err = %v", page, err)
	}
}

// The extra read of the default is only a nicety: any failure of it leaves
// the page GitHub listed, it is asked for by an escaped path, only for the
// first page, and an answer naming another branch (a renamed one GitHub
// redirects to) is not taken for it.
func TestBranchesFirstPageDefaultReadEscapesAndNeverFailsThePage(t *testing.T) {
	next := `<https://api.github.com/repos/octo-org/widgets/branches?page=2&per_page=100>; rel="next"`
	listed := func(fake *fakeGitHub, page int) {
		fake.on(fmt.Sprintf("GET /repos/octo-org/widgets/branches?page=%d&per_page=100", page), func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Link", next)
			_, _ = w.Write([]byte(`[{"name":"alpha","commit":{"sha":"` + sha40 + `"},"protected":false}]`))
		})
	}

	// A default whose name holds a slash, a # and a % is asked for as a path, each part escaped.
	fake := newFake(t)
	listed(fake, 1)
	fake.json("GET /repos/octo-org/widgets/branches/release/v%231%25", 200, `{"name":"release/v#1%","commit":{"sha":"`+sha40+`"},"protected":false}`)
	access := testAccess(t, fake)
	access.Repository.DefaultBranch = "release/v#1%"
	page, err := access.Branches(context.Background(), 1)
	if err != nil || len(page.Branches) != 2 || page.Branches[0].Name != "release/v#1%" || !page.Branches[0].Default {
		t.Fatalf("escaped: page = %+v, err = %v", page, err)
	}

	failures := map[string]func(w http.ResponseWriter, r *http.Request){
		"server error": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"Server Error"}`))
		},
		"rate limited": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.Header().Set("X-RateLimit-Limit", "5000")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"message":"API rate limit exceeded"}`))
		},
		"forbidden": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"message":"Resource not accessible by integration"}`))
		},
		"not JSON": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`<html>`))
		},
		"another branch": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"name":"trunk","commit":{"sha":"` + sha40 + `"},"protected":false}`))
		},
	}
	for name, answer := range failures {
		fake := newFake(t)
		listed(fake, 1)
		fake.on("GET /repos/octo-org/widgets/branches/main", answer)
		page, err := testAccess(t, fake).Branches(context.Background(), 1)
		if err != nil || len(page.Branches) != 1 || page.Branches[0].Name != "alpha" || !page.HasMore || fake.callCount() != 2 {
			t.Fatalf("%s: page = %+v, err = %v, calls = %d", name, page, err, fake.callCount())
		}
	}

	// A later page is answered as listed, without the default read for it.
	fake = newFake(t)
	listed(fake, 2)
	if page, err := testAccess(t, fake).Branches(context.Background(), 2); err != nil || len(page.Branches) != 1 || fake.callCount() != 1 {
		t.Fatalf("page 2: page = %+v, err = %v, calls = %d", page, err, fake.callCount())
	}
}

func TestBranchProtectionSummarisesClassicProtectionAndRules(t *testing.T) {
	fake := newFake(t)
	fake.json("GET /repos/octo-org/widgets/branches/release/1", 200, `{"name":"release/1","protected":true}`)
	fake.json("GET /repos/octo-org/widgets/branches/release/1/protection", 200, `{
		"required_status_checks":{"strict":true,"contexts":["build","test"],"checks":[{"context":"build"}]},
		"enforce_admins":{"enabled":true},
		"required_pull_request_reviews":{"required_approving_review_count":2,"dismiss_stale_reviews":true},
		"required_linear_history":{"enabled":true},
		"allow_force_pushes":{"enabled":false},
		"required_conversation_resolution":{"enabled":true}}`)
	fake.json("GET /repos/octo-org/widgets/rules/branches/release/1?per_page=100", 200, `[
		{"type":"pull_request","ruleset_id":9,"parameters":{"required_approving_review_count":2,"require_code_owner_review":true}},
		{"type":"required_status_checks","ruleset_id":9,"parameters":{"required_status_checks":[{"context":"build"},{"context":"test"}]}},
		{"type":"non_fast_forward","ruleset_id":9},
		{"type":"required_linear_history","ruleset_id":10},
		{"type":"commit_message_pattern","ruleset_id":10,"parameters":{"operator":"starts_with","pattern":"JD-","negate":false}},
		{"type":"some_new_rule","ruleset_id":11}]`)
	fake.json("GET /repos/octo-org/widgets/rulesets?includes_parents=true&per_page=100", 200, `[{"id":9,"name":"Release guard"},{"id":10,"name":"Org policy"}]`)
	got, err := testAccess(t, fake).BranchProtection(context.Background(), "release/1")
	if err != nil {
		t.Fatal(err)
	}
	p := got.Protection
	if !got.Protected || !got.ProtectionReadable || p == nil || p.RequiredReviews != 2 || !p.DismissStaleReviews ||
		strings.Join(p.RequiredChecks, ",") != "build,test" || !p.StrictChecks || !p.EnforceAdmins || !p.LinearHistory ||
		p.AllowForcePushes || !p.ConversationResolution {
		t.Fatalf("protection = %+v %+v", got, p)
	}
	want := []string{
		"Pull request with 2 approvals, code owner review",
		"Required checks: build, test",
		"No force pushes",
		"Linear history",
		`Commit messages must start with "JD-"`,
		"Some new rule",
	}
	if !got.RulesReadable || len(got.Rules) != len(want) {
		t.Fatalf("rules = %+v", got.Rules)
	}
	for i, summary := range want {
		if got.Rules[i].Summary != summary {
			t.Errorf("rule %d = %q, want %q", i, got.Rules[i].Summary, summary)
		}
	}
	if got.Rules[0].RulesetName != "Release guard" || got.Rules[5].RulesetName != "" || got.Rules[5].RulesetID != 11 {
		t.Fatalf("ruleset names = %+v", got.Rules)
	}
}

func TestBranchProtectionANonAdminGetsASentenceNotAnError(t *testing.T) {
	fake := newFake(t)
	fake.json("GET /repos/octo-org/widgets/branches/main", 200, `{"name":"main","protected":true}`)
	fake.json("GET /repos/octo-org/widgets/branches/main/protection", 404, `{"message":"Not Found"}`)
	fake.json("GET /repos/octo-org/widgets/rules/branches/main?per_page=100", 403, `{"message":"Resource not accessible by integration"}`)
	got, err := withRole(testAccess(t, fake), "write").BranchProtection(context.Background(), "main")
	if err != nil {
		t.Fatal(err)
	}
	if got.ProtectionReadable || got.ProtectionMessage == "" || got.Protection != nil || !got.Protected {
		t.Fatalf("protection = %+v", got)
	}
	if got.RulesReadable || !strings.Contains(got.RulesMessage, "Resource not accessible") || got.Rules == nil {
		t.Fatalf("rules = %+v", got)
	}
}

func TestBranchProtectionOfAnUnprotectedBranchAsksNoAdminRead(t *testing.T) {
	fake := newFake(t)
	fake.json("GET /repos/octo-org/widgets/branches/dev", 200, `{"name":"dev","protected":false}`)
	fake.json("GET /repos/octo-org/widgets/rules/branches/dev?per_page=100", 200, `[]`)
	got, err := testAccess(t, fake).BranchProtection(context.Background(), "dev")
	if err != nil {
		t.Fatal(err)
	}
	if got.Protected || !got.ProtectionReadable || !got.RulesReadable || len(got.Rules) != 0 {
		t.Fatalf("protection = %+v", got)
	}
}

func TestCreateBranchFromABranchReadsItsTip(t *testing.T) {
	fake := newFake(t)
	fake.json("GET /repos/octo-org/widgets/git/ref/heads/main", 200, `{"object":{"sha":"`+sha40+`"}}`)
	fake.json("POST /repos/octo-org/widgets/git/refs", 201, `{"ref":"refs/heads/feature/new","object":{"sha":"`+sha40+`"}}`)
	branch, err := testAccess(t, fake).CreateBranch(context.Background(), "feature/new", "main")
	if err != nil {
		t.Fatal(err)
	}
	if branch.Name != "feature/new" || branch.SHA != sha40 || branch.Default {
		t.Fatalf("branch = %+v", branch)
	}
	if body := fake.body("POST /repos/octo-org/widgets/git/refs"); body["ref"] != "refs/heads/feature/new" || body["sha"] != sha40 {
		t.Fatalf("body = %v", body)
	}
}

func TestCreateBranchFromACommitAsksNothingFirst(t *testing.T) {
	fake := newFake(t)
	fake.json("POST /repos/octo-org/widgets/git/refs", 201, `{"ref":"refs/heads/x","object":{"sha":"`+sha40+`"}}`)
	if _, err := testAccess(t, fake).CreateBranch(context.Background(), "x", strings.ToUpper(sha40)); err != nil {
		t.Fatal(err)
	}
	if fake.callCount() != 1 {
		t.Fatalf("calls = %v", fake.calls)
	}
}

func TestBranchChangesAreRefusedBeforeGitHubIsAsked(t *testing.T) {
	fake := newFake(t)
	access := testAccess(t, fake)
	_, err := access.CreateBranch(context.Background(), "refs/heads/x", "main")
	wantInvalid(t, err)
	_, err = access.CreateBranch(context.Background(), "x", "main..dev")
	wantInvalid(t, err)
	wantInvalid(t, access.DeleteBranch(context.Background(), "main"))
	wantInvalid(t, access.DeleteBranch(context.Background(), "a b"))
	reader := withRole(testAccess(t, fake), "triage")
	_, err = reader.CreateBranch(context.Background(), "x", "main")
	wantNotPermitted(t, err, "needs write")
	wantNotPermitted(t, reader.DeleteBranch(context.Background(), "dev"), "needs write")
	if fake.callCount() != 0 {
		t.Fatalf("GitHub was asked: %v", fake.calls)
	}
}

func TestDeleteBranchEscapesTheName(t *testing.T) {
	fake := newFake(t)
	fake.on("DELETE /repos/octo-org/widgets/git/refs/heads/feature/a%23b", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	if err := testAccess(t, fake).DeleteBranch(context.Background(), "feature/a#b"); err != nil {
		t.Fatal(err)
	}
}
