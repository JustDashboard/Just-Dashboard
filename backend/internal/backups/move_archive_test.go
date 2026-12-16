package backups

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const (
	moveSender  = "7a0d3c1e-0000-4000-8000-000000000002"
	moveCommand = "01JBNP65KQMEA7NCZBKGXQXS33"
)

func TestMoveArchiveReservationSurvivesRestart(t *testing.T) {
	ctx := t.Context()
	s, source, job := partnerFixture(t)
	r := NewRunner(s, t.TempDir(), slog.Default())
	check := func(context.Context) error { return nil }
	volumes := map[string]string{"shop-data": "/data"}
	prepare := func(r *Runner, job *Job) error {
		_, err := r.PrepareMove(ctx, job, moveSender, moveCommand, "shop", volumes, check)
		return err
	}
	if prepare(r, source) == nil {
		t.Fatal("accepted a non-partner job")
	}
	other := *job
	other.ID += 1
	release, err := r.reserveJob(&other, false)
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(prepare(r, job), ErrAlreadyRunning) {
		t.Fatal("accepted a concurrent scheduled backup to this pair")
	}
	release()
	if err := prepare(r, job); err != nil {
		t.Fatal(err)
	}
	if !r.JobBusy(&other) {
		t.Fatal("manual preflight missed another job in this pair")
	}
	if _, err := r.reserveJob(&other, false); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatal("another job took the same keeper")
	}
	if _, err := r.Execute(ctx, job.ID, "manual"); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("manual run = %v", err)
	}
	// Simulate termination after the transaction, before dispatch.
	next := NewRunner(s, t.TempDir(), slog.Default())
	if err := next.RecoverInterruptedRuns(ctx); err != nil {
		t.Fatal(err)
	}
	if err := prepare(next, job); err == nil {
		t.Fatal("issued a second run after restart")
	}
	runs, err := s.Runs(ctx, job.ID, 10)
	if err != nil || len(runs) != 1 || runs[0].Status != StatusFailed || runs[0].HubCommandID != "" {
		t.Fatalf("interrupted runs = %+v, %v", runs, err)
	}
}

