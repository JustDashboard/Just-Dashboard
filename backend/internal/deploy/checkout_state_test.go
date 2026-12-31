package deploy

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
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
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte("#!/bin/sh\necho \"$1\" >> '"+log+"'\nexec '"+real+"' \"$@\"\n"), 0o755); err != nil {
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
	head := git("rev-parse", "HEAD")
	inspect(1, GitState{SHA: head, Ref: "main"})
	write("a.txt", "two\n")
	inspect(1, GitState{SHA: head, Ref: "main", Dirty: true})
	git("checkout", "-q", "--", "a.txt")
	git("checkout", "-q", "--detach")
	inspect(1, GitState{SHA: head, Ref: "HEAD"})
	// A deployment resets the index; one git cannot read still has a commit to
	// record it started from.
	write(".git/index", "not an index")
	inspect(3, GitState{SHA: head, Ref: "HEAD"})
}
