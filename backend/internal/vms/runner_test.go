package vms

import (
	"context"
	"slices"
	"strings"
	"testing"
)

type testRunner struct {
	runFunc       func(context.Context, string, ...string) ([]byte, error)
	availableFunc func(context.Context, string) bool
	socketFunc    func(string) bool
}

func (r testRunner) run(ctx context.Context, tool string, args ...string) ([]byte, error) {
	return r.runFunc(ctx, tool, args...)
}
func (r testRunner) available(ctx context.Context, tool string) bool {
	return r.availableFunc == nil || r.availableFunc(ctx, tool)
}
func (r testRunner) socket(path string) bool { return r.socketFunc == nil || r.socketFunc(path) }

func TestHostRunnerUsesCleanEnvironmentAndSeparateArguments(t *testing.T) {
	t.Setenv("JD_MASTER_KEY", "test-secret")
	t.Setenv("LIBVIRT_DEFAULT_URI", "unexpected")
	r := hostRunner{}
	out, err := r.run(t.Context(), "env")
	if err != nil || strings.Contains(string(out), "test-secret") || strings.Contains(string(out), "unexpected") ||
		!strings.Contains(string(out), "TERM=xterm-256color") {
		t.Fatalf("environment not isolated, err=%v", err)
	}
	const literal = "$(id) \n ' \" ; | &"
	got, err := r.run(t.Context(), "printf", "%s", literal)
	if err != nil || string(got) != literal {
		t.Fatalf("arguments: %q, %v", got, err)
	}
	if r.available(t.Context(), "../bin/env") || r.available(t.Context(), "/bin/env") {
		t.Fatal("a path cannot be a tool")
	}
}

func TestProviderOutputIsBounded(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	output := &limitedOutput{cancel: cancel}
	if n, err := output.Write(make([]byte, maxOutput+1)); err != errOutput || n != 0 || ctx.Err() == nil {
		t.Fatal("excess output must stop the command")
	}
}

func TestVMHostScopeKeepsArgumentsLiteral(t *testing.T) {
	for _, tc := range []struct {
		path       string
		args, want []string
	}{
		{"/usr/bin/VBoxManage", []string{"list", "vms"}, []string{"--quiet", "--scope", "--collect", "--", "/usr/bin/VBoxManage", "list", "vms"}},
		{"/usr/bin/vmrun", []string{"start", "/var/lib/guests/a$HOME b.vmx", "nogui"}, []string{"--quiet", "--scope", "--collect", "--expand-environment=no", "--", "/usr/bin/vmrun", "start", "/var/lib/guests/a$HOME b.vmx", "nogui"}},
	} {
		if got := vmHostScope(tc.path, tc.args); !slices.Equal(got, tc.want) {
			t.Errorf("scope: got %q, want %q", got, tc.want)
		}
	}
}
