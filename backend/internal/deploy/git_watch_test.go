package deploy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type gitRevisionFake struct {
	revision string
	err      error
}

func (r *gitRevisionFake) ResolveGitRevision(context.Context, DraftSourceConfig) (string, error) {
	return r.revision, r.err
}

func gitWatchFixture(t *testing.T) (*releaseStoreFixture, *gitRevisionFake, *GitWatcher) {
	t.Helper()
	f := newReleaseStoreFixture(t)
	f.addPlan(t, 1, strings.Repeat("a", 40))
	source := DraftSourceConfig{Kind: SourceGit, Mode: SourceModeGitURL, URL: "https://github.com/acme/app.git", Ref: "main"}
	identity := SourceIdentity{Kind: SourceGit, Remote: source.URL, Repository: "acme/app", Ref: "main", Revision: strings.Repeat("a", 40)}
	if _, err := f.base.DB.Exec(`DELETE FROM deploy_sources WHERE environment_id=?`, f.envID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.base.DB.Exec(`INSERT INTO deploy_sources(environment_id,revision,kind,config_json,identity_json,digest,created_at) VALUES(?,1,'git',?,?,?,?)`,
		f.envID, string(mustJSON(source)), string(mustJSON(identity)), digestBytes(mustJSON(source), mustJSON(identity)), f.now.Unix()); err != nil {
		t.Fatal(err)
	}
	resolver := &gitRevisionFake{revision: identity.Revision}
	watcher := NewGitWatcher(f.runs, resolver, func(ctx context.Context, target GitWatchTarget, revision, key string, changedPaths []string) (*EngineRun, error) {
		metadata := map[string]any{"changedPaths": []string{}}
		if len(changedPaths) > 0 {
			metadata["changedPaths"] = changedPaths
		}
		run, _, err := f.runs.Enqueue(ctx, RunRequest{ProjectID: target.ProjectID, EnvironmentID: target.EnvironmentID,
			Operation: OperationDeploy, Trigger: TriggerGitPush, Actor: "git-monitor", IdempotencyKey: key,
			RequestDigest: fmt.Sprint(target.PlanRevision), PlanRevision: target.PlanRevision,
			ExpectedPlanRevision: target.PlanRevision, SourceRevision: revision, Metadata: mustJSON(metadata)})
		return run, err
	})
	return f, resolver, watcher
}

func enqueueGitFixture(t *testing.T, f *releaseStoreFixture, revision string, trigger TriggerKind) *EngineRun {
	t.Helper()
	run, _, err := f.runs.Enqueue(context.Background(), RunRequest{ProjectID: f.projectID, EnvironmentID: f.envID,
		Operation: OperationDeploy, Trigger: trigger, Actor: "test", RequestDigest: "fixture", PlanRevision: 1, SourceRevision: revision})
	if err != nil {
		t.Fatal(err)
	}
	return run
}

func assertGitRunCount(t *testing.T, f *releaseStoreFixture, want int) {
	t.Helper()
	var got int
	if err := f.base.DB.QueryRow(`SELECT COUNT(*) FROM deploy_runs WHERE environment_id=?`, f.envID).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("runs=%d, want %d", got, want)
	}
}

func TestGitWatcherDefaultsPinCommitsAndRememberFailedAttempts(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := context.Background()
	status, err := f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || !status.Automatic || status.Status != "awaiting_first_deployment" {
		t.Fatalf("initial status=%+v, %v", status, err)
	}
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 0)
	// Older runs have no new source_revision column value. Their saved source
	// identity still establishes the baseline when the feature is upgraded.
	enqueueGitFixture(t, f, "", TriggerManual)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 1)

	resolver.revision = strings.Repeat("b", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
	status, err = f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Status != "watching" || status.Revision != resolver.revision {
		t.Fatalf("watch status=%+v, %v", status, err)
	}
	run, err := f.runs.Run(ctx, status.RunID)
	if err != nil {
		t.Fatal(err)
	}
	resolver.revision = strings.Repeat("c", 40)
	plan, err := f.runs.ExecutionPlan(ctx, *run)
	if err != nil || plan.SourceIdentity.Revision != strings.Repeat("b", 40) {
		t.Fatalf("pinned plan=%+v, %v", plan, err)
	}
	if _, err := f.base.DB.Exec(`UPDATE deploy_runs SET source_revision=? WHERE id=?`, resolver.revision, run.ID); err == nil {
		t.Fatal("source revision was mutable")
	}
	if _, err := f.runs.RequestCancellation(ctx, run.ID); err != nil {
		t.Fatal(err)
	}
	retry, _, err := f.runs.Retry(ctx, run.ID, "operator", "retry")
	if err != nil || retry.SourceRevision != run.SourceRevision {
		t.Fatalf("retry=%+v, %v", retry, err)
	}
	assertGitRunCount(t, f, 3)

	resolver.revision = strings.Repeat("b", 40)
	restarted := NewGitWatcher(NewOrchestrationStore(f.base), resolver, watcher.dispatch)
	if err := restarted.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 3)
	resolver.revision = strings.Repeat("c", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 4)
	// Force-pushing the branch back to an earlier object is still a new change.
	resolver.revision = strings.Repeat("b", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 5)
	if _, err := NewStore(f.base, nil, nil).Archive(ctx, f.projectID); err != nil {
		t.Fatal(err)
	}
	resolver.revision = strings.Repeat("d", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 5)
}

