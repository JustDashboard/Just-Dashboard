package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"filippo.io/age"
	"filippo.io/age/armor"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// backup.key.seal and project.restore on this side (hub-link-protocol.md
// 7.10.6, 7.10.7). The seal hands this server's archive key, sealed, to a
// keeper it already sends its backups to. The restore takes a sender's
// project onto this server from the backups it keeps for that sender: the key
// first (after this server's own, so the sender's never becomes this one's),
// then the archives, adopted from the kept folder with a copy here, then the
// project, committed without its first deployment, then each volume written
// into the volume the new project mounts at the same place, and last the
// deployment. Every step can be asked for again and goes on from where it
// stopped.

// hubRestoreLimit is how long a restore job may run (the hub's own limit for
// it), and hubRestoreDeployWait how long of that it waits for the first
// deployment to go live.
const (
	hubRestoreLimit      = 3 * time.Hour
	hubRestoreDeployWait = 30 * time.Minute
)

// hubRestoresSetting remembers, by project name, which sender's restore made
// a project here and what it answered: a project of that name another sender
// or a person made is never written to, one whose volumes a restore wrote is
// not written again (the app may have written since), and one a restore
// finished is answered again rather than restored over.
const hubRestoresSetting = "hub.apps.restores"

// The labels a volume a restore makes carries: only a volume with both, for
// this sender and this project, is ever written by a restore.
const (
	restoreLabelSender  = "io.just-dashboard.hub-restore.sender"
	restoreLabelProject = "io.just-dashboard.hub-restore.project"
)

// maxOpenedKey bounds what a sealed file may open to: a key file is a few
// lines.
const maxOpenedKey = 16 << 10

// hubRestoreRecord is one project's line in hubRestoresSetting.
type hubRestoreRecord struct {
	Sender  string `json:"sender"`
	Command string `json:"command"`
	// Restored says the project's volumes were written, and Bytes how much.
	Restored bool           `json:"restored,omitempty"`
	Bytes    int64          `json:"bytes,omitempty"`
	Done     bool           `json:"done,omitempty"`
	Data     map[string]any `json:"data,omitempty"`
}

// hubRestoreVolume is one volume the restore writes: the template's volume,
// where it is mounted, the archive run and root that hold the sender's copy
// of it, and the volume of the new project it goes into.
type hubRestoreVolume struct {
	Name   string `json:"name"`
	Target string `json:"target"`
	Run    int64  `json:"run"`
	Root   string `json:"root"`
	Volume string `json:"volume,omitempty"`
}

// hubRestoreResume is what a restore job keeps to go on after a restart. The
// template is public; no key, opened or sealed, is ever in it.
type hubRestoreResume struct {
	// Actor is the hub the command came on, "hub:<name>": who the work is
	// recorded as after a restart too.
	Actor         string              `json:"actor"`
	Sender        string              `json:"sender"`
	Project       string              `json:"project"`
	Template      string              `json:"template"`
	KeyImported   bool                `json:"keyImported,omitempty"`
	Volumes       []hubRestoreVolume  `json:"volumes,omitempty"`
	Imported      bool                `json:"imported,omitempty"`
	Dumps         int                 `json:"dumps,omitempty"`
	Defined       bool                `json:"defined,omitempty"`
	ProjectID     int64               `json:"projectId,omitempty"`
	EnvironmentID int64               `json:"environmentId,omitempty"`
	Draft         *hublink.AppOutcome `json:"draft,omitempty"`
	Restored      bool                `json:"restored,omitempty"`
	Bytes         int64               `json:"bytes,omitempty"`
	RunID         int64               `json:"runId,omitempty"`
}

// restoreKeys is what the two kinds need of the backup key and the partner
// jobs (*backups.Store).
type restoreKeys interface {
	ArchiveKeyFile(ctx context.Context) (string, []byte, error)
	ArchiveRecipient(ctx context.Context) (string, error)
	EnsureArchiveKey(ctx context.Context) (string, error)
	ImportArchiveKey(ctx context.Context, text string) (*backups.ImportedKeyResult, error)
	Peers(ctx context.Context) ([]string, error)
}

