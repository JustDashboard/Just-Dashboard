package backups

import (
	"context"
	"testing"
	"time"
)

func TestReadCoverageBindsTheLatestCheckToOneArchiveAndPlan(t *testing.T) {
	s, runner, job, run, _, source := recoveryFixture(t)
	ctx := t.Context()
	read := func(want *Run, verified bool) {
		t.Helper()
		var current, added, partial CoverageEvidence
		if err := s.ReadCoverage(ctx, []CoverageRequest{
			{Job: job, Paths: []string{source}, Evidence: &current},
			{Job: job, Paths: []string{"/later"}, Evidence: &added},
			{Job: job, Paths: []string{source, "/later"}, Evidence: &partial},
		}); err != nil {
			t.Fatal(err)
		}
		if added.RunID != 0 || partial.RunID != 0 {
			t.Fatalf("an edited job borrowed a previous archive: %+v %+v", added, partial)
		}
		if current.RunID != want.ID || current.LastBackupAt == nil || !current.LastBackupAt.Equal(want.StartedAt) || current.RestoreVerified != verified {
			t.Fatalf("evidence %+v, want run %d, verified %v", current, want.ID, verified)
		}
	}
	read(run, false)
	check, err := runner.VerifyRestore(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	read(run, true)
	for _, state := range []string{"failed", "cleanup_failed"} {
		check.State = state
		for _, interrupted := range []bool{false, true} {
			check.Interrupted = interrupted
			if err := s.saveRestoreVerification(ctx, check); err != nil {
				t.Fatal(err)
			}
			var evidence CoverageEvidence
			if err := s.ReadCoverage(ctx, []CoverageRequest{{Job: job, Paths: []string{source}, Evidence: &evidence}}); err != nil {
				t.Fatal(err)
			}
			if evidence.RestoreVerified || evidence.RestoreFailed == interrupted || evidence.RunID != run.ID {
				t.Fatalf("interrupted %v, got %+v", interrupted, evidence)
			}
		}
	}
	check.State, check.Interrupted = "passed", false
	if err := s.saveRestoreVerification(ctx, check); err != nil {
		t.Fatal(err)
	}
	job.Recovery.SchemaVersion = "schema-v2"
	read(run, false)
	job.Recovery.SchemaVersion = check.SchemaVersion
	check.CleanupComplete = false
	if err := s.saveRestoreVerification(ctx, check); err != nil {
		t.Fatal(err)
	}
	read(run, false)
	if _, err := runner.VerifyRestore(ctx, run.ID); err != nil {
		t.Fatal(err)
	}
	read(run, true)
	if _, err := s.st.DB.Exec(`INSERT INTO backup_restore_tests(run_id,state,owner_key,workspace) VALUES(?,'failed','','')`, run.ID); err != nil {
		t.Fatal(err)
	}
	read(run, false)
	if _, err := runner.VerifyRestore(ctx, run.ID); err != nil {
		t.Fatal(err)
	}
	next, err := runner.Execute(ctx, job.ID, "test")
	if err != nil || next.Status != StatusSuccess {
		t.Fatalf("next archive: %+v %v", next, err)
	}
	read(next, false)
}

func TestReadCoverageUsesOnlyRetainedLocalEvidenceForEachResource(t *testing.T) {
	ctx := t.Context()
	first, second := t.TempDir(), t.TempDir()
	s, runner, job, original := manifestFixture(t, []string{first}, nil)
	job.Sources = []string{second}
	if _, err := s.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	newer, err := runner.Execute(ctx, job.ID, "test")
	if err != nil || newer.Status != StatusSuccess {
		t.Fatalf("next archive: %+v %v", newer, err)
	}
	job.Sources = []string{first, second}
	read := func(t *testing.T, wantFirst, wantSecond int64) {
		t.Helper()
		var a, b CoverageEvidence
		if err := s.ReadCoverage(ctx, []CoverageRequest{
			{Job: job, Paths: []string{first}, Evidence: &a},
			{Job: job, Paths: []string{second}, Evidence: &b},
		}); err != nil {
			t.Fatal(err)
		}
		if a.RunID != wantFirst || b.RunID != wantSecond {
			t.Fatalf("got runs %d, %d, want %d, %d", a.RunID, b.RunID, wantFirst, wantSecond)
		}
	}
	read(t, original.ID, newer.ID)
	job.Imported = true
	read(t, 0, 0)
	job.Imported = false
	if err := s.DeleteRun(ctx, original.ID); err != nil {
		t.Fatal(err)
	}
	read(t, 0, newer.ID)
	for _, change := range []string{
		"imported=1", "status='failed'", "artifact=''", "manifest_json='{}'", "manifest_json='invalid'",
		"manifest_json=json_set(manifest_json,'$.complete',0)",
		"manifest_json=json_set(manifest_json,'$.excludes',json('[\"*.db\"]'))",
		"manifest_json=json_set(manifest_json,'$.artifactDigest','sha256:bad')",
		"manifest_json=json_set(manifest_json,'$.origin.runId',42)",
	} {
		t.Run(change, func(t *testing.T) {
			if _, err := s.st.DB.Exec(`UPDATE backup_runs SET `+change+` WHERE id=?`, newer.ID); err != nil {
				t.Fatal(err)
			}
			read(t, 0, 0)
			if _, err := s.st.DB.Exec(`UPDATE backup_runs SET imported=0,status='success',artifact=?,manifest_json=? WHERE id=?`,
				newer.Artifact, encodeJSON(newer.Manifest), newer.ID); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestReadCoverageRequiresTheRecordedNativeDump(t *testing.T) {
	dumper := &fakeDumper{
		content:   map[int64]string{7: "shop rows"},
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop", SourceDigest: "shop-server"}},
	}
	s, runner, job := dumpFixture(t, dumper, []int64{7})
	run, err := runner.Execute(t.Context(), job.ID, "test")
	if err != nil || run.Status != StatusSuccess {
		t.Fatalf("dump: %+v %v", run, err)
	}
	job.DatabaseDumps = append(job.DatabaseDumps, 9)
	var dumped, added, retargeted, unknown CoverageEvidence
	if err := s.ReadCoverage(t.Context(), []CoverageRequest{
		{Job: job, ConnectionID: 7, SourceDigest: "shop-server", Evidence: &dumped},
		{Job: job, ConnectionID: 7, SourceDigest: "other-server", Evidence: &retargeted},
		{Job: job, ConnectionID: 7, Evidence: &unknown},
		{Job: job, ConnectionID: 9, Paths: job.Sources, Evidence: &added},
	}); err != nil {
		t.Fatal(err)
	}
	if dumped.RunID != run.ID || added.RunID != 0 || retargeted.RunID != 0 || unknown.RunID != 0 {
		t.Fatalf("dumped %+v, added %+v", dumped, added)
	}
}

// A walk through all retained manifests must not compete with the writer
// pool used for session checks, audits and recording backup outcomes.
func TestReadCoverageDoesNotNeedAWriter(t *testing.T) {
	source := t.TempDir()
	s, _, job, run := manifestFixture(t, []string{source}, nil)
	s.st.DB.SetMaxOpenConns(1)
	conn, err := s.st.DB.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var result CoverageEvidence
	if err := s.ReadCoverage(ctx, []CoverageRequest{{Job: job, Paths: []string{source}, Evidence: &result}}); err != nil {
		t.Fatal(err)
	}
	if result.RunID != run.ID {
		t.Fatalf("got run %d, want %d", result.RunID, run.ID)
	}
}

func TestReadCoverageRequiresTheRecordedRemoteDestination(t *testing.T) {
	source := t.TempDir()
	s, _, job, run := manifestFixture(t, []string{source}, nil)
	job.TargetKind, job.Target = TargetS3, TargetConfig{Bucket: "first"}
	var proof CoverageEvidence
	check := func(want bool) {
		t.Helper()
		if err := s.ReadCoverage(t.Context(), []CoverageRequest{{Job: job, Paths: []string{source}, Evidence: &proof}}); err != nil {
			t.Fatal(err)
		}
		if proof.RunID != run.ID || proof.RemoteTarget != want {
			t.Fatalf("got %+v, want run %d with remote target %v", proof, run.ID, want)
		}
	}
	check(false) // The retained copy was made locally.
	if _, err := s.st.DB.ExecContext(t.Context(), `UPDATE backup_runs SET manifest_json =
		json_set(manifest_json, '$.targetKind', 's3', '$.target', json('{"bucket":"first"}')) WHERE id=?`, run.ID); err != nil {
		t.Fatal(err)
	}
	check(true)
	job.Target.Bucket = "second"
	check(false)
	job.Target.Bucket = "first"
	job.TargetKind = TargetB2
	check(false)
}

func TestReadCoverageRemoteIdentity(t *testing.T) {
	sftp := TargetConfig{Host: "server", Username: "backup", Path: "/copies", HostKey: "original", HostKeyFingerprint: "first"}
	for _, test := range []struct {
		kind              TargetKind
		target            TargetConfig
		pinned, uncertain bool
	}{
		{TargetSFTP, sftp, true, false},
		{TargetSFTP, TargetConfig{Host: "server", Username: "backup", Path: "/copies", HostKey: "replacement", HostKeyFingerprint: "second"}, false, true},
		{TargetRclone, TargetConfig{Path: "copies", RemoteType: "webdav"}, false, true},
	} {
		var proof CoverageEvidence
		m := &Manifest{TargetKind: test.kind, Target: test.target}
		if test.kind == TargetSFTP {
			m.Target = sftp
		}
		proof.remoteDestination(&Job{TargetKind: test.kind, Target: test.target}, m)
		if proof.RemoteTarget != test.pinned || proof.RemoteUnconfirmed != test.uncertain {
			t.Fatalf("%s destination: %+v", test.kind, proof)
		}
	}
}

func TestReadCoverageObjectPathsAreCaseSensitive(t *testing.T) {
	origin := TargetConfig{Bucket: "first", Endpoint: "https://example.test/TenantA", Prefix: "copies"}
	for _, kind := range []TargetKind{TargetS3, TargetB2} {
		for _, field := range []string{"endpoint", "prefix", "region"} {
			target := origin
			switch field {
			case "endpoint":
				target.Endpoint = "https://example.test/tenanta"
			case "prefix":
				target.Prefix = "../copies"
			case "region":
				target.Region = "us-east-2"
			}
			var proof CoverageEvidence
			proof.remoteDestination(&Job{TargetKind: kind, Target: target}, &Manifest{TargetKind: kind, Target: origin})
			if proof.RemoteTarget {
				t.Errorf("%s still matched after %s changed", kind, field)
			}
		}
	}
}
