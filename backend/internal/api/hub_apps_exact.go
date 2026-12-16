package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// The receipt owner authenticates the sender, binding, entire manifest and
// coverage, checks the current pairing and hashes the kept ciphertext again.
// CapturedAt must use a trustworthy conversion to the keeper's clock. Neither
// the sender's wall clock alone nor a file's mtime is a clock conversion.
type moveReceipts interface {
	ExactRecoveryReady(context.Context) bool
	MoveReceipt(context.Context, hublink.MoveArchive) (moveReceipt, error)
}

type moveReceipt struct {
	Archive             hublink.MoveArchive
	Key, ManifestDigest string
	TemplateDigest      string
	CapturedAt          time.Time
	// The authenticated project's Docker volume names and their mount targets.
	Volumes map[string]string
}

func (s *Server) recoveryRuntime(ctx context.Context, keeper string) bool {
	link, docker := s.modules.hubLink, s.modules.docker
	if link == nil || !link.Enabled() || docker == nil || s.modules.backupRunner == nil || !s.modules.backupRunner.SupportsMoveSpare() || s.modules.deployEngine == nil {
		return false
	}
	st, linked, err := link.Linked(ctx)
	if err != nil || !linked || st.Idle != nil || st.ServerID != keeper || !st.Scope.Includes(accountlink.ScopeMaintain) {
		return false
	}
	for _, capability := range []string{hublink.CapabilityAppsTransfer, "backups.partner"} {
		if on, err := link.On(ctx, capability); err != nil || !on {
			return false
		}
	}
	probe, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	info, err := docker.Info(probe)
	return err == nil && info.OSType == "linux" && info.MemoryLimit && info.PidsLimit && info.CPUCfsQuota && info.SwapLimit
}

// ExactRecoverySupported is also checked on resume and before promotion.
// A build without an authenticated backup/receipt owner stays supervised.
func (h *hubApps) ExactRecoverySupported(ctx context.Context, keeper string) bool {
	d := h.restore
	return d.receipts != nil && d.runtimeOK != nil && d.keys != nil && d.archives != nil &&
		d.volumes != nil && d.keeper != nil && d.resolve != nil && d.jobs != nil && d.jobs() != nil &&
		d.receipts.ExactRecoveryReady(ctx) && d.runtimeOK(ctx, keeper)
}

// CheckExactTemplate checks the final exported bytes with the same decoder
// and rules as the keeper, before the Hub can request a production stop.
func (h *hubApps) CheckExactTemplate(project, raw string) error {
	b, err := decodeHubTemplate(raw)
	if err != nil {
		return err
	}
	if err := movableTemplate(b, raw); err != nil {
		return err
	}
	return exactTemplate(b, project)
}

// Export and capture are separate commands, possibly on different days.
// Only their generated attribution can differ. Hash the typed definition
// so formatting and JSON object order cannot change its identity.
func moveTemplateDigest(b *blueprint.Blueprint) (string, error) {
	definition := *b
	definition.Provenance.Maintainer, definition.Provenance.ReviewedAt = "", ""
	raw, err := json.Marshal(&definition)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("sha256:%x", sha256.Sum256(raw)), nil
}

func exactTemplate(b *blueprint.Blueprint, project string) error {
	invalid := accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery requires a self-contained image pinned by digest, with only its own writable volumes")
	if blueprint.ValidateUserTemplate(b) != nil || b.Name != project || b.IsCompose() || !strings.Contains(b.Image.Reference, "@sha256:") ||
		b.Security.Privileged || b.Security.HostNetwork || len(b.Security.Capabilities)+len(b.Security.Devices) != 0 ||
		len(b.Secrets)+len(b.Files)+len(b.Automation)+len(b.Operations.Startup)+len(b.Operations.Install)+len(b.Operations.Release)+len(b.Operations.Stop) != 0 ||
		len(b.Volumes) == 0 || needsPerson(b, nil) != "" {
		return invalid
	}
	for _, in := range b.Inputs {
		if in.Kind != blueprint.InputDomain || in.Variable != "" {
			return invalid
		}
	}
	names, targets := map[string]bool{}, map[string]bool{}
	for _, v := range b.Volumes {
		if v.ReadOnly || v.From == "" || names[v.From] || !path.IsAbs(v.Target) || v.Target == "/" ||
			path.Clean(v.Target) != v.Target || strings.TrimSpace(v.Target) != v.Target {
			return invalid
		}
		for t := range targets {
			if t == v.Target || strings.HasPrefix(t, v.Target+"/") || strings.HasPrefix(v.Target, t+"/") {
				return invalid
			}
		}
		names[v.From], targets[v.Target] = true, true
	}
	return nil
}