// restoreArchives is what project.restore needs of the backup runner.
type restoreArchives interface {
	KeptArchives(ctx context.Context, dest backups.Destination) ([]backups.CatalogueArchive, error)
	Import(ctx context.Context, req backups.ImportRequest) (*backups.ImportResult, error)
	RestoreSourcesInto(ctx context.Context, runID int64, roots map[string]string) (*backups.RestoreResult, error)
}

// restoreVolume is a Docker volume as the restore reads it.
type restoreVolume struct {
	Mountpoint string
	Labels     map[string]string
	// Users counts the containers that mount it, running or stopped.
	Users int
}

// restoreVolumes is the Docker owner's side of the volumes a restore writes.
type restoreVolumes interface {
	Volume(ctx context.Context, name string) (restoreVolume, bool, error)
	CreateVolume(ctx context.Context, name string, labels map[string]string) (string, error)
}

// restoreJobs is the part of the hub link a restore runs its job on.
type restoreJobs interface {
	StartJob(ctx context.Context, c accountlink.CommandContext, phase string, resume any) (*hublink.Job, error)
	RunningJob(ctx context.Context, kind string) (*hublink.Job, bool)
}

// hubRestoreDeps is what the two kinds run on beside the deployment code; nil
// fields on a build without backups or Docker, where the kinds are refused
// with not_supported.
type hubRestoreDeps struct {
	keys     restoreKeys
	archives restoreArchives
	volumes  restoreVolumes
	jobs     func() restoreJobs
	// kept is the folder this server keeps for a sender (Server.KeptFolder).
	kept func(ctx context.Context, sender string) (string, bool, error)
	// copies is where an adopted archive's copy is kept, one folder per
	// sender, owned by the dashboard.
	copies string
	// waitRun waits for a deployment run to end and answers its state.
	waitRun func(ctx context.Context, runID int64) (deploy.RunState, error)
	// done, when set, hears each job end. Tests only.
	done func()
}

// restoreDeps wires the two kinds to this server's backups and Docker.
func (s *Server) restoreDeps() hubRestoreDeps {
	d := hubRestoreDeps{
		jobs: func() restoreJobs {
			if s.modules.hubLink == nil {
				return nil
			}
			return s.modules.hubLink
		},
		kept:    s.KeptFolder,
		copies:  filepath.Join(s.Cfg.DataDir, "hub-restores"),
		waitRun: s.waitDeployRun,
	}
	if s.modules.backupStore != nil && s.modules.backupRunner != nil {
		d.keys, d.archives = s.modules.backupStore, s.modules.backupRunner
	}
	if s.modules.docker != nil {
		d.volumes = dockerRestoreVolumes{s.modules.docker}
	}
	return d
}

// dockerRestoreVolumes adapts the Docker owner.
type dockerRestoreVolumes struct{ docker *dockerx.Client }

func (v dockerRestoreVolumes) Volume(ctx context.Context, name string) (restoreVolume, bool, error) {
	exists, err := v.docker.VolumeExists(ctx, name)
	if err != nil || !exists {
		return restoreVolume{}, false, err
	}
	vol, err := v.docker.InspectVolume(ctx, name)
	if err != nil {
		return restoreVolume{}, false, err
	}
	if vol.Driver != "local" || !filepath.IsAbs(vol.Mountpoint) {
		return restoreVolume{}, false, fmt.Errorf("volume %s is not a local one, so its data is not a directory here", name)
	}
	out := restoreVolume{Mountpoint: vol.Mountpoint, Labels: vol.Labels}
	containers, err := v.docker.ListContainers(ctx, true)
	if err != nil {
		return restoreVolume{}, false, err
	}
	for _, c := range containers {
		for _, m := range c.Mounts {
			if m.Type == "volume" && m.Name == name {
				out.Users++
			}
		}
	}
	return out, true, nil
}

func (v dockerRestoreVolumes) CreateVolume(ctx context.Context, name string, labels map[string]string) (string, error) {
	created, err := v.docker.CreateVolume(ctx, dockerx.VolumeSpec{Name: name, Labels: labels})
	if err != nil {
		return "", err
	}
	return created.Mountpoint, nil
}