func TestGitWatcherErrorsAndConcurrentProviderDeliveryDoNotDuplicateRuns(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := context.Background()
	enqueueGitFixture(t, f, strings.Repeat("a", 40), TriggerManual)
	resolver.err = errors.New("private credential must not be exposed")
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	status, err := f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Status != "unavailable" || strings.Contains(string(mustJSON(status)), "credential") {
		t.Fatalf("error status=%+v, %v", status, err)
	}
	assertGitRunCount(t, f, 1)
	resolver.err, resolver.revision = nil, strings.Repeat("b", 40)
	targets, err := f.runs.gitWatchTargets(ctx, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	errorsCh := make(chan error, 3)
	for i := 0; i < 2; i++ {
		group.Add(1)
		go func() { defer group.Done(); errorsCh <- watcher.check(ctx, targets[0], nil) }()
	}
	group.Add(1)
	go func() {
		defer group.Done()
		_, _, err := f.runs.Enqueue(ctx, RunRequest{ProjectID: f.projectID, EnvironmentID: f.envID,
			Operation: OperationDeploy, Trigger: TriggerGitHub, Actor: "webhook", RequestDigest: "provider", PlanRevision: 1, SourceRevision: resolver.revision})
		errorsCh <- err
	}()
	group.Wait()
	for i := 0; i < 3; i++ {
		if err := <-errorsCh; err != nil {
			t.Fatal(err)
		}
	}
	assertGitRunCount(t, f, 2)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
}

func TestGitWatcherRecoversEnqueueBeforeCursorWrite(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := context.Background()
	enqueueGitFixture(t, f, strings.Repeat("a", 40), TriggerManual)
	resolver.revision = strings.Repeat("b", 40)
	dispatch := watcher.dispatch
	watcher.dispatch = func(ctx context.Context, target GitWatchTarget, revision, key string, changedPaths []string) (*EngineRun, error) {
		run, err := dispatch(ctx, target, revision, key, changedPaths)
		if err != nil {
			return nil, err
		}
		return run, errors.New("simulated interruption after durable enqueue")
	}
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
	watcher.dispatch = dispatch
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
	status, err := f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Status != "watching" || status.Revision != resolver.revision {
		t.Fatalf("recovered status=%+v, %v", status, err)
	}
}

func TestResolveGitRevisionOnlyReadsExactBranch(t *testing.T) {
	bin := t.TempDir()
	script := "#!/bin/sh\n[ \"$1\" = ls-remote ] && [ \"$2\" = --exit-code ] && [ \"$3\" = --refs ] && [ \"$5\" = refs/heads/main ] || exit 9\nprintf '%s\\t%s\\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/heads/main\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	analyzer := NewHostSourceAnalyzer(nil, nil, t.TempDir(), nil, nil)
	source := DraftSourceConfig{Kind: SourceGit, Mode: SourceModeGitURL, URL: "https://github.com/acme/app.git", Ref: "main"}
	revision, err := analyzer.ResolveGitRevision(context.Background(), source)
	if err != nil || revision != strings.Repeat("a", 40) {
		t.Fatalf("revision=%s, %v", revision, err)
	}
	source.Ref = "--upload-pack=bad"
	if _, err := analyzer.ResolveGitRevision(context.Background(), source); err == nil {
		t.Fatal("accepted an option as a ref")
	}
}

// A manual deploy's requested ref/tag needs a different remote observation
// error split than the configured-branch path: git ls-remote --exit-code
// exits 2 specifically for "talked to the remote fine, found no such ref",
// which must become ref_not_found (400) rather than source_unavailable (502).
func TestResolveGitRefDistinguishesNotFoundFromUnavailable(t *testing.T) {
	bin := t.TempDir()
	script := "#!/bin/sh\n" +
		"[ \"$1\" = ls-remote ] || exit 1\n" +
		"case \"$5\" in\n" +
		"  refs/heads/v1.4.2) printf '%s\\t%s\\n' bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb refs/heads/v1.4.2 ;;\n" +
		"  refs/heads/missing) exit 2 ;;\n" +
		"  *) exit 128 ;;\n" +
		"esac\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	analyzer := NewHostSourceAnalyzer(nil, nil, t.TempDir(), nil, nil)
	source := DraftSourceConfig{Kind: SourceGit, Mode: SourceModeGitURL, URL: "https://github.com/acme/app.git", Ref: "main"}

	revision, err := analyzer.ResolveGitRef(context.Background(), source, "v1.4.2")
	if err != nil || revision != strings.Repeat("b", 40) {
		t.Fatalf("resolved tag = %s, %v", revision, err)
	}
	if _, err := analyzer.ResolveGitRef(context.Background(), source, "missing"); !errors.Is(err, ErrRefNotFound) {
		t.Fatalf("missing ref error = %v, want ErrRefNotFound", err)
	}
	if _, err := analyzer.ResolveGitRef(context.Background(), source, "network-down"); !errors.Is(err, ErrSourceUnavailable) {
		t.Fatalf("unreachable remote error = %v, want ErrSourceUnavailable", err)
	}
	// A pull request head is not a branch or tag, however well-formed: a
	// manual run must not deploy a fork's commit past the preview flow's
	// approval, so it is refused before git runs (the fake would answer 128).
	for _, ref := range []string{"refs/pull/1/head", "refs/merge-requests/2/head"} {
		_, err := analyzer.ResolveGitRef(context.Background(), source, ref)
		if !errors.Is(err, ErrInvalidRef) || !strings.Contains(err.Error(), "is not a valid branch or tag name") {
			t.Fatalf("ResolveGitRef(%q) = %v, want ErrInvalidRef", ref, err)
		}
	}
}

// While the live runtime is stopped, an observed branch change is recorded
// but never dispatched. Starting the runtime back up does not retroactively
// deploy the commit that was already observed and suppressed — the same
// caching behaviour an ignored watch path already relies on — but a further
// branch change is eligible again.
func TestGitWatcherSuppressesAutomaticDeploymentWhileTheLiveRuntimeIsStopped(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := context.Background()
	run, lease := f.claimedRun(t, 1)
	release := f.candidate(t, *run, lease, fakeContentDigest("git-watch-stop"))
	if _, err := f.base.DB.Exec(`
		INSERT INTO deploy_release_runtimes(
		  release_id, environment_id, kind, runtime_id, name, working_directory,
		  host, port, state, metadata_json, created_at, updated_at)
		VALUES(?, ?, 'container', 'git-watch-runtime', '', '', '127.0.0.1', 31999, 'live', '{}', ?, ?)`,
		release.Release.ID, f.envID, f.now.Unix(), f.now.Unix()); err != nil {
		t.Fatal(err)
	}
	f.finishCandidate(t, release.Release.ID, run.ID, lease.Token)
	if _, err := f.base.DB.Exec(
		`UPDATE deploy_release_runtimes SET state='stopped' WHERE release_id=?`, release.Release.ID,
	); err != nil {
		t.Fatal(err)
	}

	resolver.revision = strings.Repeat("b", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 1)
	status, err := f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Reason != "stopped" || status.Revision != resolver.revision {
		t.Fatalf("status while stopped = %+v, err = %v", status, err)
	}

	if _, err := f.base.DB.Exec(
		`UPDATE deploy_release_runtimes SET state='live' WHERE release_id=?`, release.Release.ID,
	); err != nil {
		t.Fatal(err)
	}
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 1)

	resolver.revision = strings.Repeat("c", 40)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
	status, err = f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Status != "watching" || status.Revision != resolver.revision {
		t.Fatalf("status after restart = %+v, err = %v", status, err)
	}
}