func (h *hubApps) checkMove(ctx context.Context, st *hubRestoreResume, b *blueprint.Blueprint) (moveReceipt, error) {
	var empty moveReceipt
	a := st.Exact
	if a == nil || !a.Valid() || a.Project != st.Project || a.Sender != st.Sender || a.JobID != st.JobID || st.NotBefore != 0 ||
		!h.ExactRecoverySupported(ctx, a.Keeper) || exactTemplate(b, st.Project) != nil || movableTemplate(b, st.Template) != nil {
		return empty, failRestore(accountlink.ReasonUnsafe, "verified recovery is no longer available for this project")
	}
	digest, err := moveTemplateDigest(b)
	if err != nil {
		return empty, failRestore(accountlink.ReasonUnsafe, "the recovery template could not be verified")
	}
	receipt, err := h.restore.receipts.MoveReceipt(ctx, *a)
	if err != nil || receipt.Archive != *a || receipt.Key == "" || receipt.Key != st.Archive ||
		receipt.TemplateDigest != digest || receipt.ManifestDigest == "" ||
		receipt.CapturedAt.IsZero() || receipt.CapturedAt.Unix() <= 0 || receipt.CapturedAt.After(time.Now()) ||
		len(receipt.Volumes) != len(b.Volumes) {
		return empty, failRestore(accountlink.ReasonUnsafe, "the pinned receipt, archive or capture time could not be verified")
	}
	for _, v := range b.Volumes {
		if receipt.Volumes[v.From] != v.Target {
			return empty, failRestore(accountlink.ReasonUnsafe, "the archive does not cover these volumes")
		}
	}
	return receipt, nil
}

// The command is small and time-bounded. Locate the only candidate by its
// ciphertext digest now, then authenticate the receipt and rehash the file
// in the long job before importing anything. Never consult finalArchive.
func pinnedCandidate(archives []backups.CatalogueArchive, pin hublink.MoveArchive) (backups.CatalogueArchive, bool) {
	var found backups.CatalogueArchive
	for _, a := range archives {
		if job, _ := a.OriginRun(); job != pin.JobID || !a.Finished() || a.Digest != "sha256:"+pin.SHA256 {
			continue
		}
		if found.Key != "" {
			return backups.CatalogueArchive{}, false
		}
		found = a
	}
	return found, found.Key != ""
}

func recoveryTimes(started, captured, healthy, now time.Time) (int64, int64, error) {
	elapsed := healthy.Sub(started)
	if started.IsZero() || captured.Unix() <= 0 || healthy.Before(captured) || healthy.After(now) ||
		elapsed < 0 || elapsed > hubRestoreLimit || now.Sub(started) > hubRestoreLimit {
		return 0, 0, errors.New("reliable recovery timing is unavailable")
	}
	age := healthy.Sub(captured)
	if !captured.Add(age).Equal(healthy) {
		return 0, 0, errors.New("the capture age is out of range")
	}
	return int64(age / time.Second), int64(elapsed / time.Second), nil
}

func (h *hubApps) verifyMove(ctx context.Context, j *hublink.Job, st *hubRestoreResume, b *blueprint.Blueprint, receipt moveReceipt) (map[string]any, error) {
	invalid := failRestore(accountlink.ReasonUnsafe, "the pinned restore, application health or cleanup could not be verified")
	if len(st.Volumes) != len(b.Volumes) || len(st.Volumes) == 0 || st.Promoting || st.Defined || st.Restored {
		return nil, invalid
	}
	run := st.Volumes[0].Run
	spare := backups.MoveSpare{ArtifactDigest: "sha256:" + st.Exact.SHA256, ManifestDigest: receipt.ManifestDigest,
		Image: b.Image.Reference, Command: b.Image.Command, Targets: map[string]string{}}
	for i, v := range st.Volumes {
		if v.Run != run || v.Run <= 0 || v.Target != b.Volumes[i].Target || v.Name != b.Volumes[i].Name || v.Root == "" || spare.Targets[v.Root] != "" {
			return nil, invalid
		}
		spare.Targets[v.Root] = v.Target
	}
	checked, healthy, err := h.s.modules.backupRunner.VerifyMoveSpare(ctx, run, spare)
	if err != nil || checked == nil || !checked.CleanupComplete || checked.State != "passed" ||
		checked.ArtifactDigest != spare.ArtifactDigest || checked.ManifestDigest != spare.ManifestDigest {
		return nil, invalid
	}
	current, err := h.checkMove(ctx, st, b)
	if err != nil || current.ManifestDigest != receipt.ManifestDigest || !current.CapturedAt.Equal(receipt.CapturedAt) ||
		!maps.Equal(current.Volumes, receipt.Volumes) {
		return nil, invalid
	}
	age, elapsed, err := recoveryTimes(j.StartedAt, receipt.CapturedAt, healthy, time.Now())
	if err != nil || ctx.Err() != nil {
		return nil, invalid
	}
	if id, err := h.liveProject(ctx, st.Project); err != nil || id != 0 {
		return nil, failRestore(accountlink.ReasonUnsafe, "the keeper already has this project")
	}
	st.spare = spare
	return map[string]any{
		"archive": *st.Exact, "isolated": true, "outboundDisabled": true, "healthy": true,
		"contentsVerified": true, "cleanedUp": true, "ageSeconds": age, "healthSeconds": elapsed,
	}, nil
}
