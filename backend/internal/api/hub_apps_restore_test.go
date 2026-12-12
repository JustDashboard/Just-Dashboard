package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"filippo.io/age"
	"filippo.io/age/armor"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// backup.key.recipient, backup.key.seal and project.restore on the
// dashboard's side, against the real backup store and runner of two servers,
// the real folder a keeper keeps, and the real deployment stores
// of the target, with Docker's volumes as directories and the deployment's
// run as a fake that says how it ended.

const (
	restoreSender = "5b1f9a20-0000-4000-8000-000000000001"
	restoreTarget = "7a0d3c1e-0000-4000-8000-000000000001"
	// The sender's volume, as a project "shop" made from a blueprint names it.
	senderVolume = "shop-0123456789abcdef-data"
)

// senderVolumes tells the sender's backup that its source is a volume.
type senderVolumes struct{ dir, name string }

func (v senderVolumes) VolumeAt(_ context.Context, path string) (backups.LocalVolume, bool, error) {
	if filepath.Clean(path) == v.dir {
		return backups.LocalVolume{Name: v.name, Mountpoint: v.dir}, true, nil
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
	keeper    *backuppeers.Keeper
	kept      string
	source    string
	written   string
	template  string
	jobID     int64
	notBefore int64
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

// testAccounts is the host's accounts as the keeper sees them: each the
// test's own user, so the folders it makes stay the test's.
type testAccounts struct{}

func (testAccounts) Lookup(string) (backuppeers.Account, bool, error) {
	return backuppeers.Account{UID: os.Getuid(), GID: os.Getgid()}, true, nil
}
func (testAccounts) Ensure(context.Context, string, string, string) error { return nil }
func (testAccounts) Lock(context.Context, string) error                   { return nil }
func (testAccounts) Delete(context.Context, string) error                 { return nil }
func (testAccounts) EndSessions(context.Context, string) error            { return nil }

// testKeeper is s keeping backups for senders, laid out as Accept leaves a
// sender's place, under s's own file root (a real server's roots hold its
// peers folder); nothing reaches sshd or an account of this host.
func testKeeper(t *testing.T, s *Server, senders ...string) *backuppeers.Keeper {
	t.Helper()
	k := &backuppeers.Keeper{
		Root: filepath.Join(s.Cfg.FileRoots[0], "peers"), KeysDir: filepath.Join(s.Cfg.DataDir, "peer-keys"),
		Settings: s.Store, Accounts: testAccounts{},
		Chown: func(string, int, int) error { return nil },
		// Room enough, whatever the disk the tests run on has free.
		Statfs: func(string) (backuppeers.Space, error) {
			return backuppeers.Space{Total: 100 << 30, Avail: 50 << 30}, nil
		},
	}
	var kept []map[string]string
	for _, sender := range senders {
		if err := os.MkdirAll(filepath.Join(k.Root, sender, "backups"), 0o700); err != nil {
			t.Fatal(err)
		}
		kept = append(kept, map[string]string{"sender": sender, "user": "jdpeer-" + sender[:8], "key": "ssh-ed25519 AAAA"})
	}
	raw, _ := json.Marshal(kept)
	if err := s.Store.SetSetting(t.Context(), "backup.peers.kept", string(raw)); err != nil {
		t.Fatal(err)
	}
	return k
}

// localLink is the sender's partner link to the keeper with the SFTP session
// taken out: it reads and writes the keeper's folder for the sender as that
// session would (backups/handover_test.go drives the real one).
type localLink struct {
	*backups.Store
	chroot string
}

func (l localLink) HandOverKey(ctx context.Context, keeper string, seal func(string) ([]byte, error)) (string, error) {
	jobs, err := l.PartnerJobs(ctx, keeper)
	if err != nil {
		return "", err
	}
	if len(jobs) == 0 {
		return "", backups.ErrNotFound
	}
	raw, err := os.ReadFile(filepath.Join(l.chroot, "archive-recipient"))
	if err != nil {
		return "", backups.ErrNoRecipient
	}
	recipient := strings.TrimSuffix(string(raw), "\n")
	sealed, err := seal(recipient)
	if err != nil {
		return "", err
	}
	return recipient, os.WriteFile(filepath.Join(l.chroot, "transfer", "archive-key.age"), sealed, 0o600)
}

func newRestoreFixture(t *testing.T) *restoreFixture {
	t.Helper()
	return newRestoreFixtureOf(t, senderVolume)
}

// newRestoreFixtureOf is the fixture with the sender's volume named volume.
func newRestoreFixtureOf(t *testing.T, volume string) *restoreFixture {
	t.Helper()
	ctx := t.Context()
	f := &restoreFixture{runState: deploy.RunSucceeded, done: make(chan struct{}, 8), template: shopTemplate(t)}

	// The target: deployments, backups, the folder it keeps for the sender,
	// and the hub link.
	f.target, f.h = newHubAppsBench(t)
	root := f.target.Cfg.FileRoots[0]
	f.keeper = testKeeper(t, f.target, restoreSender)
	f.h.restore.keeper = f.keeper
	f.kept = filepath.Join(f.keeper.Root, restoreSender, "backups")
	f.volumes = &targetVolumes{root: filepath.Join(root, "volumes"), labels: map[string]map[string]string{}, users: map[string]int{}}
	f.h.restore.volumes = f.volumes
	f.h.restore.copies = filepath.Join(root, "hub-restores")
	if err := os.MkdirAll(f.volumes.root, 0o755); err != nil {
		t.Fatal(err)
	}

	// The sender: a volume with a known file, backed up encrypted to its
	// partner job's destination, which arrives in the folder the target
	// keeps for it as the keeper's SFTP account lays it out.
	f.sender = testServer(t)
	f.source = filepath.Join(f.sender.Cfg.FileRoots[0], volume, "_data")
	f.written = filepath.Join(f.sender.Cfg.FileRoots[0], "partner")
	for _, dir := range []string{f.source, f.written} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(f.source, "PG_VERSION"), []byte("17\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.sender.modules.backupRunner.WithVolumeProvisioner(senderVolumes{dir: f.source, name: volume})
	job, err := f.sender.modules.backupStore.Create(ctx, &backups.Job{Name: "Shop", Sources: []string{f.source}, Encrypt: true,
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: f.written}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	f.jobID = job.ID
	// The sender's app stopped here: its backups from now on are final.
	f.notBefore = time.Now().Unix()
	f.backup(t)
	f.senderKey, _ = f.sender.modules.backupStore.ArchiveRecipient(ctx)

	f.h.restore.waitRun = func(context.Context, int64) (deploy.RunState, error) { return f.runState, f.runErr }
	f.h.restore.done = func() { f.done <- struct{}{} }
	f.hub = hublink.New(hublink.Options{Store: f.target.Store, Sealer: f.target.Sealer, Audit: f.target.Audit, Version: "test", Apps: f.h})
	f.target.modules.hubLink = f.hub
	return f
}

// backup runs the sender's job once and carries what it wrote to the folder
// the target keeps for the sender.
func (f *restoreFixture) backup(t *testing.T) {
	t.Helper()
	if run, err := f.sender.modules.backupRunner.Execute(t.Context(), f.jobID, "test"); err != nil || run.Status != backups.StatusSuccess {
		t.Fatalf("backup = %+v, %v", run, err)
	}
	entries, _ := os.ReadDir(f.written)
	for _, e := range entries {
		raw, err := os.ReadFile(filepath.Join(f.written, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(f.kept, e.Name()), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// sealedFile is where the sender's sealed key lands on the target.
func (f *restoreFixture) sealedFile() string {
	return filepath.Join(f.keeper.Root, restoreSender, "transfer", "archive-key.age")
}

// seal is the hub's order on the two servers: backup.key.recipient on the
// target, then backup.key.seal on the sender.
func (f *restoreFixture) seal(t *testing.T) {
	t.Helper()
	if _, err := f.h.TransferRecipient(t.Context(), restoreCommand(89, hublink.KindBackupKeyRecipient, restoreTarget), restoreSender); err != nil {
		t.Fatal(err)
	}
	sender := senderHost(t, f)
	if _, err := sender.SealArchiveKey(t.Context(), restoreCommand(90, hublink.KindBackupKeySeal, restoreSender),
		hublink.SealArgs{Peer: restoreTarget}); err != nil {
		t.Fatal(err)
	}
}

// senderHost is the sender's host with a partner job to the target, whose
// link reaches the folder the target keeps for it.
func senderHost(t *testing.T, f *restoreFixture) *hubApps {
	t.Helper()
	if _, err := f.sender.Store.DB.Exec(`UPDATE backup_jobs SET peer = ?`, restoreTarget); err != nil {
		t.Fatal(err)
	}
	d := f.sender.restoreDeps()
	d.keys = localLink{Store: f.sender.modules.backupStore, chroot: filepath.Join(f.keeper.Root, restoreSender)}
	return &hubApps{s: f.sender, restore: d}
}

func restoreCommand(n int, kind, server string) accountlink.CommandContext {
	return accountlink.CommandContext{ID: "01JB" + strings.Repeat("0", 20) + string(rune('A'+n/10)) + string(rune('0'+n%10)),
		Kind: kind, Actor: "hub:home", ServerID: server, Received: time.Now()}
}

func (f *restoreFixture) args() hublink.RestoreArgs {
	return hublink.RestoreArgs{Sender: restoreSender, JobID: f.jobID, NotBefore: f.notBefore, Template: f.template, Name: "shop"}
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

// sealTo is text sealed as the sender would, to the target's transfer key.
func (f *restoreFixture) sealTo(t *testing.T, text string) []byte {
	t.Helper()
	recipient, err := f.h.TransferRecipient(t.Context(), restoreCommand(88, hublink.KindBackupKeyRecipient, restoreTarget), restoreSender)
	if err != nil {
		t.Fatal(err)
	}
	r, _ := age.ParseX25519Recipient(recipient)
	var out bytes.Buffer
	aw := armor.NewWriter(&out)
	w, _ := age.Encrypt(aw, r)
	_, _ = w.Write([]byte(text))
	_ = w.Close()
	_ = aw.Close()
	return out.Bytes()
}

func TestTheSealIsTheArchiveKeySealedToTheRecipientTheKeeperNames(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	sender := &hubApps{s: f.sender, restore: f.sender.restoreDeps()}
	sender.restore.keys = localLink{Store: f.sender.modules.backupStore, chroot: filepath.Join(f.keeper.Root, restoreSender)}
	c := restoreCommand(1, hublink.KindBackupKeySeal, restoreSender)
	args := hublink.SealArgs{Peer: restoreTarget}

	// No partner job writes to the peer yet: what the hub says is not enough.
	_, err := sender.SealArchiveKey(ctx, c, args)
	wantReason(t, err, accountlink.ReasonNotFound)
	if _, err := f.sender.Store.DB.Exec(`UPDATE backup_jobs SET peer = ?`, restoreTarget); err != nil {
		t.Fatal(err)
	}
	_, err = sender.SealArchiveKey(ctx, c, hublink.SealArgs{Peer: restoreSender})
	wantReason(t, err, accountlink.ReasonUnsafe)
	// The keeper has named nothing yet.
	_, err = sender.SealArchiveKey(ctx, c, args)
	wantReason(t, err, accountlink.ReasonNotFound)

	// A keeper that names the sender's own key gets nothing.
	recipient, err := f.h.TransferRecipient(ctx, restoreCommand(2, hublink.KindBackupKeyRecipient, restoreTarget), restoreSender)
	if err != nil {
		t.Fatal(err)
	}
	named := filepath.Join(f.keeper.Root, restoreSender, "archive-recipient")
	if err := os.WriteFile(named, []byte(f.senderKey+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err = sender.SealArchiveKey(ctx, c, args)
	wantReason(t, err, accountlink.ReasonInvalid)
	if _, err := os.Stat(f.sealedFile()); err == nil {
		t.Fatal("a key went to a keeper naming the sender's own")
	}

	if err := os.WriteFile(named, []byte(recipient+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := sender.SealArchiveKey(ctx, c, args)
	if err != nil || got != recipient {
		t.Fatalf("seal = %q, %v", got, err)
	}
	// Only the target's transfer key opens what landed in its folder, and
	// it is the file Export key… saves.
	identity, err := f.h.transferIdentity(ctx)
	if err != nil {
		t.Fatal(err)
	}
	sealed, _ := os.ReadFile(f.sealedFile())
	r, err := age.Decrypt(armor.NewReader(bytes.NewReader(sealed)), identity)
	if err != nil {
		t.Fatal(err)
	}
	var opened bytes.Buffer
	_, _ = opened.ReadFrom(r)
	_, exported, _ := f.sender.modules.backupStore.ArchiveKeyFile(ctx)
	if opened.String() != string(exported) {
		t.Fatal("the sealed file is not the exported key")
	}
	// Nothing changed: no export recorded, and the key is in no audit entry,
	// sealed or not.
	if status, _ := f.sender.modules.backupStore.ArchiveKeyStatus(ctx); status.ExportedAt != nil {
		t.Fatal("the seal recorded an export")
	}
	if n := countRows(t, f.sender, `SELECT COUNT(*) FROM audit_log WHERE detail LIKE '%AGE-SECRET-KEY%' OR detail LIKE '%BEGIN AGE%'`); n != 0 {
		t.Fatal("the key is in the audit log")
	}
	if n := countRows(t, f.sender, `SELECT COUNT(*) FROM audit_log WHERE action = 'backup.key.export' AND actor = 'hub:home' AND detail LIKE ?`,
		"%"+recipient+"%"); n != 1 {
		t.Fatalf("%d key exports recorded with the recipient", n)
	}

	// A server that has never encrypted a backup has no key to seal.
	bare := testServer(t)
	plain := bare.Cfg.FileRoots[0]
	if _, err := bare.modules.backupStore.Create(ctx, &backups.Job{Name: "Plain", Sources: []string{filepath.Join(plain, "app")},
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

// The refusals before the job, in the hub's order, each before anything is
// spent, kept or started.
func TestARestoreRefusesBeforeItsJob(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	c := restoreCommand(1, hublink.KindProjectRestore, restoreTarget)
	try := func(change func(*hublink.RestoreArgs), word string) {
		t.Helper()
		a := f.args()
		change(&a)
		wantReason(t, f.h.StartRestore(ctx, c, a), word)
	}

	// 1. The sender: this server, or one it keeps nothing for.
	try(func(a *hublink.RestoreArgs) { a.Sender = restoreTarget }, accountlink.ReasonUnsafe)
	try(func(a *hublink.RestoreArgs) { a.Sender = "9c0d3c1e-0000-4000-8000-000000000009" }, accountlink.ReasonNotFound)
	// 2. The name and the template, before the key: a name another made, a
	// template that does not decode, one using a database of the sender's.
	if _, err := f.h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000R01"),
		hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "taken", Inputs: map[string]string{"database": "taken"}}); err != nil {
		t.Fatal(err)
	}
	// From here on a single spend would empty the budget.
	f.target.destrLim = httpx.NewLimiter(1, 1)
	try(func(a *hublink.RestoreArgs) { a.Name = "taken" }, accountlink.ReasonInvalid)
	try(func(a *hublink.RestoreArgs) { a.Template = `{"name":"x","version":"1.0.0","kind":"nothing"}` }, accountlink.ReasonInvalid)
	linked := strings.Replace(f.template, `"inputs": [`, `"inputs": [{"name":"db","kind":"text","label":"DB","default":"${{database.7.url}}"},`, 1)
	if linked == f.template {
		t.Fatal("the template has no inputs to add to")
	}
	try(func(a *hublink.RestoreArgs) { a.Template = linked }, accountlink.ReasonInvalid)
	// 3. The sealed key: not there yet, then not one this server opens.
	try(func(*hublink.RestoreArgs) {}, accountlink.ReasonNotFound)
	recipient, _ := f.h.TransferRecipient(ctx, restoreCommand(2, hublink.KindBackupKeyRecipient, restoreTarget), restoreSender)
	if recipient == "" {
		t.Fatal("no recipient")
	}
	one, _ := age.GenerateX25519Identity()
	two, _ := age.GenerateX25519Identity()
	for name, sealed := range map[string][]byte{
		"garbage":  []byte("-----BEGIN AGE ENCRYPTED FILE-----\nnope\n"),
		"two keys": f.sealTo(t, one.String()+"\n"+two.String()+"\n"),
		"no key":   f.sealTo(t, "hello\n"),
		"too big":  bytes.Repeat([]byte("x"), maxSealedKey+1),
		// One key, but not the one the final backup was sealed to.
		"another key": f.sealTo(t, one.String()+"\n"),
	} {
		if err := os.WriteFile(f.sealedFile(), sealed, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := f.h.StartRestore(ctx, c, f.args()); accountlink.ReasonOf(err) != accountlink.ReasonInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	// A link the sender's account put there is not followed.
	_ = os.Remove(f.sealedFile())
	if err := os.Symlink(filepath.Join(f.target.Cfg.DataDir, "vpsd.db"), f.sealedFile()); err != nil {
		t.Fatal(err)
	}
	try(func(*hublink.RestoreArgs) {}, accountlink.ReasonInvalid)
	_ = os.Remove(f.sealedFile())

	// A key that opens, but no archive of that job begun at or after
	// notBefore: the final backup has not arrived.
	f.seal(t)
	for _, change := range []func(*hublink.RestoreArgs){
		func(a *hublink.RestoreArgs) { a.NotBefore = time.Now().Add(time.Hour).Unix() },
		func(a *hublink.RestoreArgs) { a.JobID = f.jobID + 7 },
	} {
		a := f.args()
		change(&a)
		err := f.h.StartRestore(ctx, c, a)
		wantReason(t, err, accountlink.ReasonNotFound)
		if !strings.Contains(err.Error(), "The final backup has not arrived yet") {
			t.Fatalf("not arrived = %v", err)
		}
	}
	// A name taken refuses before a missing key, as the hub orders them.
	_ = os.Remove(f.sealedFile())
	try(func(a *hublink.RestoreArgs) { a.Name = "taken" }, accountlink.ReasonInvalid)

	// A final backup that is not encrypted is not one a partner job wrote:
	// the job here writes one only once it is no partner job.
	f.seal(t)
	if _, err := f.sender.Store.DB.Exec(`UPDATE backup_jobs SET encrypt = 0, peer = '' WHERE id = ?`, f.jobID); err != nil {
		t.Fatal(err)
	}
	// Begun in a later second than the encrypted one, so it is the newest.
	time.Sleep(time.Until(time.Unix(time.Now().Unix()+1, 0)))
	f.backup(t)
	err := f.h.StartRestore(ctx, c, f.args())
	if wantReason(t, err, accountlink.ReasonInvalid); !strings.Contains(err.Error(), "not encrypted") {
		t.Fatalf("a plain final backup = %v", err)
	}

	// Nothing was spent, kept or started.
	if err := f.target.allowDestructive("hub:home"); err != nil {
		t.Fatalf("a refusal spent the budget: %v", err)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM hub_link_jobs`); n != 0 {
		t.Fatalf("%d jobs", n)
	}
	if status, _ := f.target.modules.backupStore.ArchiveKeyStatus(ctx); status.Exists || len(status.Imported) != 0 {
		t.Fatalf("a refused restore kept a key: %+v", status)
	}
}

// runningRestore starts the restore of shop from the sender as a job that
// runs until the test ends it.
func runningRestore(t *testing.T, f *restoreFixture, n int) *hublink.Job {
	t.Helper()
	c := restoreCommand(n, hublink.KindProjectRestore, restoreTarget)
	j, err := f.h.restore.jobs().StartJob(t.Context(), c, hublink.RestoreImporting, &hubRestoreResume{
		Actor: c.Actor, Sender: restoreSender, Project: "shop", JobID: f.jobID, NotBefore: f.notBefore,
	})
	if err != nil {
		t.Fatal(err)
	}
	return j
}

// makeShop makes a live project named shop that no record names, as a person
// would, or as a restore that failed once it had opened it leaves one.
func makeShop(t *testing.T, f *restoreFixture) {
	t.Helper()
	if _, err := f.target.Store.DB.Exec(
		`INSERT INTO deploy_projects(name, profile, repo_path, branch, compose_file, hook_secret, hook_id, enabled, created_at, updated_at)
		 VALUES('shop', 'worker', '/srv/shop', 'main', 'compose.yml', '', 'shop-hook', 1, 0, 0)`); err != nil {
		t.Fatal(err)
	}
}

// failAfterOpening ends j as a restore that failed once it had opened its
// project and before its record named it.
func failAfterOpening(t *testing.T, f *restoreFixture, j *hublink.Job) {
	t.Helper()
	makeShop(t, f)
	if err := j.Fail(t.Context(), "", "it failed"); err != nil {
		t.Fatal(err)
	}
}

// A project of the name a person made while the restore runs is not the
// restore's, and the name is taken.
func TestAProjectAPersonMadeWhileARestoreRunsIsTaken(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	runningRestore(t, f, 2)
	makeShop(t, f)
	err := f.h.StartRestore(ctx, restoreCommand(3, hublink.KindProjectRestore, restoreTarget), f.args())
	if wantReason(t, err, accountlink.ReasonInvalid); !strings.Contains(err.Error(), "already on this server") {
		t.Fatalf("a person's project = %v, want the name taken", err)
	}
}

// endingJobs is the restore jobs with before run ahead of each look at the
// running restore, numbered from 1, where a test ends a restore, or fails
// the look with what it returns.
type endingJobs struct {
	restoreJobs
	looks  int
	before func(n int) error
}

func (e *endingJobs) RunningJob(ctx context.Context, kind string) (*hublink.Job, bool, error) {
	e.looks++
	if err := e.before(e.looks); err != nil {
		return nil, false, err
	}
	return e.restoreJobs.RunningJob(ctx, kind)
}

// askAsRestoresEnd asks for the restore of shop while restores end as
// before places them, and says that nothing was started or spent.
func askAsRestoresEnd(t *testing.T, f *restoreFixture, before func(n int) error) error {
	t.Helper()
	jobs := &endingJobs{restoreJobs: f.h.restore.jobs(), before: before}
	f.h.restore.jobs = func() restoreJobs { return jobs }
	f.target.destrLim = httpx.NewLimiter(1, 1)
	c := restoreCommand(9, hublink.KindProjectRestore, restoreTarget)
	err := f.h.StartRestore(t.Context(), c, f.args())
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM hub_link_jobs WHERE command_id = ?`, c.ID); n != 0 {
		t.Errorf("the ask started a job")
		f.wait(t)
	}
	if spent := f.target.allowDestructive(c.Actor); spent != nil {
		t.Errorf("the ask spent the budget: %v", spent)
	}
	return err
}

// A restart that cut a restore short between committing its project and
// its record naming it leaves the project unnamed. The resumed restore holds
// the name from before the link takes a command until its record names the
// project, so an ask waits and is answered busy, not told to delete it.
func TestARestoreCutShortWhileNamingHoldsTheNameWhenItResumes(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	hold := make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	cut, parked, proceed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	letGo := sync.OnceFunc(func() { close(proceed) })
	ended, asked := make(chan struct{}), make(chan struct{})
	// A failing test lets every run go and waits for whichever is out (the
	// first until it is cut, then the resumed one) and for the ask, before
	// the fixture's folders are removed.
	out, asking := 0, false
	t.Cleanup(func() {
		release()
		letGo()
		switch out {
		case 1:
			waitEither(cut, ended)
		case 2:
			waitEither(ended, nil)
		}
		if asking {
			waitEither(asked, nil)
		}
	})
	waitRun := f.h.restore.waitRun
	f.h.restore.waitRun = func(ctx context.Context, id int64) (deploy.RunState, error) {
		select {
		case <-hold:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		return waitRun(ctx, id)
	}
	waits := make(chan struct{}, 1)
	f.h.restore.waiting = func() {
		select {
		case waits <- struct{}{}:
		default:
		}
	}
	// The first run stops dead where a restart would cut it: the project
	// committed, the record not naming it, the job still running. The
	// resumed run parks there, where it holds the name if it should, until
	// the ask has found the name held.
	// A failing test's ask can end a second job, so the hooks close once.
	f.h.restore.done = sync.OnceFunc(func() { close(ended) })
	markParked := sync.OnceFunc(func() { close(parked) })
	first := true
	f.h.restore.opened = func() {
		if first {
			first = false
			close(cut)
			runtime.Goexit()
		}
		markParked()
		<-proceed
	}
	if err := f.h.StartRestore(ctx, restoreCommand(2, hublink.KindProjectRestore, restoreTarget), f.args()); err != nil {
		t.Fatal(err)
	}
	out = 1
	select {
	case <-cut:
	case <-ended:
		t.Fatal("the restore ended before it committed its project")
	case <-time.After(60 * time.Second):
		t.Fatal("the restore never committed its project")
	}
	out = 0
	j, ok, err := f.h.restore.jobs().RunningJob(ctx, hublink.KindProjectRestore)
	if err != nil || !ok {
		t.Fatalf("the cut restore is not running: %v", err)
	}
	if err := f.h.ResumeRestore(ctx, j); err != nil {
		t.Fatal(err)
	}
	out = 2
	// ResumeRestore may itself have waited for the cut run to let the name
	// go: only the ask's wait counts.
	select {
	case <-waits:
	default:
	}
	answer := make(chan error, 1)
	asking = true
	go func() {
		defer close(asked)
		answer <- f.h.StartRestore(ctx, restoreCommand(95, hublink.KindProjectRestore, restoreTarget), f.args())
	}()
	select {
	case <-waits:
	case <-time.After(30 * time.Second):
		t.Error("the ask did not wait for the resumed restore to name its project")
	}
	select {
	case <-parked:
	case <-time.After(60 * time.Second):
		t.Fatal("the resumed restore never reached its project")
	}
	letGo()
	select {
	case err := <-answer:
		wantReason(t, err, accountlink.ReasonBusy)
	case <-time.After(60 * time.Second):
		t.Fatal("the ask was never answered")
	}
	release()
	select {
	case <-ended:
	case <-time.After(60 * time.Second):
		t.Fatal("the resumed restore never ended")
	}
	out = 0
	if records, _ := f.h.restoreRecords(ctx); records["shop"].ProjectID == 0 {
		t.Fatalf("the resumed restore did not name its project: %+v", records["shop"])
	}
}

// observing is a preflight observer that says when the preflight looks.
type observing struct {
	deploy.PreflightObserver
	looked func()
}

func (o observing) Observe(ctx context.Context, r deploy.ObservationRequest) (deploy.HostObservation, error) {
	o.looked()
	return o.PreflightObserver.Observe(ctx, r)
}

// nameFree says whether nobody holds the name. It never waits, so a test's
// waiting hook hears only the waits of the code under test.
func nameFree(h *hubApps) bool {
	release, ok := h.naming.tryHold()
	if ok {
		release()
	}
	return ok
}

// waitEither waits for a or b, a minute at most: a failing test's cleanup,
// for a run it started.
func waitEither(a, b <-chan struct{}) {
	select {
	case <-a:
	case <-b:
	case <-time.After(60 * time.Second):
	}
}

// A restart that cut a restore short before its commit leaves nothing of
// the name open. The resumed restore lets the name go as soon as it has
// looked, rather than hold it through openApp; a commit would take it again.
// Here openApp finds the draft the cut run left and hands it to a person.
func TestARestoreCutShortBeforeItsCommitLetsTheNameGoWhenItResumes(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	ended, cut := make(chan struct{}), make(chan struct{})
	f.h.restore.done = sync.OnceFunc(func() { close(ended) })
	// A failing test waits for whichever run is out, the first until it is
	// cut, before the fixture's folders are removed.
	out := 0
	t.Cleanup(func() {
		switch out {
		case 1:
			waitEither(cut, ended)
		case 2:
			waitEither(ended, nil)
		}
	})
	// The first run stops dead in its preflight, before the commit; the
	// resumed run says, once openApp has answered, whether the name is held.
	looks, opened, freeInResumed := 0, 0, false
	f.h.observer = observing{PreflightObserver: f.h.observer, looked: func() {
		if looks++; looks == 1 {
			close(cut)
			runtime.Goexit()
		}
	}}
	f.h.restore.opened = func() {
		opened++
		freeInResumed = nameFree(f.h)
	}
	if err := f.h.StartRestore(ctx, restoreCommand(2, hublink.KindProjectRestore, restoreTarget), f.args()); err != nil {
		t.Fatal(err)
	}
	out = 1
	select {
	case <-cut:
	case <-ended:
		t.Fatal("the restore ended before its preflight")
	case <-time.After(60 * time.Second):
		t.Fatal("the restore never reached its preflight")
	}
	out = 0
	if id, err := f.h.liveProject(ctx, "shop"); err != nil || id != 0 {
		t.Fatalf("a project of the name is open before the commit: %d, %v", id, err)
	}
	j, ok, err := f.h.restore.jobs().RunningJob(ctx, hublink.KindProjectRestore)
	if err != nil || !ok {
		t.Fatalf("the cut restore is not running: %v", err)
	}
	if err := f.h.ResumeRestore(ctx, j); err != nil {
		t.Fatal(err)
	}
	out = 2
	select {
	case <-ended:
	case <-time.After(60 * time.Second):
		t.Fatal("the resumed restore never ended")
	}
	out = 0
	if opened != 1 || !freeInResumed {
		t.Fatalf("the resumed restore held the name through openApp (opened %d, free %v)", opened, freeInResumed)
	}
	if state, errText, data := jobRow(t, f.target.Store.DB, j.ID); state != hublink.JobSucceeded || data["state"] != "draft" {
		t.Fatalf("the resumed restore = %s %q %v", state, errText, data)
	}
	if !nameFree(f.h) {
		t.Fatal("the name is still held")
	}
}

// A resumed restore that fails before restoreDefine looks lets go the name
// ResumeRestore took for it: here its template no longer reads.
func TestAResumedRestoreThatFailsFirstLetsTheNameGo(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	c := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	j, err := f.h.restore.jobs().StartJob(ctx, c, hublink.RestoreImporting, &hubRestoreResume{
		Actor: c.Actor, Sender: restoreSender, Project: "shop", Template: "{", JobID: f.jobID, NotBefore: f.notBefore,
		KeyImported: true, Imported: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	// The name is held here first, so ResumeRestore is seen to take it.
	release, err := f.h.holdRestoreNaming(ctx)
	if err != nil {
		t.Fatal(err)
	}
	held := sync.OnceFunc(release)
	waits := make(chan struct{}, 1)
	f.h.restore.waiting = func() {
		select {
		case waits <- struct{}{}:
		default:
		}
	}
	// The name is free by the time the job's end is heard, not only after.
	freeAtEnd := false
	f.h.restore.done = func() {
		freeAtEnd = nameFree(f.h)
		f.done <- struct{}{}
	}
	resumed, ended := make(chan error, 1), false
	t.Cleanup(func() {
		held()
		if !ended {
			waitEither(f.done, nil)
		}
	})
	go func() { resumed <- f.h.ResumeRestore(ctx, j) }()
	select {
	case <-waits:
	case <-time.After(30 * time.Second):
		t.Fatal("ResumeRestore did not take the name")
	}
	held()
	if err := <-resumed; err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	ended = true
	if state, errText, _ := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobFailed {
		t.Fatalf("the resumed restore = %s %q", state, errText)
	}
	if !freeAtEnd || !nameFree(f.h) {
		t.Fatalf("the failed restore still held the name as it ended (free then %v)", freeAtEnd)
	}
}

// A restore that fails between its commit and its record naming the project
// lets the name go: asks are not held up by a restore that has ended.
func TestARestoreThatFailsWhileNamingLetsTheNameGo(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	f.h.restore.opened = func() { panic("a fault while naming") }
	c := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, _ := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobFailed {
		t.Fatalf("the restore = %s %q", state, errText)
	}
	if !nameFree(f.h) {
		t.Fatal("the failed restore still holds the name")
	}
}

// hubOpensShop opens shop from the restore's template as this hub's
// deploy.blueprint would, or as a cut restore of it did, and answers its id.
func hubOpensShop(t *testing.T, f *restoreFixture) int64 {
	t.Helper()
	ctx := t.Context()
	definition, err := decodeHubTemplate(f.template)
	if err != nil {
		t.Fatal(err)
	}
	c := restoreCommand(54, "deploy.blueprint", restoreTarget)
	id, err := f.h.placeTemplate(ctx, c, definition)
	if err != nil {
		t.Fatal(err)
	}
	definition.ID = id
	var opened openedApp
	if _, err := f.h.openApp(ctx, c, appRequest{Name: "shop", Definition: definition, NoDeploy: true, Opened: &opened,
		Source: deploy.DraftSourceConfig{Kind: deploy.BlueprintSourceKind(definition), Mode: deploy.SourceModeBlueprint,
			BlueprintID: id, BlueprintVersion: definition.Version}}); err != nil || opened.ProjectID == 0 {
		t.Fatalf("the hub's project = %+v, %v", opened, err)
	}
	return opened.ProjectID
}

// defineShop runs restoreDefine for the restore of shop as a job begun at
// since, held being the name ResumeRestore hands on after a restart (nil on
// a first run), and says whether the name was held as openApp answered.
func defineShop(ctx context.Context, t *testing.T, f *restoreFixture, since time.Time, held func()) (bool, *hubRestoreResume, error) {
	t.Helper()
	definition, err := decodeHubTemplate(f.template)
	if err != nil {
		t.Fatal(err)
	}
	heldAtOpen := false
	f.h.restore.opened = func() { heldAtOpen = !nameFree(f.h) }
	st := &hubRestoreResume{Actor: "hub:home", Sender: restoreSender, Project: "shop", Template: f.template,
		JobID: f.jobID, NotBefore: f.notBefore, Volumes: []hubRestoreVolume{{Name: "data", Target: "/var/lib/postgresql/data"}}}
	err = f.h.restoreDefine(ctx, restoreCommand(55, hublink.KindProjectRestore, restoreTarget), st, definition, since, held)
	return heldAtOpen, st, err
}

// A resumed restore that finds nothing of the name open lets the name go for
// openApp's checks, which can take minutes, and takes it again at the commit:
// from there until the record names the project an ask would read it as
// nobody's.
func TestAResumedRestoreThatCommitsHoldsTheNameFromItsCommit(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	release, err := f.h.holdRestoreNaming(ctx)
	if err != nil {
		t.Fatal(err)
	}
	looks, freeInChecks := 0, true
	f.h.observer = observing{PreflightObserver: f.h.observer, looked: func() {
		looks++
		freeInChecks = freeInChecks && nameFree(f.h)
	}}
	heldAtOpen, st, err := defineShop(ctx, t, f, time.Now().Add(-time.Second), sync.OnceFunc(release))
	if err != nil || st.ProjectID == 0 {
		t.Fatalf("the resumed restore = %v, project %d", err, st.ProjectID)
	}
	if looks == 0 || !freeInChecks {
		t.Fatalf("the name was held through openApp's checks (looks %d)", looks)
	}
	if !heldAtOpen {
		t.Fatal("the commit did not take the name again")
	}
	if !nameFree(f.h) {
		t.Fatal("the name is still held")
	}
}

// A resumed restore that finds the project its cut run committed keeps the
// name it was handed. If a person deletes that project before openApp, the
// restore commits a new one under the name it already holds, rather than
// wait for itself.
func TestAResumedRestoreWhoseProjectWasDeletedCommitsUnderTheNameItHolds(t *testing.T) {
	f := newRestoreFixture(t)
	since := time.Now().Add(-time.Second)
	cut := hubOpensShop(t, f)
	release, err := f.h.holdRestoreNaming(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	f.h.restore.looked = func() {
		if nameFree(f.h) {
			t.Error("the name was let go with the cut run's project open")
		}
		if err := f.target.modules.deployStore.Delete(t.Context(), cut); err != nil {
			t.Error(err)
		}
	}
	// Waiting for itself, it would wait the whole job out.
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	heldAtOpen, st, err := defineShop(ctx, t, f, since, sync.OnceFunc(release))
	if err != nil || st.ProjectID == 0 || st.ProjectID == cut {
		t.Fatalf("the resumed restore = %v, project %d (the cut run's was %d), draft %+v", err, st.ProjectID, cut, st.Draft)
	}
	if !heldAtOpen {
		t.Fatal("the name was not held through the commit")
	}
	if !nameFree(f.h) {
		t.Fatal("the name is still held")
	}
}

// A restore that takes a project of the name its hub made since it began
// holds the name from openApp finding it until the record names it: in
// between, an ask would read it as nobody's restore.
func TestARestoreThatTakesItsHubsProjectHoldsTheName(t *testing.T) {
	f := newRestoreFixture(t)
	since := time.Now().Add(-time.Second)
	made := hubOpensShop(t, f)
	heldAtOpen, st, err := defineShop(t.Context(), t, f, since, nil)
	if err != nil || st.ProjectID != made {
		t.Fatalf("the restore = %v, project %d, want the hub's %d", err, st.ProjectID, made)
	}
	if !heldAtOpen {
		t.Fatal("the restore took its hub's project without holding the name")
	}
	if records, _ := f.h.restoreRecords(t.Context()); records["shop"].ProjectID != made {
		t.Fatalf("the record = %+v", records["shop"])
	}
	if !nameFree(f.h) {
		t.Fatal("the name is still held")
	}
}

// An ask cut short while it waits for the name, by its command's time, a
// relink or a shutdown, is answered busy while a restore runs, which the hub
// asks again on; with none running it fails with the wait's own error.
func TestAnAskCutShortWhileItWaitsForTheNameIsBusy(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	release, err := f.h.holdRestoreNaming(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	ask := func() error {
		asking, cancel := context.WithCancel(ctx)
		defer cancel()
		f.h.restore.waiting = cancel
		return f.h.StartRestore(asking, restoreCommand(9, hublink.KindProjectRestore, restoreTarget), f.args())
	}
	if err := ask(); !errors.Is(err, context.Canceled) {
		t.Fatalf("with no restore running = %v, want the wait's own error", err)
	}
	runningRestore(t, f, 2)
	err = ask()
	if wantReason(t, err, accountlink.ReasonBusy); !strings.Contains(err.Error(), "already being restored") {
		t.Fatalf("while a restore runs = %v", err)
	}
}

// A restore that ends as the ask first looks for one has written what it
// leaves before the ask reads the name. This one failed once it had opened
// its project, which is nobody's restore now: the name is taken.
func TestARestoreThatEndsAsItIsAskedIsReadAfterItEnds(t *testing.T) {
	f := newRestoreFixture(t)
	f.seal(t)
	j := runningRestore(t, f, 2)
	err := askAsRestoresEnd(t, f, func(n int) error {
		if n == 1 {
			failAfterOpening(t, f, j)
		}
		return nil
	})
	if wantReason(t, err, accountlink.ReasonInvalid); !strings.Contains(err.Error(), "already on this server") {
		t.Fatalf("an ask as the restore ended = %v, want the name taken", err)
	}
}

// A restore that ends after the ask read the name sends the ask back to read
// it again, rather than start a job on what was read while it ran.
func TestARestoreThatEndsWhileAskedIsReadAgain(t *testing.T) {
	f := newRestoreFixture(t)
	f.seal(t)
	j := runningRestore(t, f, 2)
	// Look 2 is settled's, after the name is read and before the ask would
	// start a job.
	err := askAsRestoresEnd(t, f, func(n int) error {
		if n == 2 {
			failAfterOpening(t, f, j)
		}
		return nil
	})
	if wantReason(t, err, accountlink.ReasonInvalid); !strings.Contains(err.Error(), "already on this server") {
		t.Fatalf("an ask as the restore ended = %v, want the name read again and taken", err)
	}
}

// A restore that ends as a finished ask would be answered done sends the ask
// back to read again. This one dropped the finished answer, as a restore of
// the name does as it begins, so the ask goes on to start a restore, which
// the spent budget refuses.
func TestARestoreThatEndsAsAFinishedAskIsAnsweredIsReadAgain(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	makeShop(t, f)
	projectID, err := f.h.liveProject(ctx, "shop")
	if err != nil {
		t.Fatal(err)
	}
	record := func(done bool) {
		if err := f.h.setRestoreRecord(ctx, "shop", func(r *hubRestoreRecord) {
			*r = hubRestoreRecord{Sender: restoreSender, JobID: f.jobID, NotBefore: f.notBefore, ProjectID: projectID, Done: done}
		}); err != nil {
			t.Fatal(err)
		}
	}
	record(true)
	j := runningRestore(t, f, 2)
	jobs := &endingJobs{restoreJobs: f.h.restore.jobs(), before: func(n int) error {
		if n == 2 {
			if err := j.Fail(ctx, "", "it failed"); err != nil {
				t.Fatal(err)
			}
			record(false)
		}
		return nil
	}}
	f.h.restore.jobs = func() restoreJobs { return jobs }
	f.target.destrLim = httpx.NewLimiter(1, 1)
	c := restoreCommand(9, hublink.KindProjectRestore, restoreTarget)
	if err := f.target.allowDestructive(c.Actor); err != nil {
		t.Fatal(err)
	}
	wantReason(t, f.h.StartRestore(ctx, c, f.args()), accountlink.ReasonBudget)
}

// A look at the running restore that fails fails the ask: taken for none
// running, it would act on a name read while a restore may still run. Look 1
// is before the name is read, 2 is settled's after it, and 3 is the one just
// before the job would start.
func TestAFailedLookAtTheRunningRestoreFailsTheAsk(t *testing.T) {
	broken := errors.New("the jobs could not be read")
	for _, at := range []int{1, 2, 3} {
		f := newRestoreFixture(t)
		f.seal(t)
		err := askAsRestoresEnd(t, f, func(n int) error {
			if n == at {
				return broken
			}
			return nil
		})
		if !errors.Is(err, broken) {
			t.Fatalf("an ask whose look %d failed = %v", at, err)
		}
	}
}

// Read again, the ask meets another restore that ends in turn. While the link
// runs one command at a time no restore can begin during an ask, so this is
// the guard should that change: the ask is busy, to be asked again, and
// starts nothing on what it read.
func TestAnAskThatMeetsTwoRestoresEndIsAskedAgain(t *testing.T) {
	f := newRestoreFixture(t)
	f.seal(t)
	first := runningRestore(t, f, 2)
	var second *hublink.Job
	looks := 0
	err := askAsRestoresEnd(t, f, func(n int) error {
		looks = n
		switch n {
		case 2:
			if err := first.Fail(t.Context(), "", "it failed"); err != nil {
				t.Fatal(err)
			}
		case 3:
			second = runningRestore(t, f, 3)
		case 4:
			if err := second.Fail(t.Context(), "", "it failed"); err != nil {
				t.Fatal(err)
			}
		}
		return nil
	})
	if wantReason(t, err, accountlink.ReasonBusy); !strings.Contains(err.Error(), "ask again") {
		t.Fatalf("an ask as two restores ended = %v", err)
	}
	// Looks 1 and 2 are the first reading's, 3 and 4 the second's.
	if looks != 4 {
		t.Fatalf("the ask looked %d times, want two readings of two looks", looks)
	}
}

func TestARestoreMovesTheVolumeIntoTheNewProjectsOwn(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	// The restore is held at its deployment until the asks below are
	// answered, so they find it running however they are scheduled. A test
	// that fails once it has started lets it go and waits for it to end
	// before the fixture's folders are removed.
	hold := make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	started, ended := false, false
	asked := make(chan struct{})
	t.Cleanup(func() {
		release()
		if started && !ended {
			for _, end := range []<-chan struct{}{f.done, asked} {
				select {
				case <-end:
				case <-time.After(60 * time.Second):
				}
			}
		}
	})
	waitRun := f.h.restore.waitRun
	f.h.restore.waitRun = func(ctx context.Context, id int64) (deploy.RunState, error) {
		select {
		case <-hold:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		return waitRun(ctx, id)
	}
	// Asked once the restore has committed its project and before its
	// record names it, an ask waits for the record, then meets the refusals
	// in the hub's order. Read in between, the project would be nobody's
	// restore, and the ask would be told to delete it.
	const other = "9c0d3c1e-0000-4000-8000-000000000002"
	f.h.restore.keeper = testKeeper(t, f.target, restoreSender, other)
	bad, theirs := f.args(), f.args()
	bad.Template = `{"name":"x","version":"1.0.0","kind":"nothing"}`
	theirs.Sender = other
	asks := []hublink.RestoreArgs{f.args(), bad, theirs}
	answers := make(chan error, len(asks))
	waits := make(chan struct{}, 1)
	f.h.restore.waiting = func() {
		select {
		case waits <- struct{}{}:
		default:
		}
	}
	// A failing test's second run would close asked again, so the hook runs
	// once.
	f.h.restore.opened = sync.OnceFunc(func() {
		go func() {
			defer close(asked)
			for i, a := range asks {
				answers <- f.h.StartRestore(ctx, restoreCommand(90+i, hublink.KindProjectRestore, restoreTarget), a)
			}
		}()
		select {
		case <-waits:
		case <-time.After(30 * time.Second):
			t.Error("an ask did not wait for the record to name the project")
		}
		if n := len(answers); n != 0 {
			t.Errorf("%d asks were answered before the record named the project", n)
		}
	})
	c := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	started = true
	for i := range asks {
		var err error
		select {
		case err = <-answers:
		case <-time.After(60 * time.Second):
			t.Fatal("the restore never opened its project, or the asks were never answered")
		}
		switch i {
		case 0:
			wantReason(t, err, accountlink.ReasonBusy)
		case 1:
			if wantReason(t, err, accountlink.ReasonInvalid); strings.Contains(err.Error(), "already on this server") {
				t.Fatalf("a template that cannot be restored = %v, want the template's refusal", err)
			}
		case 2:
			if wantReason(t, err, accountlink.ReasonInvalid); !strings.Contains(err.Error(), "opened by a restore from another sender") ||
				strings.Contains(err.Error(), "delete") {
				t.Fatalf("another sender's ask = %v, want the name another server's restore took, and nothing to delete", err)
			}
		}
	}
	// A second restore while one runs is busy.
	wantReason(t, f.h.StartRestore(ctx, restoreCommand(3, hublink.KindProjectRestore, restoreTarget), f.args()), accountlink.ReasonBusy)
	release()
	f.wait(t)
	ended = true
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	var projectID int64
	if err := f.target.Store.DB.QueryRow(`SELECT id FROM deploy_projects WHERE name = 'shop'`).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	if state != hublink.JobSucceeded || data["state"] != "deployed" || data["project"] != "shop" ||
		data["path"] != projectPath(projectID) || data["volumes"] != float64(1) || data["bytes"].(float64) <= 0 || len(data) != 5 {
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

	// The target kept a key of its own and holds the sender's to open with;
	// the sealed file is gone from the sender's folder.
	status, _ := f.target.modules.backupStore.ArchiveKeyStatus(ctx)
	if !status.Exists || status.Recipient == f.senderKey || len(status.Imported) != 1 || status.Imported[0].Recipient != f.senderKey {
		t.Fatalf("keys = %+v", status)
	}
	if _, err := os.Lstat(f.sealedFile()); !os.IsNotExist(err) {
		t.Fatalf("the sealed file is still there: %v", err)
	}
	// The record names the project by its id.
	records, _ := f.h.restoreRecords(ctx)
	if r := records["shop"]; r.ProjectID != projectID || r.Sender != restoreSender || !r.Done || r.JobID != f.jobID {
		t.Fatalf("record = %+v", r)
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
	if err := f.h.StartRestore(ctx, again, f.args()); err != nil {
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

	// A later move from a newer backup into the project that has run since
	// is refused: nothing is written over what the app wrote.
	f.notBefore = time.Now().Unix() + 1
	time.Sleep(time.Until(time.Unix(f.notBefore, 0)))
	f.backup(t)
	wantReason(t, f.h.StartRestore(ctx, restoreCommand(5, hublink.KindProjectRestore, restoreTarget), f.args()), accountlink.ReasonUnsafe)

	// The record holds only while its project is the project of that name:
	// as when the restored project was deleted and a person made another
	// shop, which is never restored over.
	if err := f.h.setRestoreRecord(ctx, "shop", func(r *hubRestoreRecord) { r.ProjectID = projectID + 100 }); err != nil {
		t.Fatal(err)
	}
	wantReason(t, f.h.StartRestore(ctx, restoreCommand(6, hublink.KindProjectRestore, restoreTarget), f.args()), accountlink.ReasonInvalid)
	// And a record that no longer holds is dropped once another is written.
	if err := f.h.setRestoreRecord(ctx, "other", func(r *hubRestoreRecord) { r.Sender = restoreSender }); err != nil {
		t.Fatal(err)
	}
	if records, _ := f.h.restoreRecords(ctx); len(records) != 1 {
		t.Fatalf("records = %+v", records)
	}
}

func TestARestoreNeverWritesAVolumeItDidNotMake(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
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
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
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
	f.seal(t)
	// The template's volume is another than the one the sender backs up.
	var definition map[string]any
	_ = json.Unmarshal([]byte(f.template), &definition)
	vols := definition["volumes"].([]any)
	vols[0].(map[string]any)["name"] = "elsewhere"
	raw, _ := json.Marshal(definition)
	a := f.args()
	a.Template = string(raw)
	c := restoreCommand(6, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, a); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonNotFound ||
		!strings.Contains(errText, "importing: the final backup holds no copy of volume elsewhere") {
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
	f.seal(t)
	// The first run stops waiting for its deployment, as a restart would.
	f.runErr = errors.New("the dashboard went away")
	c := restoreCommand(7, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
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
	j, err = f.hub.StartJob(ctx, early, hublink.RestoreImporting, hubRestoreResume{Actor: "hub:home", Sender: restoreSender, Project: "shop", Template: f.template})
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
	f.seal(t)
	var definition map[string]any
	_ = json.Unmarshal([]byte(f.template), &definition)
	definition["inputs"] = append(definition["inputs"].([]any), map[string]any{
		"name": "api-key", "kind": "secret", "label": "API key", "required": true, "variable": "API_KEY",
	})
	raw, _ := json.Marshal(definition)
	a := f.args()
	a.Template = string(raw)
	c := restoreCommand(11, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, a); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if _, why := data["why"]; why || state != hublink.JobSucceeded || data["state"] != "draft" ||
		!strings.HasPrefix(data["path"].(string), "/deploy/new?draft=") || data["volumes"] != float64(1) {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if got, err := os.ReadFile(filepath.Join(f.volumes.dir(f.newVolume()), "PG_VERSION")); err != nil || string(got) != "17\n" {
		t.Fatalf("restored = %q, %v", got, err)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects`) + countRows(t, f.target, `SELECT COUNT(*) FROM deploy_runs`); n != 0 {
		t.Fatalf("%d projects and runs", n)
	}
	records, _ := f.h.restoreRecords(ctx)
	if r := records["shop"]; r.Restored || r.ProjectID != 0 || r.DraftID == "" || !r.Done {
		t.Fatalf("record = %+v", r)
	}
	// Asked again on a server whose file roots leave the volumes out: the
	// volume this restore made is held to the roots before it is emptied.
	kept := filepath.Join(f.volumes.dir(f.newVolume()), "kept-while-refused")
	if err := os.WriteFile(kept, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	resolve := f.h.restore.resolve
	f.h.restore.resolve = files.New([]string{f.keeper.Root}).Resolve
	again := a
	again.NotBefore--
	c = restoreCommand(13, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, again); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, _ := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobFailed || !strings.Contains(errText, "outside") {
		t.Fatalf("narrow roots = %s %q", state, errText)
	}
	if _, err := os.Stat(kept); err != nil {
		t.Fatal("the volume was emptied before its path was held to the file roots")
	}
	f.h.restore.resolve = resolve
	// The person finished it: the project of that name is theirs now, and
	// asking again is refused before anything is written to its volume.
	marker := filepath.Join(f.volumes.dir(f.newVolume()), "written-since")
	if err := os.WriteFile(marker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000R03"),
		hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "shop", Inputs: map[string]string{"database": "shop"}}); err != nil {
		t.Fatal(err)
	}
	wantReason(t, f.h.StartRestore(ctx, restoreCommand(12, hublink.KindProjectRestore, restoreTarget), a), accountlink.ReasonInvalid)
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("the volume was written")
	}
}

// A restore whose deployment did not go live leaves its project with the data
// written. The app may have run on it since (here its failed candidate still
// mounts the volume): asking again deploys again and never writes the volume
// a second time.
func TestARestoreAskedAgainAfterItsDeploymentFailedOnlyDeploys(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	f.runState = deploy.RunFailed
	first := restoreCommand(2, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, first, f.args()); err != nil {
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
	if err := f.h.StartRestore(ctx, again, f.args()); err != nil {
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

// An archive of the sender's that holds another app's volume of the same name
// is never restored into the moved app: the volume carries the moved
// project's own slug, or the restore finds nothing.
func TestARestoreTakesOnlyTheMovedAppsOwnVolume(t *testing.T) {
	var definition blueprint.Blueprint
	if err := json.Unmarshal([]byte(shopTemplate(t)), &definition); err != nil {
		t.Fatal(err)
	}
	volume := func(name, root string) backups.ManifestSource {
		return backups.ManifestSource{Kind: backups.SourceVolume, Volume: name, ArchivePath: root}
	}
	blog := volume("blog-0123456789abcdef-data", "source-0001")
	shop := volume("shop-fedcba9876543210-data", "source-0002")
	other := volume("shop-0000000000000001-data", "source-0003")

	data := blueprint.Volume{Name: "data"}
	if _, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{blog}}, data, &definition); failedWith(err) != accountlink.ReasonNotFound {
		t.Fatalf("another app's volume alone = %v", err)
	}
	if root, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{blog, shop}}, data, &definition); err != nil || root != "source-0002" {
		t.Fatalf("beside another app's = %q %v", root, err)
	}
	if _, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{shop, other}}, data, &definition); failedWith(err) != accountlink.ReasonInvalid {
		t.Fatalf("two of the app's own = %v", err)
	}

	// A template that names the sender's volume is matched by that name
	// alone, whatever its shape (the New project page's has 8 hex), and
	// only once.
	page := volume("shop-1a2b3c4d-data", "source-0004")
	named := blueprint.Volume{Name: "data", From: "shop-1a2b3c4d-data"}
	if root, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{blog, shop, page}}, named, &definition); err != nil || root != "source-0004" {
		t.Fatalf("by the sender's name = %q %v", root, err)
	}
	if _, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{shop}}, named, &definition); failedWith(err) != accountlink.ReasonNotFound {
		t.Fatalf("the sender's volume missing = %v", err)
	}
	twice := volume("shop-1a2b3c4d-data", "source-0005")
	if _, err := holdingIn(backups.CatalogueArchive{Sources: []backups.ManifestSource{page, twice}}, named, &definition); failedWith(err) != accountlink.ReasonInvalid {
		t.Fatalf("the sender's volume twice = %v", err)
	}
	// And a name that is not the moved project's is refused before a job.
	definition.Volumes = []blueprint.Volume{{Name: "data", Target: "/data", Purpose: "Data", Data: true, Backup: true, From: "blog-1a2b3c4d-data"}}
	if _, err := restorableVolumes(&definition); accountlink.ReasonOf(err) != accountlink.ReasonInvalid {
		t.Fatalf("another app's volume named = %v", err)
	}
	definition.Volumes[0].From = "shopping-1a2b3c4d-data"
	if _, err := restorableVolumes(&definition); accountlink.ReasonOf(err) != accountlink.ReasonInvalid {
		t.Fatalf("a volume of a project whose name begins the same = %v", err)
	}
	definition.Volumes[0].From = "shop-1a2b3c4d-data"
	if volumes, err := restorableVolumes(&definition); err != nil || len(volumes) != 1 {
		t.Fatalf("its own = %v %v", volumes, err)
	}
}

// failedWith is the word a phase failed with.
func failedWith(err error) string {
	var f *restoreFailure
	if errors.As(err, &f) {
		return f.reason
	}
	return accountlink.ReasonOf(err)
}

// The final backup was imported earlier on the Backups page, without a copy
// on this server: the restore does not read it from the folder the sender
// writes, and says how to go on.
func TestARestoreOfAnArchiveImportedWithoutACopySaysWhatToRemove(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	store := f.target.modules.backupStore
	if _, err := store.EnsureArchiveKey(ctx); err != nil {
		t.Fatal(err)
	}
	_, file, err := f.sender.modules.backupStore.ArchiveKeyFile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ImportArchiveKey(ctx, string(file)); err != nil {
		t.Fatal(err)
	}
	dest := backups.Destination{Kind: backups.TargetLocal, Target: backups.TargetConfig{Path: f.kept}}
	if result, err := f.target.modules.backupRunner.Import(ctx, backups.ImportRequest{Destination: dest, OriginID: senderInstall(t, f), OriginJobID: f.jobID}); err != nil || len(result.Runs) != 1 {
		t.Fatalf("import = %+v, %v", result, err)
	}
	c := restoreCommand(7, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonInvalid ||
		!strings.HasPrefix(errText, "importing: ") || !strings.Contains(errText, "remove that imported backup on the Backups page") {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects`); n != 0 || len(f.volumes.created) != 0 {
		t.Fatalf("%d projects, volumes %v", n, f.volumes.created)
	}
}

func senderInstall(t *testing.T, f *restoreFixture) string {
	t.Helper()
	id, err := f.sender.modules.backupStore.InstallID(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// Two asks at once: one restore starts, the other is busy, and only the one
// that started spent the budget.
func TestARestoreRefusedAsBusySpendsNothing(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	f.target.destrLim = httpx.NewLimiter(1, 2)
	start := make(chan struct{})
	errs := make(chan error, 2)
	for n := 11; n <= 12; n++ {
		go func() {
			<-start
			errs <- f.h.StartRestore(ctx, restoreCommand(n, hublink.KindProjectRestore, restoreTarget), f.args())
		}()
	}
	close(start)
	var started, busy int
	for range 2 {
		switch err := <-errs; {
		case err == nil:
			started++
		case accountlink.ReasonOf(err) == accountlink.ReasonBusy:
			busy++
		default:
			t.Fatalf("an ask = %v", err)
		}
	}
	if started != 1 || busy != 1 {
		t.Fatalf("%d started, %d busy", started, busy)
	}
	f.wait(t)
	if err := f.target.allowDestructive("hub:home"); err != nil {
		t.Fatalf("the busy ask spent the budget: %v", err)
	}
}

// A keyring already full fails the restore in those words, not as a key that
// does not open.
func TestARestoreOnAFullKeyringSaysSo(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	store := f.target.modules.backupStore
	if _, err := store.EnsureArchiveKey(ctx); err != nil {
		t.Fatal(err)
	}
	for range 64 {
		key, _ := age.GenerateX25519Identity()
		if _, err := store.ImportArchiveKey(ctx, key.String()+"\n"); err != nil {
			t.Fatal(err)
		}
	}
	c := restoreCommand(8, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	if state != hublink.JobFailed || data["reason"] != nil || !strings.Contains(errText, "already holds 64 imported backup keys") {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if _, err := os.Stat(f.sealedFile()); err != nil {
		t.Fatalf("the sealed key was removed though it was not kept: %v", err)
	}
}

// A record of restores that cannot be read stops a restore and is never
// written over.
func TestAnUnreadableRestoreRecordIsNeverWrittenOver(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	if err := f.target.Store.SetSetting(ctx, hubRestoresSetting, `{"shop":`); err != nil {
		t.Fatal(err)
	}
	if err := f.h.StartRestore(ctx, restoreCommand(14, hublink.KindProjectRestore, restoreTarget), f.args()); err == nil {
		t.Fatal("a restore started on a record it could not read")
	}
	if err := f.h.setRestoreRecord(ctx, "other", func(*hubRestoreRecord) {}); err == nil {
		t.Fatal("the record was written over")
	}
	if raw, _, _ := f.target.Store.Setting(ctx, hubRestoresSetting); raw != `{"shop":` {
		t.Fatalf("record = %q", raw)
	}
}

// templateFrom is the fixture's template with its data volume naming the
// sender's volume, as project.export answers it now.
func templateFrom(t *testing.T, template, volume string) string {
	t.Helper()
	definition, err := blueprint.DecodeUserTemplate([]byte(template))
	if err != nil {
		t.Fatal(err)
	}
	definition.Volumes[0].From = volume
	raw, err := blueprint.PrepareUserTemplate(definition)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// An app made from an image on the New project page names its volume with
// 8 hex digits, which no template's project does. Its export names that
// volume, and the restore finds it by the name; a template that names none
// is matched as before and finds nothing, with nothing made.
func TestARestoreFindsTheVolumeItsTemplateNamesWhateverItsShape(t *testing.T) {
	ctx := t.Context()
	const pageVolume = "shop-1a2b3c4d-data"

	old := newRestoreFixtureOf(t, pageVolume)
	old.seal(t)
	c := restoreCommand(40, hublink.KindProjectRestore, restoreTarget)
	if err := old.h.StartRestore(ctx, c, old.args()); err != nil {
		t.Fatal(err)
	}
	old.wait(t)
	if state, errText, _ := jobRow(t, old.target.Store.DB, c.ID); state != hublink.JobFailed || !strings.Contains(errText, "holds no copy of volume data") {
		t.Fatalf("an older template = %s %q", state, errText)
	}
	if len(old.volumes.created) != 0 {
		t.Fatalf("volumes made = %v", old.volumes.created)
	}

	f := newRestoreFixtureOf(t, pageVolume)
	f.template = templateFrom(t, f.template, pageVolume)
	f.seal(t)
	c = restoreCommand(41, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, data := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobSucceeded || data["volumes"] != float64(1) {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if got, err := os.ReadFile(filepath.Join(f.volumes.dir(f.newVolume()), "PG_VERSION")); err != nil || string(got) != "17\n" {
		t.Fatalf("restored = %q, %v", got, err)
	}
}

// project.export names, for each volume a deployment writes to, the volume
// the release mounts at its path; a read-only one, and a template saved from
// a definition a move brought, name none.
func TestAnExportNamesTheVolumeEachTemplateVolumeHolds(t *testing.T) {
	definition, err := blueprint.FromImage(blueprint.ImageTemplate{
		TemplateMeta: blueprint.TemplateMeta{ID: "user-shop", Name: "shop", Description: "A shop.", Maintainer: "test", ReviewedAt: "2026-12-04"},
		Image:        "nginx:1.27", Port: 80,
		Volumes: []blueprint.Volume{
			{Name: "data", Target: "/data", Purpose: "Orders", Data: true, Backup: true},
			{Name: "config", Target: "/etc/shop", Purpose: "Settings", ReadOnly: true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := blueprint.PrepareUserTemplate(definition)
	if err != nil {
		t.Fatal(err)
	}
	plan := &deploy.StoredExecutionPlan{Runtime: deploy.RuntimePlanConfig{Mounts: []deploy.RuntimeMount{
		{Source: "shop-1a2b3c4d-data", Target: "/data/", Ownership: deploy.OwnershipManaged},
		{Source: "shop-1a2b3c4d-shop", Target: "/etc/shop", ReadOnly: true, Ownership: deploy.OwnershipManaged},
	}}}
	named, out, err := namedForRestore(plan, definition, raw)
	if err != nil {
		t.Fatal(err)
	}
	if named.Volumes[0].From != "shop-1a2b3c4d-data" || named.Volumes[1].From != "" {
		t.Fatalf("volumes = %+v", named.Volumes)
	}
	decoded, err := blueprint.DecodeUserTemplate(out)
	if err != nil || decoded.Volumes[0].From != "shop-1a2b3c4d-data" {
		t.Fatalf("the answered template = %v, %v", decoded, err)
	}
	if volumes, err := restorableVolumes(decoded); err != nil || len(volumes) != 1 {
		t.Fatalf("restorable = %v, %v", volumes, err)
	}
}

// A restored project a person deleted while keeping its volumes: the same
// name restored again makes another project whose volumes have the same
// names, and the volumes the app wrote to are never emptied, since they carry
// the earlier project's label and not the new one's.
func TestARestoreNeverEmptiesTheVolumesOfAProjectItMadeBefore(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	c := restoreCommand(50, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, _ := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobSucceeded {
		t.Fatalf("first = %s %q", state, errText)
	}
	volume := f.newVolume()
	if f.volumes.labels[volume][restoreLabelFor] == "" {
		t.Fatalf("labels = %v", f.volumes.labels[volume])
	}
	// The app ran for a month; then the project was deleted, its volumes
	// kept.
	marker := filepath.Join(f.volumes.dir(volume), "a-month-of-orders")
	if err := os.WriteFile(marker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.target.Store.DB.Exec(`UPDATE deploy_projects SET archived_at = ? WHERE name = 'shop'`, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	c = restoreCommand(51, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, c.ID)
	// And the job says what stands in the way and what a person can do.
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonUnsafe ||
		!strings.Contains(errText, "an earlier restore of shop") || !strings.Contains(errText, "Choose another name, or, if the volume is no longer needed, remove it") {
		t.Fatalf("again = %s %q %v", state, errText, data)
	}
	// While a container still mounts it, removing it is not offered.
	f.volumes.users[volume] = 1
	c = restoreCommand(52, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, c, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, data := jobRow(t, f.target.Store.DB, c.ID); state != hublink.JobFailed || data["reason"] != accountlink.ReasonUnsafe ||
		!strings.Contains(errText, "a container mounts it") || strings.Contains(errText, "remove it") {
		t.Fatalf("mounted = %s %q %v", state, errText, data)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("the volumes of the project made before were emptied")
	}
}

// A project a person made under the name while the restore ran is refused,
// never adopted: the record does not name it and no hub command made it.
func TestARestoreRefusesAProjectAPersonMadeWhileItRan(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	definition, err := decodeHubTemplate(f.template)
	if err != nil {
		t.Fatal(err)
	}
	person := accountlink.CommandContext{ID: "person-1", Actor: "admin", Received: time.Now()}
	started := time.Now().Add(-time.Second)
	id, err := f.h.placeTemplate(ctx, person, definition)
	if err != nil {
		t.Fatal(err)
	}
	definition.ID = id
	var opened openedApp
	if _, err := f.h.openApp(ctx, person, appRequest{Name: "shop", Definition: definition, NoDeploy: true, Opened: &opened,
		Source: deploy.DraftSourceConfig{Kind: deploy.BlueprintSourceKind(definition), Mode: deploy.SourceModeBlueprint,
			BlueprintID: id, BlueprintVersion: definition.Version}}); err != nil || opened.ProjectID == 0 {
		t.Fatalf("the person's project = %+v, %v", opened, err)
	}

	again, err := decodeHubTemplate(f.template)
	if err != nil {
		t.Fatal(err)
	}
	st := &hubRestoreResume{Actor: "hub:home", Sender: restoreSender, Project: "shop", Template: f.template,
		JobID: f.jobID, NotBefore: f.notBefore, Volumes: []hubRestoreVolume{{Name: "data", Target: "/var/lib/postgresql/data"}}}
	err = f.h.restoreDefine(ctx, restoreCommand(52, hublink.KindProjectRestore, restoreTarget), st, again, started, nil)
	if failedWith(err) != accountlink.ReasonInvalid {
		t.Fatalf("the person's project was taken: %v (%+v)", err, st)
	}
	if records, _ := f.h.restoreRecords(ctx); records["shop"].ProjectID != 0 {
		t.Fatalf("the record names the person's project: %+v", records["shop"])
	}

	// And a volume is not even made once the record does not name what the
	// restore opened.
	st.ProjectID, st.Volumes[0].Volume = opened.ProjectID, f.newVolume()
	err = f.h.restoreVolumes(ctx, restoreCommand(53, hublink.KindProjectRestore, restoreTarget), st)
	if failedWith(err) != accountlink.ReasonUnsafe || len(f.volumes.created) != 0 {
		t.Fatalf("restoring into it = %v, made %v", err, f.volumes.created)
	}
}

// A restore asked again finds the project its record names by id, not by
// asking whether it is still the same definition: one whose version a person
// has changed since, or that is sent again as another version, is still the
// project this restore made, and the ask only deploys it.
func TestARestoreAskedAgainTakesItsProjectEvenWhenItsDefinitionChanged(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	f.runState = deploy.RunFailed
	first := restoreCommand(60, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, first, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, _ := jobRow(t, f.target.Store.DB, first.ID); state != hublink.JobFailed || !strings.HasPrefix(errText, "deploying: ") {
		t.Fatalf("first = %s %q", state, errText)
	}
	f.volumes.users[f.newVolume()] = 1

	var definition map[string]any
	if err := json.Unmarshal([]byte(f.template), &definition); err != nil {
		t.Fatal(err)
	}
	if definition["version"] == "9.9.9" {
		t.Fatal("the fixture's template is already that version")
	}
	definition["version"] = "9.9.9"
	changed, err := json.Marshal(definition)
	if err != nil {
		t.Fatal(err)
	}
	f.runState = deploy.RunSucceeded
	args := f.args()
	args.Template = string(changed)
	again := restoreCommand(61, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, again, args); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, again.ID)
	if state != hublink.JobSucceeded || data["state"] != "deployed" {
		t.Fatalf("again = %s %q %v", state, errText, data)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects WHERE name = 'shop'`); n != 1 {
		t.Fatalf("%d projects named shop", n)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM audit_log WHERE action = 'backup.restore'`); n != 1 {
		t.Fatalf("%d restores into the volume", n)
	}
}

// A restore asked again takes its project as it is now. Where that project
// mounts nothing at the place a volume belongs, the volume is not written
// somewhere the app never reads: the job says so and makes nothing.
func TestARestoreAskedAgainWritesNoVolumeItsProjectDoesNotMount(t *testing.T) {
	ctx := t.Context()
	f := newRestoreFixture(t)
	f.seal(t)
	// A volume of the name is in the way, so the first ask commits its
	// project and stops before writing anything.
	f.volumes.labels[f.newVolume()] = map[string]string{}
	first := restoreCommand(70, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, first, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, _ := jobRow(t, f.target.Store.DB, first.ID); state != hublink.JobFailed || !strings.HasPrefix(errText, "restoring: ") {
		t.Fatalf("first = %s %q", state, errText)
	}
	if n := countRows(t, f.target, `SELECT COUNT(*) FROM deploy_projects WHERE name = 'shop'`); n != 1 {
		t.Fatalf("%d projects named shop", n)
	}
	f.volumes.mu.Lock()
	delete(f.volumes.labels, f.newVolume())
	f.volumes.mu.Unlock()

	var definition map[string]any
	if err := json.Unmarshal([]byte(f.template), &definition); err != nil {
		t.Fatal(err)
	}
	definition["volumes"].([]any)[0].(map[string]any)["target"] = "/srv/elsewhere"
	moved, err := json.Marshal(definition)
	if err != nil {
		t.Fatal(err)
	}
	args := f.args()
	args.Template = string(moved)
	again := restoreCommand(71, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, again, args); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.target.Store.DB, again.ID)
	if state != hublink.JobFailed || data["reason"] != accountlink.ReasonInvalid ||
		!strings.Contains(errText, "shop no longer mounts a volume at /srv/elsewhere") {
		t.Fatalf("again = %s %q %v", state, errText, data)
	}
	if len(f.volumes.created) != 0 {
		t.Fatalf("volumes made: %v", f.volumes.created)
	}
	// The template it was made from still restores into what it mounts.
	last := restoreCommand(72, hublink.KindProjectRestore, restoreTarget)
	if err := f.h.StartRestore(ctx, last, f.args()); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	if state, errText, data := jobRow(t, f.target.Store.DB, last.ID); state != hublink.JobSucceeded || data["state"] != "deployed" {
		t.Fatalf("last = %s %q %v", state, errText, data)
	}
}
