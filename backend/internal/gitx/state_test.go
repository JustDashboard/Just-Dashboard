package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// countGit puts a git on PATH that writes its arguments down before running
// the real one, and answers what has been run since it was last asked.
func countGit(t *testing.T) func() []string {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	script := "#!/bin/sh\necho \"$1\" >> '" + log + "'\nexec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(dir, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return func() []string {
		raw, _ := os.ReadFile(log)
		_ = os.Remove(log)
		return strings.Fields(string(raw))
	}
}

// The list polls every checkout: once the commit and the remote are known a
// poll is one status, and a new commit or remote shows in the next one.
func TestAPolledCheckoutIsOneStatus(t *testing.T) {
	dir, git := tempRepo(t)
	git("remote", "add", "origin", "https://token@example.test/one.git")
	ran := countGit(t)
	s := New([]string{dir})
	summary := func() *Repo {
		t.Helper()
		r, err := s.Summary(t.Context(), dir)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	first := summary()
	if first.Remote != "https://***@example.test/one.git" || first.Subject == "" || first.Dirty {
		t.Fatalf("first summary: %+v", first)
	}
	if got := ran(); len(got) != 3 {
		t.Fatalf("a first summary ran %v", got)
	}
	if again := summary(); !reflect.DeepEqual(again, first) {
		t.Fatalf("polled summary: %+v, first %+v", again, first)
	}
	if got := ran(); !reflect.DeepEqual(got, []string{"status"}) {
		t.Fatalf("a poll ran %v", got)
	}

	write(t, dir, "a.txt", "changed\n")
	if r := summary(); r.Changes != 1 || !r.Dirty || r.Staged != 0 {
		t.Fatalf("a changed file: %+v", r)
	}
	git("commit", "-qam", "Change a")
	if r := summary(); r.Subject != "Change a" || r.Dirty || r.Head == first.Head {
		t.Fatalf("after a commit: %+v", r)
	}
	git("remote", "set-url", "origin", "https://example.test/two.git")
	if r := summary(); r.Remote != "https://example.test/two.git" {
		t.Fatalf("after the remote moved: %q", r.Remote)
	}
	git("remote", "remove", "origin")
	if r := summary(); r.Remote != "" {
		t.Fatalf("after the remote went: %q", r.Remote)
	}
	ran()

	// The page of one checkout asks for the identity too, and for the stash
	// only when there is one.
	if _, err := s.Status(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
	if got := ran(); len(got) != 2 {
		t.Fatalf("a checkout's page ran %v", got)
	}
	write(t, dir, "a.txt", "put away\n")
	git("stash")
	if st, err := s.Status(t.Context(), dir); err != nil || st.Stashes != 1 || !st.Clean {
		t.Fatalf("with a stash: %+v, %v", st, err)
	}
}

// The page can read ordinary push settings with the identity. Only Git can
// choose between competing URL rewrites, including those outside the checkout.
func TestCheckoutVersionsReuseThePageReads(t *testing.T) {
	global := t.TempDir()
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(global, "config"))
	dir, git := tempRepo(t)
	s := New([]string{dir})
	ran := countGit(t)
	read := func(want ...string) *Status {
		t.Helper()
		if _, err := s.Summary(t.Context(), dir); err != nil {
			t.Fatal(err)
		}
		ran() // Warm the commit and origin as a poll would.
		st, err := s.Status(t.Context(), dir)
		if err != nil || st.CheckoutVersion == "" || st.PushVersion == "" {
			t.Fatalf("status: %+v, %v", st, err)
		}
		got := ran()
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Fatalf("a checkout's page ran %v, want %v", got, want)
		}
		return st
	}
	read("config", "status")
	git("remote", "add", "origin", "https://example.test/team/repo")
	before := read("config", "status")
	write(t, global, "config", "[url \"https://fork.test/\"]\n pushInsteadOf = https://example.test/\n")
	after := read("config", "remote", "status")
	if after.Repo.Remote != before.Repo.Remote || after.PushVersion == before.PushVersion || after.CheckoutVersion == before.CheckoutVersion {
		t.Fatal("an account's push rewrite passed the check against the cached fetch address")
	}
	write(t, global, "config", "[url \"https://other.test/\"]\n pushInsteadOf = https://example.test/\n")
	if read("config", "remote", "status").PushVersion == after.PushVersion {
		t.Fatal("a replacement rewrite left the destination unchanged")
	}
	git("remote", "remove", "origin")
	read("config", "status")
}

