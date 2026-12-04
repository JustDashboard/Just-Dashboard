package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"filippo.io/age"
	"filippo.io/age/armor"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// backup.key.seal and project.restore on the dashboard's side, against the
// real backup store and runner of two servers and the real deployment stores
// of the target, with Docker's volumes as directories and the deployment's
// run as a fake that says how it ended.

const (
	restoreSender = "5b1f9a20-0000-4000-8000-000000000001"
	restoreTarget = "7a0d3c1e-0000-4000-8000-000000000001"
	// The sender's volume, as a project "shop" made from a blueprint names it.
	senderVolume = "shop-0123456789abcdef-data"
)

// senderVolumes tells the sender's backup that its source is a volume.
type senderVolumes struct{ dir string }

func (v senderVolumes) VolumeAt(_ context.Context, path string) (backups.LocalVolume, bool, error) {
	if filepath.Clean(path) == v.dir {
		return backups.LocalVolume{Name: senderVolume, Mountpoint: v.dir}, true, nil
	}
	return backups.LocalVolume{}, false, nil
}

func (v senderVolumes) VolumeMountpoint(context.Context, string) (string, bool, error) {
	return "", false, nil
}

func (v senderVolumes) EnsureVolume(context.Context, string, map[string]string) (string, bool, error) {
	return "", false, errors.New("not here")
}

// targetVolumes is the target's Docker: each volume a directory.
type targetVolumes struct {
	mu      sync.Mutex
	root    string
	labels  map[string]map[string]string
	users   map[string]int
	created []string
}

func (v *targetVolumes) dir(name string) string { return filepath.Join(v.root, name, "_data") }

func (v *targetVolumes) Volume(_ context.Context, name string) (restoreVolume, bool, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	labels, ok := v.labels[name]
	if !ok {
		return restoreVolume{}, false, nil
	}
	return restoreVolume{Mountpoint: v.dir(name), Labels: labels, Users: v.users[name]}, true, nil
}

func (v *targetVolumes) CreateVolume(_ context.Context, name string, labels map[string]string) (string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.labels[name], v.created = labels, append(v.created, name)
	return v.dir(name), os.MkdirAll(v.dir(name), 0o755)
}

type restoreFixture struct {
	sender    *Server
	target    *Server
	h         *hubApps
	hub       *hublink.Service
	volumes   *targetVolumes
	kept      string
	source    string
	template  string
	runState  deploy.RunState
	runErr    error
	done      chan struct{}
	senderKey string
}