type countedGitRevision struct {
	calls atomic.Int32
}

func (r *countedGitRevision) ResolveGitRevision(context.Context, DraftSourceConfig) (string, error) {
	r.calls.Add(1)
	return strings.Repeat("a", 40), nil
}

func TestGitWatchPassSharesOnlyTheSameRemoteRefAndCredential(t *testing.T) {
	ctx := t.Context()
	source := DraftSourceConfig{Kind: SourceGit, Mode: SourceModeGitURL, URL: "https://github.com/acme/app.git", Ref: "main"}
	resolver := &countedGitRevision{}
	pass := &gitWatchPass{began: time.Now()}
	observe := func(p *gitWatchPass, src DraftSourceConfig, cursor gitWatchCursor) {
		revision, err := p.resolve(ctx, resolver, src, cursor)
		if err != nil || revision != strings.Repeat("a", 40) {
			t.Errorf("observation = %q, %v", revision, err)
		}
	}
	var group sync.WaitGroup
	for i := range 8 {
		group.Go(func() {
			src := source
			src.Subdirectory = fmt.Sprintf("service-%d", i)
			if i%2 == 0 {
				src.Ref = "refs/heads/main"
			}
			observe(pass, src, gitWatchCursor{Revision: strings.Repeat("a", 40)})
		})
	}
	group.Wait()
	if got := resolver.calls.Load(); got != 1 {
		t.Fatalf("eight services watching main used %d remote reads", got)
	}
	ref, remote, private, bad := source, source, source, source
	ref.Ref = "staging"
	remote.URL = "https://github.com/acme/other.git"
	private.CredentialID = 3
	bad.Subdirectory = "../outside"
	for _, src := range []DraftSourceConfig{ref, remote, private} {
		observe(pass, src, gitWatchCursor{})
	}
	if _, err := pass.resolve(ctx, resolver, bad, gitWatchCursor{}); err == nil {
		t.Fatal("an invalid source borrowed another environment's observation")
	}
	observe(nil, source, gitWatchCursor{}) // webhook
	observe(&gitWatchPass{began: time.Now()}, source, gitWatchCursor{})
	observe(pass, source, gitWatchCursor{CheckedAt: pass.began.Unix()})
	pass.began = time.Now().Add(-GitWatchInterval)
	observe(pass, source, gitWatchCursor{})
	if got := resolver.calls.Load(); got != 8 {
		t.Fatalf("got %d remote reads, want separate observations for distinct targets, hooks and passes", got)
	}
}

