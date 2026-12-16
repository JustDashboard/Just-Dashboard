package api

import (
	"context"
	"errors"
	"maps"
	"slices"
	"sync/atomic"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

func (s *Server) archiveLink(ctx context.Context) string {
	if s == nil || s.modules.hubLink == nil || !s.ExactRecoveryReady(ctx) {
		return ""
	}
	link := s.modules.hubLink
	st, linked, err := link.Linked(ctx)
	if err != nil || !linked || st.Idle != nil || !st.Scope.Includes(accountlink.ScopeMaintain) {
		return ""
	}
	for _, name := range []string{"apps.transfer", "backups.partner"} {
		if on, err := link.On(ctx, name); err != nil || !on {
			return ""
		}
	}
	return st.ServerID
}

func wireArchive(a backups.ProjectArchive) *hublink.MoveArchive {
	return &hublink.MoveArchive{CommandID: a.CommandID, Sender: a.Sender, Keeper: a.Keeper,
		Project: a.Project, JobID: a.JobID, RunID: a.RunID, ArchiveID: a.ArchiveID, SHA256: a.SHA256}
}

func (h *accountHost) RunHubProjectBackup(ctx context.Context, actor string, id int64, sender, commandID, project string) (string, error) {
	s := h.s
	m := &s.modules
	if !h.hubReceipts || sender == "" || s.archiveLink(ctx) != sender || m.backupRunner == nil || m.backupStore == nil {
		return "", accountlink.Refuse("verified partner backups are not available on this link")
	}
	job, err := m.backupStore.Get(ctx, id)
	if err != nil || job.Imported || job.Peer == "" || !job.Encrypt || job.TargetKind != backups.TargetSFTP || len(job.Excludes) != 0 {
		return "", accountlink.Refuse("this is not an unfiltered encrypted partner job")
	}
	// A locally edited destination may still be a valid SFTP target without
	// being the SFTP-only account paired to this sender.
	names := backuppeers.AccountNames(sender)
	peers := s.backupPeers()
	if peers == nil || !slices.Contains(names[:], job.Target.Username) || job.Target.Path != backuppeers.StartPath {
		return "", accountlink.Refuse("the partner job is not bound to this sender")
	}
	private, err := peers.keys.Private(ctx)
	if err != nil || private == "" {
		return "", accountlink.Refuse("the paired sender key is unavailable")
	}
	saved, err := m.backupStore.Secrets(ctx, id)
	if err != nil || saved.PrivateKey != private {
		return "", accountlink.Refuse("the partner job no longer uses the paired key")
	}
	volumes, release, err := s.moveBackupVolumes(ctx, job, actor, project)
	if err != nil {
		return "", accountlink.Refuse("the partner job does not cover this project's writable volumes")
	}
	check := func(ctx context.Context) error {
		if s.archiveLink(ctx) != sender {
			return backups.ErrMoveArchive
		}
		current, err := m.backupStore.Get(ctx, id)
		if err != nil || current.Revision != job.Revision {
			return backups.ErrMoveArchive
		}
		now, live, err := s.moveBackupVolumes(ctx, current, actor, project)
		if err != nil || live != release || !maps.Equal(now, volumes) {
			return backups.ErrMoveArchive
		}
		return nil
	}
	work, err := m.backupRunner.PrepareMove(ctx, job, sender, commandID, project, volumes, check)
	if errors.Is(err, backups.ErrAlreadyRunning) {
		return "", accountlink.Refuse("a backup to this keeper is running")
	}
	if err != nil {
		return "", accountlink.Refuse("the partner backup could not be reserved")
	}
	safego.Once(s.Log, "requested project backup", func() {
		ctx, cancel := detachedContext(12 * 60 * 60)
		defer cancel()
		if err := work(ctx); err != nil {
			s.Log.Error("project backup failed", "job", id, "err", err)
		}
	})
	return "started backup job " + job.Name, nil
}

// Reconstruct coverage from the live production release. Coverage of a
// parent folder is insufficient here: restore needs the exact volume roots.
func (s *Server) moveBackupVolumes(ctx context.Context, job *backups.Job, actor, project string) (map[string]string, int64, error) {
	m := &s.modules
	if m.deployStore == nil || m.deployRuns == nil || m.deployPlanning == nil || m.docker == nil {
		return nil, 0, backups.ErrMoveArchive
	}
	h := &hubApps{s: s}
	p, err := h.project(ctx, project)
	if err != nil || p.Name != project {
		return nil, 0, backups.ErrMoveArchive
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return nil, 0, err
	}
	for _, env := range envs {
		if env.Kind != deploy.EnvironmentProduction {
			continue
		}
		_, release, err := h.environmentState(ctx, p.ID, env.ID)
		if err != nil || release <= 0 {
			return nil, 0, backups.ErrMoveArchive
		}
		data, _, err := h.readRelease(ctx, p, env, release, &hubAppsReading{h: h})
		if err != nil || !data.known || data.data != hublink.DataVolumes || len(data.databases) > 0 {
			return nil, 0, backups.ErrMoveArchive
		}
		def, raw, err := h.exportTemplate(ctx, p, env, false, actor)
		if err != nil || noLinkedDatabase(def, string(raw)) != nil {
			return nil, 0, backups.ErrMoveArchive
		}
		list, err := restorableVolumes(def)
		if err != nil || len(list) == 0 || len(list) != len(data.persistent) {
			return nil, 0, backups.ErrMoveArchive
		}
		volumes := map[string]string{}
		for _, v := range list {
			if v.From == "" || v.Target == "" || volumes[v.From] != "" || !slices.Contains(data.persistent, v.From) {
				return nil, 0, backups.ErrMoveArchive
			}
			volumes[v.From] = v.Target
		}
		gate := newDeploymentBackupGate(m.backupStore, m.backupRunner, m.docker)
		paths, _, _, err := gate.coverage(ctx, job, data.persistent, nil)
		if err != nil || len(paths) != len(volumes) {
			return nil, 0, backups.ErrMoveArchive
		}
		for _, source := range paths {
			if !slices.Contains(job.Sources, source) {
				return nil, 0, backups.ErrMoveArchive
			}
		}
		_, current, err := h.environmentState(ctx, p.ID, env.ID)
		if err != nil || current != release {
			return nil, 0, backups.ErrMoveArchive
		}
		return volumes, release, nil
	}
	return nil, 0, backups.ErrMoveArchive
}

type collectedArchive struct {
	pair    backuppeers.ArchivePair
	receipt *backups.KeptMove
}

type archiveSlot struct {
	verify  chan struct{}
	current atomic.Pointer[collectedArchive]
}

func (h *hubPeers) archiveSlot(sender string) *archiveSlot {
	slot, _ := h.archives.LoadOrStore(sender, &archiveSlot{verify: make(chan struct{}, 1)})
	return slot.(*archiveSlot)
}

// Heartbeats never wait for a large archive to be hashed. A cache hit is
// conditional on this pairing and all three file identities still matching.
func (h *hubPeers) keptArchive(ctx context.Context, own, sender string) *hublink.MoveArchive {
	if own == "" {
		return nil
	}
	pair, err := h.keeper.ArchivePair(ctx, sender)
	if err != nil {
		return nil
	}
	slot := h.archiveSlot(sender)
	if c := slot.current.Load(); c != nil && c.pair == pair && c.receipt.Archive.Keeper == own && c.receipt.Current() {
		return wireArchive(c.receipt.Archive)
	}
	if !backups.HasMoveMarker(pair.Folder) {
		return nil
	}
	select {
	case slot.verify <- struct{}{}:
	default:
		return nil
	}
	slot.current.Store(nil)
	safego.Once(h.s.Log, "verify partner archive", func() {
		defer func() { <-slot.verify }()
		ctx, cancel := detachedContext(2 * 60 * 60)
		defer cancel()
		key, _, err := backuppeers.ParseKeyLine(pair.PublicKey)
		if err != nil {
			return
		}
		receipt, err := h.s.modules.backupStore.ReceiveMove(ctx, pair.Folder, sender, own, pair.Updated, key, nil)
		if err != nil || h.s.archiveLink(ctx) != own || !receipt.Current() {
			return
		}
		if h.keeper.AcknowledgeArchive(ctx, pair, receipt.Binding) == nil {
			slot.current.Store(&collectedArchive{pair, receipt})
		}
	})
	return nil
}

// MoveReceipt never uses the heartbeat cache. Revalidate after hashing, too,
// because unlink, key rotation and removal can run during a long read.
func (s *Server) MoveReceipt(ctx context.Context, wanted hublink.MoveArchive) (moveReceipt, error) {
	if wanted.Keeper == "" || s.archiveLink(ctx) != wanted.Keeper {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	h := s.backupPeers()
	if h == nil {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	pair, err := h.keeper.ArchivePair(ctx, wanted.Sender)
	if err != nil {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	slot := h.archiveSlot(wanted.Sender)
	select {
	case slot.verify <- struct{}{}:
	case <-ctx.Done():
		return moveReceipt{}, ctx.Err()
	}
	defer func() { <-slot.verify }()
	key, _, err := backuppeers.ParseKeyLine(pair.PublicKey)
	if err != nil {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	want := backups.ProjectArchive{CommandID: wanted.CommandID, Sender: wanted.Sender, Keeper: wanted.Keeper, Project: wanted.Project,
		JobID: wanted.JobID, RunID: wanted.RunID, ArchiveID: wanted.ArchiveID, SHA256: wanted.SHA256}
	got, err := s.modules.backupStore.ReceiveMove(ctx, pair.Folder, wanted.Sender, wanted.Keeper, pair.Updated, key, &want)
	if err != nil {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	current, err := h.keeper.ArchivePair(ctx, wanted.Sender)
	if err != nil || current != pair || s.archiveLink(ctx) != wanted.Keeper || !got.Current() {
		return moveReceipt{}, backups.ErrMoveArchive
	}
	return moveReceipt{Archive: wanted, Key: got.Key, ManifestDigest: got.ManifestDigest, CapturedAt: got.CapturedAt, Volumes: got.Volumes}, nil
}
