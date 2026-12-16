package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"filippo.io/age"
	"filippo.io/age/armor"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// backup.key.seal and project.restore on this side (hub-link-protocol.md
// 7.10.6, 7.10.7). The seal hands this server's archive key, sealed to the
// key a keeper names, to that keeper over the partner link this server already
// backs up over. The restore takes a sender's project onto this server from
// the backups it keeps for that sender: the sealed key from the sender's
// /transfer, imported after this server's own key exists so it never becomes
// this one's; then the sender's final archive, adopted with a copy here; then
// the project, committed without its first deployment, and each volume written
// into the volume the new project mounts at the same place; and last the
// deployment. Every step can be asked for again and goes on from where it
// stopped, and no volume an app may have written to is ever written over.

// hubRestoreLimit is how long a restore job may run (the hub's own limit for
// it), and hubRestoreDeployWait how long of that it waits for the first
// deployment to go live.
const (
	hubRestoreLimit      = 3 * time.Hour
	hubRestoreDeployWait = 30 * time.Minute
)

// hubRestoresSetting remembers, by project name, which sender's restore made
// what carries that name here and what it answered. A record holds only while
// what it names is still what carries the name: the project of that id, or,
// for a draft and a restore that made no project yet, no project at all. A
// project of that name a person or another sender made is never written to,
// one whose app may have run is never written again, and one a restore
// finished is answered again rather than restored over.
const hubRestoresSetting = "hub.apps.restores"

// hubRestoreRecordAge is how long a record of a restore that made no project
// and left no draft is kept: one that failed before its project was made.
const hubRestoreRecordAge = 7 * 24 * time.Hour

// The labels a volume a restore makes carries: the sender, the project's
// name, and what the restore's record names, the project it committed or the
// draft it left (restoreOwner). Only a volume with all three, the last that of
// the record as it stands, is ever written by a restore.
const (
	restoreLabelSender  = "io.just-dashboard.hub-restore.sender"
	restoreLabelProject = "io.just-dashboard.hub-restore.project"
	restoreLabelFor     = "io.just-dashboard.hub-restore.for"
)

// restoreOwner is the supervised owner: "project:<id>" for the project a
// restore committed, "draft:<id>" for the draft it left, "" for neither.
func restoreOwner(projectID int64, draftID string) string {
	switch {
	case projectID != 0:
		return "project:" + strconv.FormatInt(projectID, 10)
	case draftID != "":
		return "draft:" + draftID
	}
	return ""
}

// maxOpenedKey bounds what a sealed file may open to (a key file is a few
// lines), and maxSealedKey the sealed file itself as it is read from the
// sender's /transfer.
const (
	maxOpenedKey = 16 << 10
	maxSealedKey = 8 << 10
)

// hubRestoreRecord is one name's line in hubRestoresSetting.
type hubRestoreRecord struct {
	Sender  string `json:"sender"`
	Command string `json:"command"`
	// JobID and NotBefore are the ask it answers: the same two again are the
	// same move asked again, others a new one.
	JobID     int64 `json:"jobId,omitempty"`
	NotBefore int64 `json:"notBefore,omitempty"`
	// ProjectID is the project the restore made, 0 while it made none (it
	// left a draft, or stopped before); DraftID the draft it left.
	ProjectID int64  `json:"projectId,omitempty"`
	DraftID   string `json:"draftId,omitempty"`
	// Archive is the archive its volumes were written from, Restored says
	// they were, and Bytes how much.
	Archive  string         `json:"archive,omitempty"`
	Restored bool           `json:"restored,omitempty"`
	Bytes    int64          `json:"bytes,omitempty"`
	Done     bool           `json:"done,omitempty"`
	Data     map[string]any `json:"data,omitempty"`
	At       int64          `json:"at,omitempty"`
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
	Exact *hublink.MoveArchive `json:"exact,omitempty"`
	Drill bool                 `json:"drill,omitempty"`
	// Once the job can touch production a restart requires reconciliation.
	// No persisted result or phase substitutes for a fresh successful test.
	Promoting    bool `json:"promoting,omitempty"`
	spare        backups.MoveSpare
	planRevision int // verified promotions never resume past the commit
	// Actor is the hub the command came on, "hub:<name>": who the work is
	// recorded as after a restart too.
	Actor     string `json:"actor"`
	Sender    string `json:"sender"`
	Project   string `json:"project"`
	Template  string `json:"template"`
	JobID     int64  `json:"jobId"`
	NotBefore int64  `json:"notBefore"`
	// Archive is the final archive the command chose: the newest of the
	// sender's job JobID whose run began at or after NotBefore.
	Archive       string              `json:"archive"`
	KeyImported   bool                `json:"keyImported,omitempty"`
	Volumes       []hubRestoreVolume  `json:"volumes,omitempty"`
	Imported      bool                `json:"imported,omitempty"`
	Defined       bool                `json:"defined,omitempty"`
	ProjectID     int64               `json:"projectId,omitempty"`
	EnvironmentID int64               `json:"environmentId,omitempty"`
	Draft         *hublink.AppOutcome `json:"draft,omitempty"`
	DraftID       string              `json:"draftId,omitempty"`
	Restored      bool                `json:"restored,omitempty"`
	Bytes         int64               `json:"bytes,omitempty"`
	RunID         int64               `json:"runId,omitempty"`
}

// A 0.9.23 reader ignores unknown fields and would otherwise resume an
// imported drill as a supervised production restore. Keep *every* legacy
// field inside the versioned envelope for verified jobs, from StartJob
// through the last checkpoint. Supervised jobs keep their original format.
type restoreCheckpoint hubRestoreResume

type verifiedCheckpoint struct {
	State *restoreCheckpoint `json:"verifiedRestoreV1"`
}

func (st hubRestoreResume) MarshalJSON() ([]byte, error) {
	state := restoreCheckpoint(st)
	if st.Exact == nil {
		if st.Drill || st.Promoting {
			return nil, errors.New("verified restore checkpoint lacks its archive")
		}
		return json.Marshal(state)
	}
	return json.Marshal(verifiedCheckpoint{State: &state})
}

func (st *hubRestoreResume) UnmarshalJSON(data []byte) error {
	var envelope struct {
		State json.RawMessage `json:"verifiedRestoreV1"`
	}
	if err := json.Unmarshal(data, &envelope); err != nil {
		return err
	}
	var state restoreCheckpoint
	if envelope.State != nil {
		if err := json.Unmarshal(envelope.State, &state); err != nil || state.Exact == nil || state.NotBefore != 0 {
			return errors.New("invalid verified restore checkpoint")
		}
		*st = hubRestoreResume(state)
		return nil
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return err
	}
	if state.Exact != nil || state.Drill || state.Promoting {
		return errors.New("unversioned verified restore checkpoint")
	}
	*st = hubRestoreResume(state)
	return nil
}

// restoreKeys is what the kinds need of the backup key and the partner jobs
// (*backups.Store).
type restoreKeys interface {
	ArchiveKeyFile(ctx context.Context) (string, []byte, error)
	ArchiveRecipient(ctx context.Context) (string, error)
	EnsureArchiveKey(ctx context.Context) (string, error)
	ImportArchiveKey(ctx context.Context, text string) (*backups.ImportedKeyResult, error)
	HoldsKey(ctx context.Context, recipient string) bool
	Peers(ctx context.Context) ([]string, error)
	HandOverKey(ctx context.Context, keeper string, seal func(recipient string) ([]byte, error)) (string, error)
}

// restoreArchives is what project.restore needs of the backup runner.
type restoreArchives interface {
	KeptArchives(ctx context.Context, dest backups.Destination) ([]backups.CatalogueArchive, error)
	Import(ctx context.Context, req backups.ImportRequest) (*backups.ImportResult, error)
	AdoptedRun(ctx context.Context, dest backups.Destination, archive backups.CatalogueArchive) (int64, error)
	RestoreSourcesInto(ctx context.Context, runID int64, roots map[string]string) (*backups.RestoreResult, error)
}

// restoreKeeper is the folders this server keeps for senders
// (*backuppeers.Keeper).
type restoreKeeper interface {
	Folder(ctx context.Context, sender string) (string, bool, error)
	OfferTransfer(ctx context.Context, sender, recipient string) error
	SealedKey(ctx context.Context, sender string, limit int64) ([]byte, bool, error)
	DropSealedKey(ctx context.Context, sender string) error
}

// restoreVolume is a Docker volume as the restore reads it.
type restoreVolume struct {
	Options    bool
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
	RunningJob(ctx context.Context, kind string) (*hublink.Job, bool, error)
}

