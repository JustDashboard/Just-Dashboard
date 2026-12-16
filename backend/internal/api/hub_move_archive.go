package api

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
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

// ExportExactProject checks the selected job before the Hub stops the app.
// backup.run reconstructs the same definition from production at capture.
func (h *hubApps) ExportExactProject(ctx context.Context, c accountlink.CommandContext, a hublink.ExactProjectExport) (hublink.ProjectTemplate, error) {
	job, err := h.s.moveBackupJob(ctx, a.JobID, c.ServerID)
	if err != nil {
		return hublink.ProjectTemplate{}, err
	}
	if job.Peer != a.Keeper || a.Environment == "" {
		return hublink.ProjectTemplate{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "the partner job does not match this move")
	}
	source, err := h.s.moveBackupSource(ctx, job, c.Actor, a.Project, a.Environment)
	if err != nil {
		return hublink.ProjectTemplate{}, err
	}
	if h.s.modules.backupRunner.MoveBusy(job.Peer) {
		return hublink.ProjectTemplate{}, accountlink.Refuse("a backup to this keeper is running")
	}
	return hublink.ProjectTemplate{Template: source.raw}, nil
}

func (s *Server) moveBackupJob(ctx context.Context, id int64, sender string) (*backups.Job, error) {
	m := &s.modules
	if sender == "" || m.backupRunner == nil || m.backupStore == nil {
		return nil, accountlink.Refuse("verified partner backups are unavailable")
	}
	job, err := m.backupStore.Get(ctx, id)
	if err != nil || job.Imported || job.Peer == "" || job.Peer == sender || !job.Encrypt || job.TargetKind != backups.TargetSFTP || len(job.Excludes) != 0 {
		return nil, accountlink.Refuse("this is not an unfiltered encrypted partner job")
	}
	// A locally edited destination may still be a valid SFTP target without
	// being the SFTP-only account paired to this sender.
	names := backuppeers.AccountNames(sender)
	peers := s.backupPeers()
	if peers == nil || !slices.Contains(names[:], job.Target.Username) || job.Target.Path != backuppeers.StartPath {
		return nil, accountlink.Refuse("the partner job is not bound to this sender")
	}
	private, err := peers.keys.Private(ctx)
	if err != nil || private == "" {
		return nil, accountlink.Refuse("the paired sender key is unavailable")
	}
	saved, err := m.backupStore.Secrets(ctx, id)
	if err != nil || saved.PrivateKey != private || saved.Password != "" || saved.Passphrase != "" {
		return nil, accountlink.Refuse("the partner job no longer uses the paired key")
	}
	return job, nil
}