// waitDeployRun polls a deployment run until it ends.
func (s *Server) waitDeployRun(ctx context.Context, runID int64) (deploy.RunState, error) {
	for {
		run, err := s.modules.deployRuns.Run(ctx, runID)
		if err != nil {
			return "", err
		}
		if run.State.Terminal() {
			return run.State, nil
		}
		select {
		case <-ctx.Done():
			return run.State, ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
}

// ----- backup.key.seal (7.10.6) -----

func (h *hubApps) SealArchiveKey(ctx context.Context, c accountlink.CommandContext, a hublink.SealArgs) (string, error) {
	keys := h.restore.keys
	if keys == nil {
		return "", accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server has no backups")
	}
	if a.Peer == c.ServerID {
		return "", accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s is this server; its archive key is already here", a.Peer)
	}
	// Decided from this server's own partner jobs, never from what the hub
	// says: only a keeper that already holds the archives the key opens.
	peers, err := keys.Peers(ctx)
	if err != nil {
		return "", err
	}
	if !slices.Contains(peers, a.Peer) {
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound,
			"this server sends no backups to %s; its archive key is sealed only to a server already keeping them", a.Peer)
	}
	own, file, err := keys.ArchiveKeyFile(ctx)
	if errors.Is(err, backups.ErrNoArchiveKey) {
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server has no archive key yet: none of its backups is encrypted")
	}
	if err != nil {
		return "", errors.New("this server's archive key could not be read")
	}
	if a.Recipient == own {
		return "", accountlink.RefuseWith(accountlink.ReasonInvalid, "the recipient is this server's own archive key")
	}
	recipient, err := age.ParseX25519Recipient(a.Recipient)
	if err != nil {
		return "", accountlink.RefuseWith(accountlink.ReasonInvalid, "the recipient is not an age X25519 recipient")
	}
	var out bytes.Buffer
	aw := armor.NewWriter(&out)
	w, err := age.Encrypt(aw, recipient)
	if err == nil {
		_, err = w.Write(file)
	}
	if err == nil {
		err = w.Close()
	}
	if err == nil {
		err = aw.Close()
	}
	clear(file)
	if err != nil {
		return "", errors.New("the archive key could not be sealed")
	}
	h.record(ctx, c, "backup.key.export", own, map[string]any{"peer": a.Peer, "sealedTo": a.Recipient})
	return out.String(), nil
}

// ----- project.restore (7.10.7) -----

func (h *hubApps) restoreRecords(ctx context.Context) (map[string]hubRestoreRecord, error) {
	raw, ok, err := h.s.Store.Setting(ctx, hubRestoresSetting)
	out := map[string]hubRestoreRecord{}
	if err != nil || !ok {
		return out, err
	}
	if json.Unmarshal([]byte(raw), &out) != nil {
		return map[string]hubRestoreRecord{}, nil
	}
	return out, nil
}

// setRestoreRecord changes one project's record under the lock project.stop
// also holds for its memory.
func (h *hubApps) setRestoreRecord(ctx context.Context, project string, change func(*hubRestoreRecord)) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	records, err := h.restoreRecords(ctx)
	if err != nil {
		return err
	}
	r := records[project]
	change(&r)
	records[project] = r
	raw, err := json.Marshal(records)
	if err != nil {
		return err
	}
	return h.s.Store.SetSetting(ctx, hubRestoresSetting, string(raw))
}

// openSealed opens sealed with the transfer key and answers the one archive
// key it holds, as the text ImportArchiveKey takes. The text lives only in
// memory; nothing about it is put in an error.
func openSealed(sealed string, identity *age.X25519Identity) (string, error) {
	invalid := accountlink.RefuseWith(accountlink.ReasonInvalid,
		"sealed does not open with this server's key for receiving an archive key, or does not hold exactly one archive key")
	r, err := age.Decrypt(armor.NewReader(strings.NewReader(sealed)), identity)
	if err != nil {
		return "", invalid
	}
	plain, err := io.ReadAll(io.LimitReader(r, maxOpenedKey+1))
	if err != nil || len(plain) > maxOpenedKey {
		return "", invalid
	}
	text := string(plain)
	clear(plain)
	ids, err := age.ParseIdentities(strings.NewReader(text))
	if err != nil || len(ids) != 1 {
		return "", invalid
	}
	if _, ok := ids[0].(*age.X25519Identity); !ok {
		return "", invalid
	}
	return text, nil
}

