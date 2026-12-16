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

func moveJobFixture(t *testing.T, s *Store, job *Job) (*Job, *fakeVolumes, MoveTemplate) {
	t.Helper()
	docker := &fakeVolumes{root: t.TempDir(), volumes: map[string]map[string]string{"shop-data": {}}}
	source := docker.mountpoint("shop-data")
	if err := os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "data"), []byte("persistent"), 0600); err != nil {
		t.Fatal(err)
	}
	template := MoveTemplate{Digest: moveHash([]byte("template")), Image: "shop@" + moveHash([]byte("image")),
		Volumes: map[string]string{"shop-data": "/data"}}
	job.Sources = []string{source}
	job.Recovery = &RecoveryPlan{Image: template.Image, Command: []string{"check"}, SchemaVersion: "1", ExpectedOutputDigest: moveHash([]byte("ok"))}
	updated, err := s.Update(t.Context(), job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	return updated, docker, template
}

func TestMoveArchiveReservationSurvivesRestart(t *testing.T) {
	ctx := t.Context()
	s, source, job := partnerFixture(t)
	job, docker, template := moveJobFixture(t, s, job)
	r := NewRunner(s, t.TempDir(), slog.Default()).WithVolumeProvisioner(docker)
	check := func(context.Context) error { return nil }
	prepare := func(r *Runner, job *Job) error {
		_, err := r.PrepareMove(ctx, job, moveSender, moveCommand, "shop", template, check)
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
	next := NewRunner(s, t.TempDir(), slog.Default()).WithVolumeProvisioner(docker)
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
	job, docker, template := moveJobFixture(t, s, jobs[0])
	r := NewRunner(s, t.TempDir(), slog.Default()).WithVolumeProvisioner(docker)
	work, err := r.PrepareMove(ctx, job, moveSender, moveCommand, "shop", template, func(context.Context) error { return nil })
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
	forged = marker
	forged.Statement.TemplateDigest = moveHash([]byte("stale definition"))
	b, _ = json.Marshal(forged)
	put(moveMarker, b)
	refuse(nil)
	put(moveMarker, raw)
	kept, err := receive(nil)
	if err != nil || kept.Archive != a || kept.TemplateDigest != template.Digest || kept.Volumes["shop-data"] != "/data" || !kept.Current() || kept.CapturedAt.IsZero() {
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
	s, r, job, _ := sealedFixture(t, true)
	job, docker, template := moveJobFixture(t, s, job)
	r.WithVolumeProvisioner(docker)
	run := runJob(t, r, job)
	m := &moveRun{moveStatement: moveStatement{Archive: ProjectArchive{JobID: job.ID, RunID: run.ID},
		Volumes: template.Volumes, TemplateDigest: template.Digest}, planDigest: job.Recovery.Digest()}
	verify := func(manifest *Manifest) error { return r.verifyMoveRoots(t.Context(), manifest, m, run.Artifact) }
	if err := verify(run.Manifest); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*Manifest){
		"extra path": func(m *Manifest) { m.Sources = append(m.Sources, ManifestSource{ArchivePath: "source-0002"}) },
		"extra volume": func(m *Manifest) {
			m.Sources = append(m.Sources, ManifestSource{ArchivePath: "source-0002", Kind: SourceVolume, Volume: "other"})
		},
		"inferred path": func(m *Manifest) {
			m.Sources[0] = ManifestSource{Path: "/var/lib/docker/volumes/shop-data/_data", ArchivePath: "source-0001"}
		},
		"wrong volume":     func(m *Manifest) { m.Sources[0].Volume = "other" },
		"wrong root":       func(m *Manifest) { m.Sources[0].ArchivePath = "source-0002" },
		"dump":             func(m *Manifest) { m.DatabaseDumps = []DatabaseDump{{}} },
		"no recovery":      func(m *Manifest) { m.Origin.Recovery = nil },
		"changed recovery": func(m *Manifest) { m.Origin.Recovery.Image = "other@" + moveHash([]byte("other")) },
		"wrong job":        func(m *Manifest) { m.Origin.JobID++ },
		"wrong version":    func(m *Manifest) { m.Version++ },
	} {
		t.Run(name, func(t *testing.T) {
			raw, err := json.Marshal(run.Manifest)
			if err != nil {
				t.Fatal(err)
			}
			var manifest Manifest
			if err := json.Unmarshal(raw, &manifest); err != nil {
				t.Fatal(err)
			}
			change(&manifest)
			if !errors.Is(verify(&manifest), ErrMoveArchive) {
				t.Fatal("accepted an unsupported completed manifest")
			}
		})
	}
	data := filepath.Join(job.Sources[0], "data")
	if err := os.Symlink(data, filepath.Join(job.Sources[0], "alias")); err != nil {
		t.Fatal(err)
	}
	linked := runJob(t, r, job)
	m.Archive.RunID = linked.ID
	if err := r.verifyMoveRoots(t.Context(), linked.Manifest, m, linked.Artifact); !errors.Is(err, ErrMoveArchive) {
		t.Fatalf("accepted a link the spare cannot restore: %v", err)
	}
}

func TestMoveArchiveRejectsUnsupportedJobBeforeReservation(t *testing.T) {
	s, _, job := partnerFixture(t)
	job, docker, template := moveJobFixture(t, s, job)
	r := NewRunner(s, t.TempDir(), slog.Default()).WithVolumeProvisioner(docker)
	ctx := t.Context()
	if err := r.CheckMoveJob(ctx, job, template); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*Job){
		"extra path":    func(j *Job) { j.Sources = append(j.Sources, t.TempDir()) },
		"ordinary path": func(j *Job) { j.Sources = []string{t.TempDir()} },
		"no plan":       func(j *Job) { j.Recovery = nil },
		"wrong image":   func(j *Job) { j.Recovery.Image = "other@" + moveHash([]byte("other")) },
	} {
		t.Run(name, func(t *testing.T) {
			copyJob := *job
			plan := *job.Recovery
			copyJob.Recovery = &plan
			change(&copyJob)
			updated, err := s.Update(ctx, job.ID, &copyJob, nil)
			if err != nil {
				t.Fatal(err)
			}
			job.Revision = updated.Revision
			if _, err := r.PrepareMove(ctx, updated, moveSender, moveCommand, "shop", template, func(context.Context) error { return nil }); !errors.Is(err, ErrMoveArchive) {
				t.Fatalf("reservation: %v", err)
			}
		})
	}
	if runs, err := s.Runs(ctx, job.ID, 10); err != nil || len(runs) != 0 {
		t.Fatalf("refused jobs reserved runs %v, %v", runs, err)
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

func TestMoveRequiresAnIdleKeeperAndNonemptyRoots(t *testing.T) {
	s, r, job, _ := sealedFixture(t, true)
	job, docker, template := moveJobFixture(t, s, job)
	r.WithVolumeProvisioner(docker)
	_, _, paired := partnerFixture(t)
	other := *paired
	other.ID++
	release, err := r.reserveJob(&other, false)
	if err != nil {
		t.Fatal(err)
	}
	if !r.MoveBusy(paired.Peer) || r.MoveBusy("another") || r.JobBusy(paired) {
		t.Fatal("mixed keeper preflight")
	}
	if _, err := r.reserveJob(paired, true); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatal("paired sibling did not block reservation")
	}
	release()
	if r.MoveBusy(paired.Peer) {
		t.Fatal("keeper still blocked")
	}
	docker.volumes["shop-new"] = map[string]string{}
	dir := docker.mountpoint("shop-new")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	job.Sources = append(job.Sources, dir)
	template.Volumes["shop-new"] = "/new"
	job, err = s.Update(t.Context(), job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	paired.Sources, paired.Recovery = job.Sources, job.Recovery
	if err := r.CheckMoveJob(t.Context(), paired, template); !errors.Is(err, ErrMoveArchive) {
		t.Fatal("empty volume accepted before stop")
	}
	run := runJob(t, r, job)
	m := &moveRun{moveStatement: moveStatement{Archive: ProjectArchive{JobID: job.ID, RunID: run.ID}, Volumes: template.Volumes, TemplateDigest: template.Digest}, planDigest: job.Recovery.Digest()}
	if err := r.verifyMoveRoots(t.Context(), run.Manifest, m, run.Artifact); !errors.Is(err, ErrMoveArchive) {
		t.Fatal("empty volume accepted at publication")
	}
	if err := os.WriteFile(filepath.Join(dir, "state"), []byte("data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := r.CheckMoveJob(t.Context(), paired, template); err != nil {
		t.Fatal(err)
	}
	run = runJob(t, r, job)
	m.Archive.RunID = run.ID
	if err := r.verifyMoveRoots(t.Context(), run.Manifest, m, run.Artifact); err != nil {
		t.Fatal(err)
	}
}
