package deploy

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Where a project's checkout stands is one git status: the page that shows it
// polls.
func TestInspectReadsACheckoutInOneProcess(t *testing.T) {
	real, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command(real, append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@e"}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	bin := t.TempDir()
	log := filepath.Join(bin, "log")
	script := "#!/bin/sh\necho \"$1\" >> '" + log + "'\n" +
		"if [ \"$1\" = status ] && [ -n \"$JD_TEST_SLOW_STATUS\" ]; then trap '' TERM; exec sleep 60; fi\n" +
		"exec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	d := NewDeployer(nil, slog.New(slog.DiscardHandler))
	inspect := func(processes int, want GitState) {
		t.Helper()
		_ = os.Remove(log)
		got, err := d.Inspect(context.Background(), &Project{RepoPath: dir})
		if err != nil || *got != want {
			t.Fatalf("state: %+v, %v; want %+v", got, err, want)
		}
		if ran, _ := os.ReadFile(log); strings.Count(string(ran), "\n") != processes {
			t.Fatalf("ran %q, want %d processes", ran, processes)
		}
	}

	if _, err := d.Inspect(context.Background(), &Project{RepoPath: dir}); err == nil {
		t.Fatal("a folder that is no checkout was inspected")
	}
	git("init", "-q", "-b", "main")
	inspect(1, GitState{})
	write("a.txt", "one\n")
	inspect(1, GitState{Dirty: true})
	git("add", "-A")
	git("commit", "-qm", "one")
	git("branch", "upstream")
	git("branch", "--set-upstream-to=upstream", "main")
	git("commit", "--allow-empty", "-qm", "local change")
	head := git("rev-parse", "HEAD")
	inspect(1, GitState{SHA: head, Ref: "main"})
	t.Run("slow status leaves time to read HEAD", func(t *testing.T) {
		t.Setenv("JD_TEST_SLOW_STATUS", "1")
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		got, err := d.Inspect(ctx, &Project{RepoPath: dir})
		if err != nil || ctx.Err() != nil || got == nil || got.SHA != head || got.Ref != "main" {
			t.Fatalf("state: %+v, %v, request: %v", got, err, ctx.Err())
		}
	})
	t.Run("cancelled inspection", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if got, err := d.Inspect(ctx, &Project{RepoPath: dir}); err != context.Canceled || got != nil {
			t.Fatalf("cancelled inspection: %+v, %v", got, err)
		}
	})
	write("a.txt", "two\n")
	inspect(1, GitState{SHA: head, Ref: "main", Dirty: true})
	git("checkout", "-q", "--", "a.txt")
	git("checkout", "-q", "--detach")
	inspect(1, GitState{SHA: head, Ref: "HEAD"})
	// A deployment resets the index; one git cannot read still has a commit to
	// record it started from.
	write(".git/index", "not an index")
	inspect(3, GitState{SHA: head, Ref: "HEAD"})
	write(".git/HEAD", "not a revision\n")
	if got, err := d.Inspect(t.Context(), &Project{RepoPath: dir}); err == nil || got != nil {
		t.Fatalf("unreadable checkout: %+v, %v", got, err)
	}
}