// restoredVolumes are the template's volumes a restore writes: those a
// deployment writes to. A Compose template names its volumes per service,
// which a restore does not map, and is refused.
func restoredVolumes(definition *blueprint.Blueprint) ([]blueprint.Volume, error) {
	if definition.IsCompose() {
		return nil, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s is a Compose template; the hub restores the volumes of a single-container app only", definition.ID)
	}
	var out []blueprint.Volume
	for _, v := range definition.Volumes {
		if !v.ReadOnly {
			out = append(out, v)
		}
	}
	return out, nil
}

// StartRestore refuses what 7.10.7 refuses before a job, then starts it.
func (h *hubApps) StartRestore(ctx context.Context, c accountlink.CommandContext, a hublink.RestoreArgs) error {
	d := h.restore
	if d.keys == nil || d.archives == nil || d.volumes == nil || d.jobs == nil || d.jobs() == nil {
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server cannot restore a project: it has no backups or no Docker")
	}
	if a.Sender == c.ServerID {
		return accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s is this server; a project is restored from another server's backups", a.Sender)
	}
	if _, ok, err := d.kept(ctx, a.Sender); err != nil {
		return err
	} else if !ok {
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", a.Sender)
	}
	identity, err := h.transferIdentity(ctx)
	if err != nil {
		return err
	}
	if _, err := openSealed(a.Sealed, identity); err != nil {
		return err
	}
	definition, err := decodeHubTemplate(a.Template)
	if err != nil {
		return err
	}
	if _, err := restoredVolumes(definition); err != nil {
		return err
	}
	records, err := h.restoreRecords(ctx)
	if err != nil {
		return err
	}
	record, recorded := records[a.Project]
	_, projectErr := h.project(ctx, a.Project)
	exists := projectErr == nil
	if projectErr != nil && accountlink.ReasonOf(projectErr) != accountlink.ReasonNotFound {
		return projectErr
	}
	if exists && (!recorded || record.Sender != a.Sender) {
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"a project named %s is already on this server and no restore from %s made it; choose another name", a.Project, a.Sender)
	}
	jobs := d.jobs()
	if j, ok := jobs.RunningJob(ctx, c.Kind); ok {
		return accountlink.RefuseWith(accountlink.ReasonBusy, "a project is already being restored here, since %s",
			j.StartedAt.UTC().Format(time.RFC3339))
	}
	// Asked again once it finished: the same answer, and nothing done twice.
	if exists && record.Done {
		j, err := jobs.StartJob(ctx, c, "", nil)
		if err != nil {
			return err
		}
		h.endRestore(j, func() error { return j.Succeed(context.WithoutCancel(ctx), record.Data) })
		return nil
	}
	if err := h.s.hubSpend(c); err != nil {
		return err
	}
	state := &hubRestoreResume{Actor: c.Actor, Sender: a.Sender, Project: a.Project, Template: a.Template}
	if exists && record.Restored {
		// An earlier ask wrote the volumes and its deployment did not go
		// live. The app may have run on them since: this ask deploys only.
		state.Restored, state.Bytes = true, record.Bytes
	}
	j, err := jobs.StartJob(ctx, c, hublink.RestoreOpening, state)
	if err != nil {
		return err
	}
	go h.runRestore(j, state, a.Sealed)
	return nil
}

// ResumeRestore goes on with a restore a restart cut short. One cut before
// the key was imported fails, and asking again starts it over; anything after
// goes on from its phase, since each phase can be done again.
func (h *hubApps) ResumeRestore(_ context.Context, j *hublink.Job) error {
	var state hubRestoreResume
	if ok, err := j.ResumeState(&state); err != nil || !ok || state.Project == "" {
		return errors.New("what it had done could not be read; ask for the restore again")
	}
	if !state.KeyImported {
		return errors.New("the sender's archive key was not imported yet; ask for the restore again")
	}
	go h.runRestore(j, &state, "")
	return nil
}