func (h *accountHost) RunHubProjectBackup(ctx context.Context, actor string, id int64, sender, commandID, project string) (string, error) {
	s := h.s
	m := &s.modules
	if !h.hubReceipts || sender == "" || s.archiveLink(ctx) != sender {
		return "", accountlink.Refuse("verified partner backups are not available on this link")
	}
	job, err := s.moveBackupJob(ctx, id, sender)
	if err != nil {
		return "", err
	}
	source, err := s.moveBackupSource(ctx, job, actor, project, "")
	if err != nil {
		return "", err
	}
	check := func(ctx context.Context) error {
		if s.archiveLink(ctx) != sender {
			return backups.ErrMoveArchive
		}
		current, err := m.backupStore.Get(ctx, id)
		if err != nil || current.Revision != job.Revision {
			return backups.ErrMoveArchive
		}
		now, err := s.moveBackupSource(ctx, current, actor, project, "")
		if err != nil || now.release != source.release || now.template.Digest != source.template.Digest ||
			!maps.Equal(now.template.Volumes, source.template.Volumes) {
			return backups.ErrMoveArchive
		}
		return nil
	}
	work, err := m.backupRunner.PrepareMove(ctx, job, sender, commandID, project, source.template, check)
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

type moveBackupSource struct {
	release  int64
	raw      string
	template backups.MoveTemplate
}

// Reconstruct the same domain-preserving template at export and capture.
// A parent folder can satisfy ordinary coverage but cannot restore the
// exact volume roots. The selected job must contain only those roots.
func (s *Server) moveBackupSource(ctx context.Context, job *backups.Job, actor, project, environment string) (*moveBackupSource, error) {
	m := &s.modules
	invalid := accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery needs the production template, exactly its writable volumes and a recovery plan using its pinned image")
	if m.deployStore == nil || m.deployRuns == nil || m.deployPlanning == nil || m.docker == nil {
		return nil, invalid
	}
	h := &hubApps{s: s}
	p, err := h.project(ctx, project)
	if err != nil || p.Name != project {
		return nil, invalid
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return nil, invalid
	}
	for _, env := range envs {
		if env.Kind != deploy.EnvironmentProduction {
			continue
		}
		if environment != "" {
			if selected := environmentNamed(envs, environment); selected == nil || selected.ID != env.ID {
				return nil, invalid
			}
		}
		_, release, err := h.environmentState(ctx, p.ID, env.ID)
		if err != nil || release <= 0 {
			return nil, invalid
		}
		data, _, err := h.readRelease(ctx, p, env, release, &hubAppsReading{h: h})
		if err != nil || !data.known || data.data != hublink.DataVolumes || len(data.databases) > 0 {
			return nil, invalid
		}
		def, raw, err := h.exportRelease(ctx, p, env, true, actor, release)
		if err != nil || h.CheckExactTemplate(project, string(raw)) != nil || len(def.Volumes) != len(data.persistent) {
			return nil, invalid
		}
		digest, err := moveTemplateDigest(def)
		if err != nil {
			return nil, invalid
		}
		volumes := map[string]string{}
		for _, v := range def.Volumes {
			if !slices.Contains(data.persistent, v.From) {
				return nil, invalid
			}
			volumes[v.From] = v.Target
		}
		template := backups.MoveTemplate{Digest: digest, Image: def.Image.Reference, Volumes: volumes}
		gate := newDeploymentBackupGate(m.backupStore, m.backupRunner, m.docker)
		paths, _, _, err := gate.coverage(ctx, job, data.persistent, nil)
		if err != nil || len(paths) != len(volumes) || m.backupRunner.CheckMoveJob(ctx, job, template) != nil {
			return nil, invalid
		}
		for _, source := range paths {
			if !slices.Contains(job.Sources, source) {
				return nil, invalid
			}
		}
		_, current, err := h.environmentState(ctx, p.ID, env.ID)
		if err != nil || current != release {
			return nil, invalid
		}
		return &moveBackupSource{release: release, raw: string(raw), template: template}, nil
	}
	return nil, invalid
}

// A blueprint export can describe the original definition even when an
// operator changed the command in the runtime settings of a later revision.
// Never attest to a different image, command or set of writable mounts.
func exactRuntimeMatches(plan *deploy.StoredExecutionPlan, b *blueprint.Blueprint) bool {
	r := plan.Runtime
	normalize := func(s string) string {
		return strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(s), "docker.io/"), "library/")
	}
	image := r.Image
	if image == "" && plan.SourceConfig.Mode == deploy.SourceModeImageReference {
		image = plan.SourceConfig.Image
	}
	if image == "" || normalize(image) != normalize(b.Image.Reference) || !slices.Equal(r.Command, b.Image.Command) ||
		r.Privileged || r.HostNetwork || r.ReadOnlyRootfs || r.User != "" || r.GPUs != nil || r.Replicas > 1 ||
		len(r.Capabilities)+len(r.Devices)+len(r.Seeds)+len(r.Tmpfs)+len(r.Sysctls)+len(r.Ulimits) > 0 || len(r.Mounts) != len(b.Volumes) {
		return false
	}
	expected := map[string]string{}
	for _, v := range b.Volumes {
		expected[v.Target] = v.From
	}
	for _, m := range r.Mounts {
		if m.ReadOnly || m.Ownership != deploy.OwnershipManaged || m.Source == "" || expected[m.Target] != m.Source {
			return false
		}
		delete(expected, m.Target)
	}
	return len(expected) == 0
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
	return moveReceipt{Archive: wanted, Key: got.Key, ManifestDigest: got.ManifestDigest, TemplateDigest: got.TemplateDigest,
		CapturedAt: got.CapturedAt, Volumes: got.Volumes}, nil
}