// shopTemplate is the template project.export answers for a project made from
// the postgresql blueprint: its definition under the id user-shop.
func shopTemplate(t *testing.T) string {
	t.Helper()
	b, err := blueprint.Get("postgresql")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(b)
	var copied blueprint.Blueprint
	_ = json.Unmarshal(raw, &copied)
	copied.ID, copied.Name = "user-shop", "shop"
	raw, err = json.MarshalIndent(&copied, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blueprint.DecodeUserTemplate(raw); err != nil {
		t.Fatalf("the template is not one a server keeps: %v", err)
	}
	return string(raw)
}

func newRestoreFixture(t *testing.T) *restoreFixture {
	t.Helper()
	ctx := t.Context()
	f := &restoreFixture{runState: deploy.RunSucceeded, done: make(chan struct{}, 8), template: shopTemplate(t)}

	// The target: deployments, backups, and the hub link. What it reads and
	// writes is under its own file root.
	f.target, f.h = newHubAppsBench(t)
	root := f.target.Cfg.FileRoots[0]
	f.kept = filepath.Join(root, "peers", restoreSender, "backups")
	f.volumes = &targetVolumes{root: filepath.Join(root, "volumes"), labels: map[string]map[string]string{}, users: map[string]int{}}
	f.h.restore.volumes = f.volumes
	f.h.restore.copies = filepath.Join(root, "hub-restores")
	for _, dir := range []string{f.kept, f.volumes.root} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// The sender: a volume with a known file, backed up encrypted to its
	// partner job's destination, which arrives in the folder the target
	// keeps for it as the keeper's SFTP account lays it out.
	f.sender = testServer(t)
	f.source = filepath.Join(f.sender.Cfg.FileRoots[0], senderVolume, "_data")
	written := filepath.Join(f.sender.Cfg.FileRoots[0], "partner")
	for _, dir := range []string{f.source, written} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(f.source, "PG_VERSION"), []byte("17\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.sender.modules.backupRunner.WithVolumeProvisioner(senderVolumes{dir: f.source})
	job, err := f.sender.modules.backupStore.Create(ctx, &backups.Job{Name: "Shop", Sources: []string{f.source}, Encrypt: true,
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: written}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if run, err := f.sender.modules.backupRunner.Execute(ctx, job.ID, "test"); err != nil || run.Status != backups.StatusSuccess {
		t.Fatalf("backup = %+v, %v", run, err)
	}
	f.senderKey, _ = f.sender.modules.backupStore.ArchiveRecipient(ctx)
	entries, _ := os.ReadDir(written)
	for _, e := range entries {
		raw, err := os.ReadFile(filepath.Join(written, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(f.kept, e.Name()), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	f.h.restore.kept = func(_ context.Context, sender string) (string, bool, error) {
		return f.kept, sender == restoreSender, nil
	}
	f.h.restore.waitRun = func(context.Context, int64) (deploy.RunState, error) { return f.runState, f.runErr }
	f.h.restore.done = func() { f.done <- struct{}{} }
	f.hub = hublink.New(hublink.Options{Store: f.target.Store, Sealer: f.target.Sealer, Audit: f.target.Audit, Version: "test", Apps: f.h})
	f.target.modules.hubLink = f.hub
	return f
}

// seal is what the sender's backup.key.seal answers for the target's key.
func (f *restoreFixture) seal(t *testing.T) string {
	t.Helper()
	recipient, err := f.h.TransferRecipient(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	sender := senderHost(t, f.sender)
	sealed, err := sender.SealArchiveKey(t.Context(), restoreCommand(90, hublink.KindBackupKeySeal, restoreSender),
		hublink.SealArgs{Recipient: recipient, Peer: restoreTarget})
	if err != nil {
		t.Fatal(err)
	}
	return sealed
}

// senderHost is the sender's host with a partner job to the target.
func senderHost(t *testing.T, s *Server) *hubApps {
	t.Helper()
	if _, err := s.Store.DB.Exec(`UPDATE backup_jobs SET peer = ?`, restoreTarget); err != nil {
		t.Fatal(err)
	}
	return &hubApps{s: s, restore: s.restoreDeps()}
}

func restoreCommand(n int, kind, server string) accountlink.CommandContext {
	return accountlink.CommandContext{ID: "01JB" + strings.Repeat("0", 20) + string(rune('A'+n/10)) + string(rune('0'+n%10)),
		Kind: kind, Actor: "hub:home", ServerID: server, Received: time.Now()}
}

func (f *restoreFixture) args(sealed string) hublink.RestoreArgs {
	return hublink.RestoreArgs{Sender: restoreSender, Project: "shop", Template: f.template, Sealed: sealed}
}

func (f *restoreFixture) wait(t *testing.T) {
	t.Helper()
	select {
	case <-f.done:
	case <-time.After(60 * time.Second):
		t.Fatal("the restore never ended")
	}
}

func (f *restoreFixture) newVolume() string {
	return deploy.BlueprintVolumeName("shop", "user-shop", "data")
}

func TestTheSealIsTheExportedKeySealedToTheRecipient(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	identity, _ := age.GenerateX25519Identity()
	sender := &hubApps{s: f.sender, restore: f.sender.restoreDeps()}
	c := restoreCommand(1, hublink.KindBackupKeySeal, restoreSender)
	args := hublink.SealArgs{Recipient: identity.Recipient().String(), Peer: restoreTarget}

	// No partner job writes to the peer yet: what the hub says is not enough.
	_, err := sender.SealArchiveKey(ctx, c, args)
	wantReason(t, err, accountlink.ReasonNotFound)
	if _, err := f.sender.Store.DB.Exec(`UPDATE backup_jobs SET peer = ?`, restoreTarget); err != nil {
		t.Fatal(err)
	}
	_, err = sender.SealArchiveKey(ctx, c, hublink.SealArgs{Recipient: args.Recipient, Peer: restoreSender})
	wantReason(t, err, accountlink.ReasonUnsafe)
	_, err = sender.SealArchiveKey(ctx, c, hublink.SealArgs{Recipient: f.senderKey, Peer: restoreTarget})
	wantReason(t, err, accountlink.ReasonInvalid)

	sealed, err := sender.SealArchiveKey(ctx, c, args)
	if err != nil {
		t.Fatal(err)
	}
	r, err := age.Decrypt(armor.NewReader(strings.NewReader(sealed)), identity)
	if err != nil {
		t.Fatal(err)
	}
	var opened bytes.Buffer
	_, _ = opened.ReadFrom(r)
	_, exported, _ := f.sender.modules.backupStore.ArchiveKeyFile(ctx)
	if opened.String() != string(exported) {
		t.Fatal("the sealed file is not the exported key")
	}
	// Nothing changed: no export recorded, and the key is in no audit entry.
	if status, _ := f.sender.modules.backupStore.ArchiveKeyStatus(ctx); status.ExportedAt != nil {
		t.Fatal("the seal recorded an export")
	}
	if n := countRows(t, f.sender, `SELECT COUNT(*) FROM audit_log WHERE detail LIKE '%AGE-SECRET-KEY%'`); n != 0 {
		t.Fatal("the key is in the audit log")
	}
	if n := countRows(t, f.sender, `SELECT COUNT(*) FROM audit_log WHERE action = 'backup.key.export' AND actor = 'hub:home' AND detail LIKE ?`,
		"%"+args.Recipient+"%"); n != 1 {
		t.Fatalf("%d key exports recorded with the recipient", n)
	}

	// A server that has never encrypted a backup has no key to seal.
	bare := testServer(t)
	plain := bare.Cfg.FileRoots[0]
	if _, err := bare.modules.backupStore.Create(ctx, &backups.Job{Name: "Plain", Sources: []string{plain},
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(plain, "out")}}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := bare.Store.DB.Exec(`UPDATE backup_jobs SET peer = ?`, restoreTarget); err != nil {
		t.Fatal(err)
	}
	_, err = (&hubApps{s: bare, restore: bare.restoreDeps()}).SealArchiveKey(ctx, c, args)
	wantReason(t, err, accountlink.ReasonNotFound)
	if status, _ := bare.modules.backupStore.ArchiveKeyStatus(ctx); status.Exists {
		t.Fatal("the seal made a key")
	}
}

func TestARestoreRefusesBeforeItsJob(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	c := restoreCommand(1, hublink.KindProjectRestore, restoreTarget)

	a := f.args("-----BEGIN AGE ENCRYPTED FILE-----\n")
	a.Sender = restoreTarget
	wantReason(t, f.h.StartRestore(ctx, c, a), accountlink.ReasonUnsafe)
	a.Sender = "9c0d3c1e-0000-4000-8000-000000000009"
	wantReason(t, f.h.StartRestore(ctx, c, a), accountlink.ReasonNotFound)
	// No transfer key yet.
	wantReason(t, f.h.StartRestore(ctx, c, f.args("x")), accountlink.ReasonNotFound)

	sealed := f.seal(t)
	wantReason(t, f.h.StartRestore(ctx, c, f.args("-----BEGIN AGE ENCRYPTED FILE-----\nnope\n")), accountlink.ReasonInvalid)
	// A sealed file holding two keys, or none.
	recipient, _ := f.h.TransferRecipient(ctx)
	r, _ := age.ParseX25519Recipient(recipient)
	one, _ := age.GenerateX25519Identity()
	two, _ := age.GenerateX25519Identity()
	for _, text := range []string{one.String() + "\n" + two.String() + "\n", "hello\n"} {
		var out bytes.Buffer
		aw := armor.NewWriter(&out)
		w, _ := age.Encrypt(aw, r)
		_, _ = w.Write([]byte(text))
		_ = w.Close()
		_ = aw.Close()
		wantReason(t, f.h.StartRestore(ctx, c, f.args(out.String())), accountlink.ReasonInvalid)
	}
	bad := f.args(sealed)
	bad.Template = `{"name":"x","version":"1.0.0","kind":"nothing"}`
	wantReason(t, f.h.StartRestore(ctx, c, bad), accountlink.ReasonInvalid)

	// A project of that name no restore made.
	if _, err := f.h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000R01"),
		hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "shop", Inputs: map[string]string{"database": "shop"}}); err != nil {
		t.Fatal(err)
	}
	wantReason(t, f.h.StartRestore(ctx, c, f.args(sealed)), accountlink.ReasonInvalid)

	// Nothing was spent, kept or started.
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM hub_link_jobs`); n != 0 {
		t.Fatalf("%d jobs", n)
	}
	if status, _ := f.target.modules.backupStore.ArchiveKeyStatus(ctx); status.Exists || len(status.Imported) != 0 {
		t.Fatalf("a refused restore kept a key: %+v", status)
	}
}

func TestARestoreMovesTheVolumeIntoTheNewProjectsOwn(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	c := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	// A second restore while one runs is busy.
	wantReason(t, f.h.StartRestore(ctx, restoreCommand(3, hublink.KindProjectRestore, restoreTarget), f.args(sealed)), accountlink.ReasonBusy)
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	var projectID int64
	if err := f.target.Store.DB.QueryRow(`SELECT id FROM deploy_projects WHERE name = 'shop'`).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	if state != hublink.JobSucceeded || data["state"] != "deployed" || data["project"] != "shop" ||
		data["path"] != projectPath(projectID) || data["volumes"] != float64(1) || data["bytes"].(float64) <= 0 {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}

	// The data is in the new project's own volume, made by this restore;
	// nothing was made under the sender's name.
	volume := f.newVolume()
	if got, err := os.ReadFile(filepath.Join(f.volumes.dir(volume), "PG_VERSION")); err != nil || string(got) != "17\n" {
		t.Fatalf("restored = %q, %v", got, err)
	}
	if strings.Join(f.volumes.created, ",") != volume || f.volumes.labels[volume][restoreLabelSender] != restoreSender ||
		f.volumes.labels[volume][restoreLabelProject] != "shop" {
		t.Fatalf("volumes made = %v %v", f.volumes.created, f.volumes.labels)
	}
	var mounts string
	_ = f.target.Store.DB.QueryRow(`SELECT rp.config_json FROM deploy_runtime_plans rp JOIN deploy_environments e
		ON e.id = rp.environment_id AND e.desired_revision = rp.revision WHERE e.project_id = ?`, projectID).Scan(&mounts)
	if !strings.Contains(mounts, `"source":"`+volume+`"`) {
		t.Fatalf("the project does not mount %s: %s", volume, mounts)
	}

	// The target kept a key of its own and holds the sender's to open with.
	status, _ := f.target.modules.backupStore.ArchiveKeyStatus(ctx)
	if !status.Exists || status.Recipient == f.senderKey || len(status.Imported) != 1 || status.Imported[0].Recipient != f.senderKey {
		t.Fatalf("keys = %+v", status)
	}
	// The deployment was queued once, by the hub; the job's data says no key.
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs WHERE project_id = ? AND actor = 'hub:home'`, projectID); n != 1 {
		t.Fatalf("%d runs", n)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM hub_link_jobs WHERE resume LIKE '%AGE-SECRET-KEY%' OR data LIKE '%AGE-SECRET-KEY%'`); n != 0 {
		t.Fatal("a key is in the job's row")
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM audit_log WHERE detail LIKE '%AGE-SECRET-KEY%'`); n != 0 {
		t.Fatal("a key is in the audit log")
	}
	for _, action := range []string{"backup.key.import", "backup.import", "deploy.create", "backup.restore", "deploy.run.request"} {
		if n := countRows(t, f.target, `SELECT COUNT(*) FROM audit_log WHERE action = ? AND actor = 'hub:home'`, action); n != 1 {
			t.Errorf("%d %s entries by the hub", n, action)
		}
	}

	// Asked again: the same answer, nothing restored over the running app.
	marker := filepath.Join(f.volumes.dir(volume), "written-since")
	if err := os.WriteFile(marker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.volumes.users[volume] = 1
	again := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, again, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state2, _, data2 := jobRow(t, f.target.Store.DB, again.ID)
	if state2 != hublink.JobSucceeded || data2["path"] != data["path"] || data2["bytes"] != data["bytes"] {
		t.Fatalf("again = %s %v", state2, data2)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("asking again restored over the app")
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs WHERE project_id = ?`, projectID); n != 1 {
		t.Fatalf("%d runs after asking again", n)
	}
}

func TestARestoreNeverWritesAVolumeItDidNotMake(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	volume := f.newVolume()
	f.volumes.labels[volume] = map[string]string{}
	if err := os.MkdirAll(f.volumes.dir(volume), 0o755); err != nil {
		t.Fatal(err)
	}
	theirs := filepath.Join(f.volumes.dir(volume), "someone-elses")
	if err := os.WriteFile(theirs, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := restoreCommand(5, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonUnsafe || !strings.HasPrefix(errText, "restoring: ") {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if got, _ := os.ReadFile(theirs); string(got) != "keep" {
		t.Fatal("a volume the restore did not make was written")
	}
	if _, err := os.Stat(filepath.Join(f.volumes.dir(volume), "PG_VERSION")); err == nil {
		t.Fatal("the archive was written into it")
	}
}

func TestARestoreWithNoBackupOfAVolumeFailsAsNotFound(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	// The template's volume is another than the one the sender backs up.
	var definition map[string]any
	_ = json.Unmarshal([]byte(f.template), &definition)
	vols := definition["volumes"].([]any)
	vols[0].(map[string]any)["name"] = "elsewhere"
	raw, _ := json.Marshal(definition)
	a := f.args(sealed)
	a.Template = string(raw)
	c := restoreCommand(6, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, a); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonNotFound ||
		!strings.Contains(errText, "importing: no backup of elsewhere has reached this server") {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	// Nothing was made yet: no project, no volume.
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects`); n != 0 || len(f.volumes.created) != 0 {
		t.Fatalf("%d projects, volumes %v", n, f.volumes.created)
	}
}

// A restart in the middle: the job goes on from the phase it reached, and a
// volume already restored is not written again nor a deployment queued twice.
func TestARestoreGoesOnAfterARestartFromThePhaseItReached(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	// The first run stops waiting for its deployment, as a restart would.
	f.runErr = errors.New("the dashboard went away")
	c := restoreCommand(7, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	_, errText, _ := jobRow(t, f.target.Store.DB, c.ID)
	if !strings.HasPrefix(errText, "deploying: ") {
		t.Fatalf("the first run ended %q", errText)
	}
	var keep string
	if err := f.target.Store.DB.QueryRow(`SELECT resume FROM hub_link_jobs WHERE command_id = ?`, c.ID).Scan(&keep); err != nil {
		t.Fatal(err)
	}
	var state hubRestoreResume
	if err := json.Unmarshal([]byte(keep), &state); err != nil || !state.Restored || state.RunID == 0 {
		t.Fatalf("resume = %s", keep)
	}

	// The same state, as a job still running when the dashboard started.
	marker := filepath.Join(f.volumes.dir(f.newVolume()), "written-since")
	if err := os.WriteFile(marker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.runErr = nil
	resumed := restoreCommand(8, hublink.KindProjectRestore, restoreTarget)
	j, err := f.hub.StartJob(ctx, resumed, hublink.RestoreDeploying, state)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.h.ResumeRestore(ctx, j); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	st, errText, data := jobRow(t, f.target.Store.DB, resumed.ID)
	if st != hublink.JobSucceeded || data["state"] != "deployed" {
		t.Fatalf("resumed = %s %q %v", st, errText, data)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("the volume was restored again on resume")
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs`); n != 1 {
		t.Fatalf("%d deployment runs", n)
	}

	// One cut short before the key was imported fails, and says to ask again.
	early := restoreCommand(9, hublink.KindProjectRestore, restoreTarget)
	j, err = f.hub.StartJob(ctx, early, hublink.RestoreOpening, hubRestoreResume{Actor: "hub:home", Sender: restoreSender, Project: "shop", Template: f.template})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.h.ResumeRestore(ctx, j); err == nil || !strings.Contains(err.Error(), "ask for the restore again") {
		t.Fatalf("resume before the key = %v", err)
	}
}

// A template with a secret leaves a draft for a person, with the volumes it
// will mount already restored; nothing is deployed.
func TestARestoreOfATemplateWithASecretLeavesADraftWithItsVolumes(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	var definition map[string]any
	_ = json.Unmarshal([]byte(f.template), &definition)
	definition["inputs"] = append(definition["inputs"].([]any), map[string]any{
		"name": "api-key", "kind": "secret", "label": "API key", "required": true, "variable": "API_KEY",
	})
	raw, _ := json.Marshal(definition)
	a := f.args(sealed)
	a.Template = string(raw)
	c := restoreCommand(11, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, a); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobSucceeded || data["state"] != "draft" || data["why"] != hublink.DraftSecrets ||
		!strings.HasPrefix(data["path"].(string), "/deploy/new?draft=") || data["volumes"] != float64(1) {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if got, err := os.ReadFile(filepath.Join(f.volumes.dir(f.newVolume()), "PG_VERSION")); err != nil || string(got) != "17\n" {
		t.Fatalf("restored = %q, %v", got, err)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects`) + countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs`); n != 0 {
		t.Fatalf("%d projects and runs", n)
	}
}

// A restore whose deployment did not go live leaves its project with the data
// written. The app may have run on it since (here its failed candidate still
// mounts the volume): asking again deploys again and never writes the volume
// a second time.
func TestARestoreAskedAgainAfterItsDeploymentFailedOnlyDeploys(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sealed := f.seal(t)
	f.runState = deploy.RunFailed
	first := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, first, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, _ := jobRow(t, f.target.Store.DB, first.ID)
	if state != hublink.JobFailed || !strings.HasPrefix(errText, "deploying: ") {
		t.Fatalf("first = %s %q", state, errText)
	}
	volume := f.newVolume()
	marker := filepath.Join(f.volumes.dir(volume), "written-since")
	if err := os.WriteFile(marker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.volumes.users[volume] = 1

	f.runState = deploy.RunSucceeded
	again := restoreCommand(3, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, again, f.args(sealed)); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, again.ID)
	if state != hublink.JobSucceeded || data["state"] != "deployed" || data["bytes"].(float64) <= 0 {
		t.Fatalf("again = %s %q %v", state, errText, data)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("asking again wrote the volume over what the app wrote")
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM audit_log WHERE action = 'backup.restore'`); n != 1 {
		t.Fatalf("%d restores into the volume", n)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs WHERE idempotency_key IN (?, ?)`,
		"hub-"+first.ID, "hub-"+again.ID); n != 2 {
		t.Fatalf("%d deployments queued", n)
	}
}