// endRestore runs end, which finishes the job, and tells a test.
func (h *hubApps) endRestore(_ *hublink.Job, end func() error) {
	_ = end()
	if h.restore.done != nil {
		h.restore.done()
	}
}

// restoreFailure is a phase's failure: its word, when one fits, and why.
type restoreFailure struct {
	reason, msg string
}

func (f *restoreFailure) Error() string { return f.msg }

func failRestore(reason, format string, a ...any) error {
	return &restoreFailure{reason: reason, msg: fmt.Sprintf(format, a...)}
}

// runRestore drives the phases from where state says the job is, detached from
// the command, and ends the job.
func (h *hubApps) runRestore(j *hublink.Job, state *hubRestoreResume, sealed string) {
	ctx, cancel := context.WithTimeout(context.Background(), hubRestoreLimit-time.Since(j.StartedAt))
	defer cancel()
	actor := state.Actor
	c := accountlink.CommandContext{ID: j.ID, Kind: j.Kind, Actor: actor}
	phase := hublink.RestoreOpening
	var data map[string]any
	err := safego.Try(nil, "hub link project restore", func() error {
		var err error
		data, err = h.restorePhases(ctx, j, c, state, sealed, &phase)
		return err
	})
	h.endRestore(j, func() error {
		if err == nil {
			return j.Succeed(ctx, data)
		}
		var f *restoreFailure
		reason := accountlink.ReasonOf(err)
		if errors.As(err, &f) {
			reason = f.reason
		}
		return j.Fail(ctx, reason, "%s: %v", phase, err)
	})
}

func (h *hubApps) restorePhases(ctx context.Context, j *hublink.Job, c accountlink.CommandContext, st *hubRestoreResume, sealed string, phase *string) (map[string]any, error) {
	keep := func() error { return j.SetResume(ctx, st) }
	enter := func(p string) { *phase = p; _ = j.Phase(ctx, p) }
	if !st.KeyImported {
		enter(hublink.RestoreOpening)
		if err := h.restoreKey(ctx, c, sealed); err != nil {
			return nil, err
		}
		st.KeyImported = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	definition, err := decodeHubTemplate(st.Template)
	if err != nil {
		return nil, err
	}
	if !st.Imported {
		enter(hublink.RestoreImporting)
		if err := h.restoreArchives(ctx, c, st, definition); err != nil {
			return nil, err
		}
		st.Imported = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Defined {
		enter(hublink.RestoreDefining)
		if err := h.restoreDefine(ctx, c, st, definition); err != nil {
			return nil, err
		}
		st.Defined = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Restored {
		enter(hublink.RestoreRestoring)
		if err := h.restoreVolumes(ctx, c, st); err != nil {
			return nil, err
		}
		st.Restored = true
		if err := keep(); err != nil {
			return nil, err
		}
		if st.Draft == nil {
			// A draft's project does not exist yet, so its volumes are
			// written again until a person commits it.
			if err := h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
				r.Restored, r.Bytes = true, st.Bytes
			}); err != nil {
				return nil, err
			}
		}
	}
	data := map[string]any{"volumes": len(st.Volumes), "bytes": st.Bytes}
	if st.Dumps > 0 {
		data["dumps"] = st.Dumps
	}
	if st.Draft != nil {
		data["state"], data["path"], data["why"] = "draft", st.Draft.Path, st.Draft.Why
	} else {
		enter(hublink.RestoreDeploying)
		if err := h.restoreDeploy(ctx, c, st, keep); err != nil {
			return nil, err
		}
		data["state"], data["project"], data["path"] = "deployed", st.Project, projectPath(st.ProjectID)
	}
	err = h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
		r.Sender, r.Command, r.Done, r.Data = st.Sender, c.ID, st.Draft == nil, data
		r.Restored, r.Bytes = st.Restored && st.Draft == nil, st.Bytes
	})
	return data, err
}

