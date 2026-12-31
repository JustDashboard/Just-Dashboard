package jobs

import (
	"context"
	"errors"
	"log/slog"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestStartExclusiveScopesTheFamilyToItsOwner(t *testing.T) {
	m := testManager(t)
	release := make(chan struct{})
	defer close(release)
	run := func(context.Context, Emitter) error { <-release; return nil }
	for _, owner := range []int64{1, 2, 0} {
		first, started := m.StartExclusive("cloud.", Spec{Kind: "cloud.start", OwnerID: owner}, run)
		if !started || first.OwnerID != owner {
			t.Fatalf("owner %d did not get its own job: %+v", owner, first)
		}
		if got, ok := m.StartExclusive("cloud.", Spec{Kind: "cloud.stop", OwnerID: owner}, run); ok || got.ID != first.ID {
			t.Fatalf("owner %d got %+v instead of its own conflicting job", owner, got)
		}
	}
}

// An install of a VM provider has the same kind as any other install. Test
// every ordering, including the two families a certbot installation holds.
func TestPackageManagerJobsExcludeEachOther(t *testing.T) {
	kinds := []struct{ prefix, kind string }{
		{"packages.", "packages.install"}, {"packages.", "packages.remove"},
		{"packages.", "packages.refresh"}, {"packages.", "updates.apply"},
		{"certbot.", "certbot.install"},
	}
	for _, first := range kinds {
		t.Run(first.kind, func(t *testing.T) {
			m := testManager(t)
			release := make(chan struct{})
			defer close(release)
			run := func(context.Context, Emitter) error { <-release; return nil }
			held, started := m.StartExclusive(first.prefix, Spec{Kind: first.kind}, run)
			if !started {
				t.Fatal("first job refused")
			}
			for _, next := range kinds {
				if got, ok := m.StartExclusive(next.prefix, Spec{Kind: next.kind}, run); ok || got.ID != held.ID {
					t.Errorf("%s did not exclude %s: %+v", first.kind, next.kind, got)
				}
			}
			wantRenewal := first.kind != "certbot.install"
			if _, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renew"}, run); ok != wantRenewal {
				t.Errorf("certbot renewal beside %s: started = %v", first.kind, ok)
			}
		})
	}
	t.Run("simultaneous", func(t *testing.T) {
		m := testManager(t)
		start, release := make(chan struct{}), make(chan struct{})
		defer close(release)
		var wg sync.WaitGroup
		for _, next := range kinds {
			wg.Go(func() {
				<-start
				m.StartExclusive(next.prefix, Spec{Kind: next.kind}, func(context.Context, Emitter) error {
					<-release
					return nil
				})
			})
		}
		close(start)
		wg.Wait()
		if got := m.List(); len(got) != 1 {
			t.Fatalf("simultaneous starts registered %+v", got)
		}
	})
}

func TestExclusiveAdmissionHoldsTheTurnAndReleasesItOnFailure(t *testing.T) {
	m := testManager(t)
	refusal := errors.New("cannot write the hub job")
	run := func(context.Context, Emitter) error { return nil }
	admit := func(id string) error {
		if len(m.List()) != 0 || m.Cancel(id) {
			t.Error("a reservation was visible as a job")
		}
		if got, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.install"}, run); ok || got.ID != id {
			t.Errorf("a certbot install passed the reservation: %+v", got)
		}
		return refusal
	}
	_, started, err := m.StartExclusiveWithAdmission("packages.", Spec{Kind: "updates.apply"}, admit, run)
	if started || err != refusal || len(m.List()) != 0 {
		t.Fatalf("failed admission started = %v, err = %v, jobs = %+v", started, err, m.List())
	}
	if _, ok := m.StartExclusive("packages.", Spec{Kind: "packages.install"}, run); !ok {
		t.Fatal("the refusal kept the package manager reserved")
	}
}

