package ghx

import (
	"context"
	"slices"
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
			if err := s.CheckPullSource(t.Context(), "checkout", valid); (err == nil) != tc.ok {
				t.Fatal(err)
			}
		})
	}
}

func TestPullSourceQualifiesOnlyAValidatedFork(t *testing.T) {
	calls := 0
	s := NewWithRunner(func(_ context.Context, dir, input string, args ...string) (string, error) {
		calls++
		if dir != "checkout" || !slices.Equal(args, []string{"pr", "create", "--title", "Fix", "--body", "", "--base", "main", "--head", "Ada:main"}) {
			t.Fatal(dir, args)
		}
		return "https://github.com/owner/repo/pull/7", nil
	})
	req := NewPull{Title: "Fix", Head: "main", Base: "main"}
	if _, err := s.CreatePull(t.Context(), "checkout", req); err == nil {
		t.Fatal("accepted the same branch")
	}
	for _, bad := range []string{"../owner", "-other", "Ada:other", "a/b", "name?query"} {
		req.HeadOwner = bad
		if _, err := s.CreatePull(t.Context(), "checkout", req); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	req.HeadOwner = "Ada"
	if _, err := s.CreatePull(t.Context(), "checkout", req); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatal(calls)
	}
}