// restoreKey is the phase opening: this server's own archive key first, so
// the sender's is imported as a key that opens archives and never becomes
// this server's own.
func (h *hubApps) restoreKey(ctx context.Context, c accountlink.CommandContext, sealed string) error {
	keys := h.restore.keys
	own, err := keys.EnsureArchiveKey(ctx)
	if err != nil {
		return fmt.Errorf("this server's own archive key could not be made: %w", err)
	}
	identity, err := h.transferIdentity(ctx)
	if err != nil {
		return err
	}
	text, err := openSealed(sealed, identity)
	if err != nil {
		return err
	}
	result, err := keys.ImportArchiveKey(ctx, text)
	text = ""
	if err != nil {
		return failRestore(accountlink.ReasonInvalid, "the sender's archive key could not be kept")
	}
	if result.Became == "own" || result.Recipient == own {
		// The order above makes this impossible; were it to happen, the key
		// would seal this server's own backups.
		return failRestore(accountlink.ReasonUnsafe, "the sender's archive key would have become this server's own")
	}
	h.record(ctx, c, "backup.key.import", result.Recipient, map[string]any{"became": result.Became})
	return nil
}

// senderVolumeName is the shape of a volume a project made from a blueprint or
// a template owns: <project's slug>-<16 hex>-<the definition's volume>.
var senderVolumeName = regexp.MustCompile(`^([a-z0-9-]*)-[0-9a-f]{16}-(.+)$`)

// restoreArchives is the phase importing: the newest archive in the kept
// folder holding each volume the project writes, adopted with a copy on this
// server.
func (h *hubApps) restoreArchives(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, definition *blueprint.Blueprint) error {
	d := h.restore
	folder, ok, err := d.kept(ctx, st.Sender)
	if err != nil {
		return err
	}
	if !ok {
		return failRestore(accountlink.ReasonNotFound, "this server no longer keeps backups for %s", st.Sender)
	}
	dest := backups.Destination{Kind: backups.TargetLocal, Target: backups.TargetConfig{Path: folder}}
	archives, err := d.archives.KeptArchives(ctx, dest)
	if err != nil {
		return fmt.Errorf("the backups kept for %s could not be read: %w", st.Sender, err)
	}
	volumes, err := restoredVolumes(definition)
	if err != nil {
		return err
	}
	slug := strings.TrimPrefix(definition.ID, blueprint.UserPrefix)
	chosen := map[string]backups.CatalogueArchive{}
	st.Volumes, st.Dumps = nil, 0
	for _, v := range volumes {
		archive, root, err := newestHolding(archives, v.Name, slug)
		if err != nil {
			return err
		}
		chosen[archive.Key] = archive
		st.Volumes = append(st.Volumes, hubRestoreVolume{Name: v.Name, Target: v.Target, Root: root, Run: archive.ImportedRun})
	}
	var keys []string
	for key, archive := range chosen {
		st.Dumps += len(archive.DatabaseDumps)
		if archive.ImportedRun == 0 {
			keys = append(keys, key)
		}
	}
	if len(keys) > 0 {
		copies := filepath.Join(d.copies, st.Sender)
		if err := os.MkdirAll(copies, 0o700); err != nil {
			return err
		}
		result, err := d.archives.Import(ctx, backups.ImportRequest{Destination: dest, Keys: keys, CopyTo: copies})
		if err != nil {
			return failRestore(accountlink.ReasonInvalid, "the sender's archives could not be adopted: %v", err)
		}
		runs := map[string]int64{}
		for _, run := range result.Runs {
			runs[run.Artifact] = run.ID
		}
		for i := range st.Volumes {
			for key, archive := range chosen {
				if st.Volumes[i].Run == 0 && archiveHolds(archive, st.Volumes[i].Root) {
					st.Volumes[i].Run = runs[key]
				}
			}
		}
		h.record(ctx, c, "backup.import", result.Destination, map[string]any{"sender": st.Sender, "runs": len(result.Runs)})
	}
	for _, v := range st.Volumes {
		if v.Run == 0 {
			return failRestore(accountlink.ReasonNotFound, "the backup of %s could not be adopted; run the sender's partner job again", v.Name)
		}
	}
	return nil
}

// archiveHolds says whether archive records the source root.
func archiveHolds(archive backups.CatalogueArchive, root string) bool {
	for _, s := range archive.Sources {
		if s.ArchivePath == root {
			return true
		}
	}
	return false
}

