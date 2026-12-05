package backups

import (
	"errors"
	"log/slog"
	"math"
	"os"
	"strings"
	"sync"
	"testing"
)

// fakeStaging stands in for the staging filesystem's free and total bytes;
// free answers each call in turn, the last one again once they run out.
func fakeStaging(t *testing.T, total int64, free ...int64) *int {
	t.Helper()
	was := statStaging
	var mu sync.Mutex
	calls := 0
	statStaging = func(string) (int64, int64, error) {
		mu.Lock()
		defer mu.Unlock()
		f := free[min(calls, len(free)-1)]
		calls++
		return f, total, nil
	}
	t.Cleanup(func() { statStaging = was })
	return &calls
}

const gib = int64(1) << 30

// A restore test always leaves 1 GiB or 5% of the filesystem free, whichever
// is larger.
func TestARestoreTestKeepsItsRoomInStaging(t *testing.T) {
	for _, tc := range []struct {
		name              string
		free, total, need int64
		ok                bool
	}{
		{"1 GiB left on a small disk", 3 * gib, 10 * gib, 2 * gib, true},
		{"a byte under 1 GiB left", 3 * gib, 10 * gib, 2*gib + 1, false},
		{"5% of a large disk", 8 * gib, 100 * gib, 3 * gib, true},
		{"under 5% of a large disk", 8 * gib, 100 * gib, 3*gib + 1, false},
	} {
		fakeStaging(t, tc.total, tc.free)
		err := keepStagingRoom(t.TempDir(), tc.need, "the step")
		if (err == nil) != tc.ok || (err != nil && (!errors.Is(err, ErrNoSpace) || !strings.Contains(err.Error(), "the step needs about"))) {
			t.Errorf("%s = %v", tc.name, err)
		}
	}
}

// Without room to copy and unpack the archive, the test is refused before it
// writes anything or records a verdict.
func TestARestoreTestWithoutRoomIsRefusedBeforeItBegins(t *testing.T) {
	s, runner, _, run, checker, _ := recoveryFixture(t)
	fakeStaging(t, 10*gib, gib/2)
	record, err := runner.VerifyRestoreBy(t.Context(), run.ID, RestoreHubLink)
	if !errors.Is(err, ErrNoSpace) || record != nil {
		t.Fatalf("without room = %+v %v", record, err)
	}
	if found, err := s.RestoreTestAfter(t.Context(), run.ID, 0, RestoreHubLink); err != nil || found != nil {
		t.Fatalf("a refused test left a record: %+v %v", found, err)
	}
	if checker.directory != "" {
		t.Fatal("the application check ran")
	}
	entries, _ := os.ReadDir(runner.stage)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "restore-check-") {
			t.Fatalf("a workspace was made: %s", e.Name())
		}
	}
}

// Room that runs low while unpacking stops the test, removes what it wrote, and
// records why, marked so it is not read as a verdict on the backup.
func TestARestoreTestStopsWhenStagingRunsLowWhileUnpacking(t *testing.T) {
	_, runner, _, run, checker, _ := recoveryFixture(t)
	calls := fakeStaging(t, 10*gib, 9*gib, gib/2)
	record, err := runner.VerifyRestoreBy(t.Context(), run.ID, RestoreHubLink)
	if !errors.Is(err, ErrNoSpace) || record == nil || record.State != "failed" || !record.NoSpace ||
		!strings.Contains(record.Detail, "free space") || !record.CleanupComplete {
		t.Fatalf("ran low = %+v %v", record, err)
	}
	if *calls < 2 || checker.directory != "" {
		t.Fatalf("checked the room %d times; the check ran in %q", *calls, checker.directory)
	}
	entries, _ := os.ReadDir(runner.stage)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "restore-check-") {
			t.Fatalf("the workspace was kept: %s", e.Name())
		}
	}
}

// An archive on a remote destination is not fetched into staging when there
// is no room for it: the refusal comes before any connection.
func TestARemoteArchiveIsNotFetchedWithoutRoom(t *testing.T) {
	_, _, local, _, _, _ := recoveryFixture(t)
	// jobUpdateFixture's job is an S3 one, in a store that can seal its keys.
	s, job := jobUpdateFixture(t)
	runner := NewRunner(s, t.TempDir(), slog.New(slog.DiscardHandler)).WithRecoveryChecker(&recoveryFixtureChecker{})
	ctx := t.Context()
	job.Recovery = local.Recovery
	// Nothing listens there: a fetch the check failed to stop is refused at
	// once rather than reaching a real service.
	job.Target.Endpoint = "http://127.0.0.1:1"
	job, err := s.Update(ctx, job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	runID, err := s.StartRun(ctx, job.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.FinishRun(ctx, runID, StatusSuccess, "remote/archive.tar.gz", 3*gib, ""); err != nil {
		t.Fatal(err)
	}
	fakeStaging(t, 10*gib, 3*gib)
	_, err = runner.VerifyRestoreBy(ctx, runID, RestoreHubLink)
	if !errors.Is(err, ErrNoSpace) || !strings.Contains(err.Error(), "fetching the archive") {
		t.Fatalf("without room for the fetch = %v", err)
	}
	entries, _ := os.ReadDir(runner.stage)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "read-") {
			t.Fatalf("a fetch folder was made: %s", e.Name())
		}
	}
}

// A filesystem that reports a vast block count is held at the largest int64
// rather than wrapping to a negative free space that refuses every test.
func TestStagingBytesDoNotWrap(t *testing.T) {
	for _, tc := range []struct {
		blocks uint64
		size   int64
		want   int64
	}{
		{10, 4096, 40960},
		{^uint64(0), 4096, math.MaxInt64},
		{uint64(math.MaxInt64/4096) + 1, 4096, math.MaxInt64},
		{uint64(math.MaxInt64 / 4096), 4096, math.MaxInt64 / 4096 * 4096},
		{10, 0, 0},
	} {
		if got := fsBytes(tc.blocks, tc.size); got != tc.want {
			t.Errorf("fsBytes(%d, %d) = %d, want %d", tc.blocks, tc.size, got, tc.want)
		}
	}
}

// An automatic test after a run that staging has no room for is recorded in
// the run's log as not run, not left as a silent failure.
func TestAnAutomaticRestoreTestWithoutRoomIsRecordedAsSkipped(t *testing.T) {
	s, runner, job, _, _, _ := recoveryFixture(t)
	ctx := t.Context()
	job.Recovery.Automatic = true
	if _, err := s.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	fakeStaging(t, 10*gib, gib/2)
	next, err := runner.Execute(ctx, job.ID, "test")
	if err != nil || next.Status != StatusSuccess {
		t.Fatalf("run = %+v %v", next, err)
	}
	if !strings.Contains(next.Log, "SKIPPED: the automatic restore test could not run to its end") ||
		!strings.Contains(next.Log, "short of free space") {
		t.Fatalf("run log = %q", next.Log)
	}
}
