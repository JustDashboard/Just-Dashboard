package backups

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

var (
	webID = strings.Repeat("a", 64)
	dbID  = strings.Repeat("b", 64)
)

type pauseEngine struct {
	refs              map[string]string
	state             map[string]PauseTarget
	pauses, resumes   []string
	onPause, onResume func(string) error
	afterPause        func()
}

func newPauseEngine() *pauseEngine {
	return &pauseEngine{
		refs: map[string]string{"web": webID, webID[:12]: webID, "db": dbID},
		state: map[string]PauseTarget{
			webID: {ID: webID, Running: true, StartedAt: "start-1"},
			dbID:  {ID: dbID, Running: true, StartedAt: "start-2"},
		},
	}
}

func (d *pauseEngine) InspectForPause(ctx context.Context, ref string) (PauseTarget, error) {
	if err := ctx.Err(); err != nil {
		return PauseTarget{}, err
	}
	if id, ok := d.refs[ref]; ok {
		ref = id
	}
	v, ok := d.state[ref]
	if !ok {
		return PauseTarget{}, ErrContainerGone
	}
	return v, nil
}

func (d *pauseEngine) setPaused(id string, paused bool) {
	v := d.state[id]
	v.Paused = paused
	d.state[id] = v
}

func (d *pauseEngine) PauseContainer(ctx context.Context, id, started string) (time.Time, error) {
	d.pauses = append(d.pauses, id)
	if !d.state[id].Running || d.state[id].Paused {
		return time.Time{}, errors.New("attempted to pause by name or pause a quiet container")
	}
	if d.onPause != nil {
		if err := d.onPause(id); err != nil {
			return time.Time{}, err
		}
	}
	d.setPaused(id, true)
	return time.Now(), ctx.Err()
}

func (d *pauseEngine) WatchPause(string, time.Time) PauseWatch { return nil }

func (d *pauseEngine) UnpauseContainer(ctx context.Context, id string, confirmed time.Time, _ PauseWatch) error {
	if _, bounded := ctx.Deadline(); !bounded || ctx.Err() != nil || confirmed.UnixNano() <= 0 || !d.state[id].Paused {
		return errors.New("unbounded, cancelled or unowned unpause")
	}
	d.resumes = append(d.resumes, id)
	if d.onResume != nil {
		if err := d.onResume(id); err != nil {
			return err
		}
	}
	d.setPaused(id, false)
	return nil
}

func (d *pauseEngine) RecordContainerAction(_ context.Context, _ int64, _, action string, err error) {
	if action == "pause" && err == nil && d.afterPause != nil {
		d.afterPause()
	}
}