// newestHolding is the newest archive that opens here and holds the sender's
// volume for the definition's volume name: one whose name ends in
// "-<16 hex>-<name>". Two different volumes that could be it are told apart by
// the project's slug the template id carries; still two is refused, since a
// guess could restore another app's data.
func newestHolding(archives []backups.CatalogueArchive, name, slug string) (backups.CatalogueArchive, string, error) {
	var best backups.CatalogueArchive
	root, found := "", false
	for _, archive := range archives {
		if !archive.Openable || archive.StartedAt == nil {
			continue
		}
		var match []backups.ManifestSource
		for _, s := range archive.Sources {
			volume, ok := s.SourceVolume()
			if !ok {
				continue
			}
			if m := senderVolumeName.FindStringSubmatch(volume); m != nil && m[2] == name {
				match = append(match, s)
			}
		}
		if len(match) > 1 {
			kept := match[:0]
			for _, s := range match {
				volume, _ := s.SourceVolume()
				if m := senderVolumeName.FindStringSubmatch(volume); m != nil && m[1] == slug {
					kept = append(kept, s)
				}
			}
			match = kept
		}
		if len(match) > 1 {
			return best, "", failRestore(accountlink.ReasonInvalid,
				"the sender's backups hold more than one volume that could be %s; restore it from the Backups page", name)
		}
		if len(match) == 1 && (!found || archive.StartedAt.After(*best.StartedAt)) {
			best, root, found = archive, match[0].ArchivePath, true
		}
	}
	if !found {
		return best, "", failRestore(accountlink.ReasonNotFound,
			"no backup of %s has reached this server; run the sender's partner job first", name)
	}
	return best, root, nil
}

// restoreDefine is the phase defining: the template kept, and the project
// opened from it and committed without its first deployment, or a draft left
// for a person. Either way the volumes it will mount are named.
func (h *hubApps) restoreDefine(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, definition *blueprint.Blueprint) error {
	if err := h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
		*r = hubRestoreRecord{Sender: st.Sender, Command: c.ID, Restored: st.Restored, Bytes: st.Bytes}
	}); err != nil {
		return err
	}
	id, err := h.placeTemplate(ctx, c, definition)
	if err != nil {
		return err
	}
	definition.ID = id
	var opened openedApp
	out, err := h.openApp(ctx, c, appRequest{
		Name: st.Project, Definition: definition, Why: needsPerson(definition, nil), NoDeploy: true, Opened: &opened,
		Source: deploy.DraftSourceConfig{
			Kind: deploy.BlueprintSourceKind(definition), Mode: deploy.SourceModeBlueprint,
			BlueprintID: id, BlueprintVersion: definition.Version,
		},
	})
	if err != nil {
		return err
	}
	st.Draft = nil
	if !out.Deployed {
		st.Draft = &hublink.AppOutcome{Path: out.Path, Why: out.Why}
	} else {
		st.ProjectID, st.EnvironmentID = opened.ProjectID, opened.EnvironmentID
	}
	mounts, err := h.plannedMounts(ctx, st.EnvironmentID)
	if err != nil {
		return err
	}
	for i := range st.Volumes {
		v := &st.Volumes[i]
		v.Volume = deploy.BlueprintVolumeName(st.Project, id, v.Name)
		if source, ok := mounts[v.Target]; ok && source != v.Volume {
			// The committed plan is what the deployment mounts.
			v.Volume = source
		}
	}
	return nil
}

