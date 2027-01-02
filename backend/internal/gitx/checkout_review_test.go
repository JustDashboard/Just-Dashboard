package gitx

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCheckoutReviewTracksTipBranchFilesAndEffectivePushDestination(t *testing.T) {
	dir, git := tempRepo(t)
	s, ctx := New([]string{dir}), t.Context()
	git("remote", "add", "origin", "https://example.test/repo")
	read := func() *Status {
		t.Helper()
		st, err := s.Status(ctx, dir)
		if err != nil || st.CheckoutVersion == "" || st.PushVersion == "" {
			t.Fatalf("status: %+v, %v", st, err)
		}
		return st
	}
	before := read()
	if _, err := s.CheckStatus(ctx, dir, []string{before.CheckoutVersion}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range [][]string{{""}, {before.CheckoutVersion, before.CheckoutVersion}} {
		if _, err := s.CheckStatus(ctx, dir, invalid); !errors.Is(err, ErrCheckoutChanged) {
			t.Fatalf("accepted invalid precondition %q: %v", invalid, err)
		}
	}
	changed := func(destination bool) {
		t.Helper()
		after := read()
		if after.CheckoutVersion == before.CheckoutVersion || (before.PushVersion != after.PushVersion) != destination {
			t.Fatalf("wrong change of checkout or destination: before %+v after %+v", before, after)
		}
		if _, err := s.CheckStatus(ctx, dir, []string{before.CheckoutVersion}); !errors.Is(err, ErrCheckoutChanged) {
			t.Fatalf("stale checkout: %v", err)
		}
		before = after
	}
	git("checkout", "-qb", "next")
	changed(false)
	git("commit", "--allow-empty", "-qm", "move head")
	changed(false)
	write(t, dir, "a.txt", "work\n")
	changed(false)
	git("add", "a.txt")
	changed(false)
	write(t, dir, "a.txt", "a different staged change\n")
	git("add", "a.txt")
	changed(false) // The same status letters can cover a new index object.
	git("remote", "set-url", "--push", "origin", "https://example.test/other")
	changed(true)
	git("update-ref", "refs/remotes/origin/next", "HEAD")
	git("branch", "--set-upstream-to=origin/next", "next")
	changed(true)
	git("remote", "add", "fork", "https://example.test/fork")
	git("config", "branch.next.pushRemote", "fork")
	changed(true)
	git("remote", "set-url", "--push", "fork", "https://example.test/different")
	changed(true)
}

func TestCheckoutReviewStaysWithTheReviewedWorktree(t *testing.T) {
	_, git := tempRepo(t)
	root := t.TempDir()
	one, two := filepath.Join(root, "one"), filepath.Join(root, "two")
	git("worktree", "add", "-q", "--detach", one, "HEAD")
	git("worktree", "add", "-q", "--detach", two, "HEAD")
	s := New([]string{root})
	st, err := s.Status(t.Context(), one)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CheckStatus(t.Context(), two, []string{st.CheckoutVersion}); !errors.Is(err, ErrCheckoutChanged) {
		t.Fatalf("reused a review in another worktree at the identical tip: %v", err)
	}
}

func TestPushReviewFollowsTheRemotePushWillUse(t *testing.T) {
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	dir, git := tempRepo(t)
	git("checkout", "-qb", "Topic/A.b")
	git("remote", "add", "upstream", "https://example.test/upstream")
	git("remote", "add", "fork", "https://example.test/fork")
	git("config", "branch.Topic/A.b.remote", "upstream")
	git("config", "remote.pushDefault", "fork")
	s := New([]string{dir})
	read := func() string {
		t.Helper()
		st, err := s.Status(t.Context(), dir)
		if err != nil || st.PushVersion == "" {
			t.Fatalf("status: %+v, %v", st, err)
		}
		return st.PushVersion
	}
	// A first push names the branch's remote, even with no origin.
	first := read()
	git("remote", "set-url", "--push", "fork", "https://example.test/other")
	if read() != first {
		t.Fatal("a first push followed pushDefault")
	}
	git("remote", "set-url", "--push", "upstream", "https://example.test/main")
	if read() == first {
		t.Fatal("a first push missed its branch's configured remote")
	}
	git("update-ref", "refs/remotes/upstream/Topic/A.b", "HEAD")
	git("branch", "--set-upstream-to=upstream/Topic/A.b")
	tracked := read()
	git("remote", "set-url", "--add", "--push", "fork", "https://example.test/second")
	if read() == tracked {
		t.Fatal("a plain push missed an additional address on the default fork")
	}
	git("config", "branch.Topic/A.b.pushRemote", "upstream")
	override := read()
	git("remote", "set-url", "--add", "--push", "fork", "https://example.test/third")
	if read() != override {
		t.Fatal("an overridden default still decided the push")
	}
	git("config", "branch.Topic/A.b.pushRemote", "fork")
	git("update-ref", "-d", "refs/remotes/upstream/Topic/A.b")
	gone := read()
	git("remote", "set-url", "--push", "upstream", "https://example.test/recreated")
	if read() == gone {
		t.Fatal("publishing a gone upstream missed its branch's remote")
	}
}

func TestCheckoutReviewKeepsCredentialsOutOfStatusAndGitArgs(t *testing.T) {
	global := t.TempDir()
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(global, "config"))
	dir, git := tempRepo(t)
	git("remote", "add", "origin", "https://example.test/repo")
	git("update-ref", "refs/remotes/origin/main", "HEAD")
	git("branch", "--set-upstream-to=origin/main")
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	shim := t.TempDir()
	leaked := filepath.Join(shim, "leaked")
	script := "#!/bin/sh\ncase \"$*\" in *fixture-secret*) : > '" + leaked + "'; exit 1;; esac\nexec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(shim, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", shim+string(os.PathListSeparator)+os.Getenv("PATH"))
	s := New([]string{dir})
	read := func(config string) string {
		t.Helper()
		write(t, global, "config", config)
		st, err := s.Status(t.Context(), dir)
		if err != nil {
			t.Fatal("failed to read the checkout")
		}
		body, err := json.Marshal(st)
		if err != nil || strings.Contains(string(body), "fixture-secret") {
			t.Fatal("a credential reached the status response")
		}
		if _, err := os.Stat(leaked); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("a credential reached Git's argument list")
		}
		return st.PushVersion
	}
	const rewrite = "[url \"https://user:fixture-secret@fork.test/\"]\n pushInsteadOf = https://example.test/\n"
	const address = "https://user:fixture-secret@push.test/repo?token=fixture-secret"
	before := read(rewrite)
	explicit := read(rewrite + "[remote \"origin\"]\n pushurl = " + address + "\n")
	direct := read(rewrite + "[branch \"main\"]\n pushRemote = " + address + "\n")
	if before == explicit || explicit == direct {
		t.Fatal("redaction hid a change of destination from the review")
	}
	if read("[branch \"main\"]\n pushRemote = "+address+"\n") != direct {
		t.Fatal("an unrelated rewrite changed the direct push destination")
	}
	redirect := "[url \"https://redirect.test/\"]\n pushInsteadOf = " + address + "\n"
	if read(redirect+"[branch \"main\"]\n pushRemote = "+address+"\n") == direct {
		t.Fatal("a direct push address was rewritten without changing the review")
	}
}