// A second certbot fails on the lock the first holds, so a second start of
// the same family is refused while the first runs and allowed once it ends.
func TestStartExclusiveRefusesWhileTheFamilyRuns(t *testing.T) {
	m := testManager(t)
	release := make(chan struct{})
	first, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renew", Title: "Renewing a"},
		func(ctx context.Context, out Emitter) error {
			<-release
			return nil
		})
	if !ok {
		t.Fatal("the first certbot job was refused")
	}

	ran := false
	running, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.issue", Title: "Issuing b"},
		func(ctx context.Context, out Emitter) error {
			ran = true
			return nil
		})
	if ok || running.ID != first.ID {
		t.Fatalf("a second certbot job started beside the first: ok=%v job=%+v", ok, running)
	}
	if held, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.install"},
		func(context.Context, Emitter) error { return nil }); ok || held.ID != first.ID {
		t.Fatal("a free package manager let an install pass a running renewal")
	}
	// Another family is not held up by it.
	if _, ok := m.StartExclusive("packages.", Spec{Kind: "packages.install"},
		func(ctx context.Context, out Emitter) error { return nil }); !ok {
		t.Fatal("an unrelated job was refused")
	}

	close(release)
	waitFor(t, "the first job to finish", func() bool {
		j, _, _ := m.Get(first.ID)
		return j.Status != StatusRunning
	})
	next, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.issue"},
		func(ctx context.Context, out Emitter) error { return nil })
	if !ok {
		t.Fatal("refused after the first job finished")
	}
	waitFor(t, "the next job to finish", func() bool {
		j, _, _ := m.Get(next.ID)
		return j.Status != StatusRunning
	})
	if ran {
		t.Fatal("the refused job's runner ran")
	}
}

// Two requests arriving together are the case the lock is for: exactly one
// of them may start.
func TestStartExclusiveLetsOneOfManyThrough(t *testing.T) {
	m := testManager(t)
	release := make(chan struct{})
	defer close(release)
	var wg sync.WaitGroup
	var mu sync.Mutex
	started := 0
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renew"},
				func(ctx context.Context, out Emitter) error {
					<-release
					return nil
				}); ok {
				mu.Lock()
				started++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if started != 1 {
		t.Fatalf("%d certbot jobs started at once", started)
	}
}

// RunCmd streams a command somebody else built, and the console shows the
// argv it was given rather than the plumbing around it.
func TestEmitterRunCmdStreamsACommandTheCallerBuilt(t *testing.T) {
	m := testManager(t)
	job := m.Start(Spec{Kind: "test"}, func(ctx context.Context, out Emitter) error {
		cmd := exec.CommandContext(ctx, "sh", "-c", "echo out; echo err >&2; exit 3")
		code, err := out.RunCmd(cmd, []string{"certbot", "renew"})
		if err != nil {
			return err
		}
		if code != 3 {
			t.Errorf("exit code = %d", code)
		}
		return nil
	})
	waitFor(t, "the command to finish", func() bool {
		j, _, _ := m.Get(job.ID)
		return j.Status != StatusRunning
	})
	j, lines, _ := m.Get(job.ID)
	if j.ExitCode != 3 {
		t.Fatalf("job exit code = %d", j.ExitCode)
	}
	if lines[0].Stream != "status" || lines[0].Text != "$ certbot renew" {
		t.Fatalf("first line = %+v", lines[0])
	}
	var text []string
	for _, l := range lines[1:] {
		text = append(text, l.Stream+":"+l.Text)
	}
	joined := strings.Join(text, " ")
	if !strings.Contains(joined, "stdout:out") || !strings.Contains(joined, "stderr:err") {
		t.Fatalf("output = %q", joined)
	}
}