// plannedMounts are the managed volumes the environment's plan mounts, by
// where; none before a commit.
func (h *hubApps) plannedMounts(ctx context.Context, environmentID int64) (map[string]string, error) {
	out := map[string]string{}
	if environmentID == 0 {
		return out, nil
	}
	var raw string
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT rp.config_json FROM deploy_runtime_plans rp
		JOIN deploy_environments e ON e.id = rp.environment_id AND e.desired_revision = rp.revision
		WHERE e.id = ?`, environmentID).Scan(&raw)
	if err != nil {
		return nil, err
	}
	var runtime deploy.RuntimePlanConfig
	if err := json.Unmarshal([]byte(raw), &runtime); err != nil {
		return nil, err
	}
	for _, m := range runtime.Mounts {
		if m.Ownership == deploy.OwnershipManaged && !strings.ContainsAny(m.Source, "/.") {
			out[m.Target] = m.Source
		}
	}
	return out, nil
}

// restoreVolumes is the phase restoring: each volume written into the volume
// the new project mounts at the same place. A volume this restore did not make
// is never written; one it made is emptied and written again, never while a
// container mounts it.
func (h *hubApps) restoreVolumes(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume) error {
	d := h.restore
	labels := map[string]string{restoreLabelSender: st.Sender, restoreLabelProject: st.Project}
	st.Bytes = 0
	for _, v := range st.Volumes {
		vol, exists, err := d.volumes.Volume(ctx, v.Volume)
		if err != nil {
			return fmt.Errorf("volume %s could not be read: %w", v.Volume, err)
		}
		mountpoint := vol.Mountpoint
		switch {
		case !exists:
			if mountpoint, err = d.volumes.CreateVolume(ctx, v.Volume, labels); err != nil {
				return fmt.Errorf("volume %s could not be made: %w", v.Volume, err)
			}
		case vol.Labels[restoreLabelSender] != st.Sender || vol.Labels[restoreLabelProject] != st.Project:
			return failRestore(accountlink.ReasonUnsafe, "volume %s is already on this server and this restore did not make it; nothing was written to it", v.Volume)
		case vol.Users > 0:
			return failRestore(accountlink.ReasonUnsafe, "volume %s is mounted by a container; stop the project before restoring into it", v.Volume)
		default:
			if err := emptyDir(mountpoint); err != nil {
				return fmt.Errorf("volume %s could not be emptied: %w", v.Volume, err)
			}
		}
		res, err := d.archives.RestoreSourcesInto(ctx, v.Run, map[string]string{v.Root: mountpoint})
		if err != nil {
			return fmt.Errorf("%s could not be restored into volume %s: %w", v.Name, v.Volume, err)
		}
		st.Bytes += res.Bytes
		h.record(ctx, c, "backup.restore", fmt.Sprint(v.Run), map[string]any{"volume": v.Volume, "bytes": res.Bytes, "entries": res.Entries})
	}
	return nil
}

// emptyDir removes what dir holds, following no link: it is a volume this
// restore made, written again.
func emptyDir(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

// restoreDeploy is the phase deploying: the first deployment queued under
// hub-<command id>, unless one is live already, and waited for.
func (h *hubApps) restoreDeploy(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, keep func() error) error {
	runs := h.s.modules.deployRuns
	if st.RunID == 0 {
		if _, err := runs.LiveRelease(ctx, st.EnvironmentID); err == nil {
			return nil
		} else if !errors.Is(err, deploy.ErrArtifactMissing) {
			return err
		}
		project, err := h.s.modules.deployStore.Get(ctx, st.ProjectID)
		if err != nil {
			return err
		}
		run, err := h.s.enqueueNormalizedDeploymentAtSource(ctx, project, st.EnvironmentID, deploy.OperationDeploy, 0,
			deploy.TriggerManual, c.Actor, "hub-"+c.ID, nil, "", "", 0)
		if err != nil {
			return fmt.Errorf("%s is restored, but its first deployment could not be queued: %s; deploy it from its page", st.Project, deployRefusal(err))
		}
		st.RunID = run.ID
		if err := keep(); err != nil {
			return err
		}
		h.record(ctx, c, "deploy.run.request", fmt.Sprint(run.ID), map[string]any{
			"deploymentId": st.ProjectID, "environmentId": st.EnvironmentID, "operation": deploy.OperationDeploy,
		})
	}
	wait, cancel := context.WithTimeout(ctx, hubRestoreDeployWait)
	defer cancel()
	state, err := h.restore.waitRun(wait, st.RunID)
	if err != nil {
		return fmt.Errorf("%s is restored; its first deployment did not end in time: %v", st.Project, err)
	}
	if state != deploy.RunSucceeded {
		return fmt.Errorf("%s is restored, but its first deployment ended %s; see its page", st.Project, state)
	}
	return nil
}