// Matching checkouts to a repository on GitHub needs their remotes and no
// status, and no process at all while no configuration has changed.
func TestOriginsReadNothingButTheRemotes(t *testing.T) {
	dir, git := tempRepo(t)
	git("remote", "add", "origin", "https://example.test/one.git")
	git("worktree", "add", "-q", "-b", "next", filepath.Join(dir, "linked"))
	ran := countGit(t)
	s := New([]string{dir})
	for _, want := range []int{2, 0} {
		repos, err := s.Origins(t.Context())
		if err != nil || len(repos) != 2 {
			t.Fatalf("origins: %+v, %v", repos, err)
		}
		for _, r := range repos {
			if r.Remote != "https://example.test/one.git" || r.Name != filepath.Base(r.Path) {
				t.Fatalf("origin: %+v", r)
			}
		}
		if got := ran(); len(got) != want {
			t.Fatalf("origins ran %v, want %d", got, want)
		}
	}
	// A linked worktree's remote is written in the main checkout.
	git("remote", "set-url", "origin", "https://example.test/two.git")
	if got := s.Origin(t.Context(), filepath.Join(dir, "linked")); got != "https://example.test/two.git" {
		t.Fatalf("a linked worktree's remote: %q", got)
	}
}

// The one status answers the files as the short format listed them: the same
// order, letters, labels and previous names.
func TestStateListsFilesAsTheShortFormatDid(t *testing.T) {
	dir, git := tempRepo(t)
	for _, name := range []string{"both.go", "gone.txt", "old name.txt", "typed", "z.txt", "sub/inner.txt"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		write(t, dir, name, strings.Repeat(name+"\n", 20))
	}
	git("add", "-A")
	git("commit", "-qm", "files")
	git("checkout", "-q", "-b", "theirs")
	write(t, dir, "m clash.txt", "theirs\n")
	write(t, dir, "z.txt", "theirs\n")
	git("add", "-A")
	git("commit", "-qm", "theirs")
	git("checkout", "-q", "main")
	write(t, dir, "m clash.txt", "ours\n")
	write(t, dir, "z.txt", "ours\n")
	git("add", "-A")
	git("commit", "-qm", "ours")
	merge := exec.Command("git", "merge", "theirs")
	merge.Dir = dir
	if err := merge.Run(); err == nil {
		t.Fatal("the merge was to stop on a conflict")
	}
	write(t, dir, "both.go", "staged\n")
	git("add", "both.go")
	write(t, dir, "both.go", "edited again\n")
	git("mv", "old name.txt", "a new\nname.txt")
	git("rm", "-q", "gone.txt")
	if err := os.Remove(filepath.Join(dir, "sub/inner.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "typed")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a.txt", filepath.Join(dir, "typed")); err != nil {
		t.Fatal(err)
	}
	write(t, dir, "café.txt", "new\n")
	write(t, dir, "intended.txt", "new\n")
	git("add", "-N", "intended.txt")

	s := New([]string{dir})
	short, err := s.run(t.Context(), dir, "status", "--porcelain=v1", "-z", "--untracked-files=normal")
	if err != nil {
		t.Fatal(err)
	}
	st, err := s.Status(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if want := parseStatus(short); len(want) != 9 || !reflect.DeepEqual(st.Files, want) {
		t.Fatalf("files:\n%+v\nthe short format:\n%+v", st.Files, want)
	}
	if st.Operation != "merge" || st.Repo.Conflicts != 2 || st.Repo.Untracked != 1 {
		t.Fatalf("status: %+v %+v", st.Operation, st.Repo)
	}
}

func TestParseStateSurvivesAWarningInFront(t *testing.T) {
	st := parseState("warning: could not open directory 'sealed/': Permission denied\n# branch.oid abc\x00# branch.head main\x00# branch.upstream origin/main\x00# branch.ab +2 -3\x00? new\nline.txt\x00")
	if st.oid != "abc" || st.branch != "main" || st.upstream != "origin/main" || st.gone || st.ahead != 2 || st.behind != 3 {
		t.Fatalf("state: %+v", st)
	}
	if len(st.files) != 1 || st.files[0].Path != "new\nline.txt" {
		t.Fatalf("files: %+v", st.files)
	}
}

func checkoutAheadOfUpstream(t *testing.T) (string, func(...string) string) {
	t.Helper()
	dir, git := tempRepo(t)
	git("remote", "add", "origin", "https://example.test/one.git")
	git("update-ref", "refs/remotes/origin/release", "HEAD")
	git("branch", "--set-upstream-to=origin/release", "main")
	git("commit", "--allow-empty", "-qm", "local change")
	return dir, git
}

// An index git cannot read hides the changes. The branch, commit and
// tracking information still come from the refs.
func TestSummaryOfAnUnreadableIndex(t *testing.T) {
	dir, git := checkoutAheadOfUpstream(t)
	other := strings.TrimSpace(git("commit-tree", "HEAD^{tree}", "-p", "HEAD^", "-m", "remote change"))
	if err := os.WriteFile(filepath.Join(dir, ".git", "index"), []byte("not an index"), 0o644); err != nil {
		t.Fatal(err)
	}
	s := New([]string{dir})
	r, err := s.Summary(t.Context(), dir)
	if err != nil || r.Branch != "main" || r.Head == "" || r.Detached || r.Empty || r.Dirty ||
		r.Upstream != "origin/release" || r.Gone || r.Ahead != 1 || r.Behind != 0 {
		t.Fatalf("summary: %+v, %v", r, err)
	}
	git("update-ref", "refs/remotes/origin/release", other)
	r, err = s.Summary(t.Context(), dir)
	if err != nil || r.Upstream != "origin/release" || r.Gone || r.Ahead != 1 || r.Behind != 1 {
		t.Fatalf("diverged: %+v, %v", r, err)
	}
	git("update-ref", "-d", "refs/remotes/origin/release")
	r, err = s.Summary(t.Context(), dir)
	if err != nil || r.Upstream != "origin/release" || !r.Gone || r.Ahead != 0 || r.Behind != 0 {
		t.Fatalf("gone: %+v, %v", r, err)
	}
	if _, err := s.Status(t.Context(), dir); err == nil {
		t.Fatal("a status git refused was answered")
	}
}

// A working tree too large to read before the request is over costs the list
// its changes and nothing else.
func TestSummaryOfACheckoutTooSlowToRead(t *testing.T) {
	dir, _ := checkoutAheadOfUpstream(t)
	want, err := New([]string{dir}).Summary(t.Context(), dir)
	if err != nil || want.Branch == "" || want.Head == "" || want.Subject == "" || want.Upstream != "origin/release" || want.Ahead != 1 {
		t.Fatalf("%+v, %v", want, err)
	}
	real, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	shim := t.TempDir()
	script := "#!/bin/sh\n[ \"$1\" = status ] && exec sleep 60\nexec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(shim, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", shim+string(os.PathListSeparator)+os.Getenv("PATH"))
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	got, err := New([]string{dir}).Summary(ctx, dir)
	if err != nil || ctx.Err() != nil {
		t.Fatalf("%v, with the request over: %v", err, ctx.Err())
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("summary: %+v, want %+v", got, want)
	}
}

// A folder in no checkout is told without starting git; one below a checkout,
// through a link too, is answered by git itself.
func TestToplevelStartsGitOnlyBelowACheckout(t *testing.T) {
	dir, _ := tempRepo(t)
	if err := os.MkdirAll(filepath.Join(dir, "deep/er"), 0o755); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	link := filepath.Join(outside, "link")
	if err := os.Symlink(filepath.Join(dir, "deep"), link); err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	ran := countGit(t)
	s := New([]string{dir})
	for _, path := range []string{outside, filepath.Join(outside, "missing")} {
		if got, err := s.Toplevel(t.Context(), path); err == nil {
			t.Fatalf("%s is in no checkout: %q", path, got)
		}
	}
	if got := ran(); len(got) != 0 {
		t.Fatalf("a folder in no checkout ran %v", got)
	}
	for _, path := range []string{dir, filepath.Join(dir, "deep/er"), link} {
		if got, err := s.Toplevel(t.Context(), path); err != nil || got != root {
			t.Fatalf("%s: %q, %v", path, got, err)
		}
	}
}