func pauseJob(t *testing.T, s *Store, name string, refs ...string) *Job {
	t.Helper()
	job, err := s.Create(t.Context(), &Job{Name: name, Sources: []string{t.TempDir()}, PauseContainers: refs,
		TargetKind: TargetLocal, Target: TargetConfig{Path: t.TempDir()}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func pauseRunner(t *testing.T, s *Store, d *pauseEngine) *Runner {
	t.Helper()
	return NewRunner(s, t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil))).WithContainerPauser(d)
}

func checkPending(t *testing.T, s *Store, count int) {
	t.Helper()
	var got int
	if err := s.st.DB.QueryRow("SELECT count(*) FROM backup_container_pauses").Scan(&got); err != nil || got != count {
		t.Fatalf("pending pauses = %d, want %d: %v", got, count, err)
	}
}

func TestPauseLeavesTheDashboardAndMissingContainersRunning(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	d.state["own"] = PauseTarget{ID: "own", StartedAt: "backend", Running: true}
	d.state["stopped"] = PauseTarget{ID: "stopped"}
	d.setPaused(dbID, true)
	d.onPause = func(id string) error {
		if id == "own" {
			return ErrOwnContainer
		}
		return nil
	}
	job := pauseJob(t, s, "j", "own", "renamed", "db", "stopped", "web", webID[:12], webID)
	run, err := pauseRunner(t, s, d).Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != StatusSuccess || !slices.Equal(run.Manifest.PausedContainers, []string{"web"}) {
		t.Fatalf("unexpected pause evidence: %+v %v", run, err)
	}
	for _, line := range []string{
		"left own running: it is one of the dashboard's own containers",
		"left renamed out of the pause: Docker has no container of that name",
		"db needs no pause: already paused", "stopped needs no pause: not running",
		"paused web for the archive step", "resumed web",
	} {
		if !strings.Contains(run.Log, line) {
			t.Fatalf("log lacks %q:\n%s", line, run.Log)
		}
	}
	if !slices.Equal(d.pauses, []string{"own", webID}) || !slices.Equal(d.resumes, []string{webID}) || !d.state[dbID].Paused {
		t.Fatalf("unexpected mutations: %+v", d)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseCleanupOnFailureAndCancellation(t *testing.T) {
	for _, fault := range []string{"walk failure", "cancel", "second pause", "panic", "manual pause race"} {
		t.Run(fault, func(t *testing.T) {
			s, d := saveCheckStore(t), newPauseEngine()
			job := pauseJob(t, s, "job", "web", "db")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			d.onPause = func(id string) error {
				if id == dbID {
					switch fault {
					case "walk failure":
						return os.Remove(job.Sources[0])
					case "cancel":
						cancel()
					case "second pause":
						return errors.New("permission denied")
					case "panic":
						panic("fault during the second pause")
					case "manual pause race":
						d.setPaused(dbID, true)
						return ErrAlreadyPaused
					}
				}
				return nil
			}
			r := pauseRunner(t, s, d)
			func() {
				defer func() {
					v := recover()
					if fault == "panic" && v != "fault during the second pause" || fault != "panic" && v != nil {
						t.Fatalf("unexpected panic: %v", v)
					}
				}()
				if _, err := r.Execute(ctx, job.ID, "manual"); err != nil {
					t.Fatal(err)
				}
			}()
			runs, err := s.Runs(t.Context(), job.ID, 2)
			if err != nil || len(runs) != 1 || r.IsRunning(job.ID) || d.state[webID].Paused || !slices.Contains(d.resumes, webID) {
				t.Fatalf("cleanup missed the first container: %+v %v %v", d, runs, err)
			}
			run := runs[0]
			if fault == "manual pause race" {
				if !d.state[dbID].Paused || slices.Contains(d.resumes, dbID) || run.Status != StatusSuccess || !slices.Equal(run.Manifest.PausedContainers, []string{"web"}) {
					t.Fatalf("claimed a manual pause: %+v %+v", d, run)
				}
			} else if d.state[dbID].Paused || run.Status != StatusFailed || run.Artifact != "" || !strings.Contains(run.Log, "resumed web") {
				t.Fatalf("unsettled failure: %+v %+v", d, run)
			}
			checkPending(t, s, 0)
		})
	}
}

func TestBackupPauseWalkPanicAndResumeFault(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	r := pauseRunner(t, s, d)
	job := pauseJob(t, s, "job", "web", "db")
	runID, err := s.StartRun(t.Context(), job.ID, "manual")
	if err != nil {
		t.Fatal(err)
	}
	d.onResume = func(id string) error {
		if id == dbID {
			panic("resume fault")
		}
		return nil
	}
	func() {
		defer func() {
			if v := recover(); v != "walk fault" {
				t.Fatalf("lost the original panic: %v", v)
			}
		}()
		_ = r.withPausedContainers(t.Context(), runID, job.PauseContainers, &Manifest{}, io.Discard, func() error {
			if !d.state[webID].Paused || !d.state[dbID].Paused {
				t.Fatal("archive ran without its pauses")
			}
			panic("walk fault")
		})
	}()
	if d.state[webID].Paused || !d.state[dbID].Paused {
		t.Fatalf("a resume fault skipped other cleanup: %+v", d)
	}
	checkPending(t, s, 1)
	d.onResume = nil
	if err := r.RecoverInterruptedRuns(t.Context()); err != nil || d.state[dbID].Paused {
		t.Fatalf("did not recover the fault: %v", err)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseExcludesOverlappingJobsByID(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	a, b := pauseJob(t, s, "first", "web"), pauseJob(t, s, "second", webID[:12])
	r := pauseRunner(t, s, d)
	held, release := make(chan struct{}), make(chan struct{})
	d.afterPause = func() { close(held); <-release }
	done := make(chan error, 1)
	go func() {
		run, err := r.Execute(t.Context(), a.ID, "schedule")
		if err == nil && run.Status != StatusSuccess {
			err = errors.New(run.Log)
		}
		done <- err
	}()
	select {
	case <-held:
	case err := <-done:
		t.Fatalf("never paused: %v", err)
	case <-time.After(10 * time.Second):
		close(release)
		t.Fatal("timed out before the pause")
	}
	run, err := r.Execute(t.Context(), b.ID, "manual")
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "another backup") {
		t.Errorf("overlapping job borrowed the pause: %+v %v", run, err)
	}
	if err := r.recoverPauses(t.Context()); err != nil || !d.state[webID].Paused || len(d.resumes) != 0 {
		t.Errorf("live run was swept: %+v %v", d, err)
	}
	if err := r.RecoverInterruptedRuns(t.Context()); !errors.Is(err, ErrAlreadyRunning) {
		t.Errorf("startup recovery ran during a backup: %v", err)
	}
	close(release)
	if err := <-done; err != nil || d.state[webID].Paused || len(d.resumes) != 1 {
		t.Fatalf("owner did not resume: %+v %v", d, err)
	}
	checkPending(t, s, 0)
}

// Exit without running any defers, just as when the backend container is
// killed. The next server opens the real SQLite file and its WAL afresh.
func TestBackupPauseProcessRestart(t *testing.T) {
	if os.Getenv("JD_TEST_EXIT_DURING_BACKUP_PAUSE") == "1" {
		if _, err := os.Stat("pause-test"); err != nil {
			t.Fatal(err)
		}
		db, err := store.Open(".")
		if err != nil {
			t.Fatal(err)
		}
		d := newPauseEngine()
		d.afterPause = func() { os.Exit(21) }
		_, err = pauseRunner(t, NewStore(db, nil), d).Execute(t.Context(), 1, "schedule")
		t.Fatalf("did not reach the pause: %v", err)
	}

	root := t.TempDir()
	db, err := storetest.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	job := pauseJob(t, NewStore(db, nil), "nightly", "web")
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "pause-test"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), bin, "-test.run=^TestBackupPauseProcessRestart$")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "TMPDIR="+root, "JD_TEST_EXIT_DURING_BACKUP_PAUSE=1")
	out, err := cmd.CombinedOutput()
	var exited *exec.ExitError
	if !errors.As(err, &exited) || exited.ExitCode() != 21 {
		t.Fatalf("backup worker: %v %s", err, out)
	}
	reopened, err := store.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	s, d := NewStore(reopened, nil), newPauseEngine()
	checkPending(t, s, 1)
	// The old name now points at somebody else's manually paused container.
	d.refs["web"] = dbID
	d.setPaused(webID, true)
	d.setPaused(dbID, true)
	r := pauseRunner(t, s, d)
	for range 2 {
		if err := r.RecoverInterruptedRuns(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	run, err := s.LastRun(t.Context(), job.ID)
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "interrupted") || !strings.Contains(run.Log, "resumed web") ||
		!slices.Equal(d.resumes, []string{webID}) || !d.state[dbID].Paused || d.state[webID].Paused {
		t.Fatalf("recovery: %+v %+v %v", d, run, err)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseFailedResumeSurvivesAndRetries(t *testing.T) {
	for _, state := range []string{"still paused", "deleted job", "restarted container", "gone", "already resumed", "new manual pause"} {
		t.Run(state, func(t *testing.T) {
			s, d := saveCheckStore(t), newPauseEngine()
			job := pauseJob(t, s, "job", "web")
			d.onResume = func(string) error { return errors.New("Docker unavailable") }
			r := pauseRunner(t, s, d)
			run, err := r.Execute(t.Context(), job.ID, "manual")
			if err != nil || run.Status != StatusFailed || run.Artifact != "" || run.Manifest.Complete ||
				!strings.Contains(run.Log, "Docker unavailable") || !strings.Contains(run.Log, webID) || !d.state[webID].Paused {
				t.Fatalf("invisible failure: %+v %v", run, err)
			}
			checkPending(t, s, 1)
			if err := r.recoverPauses(t.Context()); err == nil || !strings.Contains(err.Error(), "Docker unavailable") {
				t.Fatalf("lost pending recovery: %v", err)
			}
			blocked, err := r.Execute(t.Context(), job.ID, "schedule")
			if err != nil || blocked.Status != StatusFailed || !strings.Contains(blocked.Log, "another backup") {
				t.Fatalf("borrowed an unresolved pause: %+v %v", blocked, err)
			}
			d.onResume = nil
			d.resumes = nil
			switch state {
			case "still paused":
				r.running[job.ID] = "" // A later run is waiting for the database.
			case "deleted job":
				if err := s.Delete(t.Context(), job.ID); err != nil {
					t.Fatal(err)
				}
			case "restarted container":
				d.state[webID] = PauseTarget{ID: webID, StartedAt: "another start", Running: true, Paused: true}
			case "gone":
				delete(d.state, webID)
			case "already resumed":
				d.setPaused(webID, false)
			case "new manual pause":
				d.onResume = func(string) error { return ErrPauseChanged }
			}
			if err := r.recoverPauses(t.Context()); err != nil {
				t.Fatal(err)
			}
			checkPending(t, s, 0)
			switch state {
			case "still paused", "deleted job":
				if d.state[webID].Paused || !slices.Equal(d.resumes, []string{webID}) {
					t.Fatalf("not recovered: %+v", d)
				}
			case "new manual pause":
				if !d.state[webID].Paused {
					t.Fatal("the operator's pause was undone")
				}
			default:
				if len(d.resumes) != 0 {
					t.Errorf("resumed a stale ID: %v", d.resumes)
				}
			}
			if state != "deleted job" {
				final, err := s.Run(t.Context(), run.ID)
				if err != nil || final.Status != StatusFailed || !strings.Contains(final.Log, "Container recovery:") {
					t.Errorf("recovery changed or lost run: %+v %v", final, err)
				}
			}
		})
	}
}

func TestBackupPauseOwnershipRequiresConfirmation(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	job := pauseJob(t, s, "nightly", "web")
	r := pauseRunner(t, s, d)
	d.onPause = func(id string) error {
		// Docker might have lost our response or somebody else could have
		// paused the container while the backend was out of contact.
		d.setPaused(id, true)
		return io.ErrUnexpectedEOF
	}
	run, err := r.Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "manually") || len(run.Manifest.PausedContainers) != 0 {
		t.Fatalf("ambiguous pause: %+v %v", run, err)
	}
	if err := r.RecoverInterruptedRuns(t.Context()); err == nil || !d.state[webID].Paused || len(d.resumes) != 0 {
		t.Fatalf("unconfirmed pause resumed: %+v %v", d, err)
	}
	checkPending(t, s, 1)
	d.setPaused(webID, false)
	if err := r.recoverPauses(t.Context()); err != nil {
		t.Fatal(err)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseStoreFaults(t *testing.T) {
	for _, op := range []string{"INSERT", "UPDATE", "DELETE"} {
		t.Run(op, func(t *testing.T) {
			s, d := saveCheckStore(t), newPauseEngine()
			job := pauseJob(t, s, "nightly", "web")
			r := pauseRunner(t, s, d)
			if _, err := s.st.DB.Exec("CREATE TRIGGER refuse BEFORE " + op + " ON backup_container_pauses BEGIN SELECT RAISE(ABORT, 'disk fault'); END"); err != nil {
				t.Fatal(err)
			}
			run, err := r.Execute(t.Context(), job.ID, "manual")
			if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "disk fault") || run.Artifact != "" || d.state[webID].Paused {
				t.Fatalf("store fault: %+v %+v %v", run, d, err)
			}
			if op == "INSERT" && len(d.pauses) != 0 || op != "INSERT" && !slices.Equal(d.resumes, []string{webID}) {
				t.Fatalf("wrong mutations on a failed %s: %+v", op, d)
			}
			if _, err := s.st.DB.Exec("DROP TRIGGER refuse"); err != nil {
				t.Fatal(err)
			}
			if err := r.recoverPauses(t.Context()); err != nil || len(d.resumes) > 1 {
				t.Fatalf("repeated an applied resume: %v %v", d.resumes, err)
			}
			checkPending(t, s, 0)
		})
	}
}

func TestBackupPauseRetryWhenRecordingFailureAlsoFailed(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	r := pauseRunner(t, s, d)
	job := pauseJob(t, s, "nightly", "web")
	d.onResume = func(string) error { return errors.New("Docker unavailable") }
	if _, err := s.st.DB.Exec(`CREATE TRIGGER disk_full BEFORE UPDATE ON backup_runs BEGIN SELECT RAISE(ABORT,'disk full'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Execute(t.Context(), job.ID, "schedule"); err == nil || !d.state[webID].Paused {
		t.Fatalf("expected a lost finish write and outstanding resume: %v", err)
	}
	if _, err := s.st.DB.Exec("DROP TRIGGER disk_full"); err != nil {
		t.Fatal(err)
	}
	d.onResume = nil
	if err := r.recoverPauses(t.Context()); err != nil || d.state[webID].Paused {
		t.Fatalf("mistook the stale status for a live worker: %v", err)
	}
	run, err := s.LastRun(t.Context(), job.ID)
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "resumed web") {
		t.Fatalf("failed cleanup not recorded: %+v %v", run, err)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseLostDuringCapture(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	r := pauseRunner(t, s, d)
	job := pauseJob(t, s, "nightly", "web")
	d.afterPause = func() { d.setPaused(webID, false) }
	run, err := r.Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != StatusFailed || run.Artifact != "" || len(d.resumes) != 0 || !strings.Contains(run.Log, "lost the pause") {
		t.Fatalf("published evidence of an interrupted pause: %+v %v", run, err)
	}
	checkPending(t, s, 0)
}

func TestBackupPauseRestartDuringRequest(t *testing.T) {
	s, d := saveCheckStore(t), newPauseEngine()
	job := pauseJob(t, s, "restart", "web")
	r := pauseRunner(t, s, d)
	d.onPause = func(id string) error {
		d.state[id] = PauseTarget{ID: id, Running: true, StartedAt: "different writer"}
		return nil
	}
	run, err := r.Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "manually") || run.Artifact != "" || len(run.Manifest.PausedContainers) > 0 {
		t.Fatalf("unverified capture: %+v %v", run, err)
	}
	if err := r.recoverPauses(t.Context()); err == nil || !d.state[webID].Paused || len(d.resumes) > 0 {
		t.Fatalf("lost uncertain pause: %v", err)
	}
	checkPending(t, s, 1)
}