// Stopping a certbot job stops the tool, not only the watching: while the
// runner is still stopping what it started, the job reads as running and
// keeps its family's lock, so nothing else certbot can start and fail on
// certbot's own. It ends cancelled once the runner returns, and asking
// again meanwhile adds nothing.
func TestACancelledExclusiveJobHoldsItsLockUntilItStops(t *testing.T) {
	m := testManager(t)
	stopped := make(chan struct{})
	job, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renewal", Title: "Running certbot.service"},
		func(ctx context.Context, out Emitter) error {
			<-ctx.Done()
			out.Status("Stopping certbot.service.")
			<-stopped
			return ctx.Err()
		})
	if !ok {
		t.Fatal("the job was refused")
	}
	if !m.Cancel(job.ID) || !m.Cancel(job.ID) {
		t.Fatal("cancelling a job that is stopping was refused")
	}
	waitFor(t, "the runner to start stopping", func() bool {
		_, lines, _ := m.Get(job.ID)
		return len(lines) == 2
	})
	if j, _, _ := m.Get(job.ID); j.Status != StatusRunning {
		t.Fatalf("status while stopping = %s", j.Status)
	}
	if _, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renew"},
		func(ctx context.Context, out Emitter) error { return nil }); ok {
		t.Fatal("another certbot job started while the first was still stopping")
	}

	close(stopped)
	waitFor(t, "the job to end", func() bool {
		j, _, _ := m.Get(job.ID)
		return j.Status == StatusCancelled
	})
	_, lines, _ := m.Get(job.ID)
	if len(lines) != 2 || lines[0].Text != "Cancelled from the dashboard." {
		t.Fatalf("lines = %+v", lines)
	}
	if m.Cancel(job.ID) {
		t.Fatal("cancelled a job that had ended")
	}
	if _, ok := m.StartExclusive("certbot.", Spec{Kind: "certbot.renew"},
		func(ctx context.Context, out Emitter) error { return nil }); !ok {
		t.Fatal("refused once the stopped job had ended")
	}
}

// A family's hold ends however its job ends: a runner that panics, and one
// its timeout stopped, free the family for the next job. An engine's jobs on
// the Intrusion page are held this way, and a hold that outlived its job
// would refuse every fix after it.
func TestStartExclusiveFreesTheFamilyAfterAPanicOrATimeout(t *testing.T) {
	m := testManager(t)
	ends := map[string]Runner{
		"panic": func(context.Context, Emitter) error { panic("the runner broke") },
		"timeout": func(ctx context.Context, _ Emitter) error {
			<-ctx.Done()
			return ctx.Err()
		},
	}
	for name, run := range ends {
		job, ok := m.StartExclusive("crowdsec.", Spec{Kind: "crowdsec.hub", Title: name, Timeout: 20 * time.Millisecond}, run)
		if !ok {
			t.Fatalf("%s: the job did not start", name)
		}
		waitFor(t, name+" to end", func() bool {
			j, _, _ := m.Get(job.ID)
			return j.Status != StatusRunning
		})
		next, ok := m.StartExclusive("crowdsec.", Spec{Kind: "crowdsec.log"}, func(context.Context, Emitter) error { return nil })
		if !ok {
			t.Fatalf("after a %s the family was still held", name)
		}
		waitFor(t, "the next job to finish", func() bool {
			j, _, _ := m.Get(next.ID)
			return j.Status != StatusRunning
		})
	}
}

type privateJobLog chan string

func (l privateJobLog) Write(p []byte) (int, error) {
	l <- string(p)
	return len(p), nil
}

func TestPersonalJobFailureDoesNotLogTargetOrError(t *testing.T) {
	log := make(privateJobLog, 1)
	m := New(slog.New(slog.NewTextHandler(log, nil)))
	job := m.Start(Spec{Kind: "vms.create.aws", OwnerID: 1, Target: "private-cloud-vm"}, func(context.Context, Emitter) error {
		return errors.New("private-location")
	})
	done := awaitJob(t, m, job.ID)
	m.Shutdown()
	if done.Status != StatusFailed || done.Target != "private-cloud-vm" || done.OwnerID != 1 {
		t.Fatal("private target missing from owner's job")
	}
	select {
	case got := <-log:
		if !strings.Contains(got, job.ID) || !strings.Contains(got, job.Kind) || strings.Contains(got, "private-") {
			t.Fatal("shared job log omitted diagnostics or exposed personal data")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("missing private job failure record")
	}
}
