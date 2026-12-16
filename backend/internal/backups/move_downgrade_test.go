package backups

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A checker whose create was dispatched but lost its response. Docker
// exposes it only after a downgrade and another restart.
type delayedMoveChecker struct {
	request          RecoveryCheckRequest
	marker           string
	visible, removed bool
	cleanupCalls     int
}

func (c *delayedMoveChecker) CheckRecovery(_ context.Context, r RecoveryCheckRequest) (RecoveryCheckResult, error) {
	c.request = r
	c.marker = filepath.Join(filepath.Dir(r.Directory), fmt.Sprintf(".creating-jd-restore-%d-%s", r.VerificationID, strings.ToLower(r.OwnerKey[:12])))
	if err := os.Mkdir(c.marker, 0o700); err != nil {
		return RecoveryCheckResult{}, err
	}
	return RecoveryCheckResult{}, context.DeadlineExceeded
}

func (*delayedMoveChecker) CheckSpare(context.Context, RecoveryCheckRequest, MoveSpare, string) (time.Time, error) {
	return time.Time{}, errors.New("checker never started")
}

func (c *delayedMoveChecker) CleanupRecovery(_ context.Context, id int64, key string) error {
	if id != c.request.VerificationID || key != c.request.OwnerKey {
		return errors.New("restore ownership changed")
	}
	c.cleanupCalls++
	if !c.visible {
		return errors.New("create outcome still unknown")
	}
	if err := os.Remove(c.marker); err != nil {
		return err
	}
	c.removed = true
	return nil
}

func TestMoveCleanupSurvivesDowngradeBeforeContainerAppears(t *testing.T) {
	ctx := t.Context()
	sender, keeper := newServer(t, "ad"), newServer(t, "bd")
	kept := t.TempDir()
	job, volumes, template := moveJobFixture(t, sender.store, sender.job(t, "shop", []string{t.TempDir()}, kept, true))
	sender.runner.WithVolumeProvisioner(volumes)
	run := sender.run(t, job)
	_, keyFile, err := sender.store.ExportArchiveKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := keeper.store.ImportArchiveKey(ctx, string(keyFile)); err != nil {
		t.Fatal(err)
	}
	result, err := keeper.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: t.TempDir()})
	if err != nil || len(result.Runs) != 1 {
		t.Fatalf("import: %+v %v", result, err)
	}
	adopted := result.Runs[0]
	checker := &delayedMoveChecker{}
	keeper.runner.WithRecoveryChecker(checker)
	record, _, err := keeper.runner.VerifyMoveSpare(ctx, adopted.ID, MoveSpare{
		Image: template.Image, Targets: map[string]string{"source-0001": "/data"},
		ArtifactDigest: run.Manifest.ArtifactDigest, ManifestDigest: recoveryDigest(run.Manifest),
	})
	if err == nil || record == nil || record.State != "cleanup_failed" || !checker.request.Move || checker.cleanupCalls != 1 {
		t.Fatalf("expected an ambiguous move create: %+v %v", record, err)
	}
	var stored, workspace string
	if err := keeper.store.st.DB.QueryRowContext(ctx, `SELECT owner_key,workspace FROM backup_restore_tests WHERE id=?`, record.ID).Scan(&stored, &workspace); err != nil {
		t.Fatal(err)
	}
	// v0.9.23 uses the stored owner verbatim for both the Docker label and
	// this unchanged workspace guard. Even after an empty list it must
	// leave the marker in place and keep the row in cleanup_failed.
	if stored == checker.request.OwnerKey || !strings.Contains(stored, ".") ||
		workspace != filepath.Dir(checker.request.Directory) || workspace != filepath.Join(keeper.runner.stage, "restore-check-"+checker.request.OwnerKey) {
		t.Fatal("the persisted owner does not isolate downgrade cleanup from the runtime nonce")
	}
	if err := removeRecoveryWorkspace(keeper.runner.stage, workspace, stored); err == nil {
		t.Fatal("downgrade discarded the pending create after an empty listing")
	}
	if _, err := os.Stat(checker.marker); err != nil {
		t.Fatal(err)
	}
	restarted := NewRunner(keeper.store, keeper.runner.stage, keeper.runner.log).WithRecoveryChecker(checker)
	if err := restarted.RecoverRestoreChecks(ctx); err == nil || checker.cleanupCalls != 2 {
		t.Fatal("recovery forgot the pending create")
	}
	checker.visible = true
	if err := restarted.RecoverRestoreChecks(ctx); err != nil || !checker.removed {
		t.Fatalf("could not remove late container: %v", err)
	}
	got, err := keeper.store.RestoreVerification(ctx, adopted.ID)
	if err != nil || got == nil || got.State != "failed" || !got.CleanupComplete {
		t.Fatalf("lost cleanup result: %+v %v", got, err)
	}
	if _, err := os.Stat(workspace); !os.IsNotExist(err) {
		t.Fatalf("owned workspace remains: %v", err)
	}
}