// hubRestoreDeps is what the kinds run on beside the deployment code; nil
// fields on a build without backups or Docker, where the kinds are refused.
type hubRestoreDeps struct {
	receipts  moveReceipts
	runtimeOK func(context.Context, string) bool
	keys      restoreKeys
	archives  restoreArchives
	volumes   restoreVolumes
	keeper    restoreKeeper
	jobs      func() restoreJobs
	// copies is where an adopted archive's copy is kept, one folder per
	// sender, owned by the dashboard.
	copies string
	// resolve holds a path to the file roots, as every backup path is held:
	// a volume's folder is resolved before anything in it is removed.
	resolve func(path string) (string, error)
	// waitRun waits for a deployment run to end and answers its state.
	waitRun func(ctx context.Context, runID int64) (deploy.RunState, error)
	// done, when set, hears each job end. Tests only.
	done func()
	// looked, when set, hears restoreDefine look for a project of the name,
	// before openApp; opened hears openApp answer for a restore, with a
	// committed project or a draft, before its record names what it opened;
	// waiting hears anyone find the name held. Tests only.
	looked  func()
	opened  func()
	waiting func()
}

// restoreDeps wires the kinds to this server's backups and Docker.
func (s *Server) restoreDeps() hubRestoreDeps {
	d := hubRestoreDeps{
		jobs: func() restoreJobs {
			if s.modules.hubLink == nil {
				return nil
			}
			return s.modules.hubLink
		},
		copies:  filepath.Join(s.Cfg.DataDir, "hub-restores"),
		waitRun: s.waitDeployRun,
	}
	d.receipts, _ = any(s).(moveReceipts)
	d.runtimeOK = s.recoveryRuntime
	if s.modules.backupStore != nil && s.modules.backupRunner != nil {
		d.keys, d.archives = s.modules.backupStore, s.modules.backupRunner
	}
	if p := s.backupPeers(); p != nil {
		d.keeper = p.keeper
	}
	if s.modules.docker != nil {
		d.volumes = dockerRestoreVolumes{s.modules.docker}
	}
	if s.modules.files != nil {
		d.resolve = s.modules.files.Resolve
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
	out := restoreVolume{Mountpoint: vol.Mountpoint, Labels: vol.Labels, Options: len(vol.Options) != 0}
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

// SealArchiveKey hands this server's archive key to keeper a.Peer, and to
// nobody else: the recipient is read from that keeper over the link this
// server pinned when the pair was made, and the sealed file goes back over
// it. Nothing of the key, sealed or not, is answered, stored or audited.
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
			"this server sends no backups to %s; its archive key goes only to a server already keeping them", a.Peer)
	}
	own, err := keys.ArchiveRecipient(ctx)
	if err != nil {
		return "", err
	}
	if own == "" {
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server has no archive key yet: none of its backups is encrypted")
	}
	ownTransfer := ""
	if k, err := h.transferKey(ctx, false); err == nil {
		ownTransfer = k.Recipient
	}
	recipient, err := keys.HandOverKey(ctx, a.Peer, func(recipient string) ([]byte, error) {
		if recipient == own || recipient == ownTransfer {
			return nil, accountlink.FailWith(accountlink.ReasonInvalid,
				"%s names this server's own key as its recipient; nothing was sent", a.Peer)
		}
		to, err := age.ParseX25519Recipient(recipient)
		if err != nil {
			return nil, accountlink.FailWith(accountlink.ReasonInvalid, "%s names no age X25519 recipient", a.Peer)
		}
		// Spent once the keeper has answered with a recipient this server
		// may seal to, right before the key leaves.
		if err := h.s.hubSpend(c); err != nil {
			return nil, err
		}
		return sealArchiveKey(ctx, keys, to)
	})
	switch {
	case err == nil:
	case errors.Is(err, backups.ErrNotFound):
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server sends no backups to %s", a.Peer)
	case errors.Is(err, backups.ErrNoRecipient):
		return "", accountlink.FailWith(accountlink.ReasonNotFound, "%s", err.Error())
	case errors.Is(err, backups.ErrBadRecipient), errors.Is(err, backups.ErrNotTailnet):
		return "", accountlink.FailWith(accountlink.ReasonInvalid, "%s", err.Error())
	case accountlink.ReasonOf(err) != "":
		return "", err
	default:
		return "", fmt.Errorf("the archive key could not be handed to %s over the partner link: %w", a.Peer, err)
	}
	h.record(ctx, c, "backup.key.export", own, map[string]any{"peer": a.Peer, "sealedTo": recipient})
	return recipient, nil
}

// sealArchiveKey is the file "Export key…" saves, read without recording an
// export, encrypted to to as an armored age file. The plain file is held in
// memory only while it is encrypted.
func sealArchiveKey(ctx context.Context, keys restoreKeys, to age.Recipient) ([]byte, error) {
	_, file, err := keys.ArchiveKeyFile(ctx)
	if errors.Is(err, backups.ErrNoArchiveKey) {
		return nil, accountlink.FailWith(accountlink.ReasonNotFound, "this server has no archive key yet")
	}
	if err != nil {
		return nil, errors.New("this server's archive key could not be read")
	}
	defer clear(file)
	var out bytes.Buffer
	aw := armor.NewWriter(&out)
	w, err := age.Encrypt(aw, to)
	if err == nil {
		_, err = w.Write(file)
	}
	if err == nil {
		err = w.Close()
	}
	if err == nil {
		err = aw.Close()
	}
	if err != nil {
		return nil, errors.New("the archive key could not be sealed")
	}
	return out.Bytes(), nil
}

// ----- project.restore (7.10.7): records -----

func (h *hubApps) restoreRecords(ctx context.Context) (map[string]hubRestoreRecord, error) {
	raw, ok, err := h.s.Store.Setting(ctx, hubRestoresSetting)
	out := map[string]hubRestoreRecord{}
	if err != nil || !ok {
		return out, err
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		// Read as empty, the next write would drop every record, and with
		// them what keeps a person's project from being written over.
		return nil, fmt.Errorf("the record of the hub's restores (%s) could not be read: %w", hubRestoresSetting, err)
	}
	return out, nil
}

// liveProject is the id of the project of that name that is not archived, 0
// when there is none.
func (h *hubApps) liveProject(ctx context.Context, name string) (int64, error) {
	var id int64
	err := h.s.Store.DB.QueryRowContext(ctx,
		`SELECT id FROM deploy_projects WHERE name = ? AND archived_at = 0`, name).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

// draftPending says whether a draft is still there to finish: not committed,
// not discarded, not expired.
func (h *hubApps) draftPending(ctx context.Context, id string) (bool, error) {
	var n int
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_drafts
		WHERE id = ? AND committed_project_id = 0 AND expires_at > ?`, id, time.Now().Unix()).Scan(&n)
	return n > 0, err
}

// A failed verified promotion can leave complete or partial volumes but
// no deployment run. The durable reservation then takes precedence over
// the supervised retry record, including after the original job is pruned.
// A checkpoint before definition has only the name. A later checkpoint
// can still name the held project by id even if it has since been archived.
func (h *hubApps) checkSupervisedTarget(ctx context.Context, id int64, name string) error {
	var held bool
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM deploy_restore_holds h JOIN deploy_projects p ON p.id=h.project_id
		WHERE h.project_id=? OR (p.name=? AND p.archived_at=0))`, id, name).Scan(&held)
	if err != nil {
		return err
	}
	if held {
		return accountlink.RefuseWith(accountlink.ReasonUnsafe,
			"a verified recovery still holds this project. Check the keeper before retrying")
	}
	return nil
}