func TestGitWatcherDoesNotQueueABorrowedHeadAfterANewerManualDeploy(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := t.Context()
	f.now = time.Now().Add(-time.Minute)
	enqueueGitFixture(t, f, resolver.revision, TriggerManual)
	if err := watcher.poll(ctx); err != nil {
		t.Fatal(err)
	}
	targets, err := f.runs.gitWatchTargets(ctx, f.projectID, f.envID)
	if err != nil || len(targets) != 1 {
		t.Fatalf("targets=%v, err=%v", targets, err)
	}

	// Another environment saw B at the start of this pass. Before this
	// environment reached a worker, an operator deployed the newer head C.
	pass := &gitWatchPass{began: time.Now()}
	resolver.revision = strings.Repeat("b", 40)
	if _, err := pass.resolve(ctx, resolver, targets[0].Source, gitWatchCursor{}); err != nil {
		t.Fatal(err)
	}
	resolver.revision = strings.Repeat("c", 40)
	manual := enqueueGitFixture(t, f, resolver.revision, TriggerManual)
	if err := watcher.check(ctx, targets[0], pass); err != nil {
		t.Fatal(err)
	}
	assertGitRunCount(t, f, 2)
	cursor, err := f.runs.gitWatchCursor(ctx, f.envID)
	if err != nil || cursor.Revision != resolver.revision || cursor.RunID != manual.ID {
		t.Fatalf("cursor=%+v, err=%v, want the manual deploy of C", cursor, err)
	}
}

// A pass over an unmoved branch wrote and synced a row every five seconds
// for each environment. The check is still made; its time is written while a
// reader would otherwise take it for a check that stopped.
func TestAnUnmovedBranchIsNotedEveryFewPasses(t *testing.T) {
	f, resolver, watcher := gitWatchFixture(t)
	ctx := context.Background()
	enqueueGitFixture(t, f, strings.Repeat("a", 40), TriggerManual)
	resolver.revision = strings.Repeat("a", 40)
	at := time.Now().UTC().Truncate(time.Second)
	f.runs.now = func() time.Time { return at }
	checked := func() int64 {
		t.Helper()
		if err := watcher.poll(ctx); err != nil {
			t.Fatal(err)
		}
		cursor, err := f.runs.gitWatchCursor(ctx, f.envID)
		if err != nil {
			t.Fatal(err)
		}
		return cursor.CheckedAt
	}
	checked()
	first := checked()
	if first != at.Unix() {
		t.Fatalf("checked at %d, want %d", first, at.Unix())
	}
	at = at.Add(GitWatchInterval)
	if got := checked(); got != first {
		t.Fatalf("five seconds later the row was written again: %d", got)
	}
	at = at.Add(2 * GitWatchInterval)
	if got := checked(); got != at.Unix() {
		t.Fatalf("fifteen seconds later the check was noted at %d, want %d", got, at.Unix())
	}
	at = at.Add(GitWatchInterval)
	resolver.err = errors.New("the host is down")
	if got := checked(); got != at.Unix() {
		t.Fatalf("a check that failed was noted at %d, want at once", got)
	}
	status, err := f.runs.GitWatchStatus(ctx, f.projectID, f.envID)
	if err != nil || status.Status != "unavailable" {
		t.Fatalf("status %+v, %v", status, err)
	}
}