func TestMoveArchiveOverPairedSFTP(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	s, remote := handOverFixture(t, false)
	if err := remote.local(t).Mkdir("/backups"); err != nil {
		t.Fatal(err)
	}
	remote.write(t, MoveAck, "an old acknowledgement")
	jobs, err := s.PartnerJobs(ctx, fixtureKeeper)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("jobs %v %v", jobs, err)
	}
	job := jobs[0]
	docker := &fakeVolumes{root: t.TempDir(), volumes: map[string]map[string]string{"shop-data": {}}}
	source := docker.mountpoint("shop-data")
	if err := os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "data"), []byte("persistent"), 0600); err != nil {
		t.Fatal(err)
	}
	job.Sources = []string{source}
	job, err = s.Update(ctx, job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := NewRunner(s, t.TempDir(), slog.Default()).WithVolumeProvisioner(docker)
	work, err := r.PrepareMove(ctx, job, moveSender, moveCommand, "shop", map[string]string{"shop-data": "/data"}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- work(ctx) }()
	client := remote.local(t)
	var raw []byte
	for len(raw) == 0 {
		select {
		case err := <-done:
			run, _ := s.LastRun(ctx, job.ID)
			t.Fatalf("worker ended before acknowledgement: %v (%+v)", err, run)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(20 * time.Millisecond):
			file, err := client.Open("/backups/" + moveMarker)
			if err == nil {
				raw, err = io.ReadAll(file)
				file.Close()
				if err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	var marker signedMove
	if err := json.Unmarshal(raw, &marker); err != nil {
		t.Fatal(err)
	}
	a := marker.Statement.Archive
	if a.CommandID != moveCommand || a.Project != "shop" || !a.validIDs() || a.JobID != job.ID || !moveDigest.MatchString(a.SHA256) {
		t.Fatalf("bad identity: %+v", a)
	}
	job, err = s.Get(ctx, job.ID)
	if err != nil || s.SentArchive(ctx, job) != nil || job.LastRun.Status != StatusRunning {
		t.Fatal("published before keeper verification")
	}
	// Read the actual upload from the in-memory SFTP server into a foreign
	// folder, with a second Dashboard store and no copy of the sender's key.
	keeper, _ := jobUpdateFixture(t)
	folder := t.TempDir()
	put := func(name string, b []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(folder, name), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	read := func(name string) []byte {
		t.Helper()
		text, ok := remote.read(t, "/backups/"+name)
		if !ok {
			t.Fatal("missing " + name)
		}
		return []byte(text)
	}
	cipher := read(a.filename())
	side := read(a.filename() + sidecarSuffix)
	put(moveMarker, raw)
	put(a.filename()+sidecarSuffix, side)
	put(a.filename()+".partial", cipher)
	since := time.Now().Add(-time.Hour)
	receive := func(want *ProjectArchive) (*KeptMove, error) {
		return keeper.ReceiveMove(ctx, folder, moveSender, fixtureKeeper, since, remote.client, want)
	}
	refuse := func(want *ProjectArchive) {
		t.Helper()
		if _, err := receive(want); err == nil {
			t.Fatal("accepted invalid evidence")
		}
	}
	refuse(nil)
	put(a.filename(), cipher)
	refuse(&a) // Restore cannot mint its own receipt.
	if _, err := keeper.ReceiveMove(ctx, folder, moveSender, fixtureKeeper, since, testHostSigner(t).PublicKey(), nil); err == nil {
		t.Fatal("accepted another signing key")
	}
	if _, err := keeper.ReceiveMove(ctx, folder, moveSender, "another-keeper", since, remote.client, nil); err == nil {
		t.Fatal("accepted another keeper")
	}
	forged := marker
	forged.Statement.Archive.Project = "another"
	b, _ := json.Marshal(forged)
	put(moveMarker, b)
	refuse(nil)
	put(moveMarker, raw)
	kept, err := receive(nil)
	if err != nil || kept.Archive != a || kept.Volumes["shop-data"] != "/data" || !kept.Current() || kept.CapturedAt.IsZero() {
		t.Fatalf("keeper: %+v %v", kept, err)
	}
	remote.write(t, MoveAck, kept.Binding)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	job, err = s.Get(ctx, job.ID)
	if err != nil {
		t.Fatal(err)
	}
	sent := s.SentArchive(ctx, job)
	if sent == nil || *sent != a || recoveryDigest(job.LastRun.Manifest) != kept.ManifestDigest {
		t.Fatalf("sender: %+v", sent)
	}
	if _, err := receive(&a); err != nil {
		t.Fatal(err)
	}
	wrong := a
	wrong.RunID++
	refuse(&wrong)
	put(a.filename()+sidecarSuffix, append(side, ' '))
	if kept.Current() {
		t.Fatal("modified sidecar still current")
	}
	refuse(&a)
	put(a.filename()+sidecarSuffix, side)
	put(a.filename(), cipher[:len(cipher)-1])
	refuse(&a)
	cipher[len(cipher)-1] ^= 1
	put(a.filename(), cipher)
	refuse(&a)
	if err := os.Remove(kept.Key); err != nil {
		t.Fatal(err)
	}
	refuse(&a)
	if err := os.Symlink(kept.Key+".partial", kept.Key); err != nil {
		t.Fatal(err)
	}
	refuse(&a)
	if err := os.Remove(kept.Key); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(kept.Key+".partial", kept.Key); err != nil {
		t.Fatal(err)
	}
	refuse(&a)
}

func TestMoveArchiveRequiresAllVolumeRoots(t *testing.T) {
	_, r, job, _ := sealedFixture(t, true)
	run := runJob(t, r, job)
	if err := r.verifyMoveRoots(t.Context(), run.Manifest, map[string]string{"shop-data": "/data"}, run.Artifact); err == nil {
		t.Fatal("a path stood in for a required volume")
	}
}

func TestMoveArchiveLedgerRejectsRebindingAndRollback(t *testing.T) {
	ctx := t.Context()
	s, _ := jobUpdateFixture(t)
	first := &KeptMove{
		moveStatement: moveStatement{Archive: ProjectArchive{
			CommandID: moveCommand, ArchiveID: newArchiveID(), Sender: moveSender, Keeper: fixtureKeeper,
			JobID: 3, RunID: 9, Project: "shop", SHA256: moveHash([]byte("first"))[7:],
		}},
		Binding: moveHash([]byte("first statement")),
	}
	if err := s.recordReceived(ctx, first, true); err != nil {
		t.Fatal(err)
	}
	if err := s.recordReceived(ctx, first, true); err != nil {
		t.Fatal("identical retry", err)
	}
	second := *first
	second.Binding = moveHash([]byte("second statement"))
	second.Archive.SHA256 = moveHash([]byte("second"))[7:]
	if err := s.recordReceived(ctx, &second, true); err == nil {
		t.Fatal("same run rebound")
	}
	second.Archive.RunID++
	second.Archive.CommandID = newArchiveID()
	if err := s.recordReceived(ctx, &second, true); err == nil {
		t.Fatal("same immutable archive ID reused")
	}
	second.Archive.ArchiveID = newArchiveID()
	second.Archive.CommandID = moveCommand
	if err := s.recordReceived(ctx, &second, true); err == nil {
		t.Fatal("same command reused")
	}
	second.Archive.CommandID = newArchiveID()
	if err := s.recordReceived(ctx, &second, true); err != nil {
		t.Fatal(err)
	}
	for _, collect := range []bool{true, false} {
		if err := s.recordReceived(ctx, first, collect); err == nil {
			t.Fatal("old marker restored superseded receipt")
		}
	}
}