// everRan says whether a project has had a deployment run of any kind: once
// it has, its app may have written to its volumes.
func (h *hubApps) everRan(ctx context.Context, projectID int64) (bool, error) {
	var n int
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_runs WHERE project_id = ?`, projectID).Scan(&n)
	return n > 0, err
}

// recordHolds says whether r still speaks for name: the project it made is
// the project of that name, or it made none and no project has that name.
func (h *hubApps) recordHolds(ctx context.Context, name string, r hubRestoreRecord) (bool, error) {
	id, err := h.liveProject(ctx, name)
	if err != nil {
		return false, err
	}
	return r.holdsLive(id), nil
}

// holdsLive is recordHolds for the name's live project id, 0 for none.
func (r hubRestoreRecord) holdsLive(id int64) bool {
	if r.ProjectID != 0 {
		return id == r.ProjectID
	}
	return id == 0
}

// keepRecord says whether a record is kept when the setting is written: while
// it holds, and for one that made nothing, while its draft is there or for
// hubRestoreRecordAge.
func (h *hubApps) keepRecord(ctx context.Context, name string, r hubRestoreRecord) bool {
	holds, err := h.recordHolds(ctx, name, r)
	if err != nil {
		return true
	}
	if !holds {
		return false
	}
	if r.ProjectID != 0 {
		return true
	}
	if r.DraftID != "" {
		if pending, err := h.draftPending(ctx, r.DraftID); err != nil || pending {
			return true
		}
	}
	return time.Since(time.Unix(r.At, 0)) < hubRestoreRecordAge
}

// setRestoreRecord changes one name's record under the lock project.stop also
// holds for its memory, and drops the records that no longer hold.
func (h *hubApps) setRestoreRecord(ctx context.Context, name string, change func(*hubRestoreRecord)) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	records, err := h.restoreRecords(ctx)
	if err != nil {
		return err
	}
	r := records[name]
	change(&r)
	r.At = time.Now().Unix()
	records[name] = r
	for other, rec := range records {
		if other != name && !h.keepRecord(ctx, other, rec) {
			delete(records, other)
		}
	}
	raw, err := json.Marshal(records)
	if err != nil {
		return err
	}
	return h.s.Store.SetSetting(context.WithoutCancel(ctx), hubRestoresSetting, string(raw))
}

// ----- project.restore (7.10.7): the sealed key and the final archive -----

// openSealed opens a sealed file with the transfer key and answers the one
// archive key it holds, as the text ImportArchiveKey takes. The text lives
// only in memory; nothing about it is put in an error.
func openSealed(sealed []byte, identity *age.X25519Identity) (string, *age.X25519Identity, error) {
	invalid := accountlink.RefuseWith(accountlink.ReasonInvalid,
		"the sealed archive key in the sender's folder does not open with this server's key, or does not hold exactly one archive key")
	r, err := age.Decrypt(armor.NewReader(bytes.NewReader(sealed)), identity)
	if err != nil {
		return "", nil, invalid
	}
	plain, err := io.ReadAll(io.LimitReader(r, maxOpenedKey+1))
	if err != nil || len(plain) > maxOpenedKey {
		return "", nil, invalid
	}
	text := string(plain)
	clear(plain)
	ids, err := age.ParseIdentities(strings.NewReader(text))
	if err != nil || len(ids) != 1 {
		return "", nil, invalid
	}
	key, ok := ids[0].(*age.X25519Identity)
	if !ok {
		return "", nil, invalid
	}
	return text, key, nil
}

// readSealed reads the sealed key the sender left in its /transfer, nil when
// there is none.
func (h *hubApps) readSealed(ctx context.Context, sender string) ([]byte, error) {
	raw, ok, err := h.restore.keeper.SealedKey(ctx, sender, maxSealedKey)
	if errors.Is(err, backuppeers.ErrSealedKeyFile) {
		return nil, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", err.Error())
	}
	if err != nil || !ok {
		return nil, err
	}
	return raw, nil
}

// finalArchive is the newest finished archive of the sender's job jobID in
// the kept folder whose run began at or after notBefore, by the time the
// archive records.
func finalArchive(archives []backups.CatalogueArchive, jobID, notBefore int64) (backups.CatalogueArchive, bool) {
	var best backups.CatalogueArchive
	var bestAt time.Time
	found := false
	for _, archive := range archives {
		job, started := archive.OriginRun()
		if job != jobID || !archive.Finished() || started.Unix() < notBefore {
			continue
		}
		if !found || started.After(bestAt) {
			best, bestAt, found = archive, started, true
		}
	}
	return best, found
}

// keptArchives lists what the folder kept for sender holds.
func (h *hubApps) keptArchives(ctx context.Context, sender string) ([]backups.CatalogueArchive, backups.Destination, error) {
	folder, ok, err := h.restore.keeper.Folder(ctx, sender)
	if err != nil {
		return nil, backups.Destination{}, err
	}
	if !ok {
		return nil, backups.Destination{}, failRestore(accountlink.ReasonNotFound, "this server no longer keeps backups for %s", sender)
	}
	dest := backups.Destination{Kind: backups.TargetLocal, Target: backups.TargetConfig{Path: folder}, Foreign: true}
	archives, err := h.restore.archives.KeptArchives(ctx, dest)
	if err != nil {
		return nil, dest, fmt.Errorf("the backups kept for %s could not be read: %w", sender, err)
	}
	return archives, dest, nil
}

// restorableVolumes is the rule project.restore holds a template to before it
// starts, and so the one an app's own export must pass for the app to be
// moved with its data: the template's volumes a restore writes, those a
// deployment writes to, or a refusal. A Compose template names its volumes
// per service, which a restore does not map, and is refused. A volume that
// names the sender's volume it holds (From, which project.export sets) must
// name one that begins with the moved project's slug and a dash, the shape
// every name this dashboard gives a project's volume has. That keeps an
// honest hub's move of one app from another app's data; it is a rule about
// the name the template gives itself, not a proof of whose the volume is
// (7.10.7).
func restorableVolumes(definition *blueprint.Blueprint) ([]blueprint.Volume, error) {
	if definition.IsCompose() {
		return nil, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s is a Compose template; the hub restores the volumes of a single-container app only", definition.ID)
	}
	slugs := movedSlugs(definition)
	var out []blueprint.Volume
	for _, v := range definition.Volumes {
		if v.ReadOnly {
			continue
		}
		if v.From != "" && !namedFor(v.From, slugs) {
			return nil, accountlink.RefuseWith(accountlink.ReasonInvalid,
				"volume %s of %s holds the data of %s, which is not named for %s; a restore takes only volumes named for the moved app. A project renamed since its volumes were made is moved under the name it had then",
				v.Name, definition.Name, v.From, definition.Name)
		}
		out = append(out, v)
	}
	return out, nil
}

// movedSlugs are the slugs the moved project's volumes may carry: the one its
// name gives a volume (the template carries the name project.export gave it),
// and its template id's.
func movedSlugs(definition *blueprint.Blueprint) map[string]bool {
	slugs := map[string]bool{}
	for _, slug := range []string{deploy.VolumeSlug(definition.Name), strings.TrimPrefix(definition.ID, blueprint.UserPrefix)} {
		if slug != "" {
			slugs[slug] = true
		}
	}
	return slugs
}

func namedFor(volume string, slugs map[string]bool) bool {
	for slug := range slugs {
		if strings.HasPrefix(volume, slug+"-") {
			return true
		}
	}
	return false
}

// namedForRestore gives each volume of an exported template that a
// deployment writes to the name of the volume the release mounts at its path
// (From): this server's archives name its data so, and a restore elsewhere
// finds the root by that name, whichever way the project named its volumes.
// A Compose template's volumes are its services' and carry none.
func namedForRestore(plan *deploy.StoredExecutionPlan, definition *blueprint.Blueprint, raw []byte) (*blueprint.Blueprint, []byte, error) {
	if plan == nil || definition.IsCompose() {
		return definition, raw, nil
	}
	mounted := map[string]string{}
	for _, m := range plan.Runtime.Mounts {
		if m.Ownership == deploy.OwnershipManaged && !m.ReadOnly && m.Source != "" && !strings.Contains(m.Source, "/") {
			mounted[path.Clean(m.Target)] = m.Source
		}
	}
	changed := false
	for i := range definition.Volumes {
		v := &definition.Volumes[i]
		from := ""
		if !v.ReadOnly {
			from = mounted[path.Clean(v.Target)]
		}
		if v.From != from {
			v.From, changed = from, true
		}
	}
	if !changed {
		return definition, raw, nil
	}
	raw, err := blueprint.PrepareUserTemplate(definition)
	if err != nil {
		return nil, nil, &exportRefusal{hublink.CopySettings, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"the template with the names of its volumes is not one this server can keep: %s",
			deploy.TemplateRefusal(fmt.Errorf("%w: %v", deploy.ErrInvalidTemplate, err)))}
	}
	return definition, raw, nil
}

// linkedDatabase is how a template names a database of the Databases page:
// its connection lives on the sender, with credentials only its owner types,
// so an app that uses one is not moved (7.10.7).
const linkedDatabase = "${{database."

// movableTemplate is what a restore refuses of a template whichever server
// is asked: the rule of restorableVolumes, and a database of the sender's
// Databases page. project.restore holds the template it is sent to it, and
// project.export with keepDomain (a move) holds its own answer to it when the
// app keeps data, so a move that could not end stops before the app is
// stopped.
func movableTemplate(definition *blueprint.Blueprint, raw string) error {
	if _, err := restorableVolumes(definition); err != nil {
		return err
	}
	return noLinkedDatabase(definition, raw)
}

func noLinkedDatabase(definition *blueprint.Blueprint, raw string) error {
	if strings.Contains(raw, linkedDatabase) {
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s uses a database of the sender's Databases page, which a move does not carry; move the database first, then copy the app", definition.Name)
	}
	return nil
}

// ----- project.restore (7.10.7): the command -----

// StartRestore refuses what 7.10.7 refuses before a job, in the hub's order,
// then starts it.
func (h *hubApps) StartRestore(ctx context.Context, c accountlink.CommandContext, a hublink.RestoreArgs) error {
	err := h.startRestore(ctx, c, a)
	if errors.Is(err, errRestoreEnded) {
		// What was read was read while a restore ran: read it again now that
		// it has ended. A restore begins only from a command, and the link
		// runs one command at a time, so none can be running at this second
		// reading's first look. Should that ever change, an ask that met one
		// again is busy, to be asked again, rather than acting on what it read.
		err = h.startRestore(ctx, c, a)
	}
	if errors.Is(err, errRestoreEnded) {
		return accountlink.RefuseWith(accountlink.ReasonBusy,
			"another restore ran here while this was asked, and has ended; ask again")
	}
	return err
}

// errRestoreEnded is startRestore's word that the restore that ran as the ask
// began has ended before the ask would act on what it read.
var errRestoreEnded = errors.New("the restore that ran when this was asked has ended")

func (h *hubApps) startRestore(ctx context.Context, c accountlink.CommandContext, a hublink.RestoreArgs) error {
	d := h.restore
	if d.keys == nil || d.archives == nil || d.volumes == nil || d.keeper == nil || d.resolve == nil || d.jobs == nil || d.jobs() == nil {
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server cannot restore a project: it has no backups or no Docker")
	}
	if a.Archive != nil {
		pin := a.Archive
		if !pin.Valid() || pin.Sender != a.Sender || pin.JobID != a.JobID || pin.Project != a.Name || pin.Keeper != c.ServerID || a.NotBefore != 0 {
			return accountlink.RefuseWith(accountlink.ReasonInvalid, "the archive does not belong to this restore")
		}
		if !h.ExactRecoverySupported(ctx, c.ServerID) {
			return accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery is not available on this link")
		}
	} else if a.NotBefore <= 0 || a.Drill {
		return accountlink.RefuseWith(accountlink.ReasonInvalid, "a supervised restore needs its cutoff")
	}
	if a.Sender == c.ServerID {
		return accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s is this server; a project is restored from another server's backups", a.Sender)
	}
	if _, ok, err := d.keeper.Folder(ctx, a.Sender); err != nil {
		return err
	} else if !ok {
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", a.Sender)
	}

	// The name, and what an earlier restore of it left. The running restore
	// is read first, so that one ending after it sends the ask back to read
	// again (settled, below). None can begin meanwhile: a restore begins
	// only from a command, and the link runs one at a time.
	running, restoring, err := d.jobs().RunningJob(ctx, c.Kind)
	if err != nil {
		return err
	}
	record, recorded, projectID, err := h.restoreName(ctx, a.Name)
	if err != nil {
		if restoring && ctx.Err() != nil {
			// Cut short while a restore runs (the command's time, a relink,
			// a shutdown), most likely waiting for the name it holds: busy
			// is the answer the hub asks again on, where the context's own
			// error would read as a failure with no reason.
			return restoreBusy(running)
		}
		return err
	}
	if a.Archive == nil && projectID != 0 {
		if err := h.checkSupervisedTarget(ctx, projectID, a.Name); err != nil {
			return err
		}
	}
	holds := recorded && record.Sender == a.Sender && record.holdsLive(projectID)
	if a.Archive != nil && (projectID != 0 || (holds && record.DraftID != "" && h.doneStillHolds(ctx, record))) {
		return accountlink.RefuseWith(accountlink.ReasonUnsafe, "the keeper already has this project or draft")
	}
	if projectID != 0 && !holds && recorded && record.holdsLive(projectID) {
		// Another sender's restore made it: no earlier restore of this
		// sender's left it, so there is nothing of this one's to delete.
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"a project named %s is already on this server, opened by a restore from another sender; choose another name", a.Name)
	}
	if projectID != 0 && !holds {
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"a project named %s is already on this server and no restore from %s is known to have made it; choose another name, or delete it on this server if an earlier restore left it unfinished",
			a.Name, a.Sender)
	}
	definition, err := decodeHubTemplate(a.Template)
	if err != nil {
		return err
	}
	if err := movableTemplate(definition, a.Template); err != nil {
		return err
	}

	if a.Archive != nil {
		if err := exactTemplate(definition, a.Name); err != nil {
			return err
		}
	}
	jobs := d.jobs()
	// settled is busy while a restore runs, and errRestoreEnded once the one
	// that ran as this was read has ended: what was read is not what it left.
	settled := func() error {
		if j, ok, err := jobs.RunningJob(ctx, c.Kind); err != nil {
			return err
		} else if ok {
			return restoreBusy(j)
		}
		if restoring {
			return errRestoreEnded
		}
		return nil
	}
	sameAsk := a.Archive == nil && holds && record.JobID == a.JobID && record.NotBefore == a.NotBefore
	// Asked again once it finished: the same answer, and nothing done twice.
	if sameAsk && record.Done && h.doneStillHolds(ctx, record) {
		if err := settled(); err != nil {
			return err
		}
		j, err := startRestoreJob(ctx, jobs, c, nil, "", nil)
		if err != nil {
			return err
		}
		h.endRestore(j, func() error { return j.Succeed(context.WithoutCancel(ctx), record.Data) })
		return nil
	}

	// The key the sender sealed to this server, and the final backup it
	// opens.
	sealed, err := h.readSealed(ctx, a.Sender)
	if err != nil {
		return err
	}
	sealedFor := ""
	if sealed != nil {
		identity, err := h.transferIdentity(ctx)
		if err != nil {
			return err
		}
		_, key, err := openSealed(sealed, identity)
		if err != nil {
			return err
		}
		sealedFor = key.Recipient().String()
	}
	own, err := d.keys.ArchiveRecipient(ctx)
	if err != nil {
		return err
	}
	archives, _, err := h.keptArchives(ctx, a.Sender)
	if err != nil {
		return err
	}
	var final backups.CatalogueArchive
	var ok bool
	if a.Archive != nil {
		final, ok = pinnedCandidate(archives, *a.Archive)
	} else {
		final, ok = finalArchive(archives, a.JobID, a.NotBefore)
	}
	switch {
	case sealed == nil && (!ok || !final.Openable):
		return accountlink.RefuseWith(accountlink.ReasonNotFound,
			"the sender's archive key has not arrived in its /transfer folder; ask the sender for backup.key.seal")
	case !ok:
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "The final backup has not arrived yet")
	case final.Recipient == "":
		// A partner job always encrypts with the sender's archive key
		// (7.9.3), so a plain archive is not what a move restores. This says
		// what the archive is, not who wrote it (7.10.7).
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"the final backup is not encrypted, and a partner job's backups always are; it is not restored")
	case sealed != nil && final.Recipient != sealedFor:
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"the archive key the sender sealed does not open its final backup; ask the sender for backup.key.seal again")
	case sealed == nil && final.Recipient == own:
		return accountlink.RefuseWith(accountlink.ReasonInvalid,
			"the final backup is sealed to this server's own archive key, not the sender's; it is not restored")
	}
	if err := settled(); err != nil {
		return err
	}

	state := &hubRestoreResume{Actor: c.Actor, Sender: a.Sender, Project: a.Name, Template: a.Template,
		JobID: a.JobID, NotBefore: a.NotBefore, Archive: final.Key, Exact: a.Archive, Drill: a.Drill}
	if holds && record.Restored && record.ProjectID != 0 {
		ran, err := h.everRan(ctx, record.ProjectID)
		if err != nil {
			return err
		}
		if ran {
			// Its volumes were written, and its app may have written since:
			// they are never written again. The same move asked again, or
			// the same backup, loses nothing, so the restore only deploys.
			if record.Archive != final.Key && !sameAsk {
				return accountlink.RefuseWith(accountlink.ReasonUnsafe,
					"%s was restored here from an earlier backup and has run since; nothing is written over it. Delete %s on this server to restore it from the newer backup",
					a.Name, a.Name)
			}
			state.Restored, state.Bytes = true, record.Bytes
		}
	}
	j, err := startRestoreJob(ctx, jobs, c, func() error { return h.s.hubSpend(c) }, hublink.RestoreImporting, state)
	if err != nil {
		return err
	}
	go h.runRestore(j, state, sealed, nil)
	return nil
}

// restoreStarting holds the check that no restore runs, the spend and the
// start together, so an ask refused as busy has spent nothing.
var restoreStarting sync.Mutex

// startRestoreJob starts the job unless one runs, spending first when spend
// is set.
func startRestoreJob(ctx context.Context, jobs restoreJobs, c accountlink.CommandContext, spend func() error, phase string, state any) (*hublink.Job, error) {
	restoreStarting.Lock()
	defer restoreStarting.Unlock()
	if j, ok, err := jobs.RunningJob(ctx, c.Kind); err != nil {
		return nil, err
	} else if ok {
		return nil, restoreBusy(j)
	}
	if spend != nil {
		if err := spend(); err != nil {
			return nil, err
		}
	}
	return jobs.StartJob(ctx, c, phase, state)
}

// nameHold is hubApps.naming, one per server whatever the name: held by a
// restore from the commit of the project it opens, or from openApp finding
// one of the name it takes as its own, until its record names it; after a
// restart, from before the link takes a command until restoreDefine has
// looked, and on until the record names the project when one of the name is
// open; and by an ask while it reads the name. In between, the project reads
// as nobody's restore, and an ask told then that the name is taken would be
// advised to delete the very project the restore is opening. A waiter gives
// up with its context.
type nameHold struct {
	once sync.Once
	slot chan struct{}
}

// tryHold takes the hold if nobody has it, and says whether it did.
func (n *nameHold) tryHold() (func(), bool) {
	n.once.Do(func() { n.slot = make(chan struct{}, 1) })
	slot := n.slot
	select {
	case slot <- struct{}{}:
		return func() { <-slot }, true
	default:
		return nil, false
	}
}

// holdRestoreNaming takes h.naming, or gives up with ctx.
func (h *hubApps) holdRestoreNaming(ctx context.Context) (func(), error) {
	if release, ok := h.naming.tryHold(); ok {
		return release, nil
	}
	if h.restore.waiting != nil {
		h.restore.waiting()
	}
	slot := h.naming.slot
	select {
	case slot <- struct{}{}:
		return func() { <-slot }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// restoreName reads what a name is now: the record of a restore of it, and
// its live project, 0 for none. A restore opening the project is read before
// it commits it or once its record names it, never in between.
func (h *hubApps) restoreName(ctx context.Context, name string) (record hubRestoreRecord, recorded bool, projectID int64, err error) {
	release, err := h.holdRestoreNaming(ctx)
	if err != nil {
		return record, false, 0, err
	}
	defer release()
	records, err := h.restoreRecords(ctx)
	if err != nil {
		return record, false, 0, err
	}
	record, recorded = records[name]
	projectID, err = h.liveProject(ctx, name)
	return record, recorded, projectID, err
}

func restoreBusy(j *hublink.Job) error {
	return accountlink.RefuseWith(accountlink.ReasonBusy, "a project is already being restored here, since %s",
		j.StartedAt.UTC().Format(time.RFC3339))
}

// doneStillHolds says whether a finished restore's answer is still true: its
// project is there (recordHolds checked that), or its draft is still waiting.
func (h *hubApps) doneStillHolds(ctx context.Context, r hubRestoreRecord) bool {
	if r.ProjectID != 0 {
		return true
	}
	if r.DraftID == "" {
		return false
	}
	pending, err := h.draftPending(ctx, r.DraftID)
	return err == nil && pending
}

// ResumeRestore goes on with a restore a restart cut short. One cut before
// the key was imported fails, and asking again starts it over (the sealed
// file is still in the sender's /transfer). A supervised restore continues
// from its phase. An exact restore repeats the proof before promotion and
// refuses an uncertain production write afterwards.
func (h *hubApps) ResumeRestore(ctx context.Context, j *hublink.Job) error {
	var state hubRestoreResume
	if ok, err := j.ResumeState(&state); err != nil || !ok || state.Project == "" {
		return errors.New("what it had done could not be read; ask for the restore again")
	}
	if !state.KeyImported {
		return errors.New("the sender's archive key was not imported yet; ask for the restore again")
	}
	if state.Promoting || (state.Exact == nil && (state.Drill || state.NotBefore <= 0)) ||
		(state.Exact != nil && (state.ProjectID != 0 || state.EnvironmentID != 0 || state.RunID != 0 ||
			state.Defined || state.Restored || state.Draft != nil || state.DraftID != "")) {
		return errors.New("the pinned restore was interrupted and needs reconciliation on the keeper")
	}
	if state.Exact == nil {
		if err := h.checkSupervisedTarget(ctx, state.ProjectID, state.Project); err != nil {
			return err
		}
	}
	var naming func()
	if state.Exact == nil && state.Imported && !state.Defined {
		// The restart may have cut restoreDefine short between the commit
		// of its project and its record naming it. The name is held from
		// here, before the link takes a command, until restoreDefine has
		// looked, and when a project of the name is open, until its record
		// names it; nothing long runs before restoreDefine on the way there,
		// and runRestore lets it go if the run fails first.
		release, err := h.holdRestoreNaming(ctx)
		if err != nil {
			return err
		}
		naming = release
	}
	go h.runRestore(j, &state, nil, naming)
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
func (h *hubApps) runRestore(j *hublink.Job, state *hubRestoreResume, sealed []byte, naming func()) {
	ctx, cancel := context.WithTimeout(context.Background(), hubRestoreLimit-time.Since(j.StartedAt))
	defer cancel()
	// naming is h.naming's release when ResumeRestore holds it for
	// restoreDefine, let go once: by restoreDefine, or here once the work is
	// done and before its end is heard, so nobody who hears it finds the name
	// still held. The defer is for a panic past Try.
	if naming != nil {
		naming = sync.OnceFunc(naming)
		defer naming()
	}
	c := accountlink.CommandContext{ID: j.ID, Kind: j.Kind, Actor: state.Actor}
	phase := hublink.RestoreImporting
	var data map[string]any
	err := safego.Try(nil, "hub link project restore", func() error {
		var err error
		data, err = h.restorePhases(ctx, j, c, state, sealed, naming, &phase)
		return err
	})
	clear(sealed)
	if naming != nil {
		naming()
	}
	h.endRestore(j, func() error {
		if err == nil && state.Drill {
			if err = j.SucceedDrill(ctx, state.Exact.Keeper, state.Project, data); err == nil {
				return nil
			}
		}
		if err == nil {
			return j.Succeed(ctx, data)
		}
		var f *restoreFailure
		reason := accountlink.ReasonOf(err)
		if errors.As(err, &f) {
			reason = f.reason
		}
		if state.Exact != nil {
			// Storage and runtime errors may contain paths or application output.
			return j.Fail(ctx, reason, "%s: verified recovery could not be proved. Check the keeper before retrying", phase)
		}
		return j.Fail(ctx, reason, "%s: %v%s", phase, err, leftBehind(state))
	})
}

// leftBehind is what a failed restore says it leaves (7.10.7).
func leftBehind(st *hubRestoreResume) string {
	var left []string
	if st.KeyImported {
		left = append(left, "the sender's archive key (Backups lists it among imported keys)")
	}
	if st.Imported {
		left = append(left, "the adopted backup")
	}
	if st.Defined && st.Draft != nil {
		left = append(left, "the draft "+st.Project)
	} else if st.Defined {
		left = append(left, "the project "+st.Project)
	}
	if len(st.Volumes) > 0 && st.Defined {
		left = append(left, "the volumes it made")
	}
	if len(left) == 0 {
		return ""
	}
	return ". Left here: " + strings.Join(left, ", ") + "; asking again goes on from them"
}

func (h *hubApps) restorePhases(ctx context.Context, j *hublink.Job, c accountlink.CommandContext, st *hubRestoreResume, sealed []byte, naming func(), phase *string) (map[string]any, error) {
	keep := func() error { return j.SetResume(ctx, st) }
	enter := func(p string) {
		if *phase != p || p == hublink.RestoreImporting {
			_ = j.Phase(ctx, p)
		}
		*phase = p
	}
	definition, err := decodeHubTemplate(st.Template)
	if err != nil {
		return nil, err
	}
	var receipt moveReceipt
	var proof map[string]any
	if st.Exact != nil {
		receipt, err = h.checkMove(ctx, st, definition)
		if err != nil {
			return nil, err
		}
		// On a restart re-open the exact kept manifest and re-adopt only
		// its still valid private copy, never trust saved volume mappings.
		st.Imported = false
		st.spare.ManifestDigest = receipt.ManifestDigest
	}
	if !st.KeyImported || !st.Imported {
		enter(hublink.RestoreImporting)
	}
	if !st.KeyImported {
		if err := h.restoreKey(ctx, c, st.Sender, sealed); err != nil {
			return nil, err
		}
		st.KeyImported = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Imported {
		if err := h.restoreArchives(ctx, c, st, definition); err != nil {
			return nil, err
		}
		st.Imported = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Defined || !st.Restored {
		enter(hublink.RestoreRestoring)
	}
	if st.Exact != nil {
		proof, err = h.verifyMove(ctx, j, st, definition, receipt)
		if err != nil {
			return nil, err
		}
		if st.Drill {
			return map[string]any{"project": st.Project, "state": "verified", "recovery": proof}, nil
		}
		st.Promoting = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Defined {
		if err := h.restoreDefine(ctx, c, st, definition, j.StartedAt, naming); err != nil {
			return nil, err
		}
		st.Defined = true
		if err := keep(); err != nil {
			return nil, err
		}
	}
	if !st.Restored {
		if err := h.restoreVolumes(ctx, c, st); err != nil {
			return nil, err
		}
		st.Restored = true
		if err := keep(); err != nil {
			return nil, err
		}
		if err := h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
			// A draft's record is never marked restored: only a project the
			// record names by id may be answered as restored.
			r.Restored, r.Bytes, r.Archive = st.Draft == nil, st.Bytes, st.Archive
		}); err != nil {
			return nil, err
		}
	}
	data := map[string]any{"volumes": len(st.Volumes), "bytes": st.Bytes}
	if proof != nil {
		data["project"], data["recovery"] = st.Project, proof
	}
	if st.Draft != nil {
		data["state"], data["path"] = "draft", st.Draft.Path
	} else {
		enter(hublink.RestoreDeploying)
		if st.Exact != nil && !h.ExactRecoverySupported(ctx, st.Exact.Keeper) {
			return nil, failRestore(accountlink.ReasonUnsafe, "verified recovery has been disabled")
		}
		if err := h.restoreDeploy(ctx, c, st, keep); err != nil {
			return nil, err
		}
		data["state"], data["project"], data["path"] = "deployed", st.Project, projectPath(st.ProjectID)
	}
	err = h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
		r.Sender, r.Command, r.Done, r.Data = st.Sender, c.ID, true, data
		r.JobID, r.NotBefore = st.JobID, st.NotBefore
		r.ProjectID, r.DraftID = st.ProjectID, st.DraftID
		r.Restored, r.Bytes, r.Archive = st.Draft == nil, st.Bytes, st.Archive
	})
	return data, err
}

// restoreKey imports the sender's archive key: this server's own archive key
// first, so the sender's is imported as a key that opens archives and never
// becomes this server's own. Then the sealed file is deleted from the
// sender's /transfer. Without a sealed file (it was imported by an earlier
// ask) the key is already held, which the command checked.
func (h *hubApps) restoreKey(ctx context.Context, c accountlink.CommandContext, sender string, sealed []byte) error {
	keys := h.restore.keys
	own, err := keys.EnsureArchiveKey(ctx)
	if err != nil {
		return fmt.Errorf("this server's own archive key could not be made: %w", err)
	}
	if sealed == nil {
		return nil
	}
	identity, err := h.transferIdentity(ctx)
	if err != nil {
		return err
	}
	text, _, err := openSealed(sealed, identity)
	if err != nil {
		return err
	}
	// The opened key is a string from here on, which nothing can clear: it
	// stays only in memory, and in no error, log or state.
	result, err := keys.ImportArchiveKey(ctx, text)
	if errors.Is(err, backups.ErrKeyringFull) {
		return failRestore("", "the sender's archive key could not be kept: %v", err)
	}
	if err != nil {
		return failRestore(accountlink.ReasonInvalid, "the sender's archive key could not be kept")
	}
	if result.Became == "own" || result.Recipient == own {
		// The order above makes this impossible; were it to happen, the key
		// would seal this server's own backups.
		return failRestore(accountlink.ReasonUnsafe, "the sender's archive key would have become this server's own")
	}
	h.record(ctx, c, "backup.key.import", result.Recipient, map[string]any{"became": result.Became, "sender": sender})
	if err := h.restore.keeper.DropSealedKey(ctx, sender); err != nil {
		return fmt.Errorf("the sealed archive key could not be removed from the folder kept for %s: %w", sender, err)
	}
	return nil
}

// senderVolumeName is the shape of a volume a project made from a blueprint or
// a template owns: <project's slug>-<16 hex>-<the definition's volume>. It
// finds a volume's root for a template that does not name the sender's
// volume (one exported before From was set).
var senderVolumeName = regexp.MustCompile(`^([a-z0-9-]*)-[0-9a-f]{16}-(.+)$`)

// restoreArchives adopts the final archive the command chose, with a copy on
// this server, once its own manifest is open and says it is that job's run
// at or after notBefore, and maps each volume the project writes to the
// sender's volume it holds.
func (h *hubApps) restoreArchives(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, definition *blueprint.Blueprint) error {
	archives, dest, err := h.keptArchives(ctx, st.Sender)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(archives, func(a backups.CatalogueArchive) bool { return a.Key == st.Archive })
	if i < 0 {
		return failRestore(accountlink.ReasonNotFound, "the final backup %s is no longer in the folder kept for %s", st.Archive, st.Sender)
	}
	archive := archives[i]
	if st.Exact != nil && !archive.MatchesMove(st.Exact.JobID, st.Exact.RunID, "sha256:"+st.Exact.SHA256, st.spare.ManifestDigest) {
		return failRestore(accountlink.ReasonUnsafe, "the sealed manifest does not match the pinned archive")
	}
	if archive.Recipient == "" {
		return failRestore(accountlink.ReasonInvalid, "the final backup is not encrypted, and a partner job's backups always are; it is not restored")
	}
	if !archive.Openable {
		return failRestore(accountlink.ReasonInvalid, "the final backup does not open with the sender's archive key: %s", archive.Problem)
	}
	if job, started := archive.OriginRun(); job != st.JobID || started.Unix() < st.NotBefore {
		return failRestore(accountlink.ReasonNotFound,
			"The final backup has not arrived yet: the archive's own record names job %d, begun %s", job, started.UTC().Format(time.RFC3339))
	}
	volumes, err := restorableVolumes(definition)
	if err != nil {
		return err
	}
	st.Volumes = nil
	for _, v := range volumes {
		root, err := holdingIn(archive, v, definition)
		if err != nil {
			return err
		}
		st.Volumes = append(st.Volumes, hubRestoreVolume{Name: v.Name, Target: v.Target, Root: root})
	}
	// An archive adopted by an earlier ask is reused only when it is that
	// archive of this folder, with its copy here.
	run, err := h.restore.archives.AdoptedRun(ctx, dest, archive)
	if errors.Is(err, backups.ErrNotAdopted) {
		return failRestore(accountlink.ReasonInvalid,
			"the final backup's record names run %d, which this server imported from elsewhere or without a copy; remove that imported backup on the Backups page, then ask again",
			archive.ImportedRun)
	}
	if err != nil {
		return err
	}
	if run == 0 {
		// Import resolves the copies' folder through the file roots before it
		// makes it.
		copies := filepath.Join(h.restore.copies, st.Sender)
		result, err := h.restore.archives.Import(ctx, backups.ImportRequest{Destination: dest, Keys: []string{archive.Key}, CopyTo: copies})
		if err != nil {
			return failRestore(accountlink.ReasonInvalid, "the sender's final backup could not be adopted: %v", err)
		}
		for _, r := range result.Runs {
			if r.Artifact == archive.Key {
				run = r.ID
			}
		}
		if run == 0 {
			why := "it was not imported"
			for _, skip := range result.Skipped {
				if skip.Key == archive.Key {
					why = skip.Reason
				}
			}
			return failRestore(accountlink.ReasonInvalid, "the sender's final backup could not be adopted: %s", why)
		}
		h.record(ctx, c, "backup.import", result.Destination, map[string]any{
			"sender": st.Sender, "runs": len(result.Runs), "dumps": len(archive.DatabaseDumps),
		})
	}
	for i := range st.Volumes {
		st.Volumes[i].Run = run
	}
	return nil
}

// holdingIn is the root of archive that holds the sender's copy of the
// definition's volume v: the root whose volume is the one v names as its
// sender's (From), which restorableVolumes held to the moved project's slug.
// A template that names none is matched by the name a template's project
// gives a volume, "<slug>-<16 hex>-<name>", with the moved project's slug. A
// root of another app is never taken, whatever else the archive holds; two
// that could be it are refused, since a guess could restore another app's
// data.
func holdingIn(archive backups.CatalogueArchive, v blueprint.Volume, definition *blueprint.Blueprint) (string, error) {
	slugs := movedSlugs(definition)
	var match []backups.ManifestSource
	for _, s := range archive.Sources {
		volume, ok := s.SourceVolume()
		if !ok {
			continue
		}
		if v.From != "" {
			if volume == v.From {
				match = append(match, s)
			}
			continue
		}
		if m := senderVolumeName.FindStringSubmatch(volume); m != nil && m[2] == v.Name && slugs[m[1]] {
			match = append(match, s)
		}
	}
	switch len(match) {
	case 0:
		return "", failRestore(accountlink.ReasonNotFound,
			"the final backup holds no copy of volume %s of %s; the sender's partner job does not cover it", v.Name, definition.Name)
	case 1:
		return match[0].ArchivePath, nil
	}
	return "", failRestore(accountlink.ReasonInvalid,
		"the sender's final backup holds more than one volume that could be %s; restore it from the Backups page", v.Name)
}

func verifiedRestoreSource(source *deploy.DraftSourceConfig, req appRequest) bool {
	if source == nil || req.Definition == nil || !sameAsk(*source, req) || source.Kind != req.Source.Kind {
		return false
	}
	expected, err := json.Marshal(req.Definition)
	var frozen bytes.Buffer
	return err == nil && json.Compact(&frozen, source.BlueprintDefinition) == nil && bytes.Equal(expected, frozen.Bytes())
}

// restoreDefine keeps the template and opens the project from it, committed
// without its first deployment, or a draft left for a person. Either way the
// volumes it will mount are named. A project of the name the record did not
// already name, and that this job's hub did not make since the job began, is
// a person's (or another's) and is refused, never adopted. It holds
// h.naming from the commit of the project it opens, or from openApp finding
// the one it takes, until the record names it, so an ask never reads that
// project as nobody's restore; held, when a restart may have cut it short in
// between, is the release of h.naming, already taken by ResumeRestore, kept
// past the look only when a project of the name is open.
func (h *hubApps) restoreDefine(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, definition *blueprint.Blueprint, since time.Time, held func()) error {
	naming := held
	unlock := func() {
		if naming != nil {
			naming()
			naming = nil
		}
	}
	defer unlock()
	named := st.ProjectID
	if err := h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
		// The project an earlier ask of this sender made stays named until
		// this one says which it opened.
		if st.Exact == nil && named == 0 && r.Sender == st.Sender {
			named = r.ProjectID
		}
		*r = hubRestoreRecord{Sender: st.Sender, Command: c.ID, JobID: st.JobID, NotBefore: st.NotBefore,
			ProjectID: named, Restored: st.Restored, Bytes: st.Bytes, Archive: r.Archive}
	}); err != nil {
		return err
	}
	ours := func(projectID int64) (bool, error) {
		if projectID == 0 || projectID == named {
			return true, nil
		}
		return h.madeByHub(ctx, projectID, c.Actor, since)
	}
	live, err := h.liveProject(ctx, st.Project)
	if err != nil {
		return err
	}
	if st.Exact != nil && live != 0 {
		return failRestore(accountlink.ReasonUnsafe, "this project has appeared during verification")
	}
	if live == 0 {
		// Nothing of this name is open to be read as nobody's: the name is
		// held again at the commit, or when openApp finds one.
		unlock()
	}
	if h.restore.looked != nil {
		h.restore.looked()
	}
	if ok, err := ours(live); err != nil {
		return err
	} else if !ok {
		return failRestore(accountlink.ReasonInvalid,
			"a project named %s was made on this server while the restore ran, and no restore made it; nothing was written to it", st.Project)
	}
	var id string
	taken := live != 0 && live == named
	if taken {
		// The record names this project: an earlier ask of this restore
		// opened it. A person may have changed its values or its template's
		// version since, so it is taken by its id, not by asking whether it
		// is still the same ask.
		runs := h.s.modules.deployRuns
		env, revision, err := runs.ProductionEnvironment(ctx, live)
		if err != nil {
			return err
		}
		source, err := runs.SourceConfiguration(ctx, env, revision)
		if err != nil {
			return err
		}
		id = source.BlueprintID
		st.Draft, st.DraftID = nil, ""
		st.ProjectID, st.EnvironmentID = live, env
	} else {
		if id, err = h.placeTemplate(ctx, c, definition); err != nil {
			return err
		}
		definition.ID = id
		var opened openedApp
		out, err := h.openApp(ctx, c, appRequest{
			Name: st.Project, Definition: definition, Why: needsPerson(definition, nil), NoDeploy: true, Opened: &opened, Fresh: st.Exact != nil,
			Naming: func(ctx context.Context) error {
				if naming != nil {
					return nil
				}
				release, err := h.holdRestoreNaming(ctx)
				naming = release
				return err
			},
			Source: deploy.DraftSourceConfig{
				Kind: deploy.BlueprintSourceKind(definition), Mode: deploy.SourceModeBlueprint,
				BlueprintID: id, BlueprintVersion: definition.Version,
			},
		})
		if err != nil {
			return err
		}
		if h.restore.opened != nil {
			h.restore.opened()
		}
		if ok, err := ours(opened.ProjectID); err != nil {
			return err
		} else if !ok {
			return failRestore(accountlink.ReasonInvalid,
				"a project named %s was made on this server while the restore ran, and no restore made it; nothing was written to it", st.Project)
		}
		st.Draft, st.DraftID = nil, ""
		if st.Exact != nil && (!out.Deployed || opened.PlanRevision <= 0) {
			return failRestore(accountlink.ReasonUnsafe, "verified recovery requires a new committed project")
		}
		if !out.Deployed {
			st.Draft = &hublink.AppOutcome{Path: out.Path, Why: out.Why}
			st.DraftID = strings.TrimPrefix(out.Path, draftPath(""))
		} else {
			st.ProjectID, st.EnvironmentID = opened.ProjectID, opened.EnvironmentID
			st.planRevision = opened.PlanRevision
		}
	}
	if err := h.setRestoreRecord(ctx, st.Project, func(r *hubRestoreRecord) {
		r.ProjectID, r.DraftID = st.ProjectID, st.DraftID
	}); err != nil {
		return err
	}
	unlock()
	mounts, err := h.plannedMounts(ctx, st.EnvironmentID)
	if err != nil {
		return err
	}
	if st.Exact != nil && len(mounts) != len(st.Volumes) {
		return failRestore(accountlink.ReasonUnsafe, "the committed volume list differs from the verified template")
	}
	for i := range st.Volumes {
		v := &st.Volumes[i]
		v.Volume = deploy.BlueprintVolumeName(st.Project, id, v.Name)
		source, mounted := mounts[v.Target]
		if (taken || (st.Exact != nil && st.Draft == nil)) && !st.Restored && !mounted {
			// The project was taken as it is now, and it mounts nothing
			// where this volume belongs: written anywhere else, the data
			// would sit beside the app and the answer would still say
			// restored.
			return failRestore(accountlink.ReasonInvalid,
				"%s no longer mounts a volume at %s, where the moved app keeps %s; nothing was written. Delete %s on this server to restore it again, or choose another name",
				st.Project, v.Target, v.Name, st.Project)
		}
		if st.Exact != nil && source != v.Volume {
			return failRestore(accountlink.ReasonUnsafe, "the committed volume identity differs from the verified template")
		}
		if mounted && source != v.Volume {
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

// madeByHub says whether a project was committed from a draft actor (the
// hub) opened at or after since: one this restore's own job made, which the
// record may not name yet when the job was cut short right after the commit.
func (h *hubApps) madeByHub(ctx context.Context, projectID int64, actor string, since time.Time) (bool, error) {
	var n int
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_drafts
		WHERE committed_project_id = ? AND owner_username = ? AND created_at >= ?`, projectID, actor, since.Unix()).Scan(&n)
	return n > 0, err
}