func TestOperationReviewDoesNotFollowAReplacement(t *testing.T) {
	dir, s, git := conflictedRepo(t)
	ctx := t.Context()
	merge, err := s.Status(ctx, dir)
	if err != nil || merge.Operation != "merge" {
		t.Fatalf("merge status: %+v, %v", merge, err)
	}
	git("merge", "--abort")
	if _, err := s.op(ctx, dir, time.Minute, "rebase", "feature"); err == nil {
		t.Fatal("wanted a rebase conflict")
	}
	write(t, dir, "a.txt", "my resolution\n")
	git("add", "a.txt")
	for _, action := range []struct {
		name string
		run  func() error
	}{
		{"abort", func() error { _, err := s.AbortOperation(ctx, dir, merge.CheckoutVersion); return err }},
		{"continue", func() error { _, err := s.ContinueOperation(ctx, dir, merge.CheckoutVersion); return err }},
	} {
		if err := action.run(); !errors.Is(err, ErrCheckoutChanged) {
			t.Fatalf("%s stale merge: %v", action.name, err)
		}
		if s.operationInProgress(ctx, dir) != "rebase" || git("show", ":a.txt") != "my resolution\n" {
			t.Fatalf("%s changed the replacement rebase", action.name)
		}
	}
	rebase, err := s.Status(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AbortOperation(ctx, dir, rebase.CheckoutVersion); err != nil {
		t.Fatalf("abort reviewed rebase: %v", err)
	}
}

func TestOperationReviewDistinguishesTwoMergesAtTheSameTip(t *testing.T) {
	dir, s, git := conflictedRepo(t)
	ctx := t.Context()
	marker := filepath.Join(dir, ".git", "MERGE_HEAD")
	info, err := os.Stat(marker)
	if err != nil {
		t.Fatal(err)
	}
	first, err := s.Status(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	git("merge", "--abort")
	git("checkout", "-qb", "replacement", "feature")
	git("commit", "-qm", "another incoming commit", "--allow-empty")
	git("checkout", "-q", "main")
	if _, err := s.StartOperation(ctx, dir, "merge", "replacement"); err == nil {
		t.Fatal("wanted a second merge conflict")
	}
	// Even a filesystem with coarse timestamps can distinguish the incoming commits.
	if err := os.Chtimes(marker, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AbortOperation(ctx, dir, first.CheckoutVersion); !errors.Is(err, ErrCheckoutChanged) {
		t.Fatalf("aborted a different merge: %v", err)
	}
	if git("rev-parse", "MERGE_HEAD") != git("rev-parse", "replacement") {
		t.Fatal("lost the replacement merge")
	}
}

func TestStashReviewFollowsOnlyTheSelectedObject(t *testing.T) {
	dir, git := tempRepo(t)
	s, ctx := New([]string{dir}), t.Context()
	stash := func(text string) string {
		t.Helper()
		write(t, dir, "a.txt", text+"\n")
		git("stash", "push", "-m", text)
		return strings.TrimSpace(git("rev-parse", "refs/stash"))
	}
	parked := stash("parked work")
	other := stash("inserted before preview")
	if _, err := s.StashDiff(ctx, dir, 0, parked); !errors.Is(err, ErrStashChanged) {
		t.Fatalf("showed the new stash at the old index: %v", err)
	}
	diff, err := s.StashDiff(ctx, dir, 1, parked)
	if err != nil || !strings.Contains(diff, "+parked work") || strings.Contains(diff, "+inserted") {
		t.Fatalf("preview = %q, %v", diff, err)
	}
	latest := stash("inserted during confirmation")
	for _, pop := range []bool{false, true} {
		if _, err := s.StashApply(ctx, dir, 1, pop, parked); !errors.Is(err, ErrStashChanged) {
			t.Fatalf("applied stale index, pop=%t: %v", pop, err)
		}
	}
	for _, sha := range []string{parked, "", "HEAD", "--help", other[:8]} {
		if _, err := s.StashDrop(ctx, dir, 1, sha); !errors.Is(err, ErrStashChanged) {
			t.Fatalf("dropped with wrong ID %q: %v", sha, err)
		}
	}
	if _, err := s.StashApply(ctx, dir, 2, true, parked); err != nil {
		t.Fatalf("pop selected work: %v", err)
	}
	if body, err := os.ReadFile(filepath.Join(dir, "a.txt")); err != nil || string(body) != "parked work\n" {
		t.Fatalf("restored %q, %v", body, err)
	}
	if _, err := s.StashDrop(ctx, dir, 2, parked); !errors.Is(err, ErrStashChanged) {
		t.Fatalf("accepted missing stash: %v", err)
	}
	left, err := s.Stashes(ctx, dir)
	if err != nil || len(left) != 2 || left[0].SHA != latest || left[1].SHA != other {
		t.Fatalf("other stashes changed: %+v, %v", left, err)
	}
}

func TestStashReviewKeepsAPoppedEntryWhenApplicationConflicts(t *testing.T) {
	dir, git := tempRepo(t)
	s, ctx := New([]string{dir}), t.Context()
	write(t, dir, "a.txt", "parked work\n")
	git("stash", "push", "-m", "parked work")
	parked := strings.TrimSpace(git("rev-parse", "refs/stash"))
	write(t, dir, "a.txt", "new work\n")
	git("commit", "-qam", "edit the same line")
	if _, err := s.StashApply(ctx, dir, 0, true, parked); err == nil {
		t.Fatal("wanted a conflict while applying the stash")
	}
	left, err := s.Stashes(ctx, dir)
	if err != nil || len(left) != 1 || left[0].SHA != parked {
		t.Fatalf("lost the conflicted stash: %+v, %v", left, err)
	}
}