// mayRewrite says whether this restore may make or write the volumes of
// what st opened: only while the record of the name is this sender's, names
// that very project or draft, still holds the name, and, for a project,
// nothing has run on it. A project that has had any deployment run may have
// written to its volumes; a draft a person committed is a project the record
// does not hold.
func (h *hubApps) mayRewrite(ctx context.Context, st *hubRestoreResume) (bool, error) {
	if st.Exact == nil {
		if err := h.checkSupervisedTarget(ctx, st.ProjectID, st.Project); err != nil {
			return false, err
		}
	}
	records, err := h.restoreRecords(ctx)
	if err != nil {
		return false, err
	}
	r, ok := records[st.Project]
	owner := restoreOwner(st.ProjectID, st.DraftID)
	if !ok || r.Sender != st.Sender || owner == "" || restoreOwner(r.ProjectID, r.DraftID) != owner {
		return false, nil
	}
	holds, err := h.recordHolds(ctx, st.Project, r)
	if err != nil || !holds {
		return false, err
	}
	if r.ProjectID == 0 {
		return true, nil
	}
	ran, err := h.everRan(ctx, r.ProjectID)
	return !ran, err
}

// restoreVolumes writes each volume into the volume the new project mounts at
// the same place, all of them in one pass over the archive. Every volume is
// checked before anything is made or emptied: one this restore did not make
// for what its record names is never written, none is made or written once
// the record no longer allows it, and none while a container mounts it.
func (h *hubApps) restoreVolumes(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume) error {
	d := h.restore
	owner := restoreOwner(st.ProjectID, st.DraftID)
	if st.Exact != nil {
		// A 0.9.23 reader ignores the reservation and command label but
		// refuses to empty a volume with a different owner on downgrade.
		owner = "verified:" + owner
	}
	labels := map[string]string{restoreLabelSender: st.Sender, restoreLabelProject: st.Project, restoreLabelFor: owner}
	rewritable, err := h.mayRewrite(ctx, st)
	if err != nil {
		return err
	}
	found := make([]restoreVolume, len(st.Volumes))
	exists := make([]bool, len(st.Volumes))
	for i, v := range st.Volumes {
		vol, ok, err := d.volumes.Volume(ctx, v.Volume)
		if err != nil {
			return fmt.Errorf("volume %s could not be read: %w", v.Volume, err)
		}
		if st.Exact != nil && ok {
			return failRestore(accountlink.ReasonUnsafe, "an existing volume cannot be replaced by a verified restore")
		}
		found[i], exists[i] = vol, ok
		switch {
		case ok && (vol.Labels[restoreLabelSender] != st.Sender || vol.Labels[restoreLabelProject] != st.Project):
			return failRestore(accountlink.ReasonUnsafe, "volume %s is already on this server and this restore did not make it; nothing was written to it", v.Volume)
		case ok && vol.Labels[restoreLabelFor] != owner && vol.Users > 0:
			return failRestore(accountlink.ReasonUnsafe,
				"volume %s was made by an earlier restore of %s and a container mounts it; nothing was written to it. Choose another name",
				v.Volume, st.Project)
		case ok && vol.Labels[restoreLabelFor] != owner:
			// An earlier restore of this name made it, for a project or a
			// draft that is not the one this restore opened: one deleted or
			// discarded since, or one renamed and still there. Whether an app
			// wrote to it cannot be known, so what becomes of it is a
			// person's choice.
			return failRestore(accountlink.ReasonUnsafe,
				"volume %s was made by an earlier restore of %s and may hold what its app wrote since; nothing was written to it. Choose another name, or, if the volume is no longer needed, remove it on this server's Docker page and ask again",
				v.Volume, st.Project)
		case ok && !rewritable:
			return failRestore(accountlink.ReasonUnsafe,
				"volume %s holds data an app may have written since a restore made it; nothing was written to it", v.Volume)
		case ok && vol.Users > 0:
			return failRestore(accountlink.ReasonUnsafe, "volume %s is mounted by a container; stop the project before restoring into it", v.Volume)
		case !ok && !rewritable:
			return failRestore(accountlink.ReasonUnsafe,
				"%s is no longer what this restore made, so its volume %s is not made; nothing was written", st.Project, v.Volume)
		}
	}
	if st.Exact != nil {
		labels["io.just-dashboard.hub-restore.command"] = c.ID
	}
	verifyOwner := func(name, mountpoint string) error {
		vol, ok, err := d.volumes.Volume(ctx, name)
		if err != nil || !ok || vol.Mountpoint != mountpoint || vol.Users != 0 || vol.Options ||
			vol.Labels["io.just-dashboard.hub-restore.command"] != c.ID || vol.Labels[restoreLabelFor] != owner ||
			vol.Labels[restoreLabelSender] != st.Sender || vol.Labels[restoreLabelProject] != st.Project {
			return failRestore(accountlink.ReasonUnsafe, "the new volume does not belong to this restore")
		}
		return nil
	}
	roots := map[string]string{}
	run := int64(0)
	var names []string
	for i, v := range st.Volumes {
		mountpoint := found[i].Mountpoint
		if !exists[i] {
			if mountpoint, err = d.volumes.CreateVolume(ctx, v.Volume, labels); err != nil {
				return fmt.Errorf("volume %s could not be made: %w", v.Volume, err)
			}
		}
		if st.Exact != nil {
			// Docker may hand back an existing volume on a concurrent create.
			if err := verifyOwner(v.Volume, mountpoint); err != nil {
				return err
			}
			found[i].Mountpoint = mountpoint
		}
		// Held to the file roots before anything in it is removed.
		resolved, err := d.resolve(mountpoint)
		if err != nil {
			return fmt.Errorf("volume %s: %w", v.Volume, err)
		}
		if resolved == "/" {
			return fmt.Errorf("volume %s is mounted at /; nothing is restored there", v.Volume)
		}
		if other, taken := roots[v.Root]; taken && other != resolved {
			return failRestore(accountlink.ReasonInvalid, "two volumes of %s hold the same copy in the final backup; restore it from the Backups page", st.Project)
		}
		if exists[i] {
			if err := emptyDir(resolved); err != nil {
				return fmt.Errorf("volume %s could not be emptied: %w", v.Volume, err)
			}
		}
		roots[v.Root], run = resolved, v.Run
		names = append(names, v.Volume)
	}
	st.Bytes = 0
	if len(roots) == 0 {
		return nil
	}
	var res *backups.RestoreResult
	if st.Exact != nil {
		res, err = h.s.modules.backupRunner.RestoreMovedSourcesInto(ctx, run, roots, st.spare)
	} else {
		res, err = d.archives.RestoreSourcesInto(ctx, run, roots)
	}
	if err != nil {
		return fmt.Errorf("%s could not be restored into %s: %w", st.Project, strings.Join(names, ", "), err)
	}
	if st.Exact != nil {
		// A host-side volume change during the write invalidates promotion.
		for i, v := range st.Volumes {
			if err := verifyOwner(v.Volume, found[i].Mountpoint); err != nil {
				return err
			}
		}
	}
	st.Bytes = res.Bytes
	h.record(ctx, c, "backup.restore", fmt.Sprint(run), map[string]any{"volumes": names, "bytes": res.Bytes, "entries": res.Entries})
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

// restoreDeploy queues the first deployment under hub-<command id>, unless one
// is live already, and waits for it.
func (h *hubApps) restoreDeploy(ctx context.Context, c accountlink.CommandContext, st *hubRestoreResume, keep func() error) error {
	runs := h.s.modules.deployRuns
	revision := 0
	if st.Exact != nil {
		if !st.Promoting || !st.Restored || st.Drill || st.RunID != 0 || st.planRevision <= 0 {
			return failRestore(accountlink.ReasonUnsafe, "verified deployment lacks a fresh commit")
		}
		revision = st.planRevision
		ctx = deploy.WithHubRestore(ctx, c.ID, st.Project)
	}
	if st.RunID == 0 {
		if _, err := runs.LiveRelease(ctx, st.EnvironmentID); err == nil {
			if st.Exact != nil {
				return failRestore(accountlink.ReasonUnsafe, "a release is already live")
			}
			return nil
		} else if !errors.Is(err, deploy.ErrArtifactMissing) {
			return err
		}
		project, err := h.s.modules.deployStore.Get(ctx, st.ProjectID)
		if err != nil {
			return err
		}
		run, err := h.s.enqueueNormalizedDeploymentAtSource(ctx, project, st.EnvironmentID, deploy.OperationDeploy, 0,
			deploy.TriggerManual, c.Actor, "hub-"+c.ID, nil, "", "", revision)
		if err != nil {
			return fmt.Errorf("%s is restored, but its first deployment could not be queued: %s; deploy it from its page", st.Project, deployRefusal(err))
		}
		if st.Exact != nil && (run.EnvironmentID != st.EnvironmentID || run.ProjectID != st.ProjectID || run.PlanRevision != revision ||
			run.Operation != deploy.OperationDeploy || run.Actor != c.Actor || run.IdempotencyKey != "hub-"+c.ID) {
			return failRestore(accountlink.ReasonUnsafe, "the deployment does not belong to the verified restore")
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
	if st.Exact != nil {
		live, err := runs.LiveRelease(ctx, st.EnvironmentID)
		if err != nil || live.Release.RunID != st.RunID || live.Release.ProjectID != st.ProjectID || live.Release.EnvironmentID != st.EnvironmentID ||
			live.Release.PlanRevision != revision || live.Release.State != "live" {
			return failRestore(accountlink.ReasonUnsafe, "the live release does not match the verified restore")
		}
	}
	return nil
}
