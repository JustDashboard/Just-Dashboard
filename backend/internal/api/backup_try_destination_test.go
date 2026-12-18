package api

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"golang.org/x/crypto/ssh"
)

func TestABackupDestinationIsTriedBeforeItIsSaved(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "try-admin", auth.RoleAdmin)}
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "try-reader", auth.RoleReadOnly)}
	try := func(who *client, body map[string]any) (int, map[string]any) {
		t.Helper()
		encoded, _ := json.Marshal(body)
		response := who.do(http.MethodPost, "/api/v1/backups/test", string(encoded), nil)
		var answer map[string]any
		_ = json.Unmarshal(response.Body.Bytes(), &answer)
		return response.Code, answer
	}

	// A try makes the folder to write its probe in, and takes away what it
	// made: a path typed wrong leaves nothing on the server.
	folder := filepath.Join(s.Cfg.FileRoots[0], "tried", "deeper")
	if code, answer := try(admin, map[string]any{"targetKind": "local", "target": map[string]string{"path": folder}}); code != http.StatusOK || answer["ok"] != true {
		t.Fatalf("a writable folder = %d %v", code, answer)
	}
	if _, err := os.Stat(filepath.Join(s.Cfg.FileRoots[0], "tried")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a try left the folders it made: %v", err)
	}
	existing := filepath.Join(s.Cfg.FileRoots[0], "kept")
	if err := os.MkdirAll(existing, 0o755); err != nil {
		t.Fatal(err)
	}
	if code, answer := try(admin, map[string]any{"targetKind": "local", "target": map[string]string{"path": existing}}); code != http.StatusOK || answer["ok"] != true {
		t.Fatalf("an existing folder = %d %v", code, answer)
	}
	if entries, err := os.ReadDir(existing); err != nil || len(entries) != 0 {
		t.Fatalf("a try left something in a folder that was there: %v %v", entries, err)
	}
	// Outside the file roots is refused before anything is made.
	if code, _ := try(admin, map[string]any{"targetKind": "local", "target": map[string]string{"path": filepath.Join(t.TempDir(), "outside")}}); code != http.StatusBadRequest && code != http.StatusForbidden {
		t.Fatalf("a folder outside the roots = %d", code)
	}

	// A bucket that refuses: the keys are sent to it, and are in neither the
	// answer nor the audit entry.
	bucket := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer bucket.Close()
	const keyID, secret = "AKIAFIXTUREKEYID0001", "fixture-secret-never-kept-0001"
	code, refused := try(admin, map[string]any{"targetKind": "s3", "target": map[string]any{"bucket": "fixture", "endpoint": bucket.URL},
		"secrets": map[string]string{"accessKeyId": keyID, "secretAccessKey": secret}})
	if code != http.StatusOK || refused["ok"] != false || strings.Contains(fmt.Sprint(refused), secret) {
		t.Fatalf("a refusing bucket = %d %v", code, refused)
	}
	var leaked int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM audit_log WHERE detail LIKE ? OR detail LIKE ? OR target LIKE ?`, "%"+secret+"%", "%"+keyID+"%", "%"+secret+"%").Scan(&leaked); err != nil || leaked != 0 {
		t.Fatalf("the audit log holds the keys: %d %v", leaked, err)
	}
	if code, answer := try(admin, map[string]any{"targetKind": "local", "target": map[string]string{"path": "backups"}}); code != http.StatusBadRequest || !strings.Contains(fmt.Sprint(answer), "Use a full path, starting with /.") {
		t.Fatalf("a relative folder = %d %v", code, answer)
	}
	if code, _ := try(admin, map[string]any{"targetKind": "tape"}); code != http.StatusBadRequest {
		t.Fatalf("an unknown kind = %d", code)
	}
	if code, _ := try(reader, map[string]any{"targetKind": "local", "target": map[string]string{"path": folder}}); code != http.StatusForbidden {
		t.Fatalf("a reader tried a destination: %d", code)
	}
	var audits int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM audit_log WHERE action = 'backup.target.test'`).Scan(&audits); err != nil || audits == 0 {
		t.Fatalf("tries were not audited: %d %v", audits, err)
	}

	// An SFTP job whose server is pinned: the same server tried from its
	// form is held to the key its next run would insist on, and its keys
	// stand in for the blank ones.
	unreachable := map[string]any{"host": "127.0.0.1", "port": 1, "username": "ops", "path": "/srv/backups"}
	job, _ := fileBackupJob(t, s, admin, "pinned", map[string]any{"targetKind": "sftp", "target": unreachable,
		"secrets": map[string]string{"password": "fixture-password"}})
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	signer, _ := ssh.NewSignerFromKey(private)
	if err := s.modules.backupStore.PinHostKey(t.Context(), job.ID, signer.PublicKey()); err != nil {
		t.Fatal(err)
	}
	fingerprint := ssh.FingerprintSHA256(signer.PublicKey())
	code, answer := try(admin, map[string]any{"jobId": job.ID, "targetKind": "sftp", "target": unreachable})
	if code != http.StatusOK || answer["ok"] != false || answer["hostKeyFingerprint"] != fingerprint || !strings.HasPrefix(fmt.Sprint(answer["hostKey"]), "ssh-ed25519 ") {
		t.Fatalf("the same server = %d %v", code, answer)
	}
	if strings.Contains(fmt.Sprint(answer), "password or a private key") {
		t.Fatalf("the job's keys did not stand in: %v", answer)
	}
	if _, answer := try(admin, map[string]any{"jobId": job.ID, "targetKind": "sftp", "target": unreachable, "forgetHostKey": true}); answer["hostKey"] != nil {
		t.Fatalf("forgetting the key still tried with it: %v", answer)
	}
	other := map[string]any{"host": "127.0.0.2", "port": 1, "username": "ops", "path": "/srv/backups"}
	if _, answer := try(admin, map[string]any{"jobId": job.ID, "targetKind": "sftp", "target": other}); answer["hostKey"] != nil {
		t.Fatalf("another server was held to this one's key: %v", answer)
	}
	if code, _ := try(admin, map[string]any{"jobId": 999, "targetKind": "sftp", "target": unreachable}); code != http.StatusNotFound {
		t.Fatalf("an unknown job = %d", code)
	}
	// A key the form holds is the one tried.
	typed := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	if _, answer := try(admin, map[string]any{"targetKind": "sftp", "target": map[string]any{"host": "127.0.0.3", "port": 1, "username": "ops", "path": "/b", "hostKey": typed},
		"secrets": map[string]string{"password": "x"}}); answer["hostKeyFingerprint"] != fingerprint {
		t.Fatalf("a typed key = %v", answer)
	}
	saved, _ := s.modules.backupStore.Get(t.Context(), job.ID)
	if saved.Revision != job.Revision || saved.Target.HostKeyFingerprint != fingerprint {
		t.Fatalf("a try changed the job: %+v", saved)
	}

	// A job's own test answers the key itself as well as its fingerprint.
	response := admin.do(http.MethodPost, fmt.Sprintf("/api/v1/backups/%d/test", job.ID), "", nil)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"hostKey":"ssh-ed25519 `) {
		t.Fatalf("a job's test = %d %s", response.Code, response.Body.String())
	}
}

func TestABackupJobWritesWhereAnotherDoes(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "from-admin", auth.RoleAdmin)}
	from, _ := fileBackupJob(t, s, admin, "offsite", map[string]any{
		"targetKind": "b2", "target": map[string]any{"bucket": "fixture-bucket", "endpoint": "s3.us-west-004.backblazeb2.com"},
		"secrets": map[string]string{"accessKeyId": "fixture-key", "secretAccessKey": "fixture-secret"},
	})
	made, _ := fileBackupJob(t, s, admin, "second", map[string]any{"destinationFrom": from.ID,
		"secrets": map[string]string{"password": "ignored"}})
	keys, err := s.modules.backupStore.Secrets(t.Context(), made.ID)
	if made.TargetKind != backups.TargetB2 || made.Target.Bucket != "fixture-bucket" || !made.HasCredentials || err != nil ||
		keys.AccessKeyID != "fixture-key" || keys.SecretAccessKey != "fixture-secret" || keys.Password != "" || !made.Encrypt {
		t.Fatalf("created %+v with keys %+v %v", made, keys, err)
	}
	var detail string
	if err := s.Store.DB.QueryRow(`SELECT detail FROM audit_log WHERE action = 'backup.job.create' AND target = 'second'`).Scan(&detail); err != nil || !strings.Contains(detail, fmt.Sprintf(`"destinationFrom":%d`, from.ID)) {
		t.Fatalf("audit detail %q %v", detail, err)
	}

	// An edit takes it over a folder here.
	local, _ := fileBackupJob(t, s, admin, "local", nil)
	edit := requestForBackupJob(local)
	edit.DestinationFrom = from.ID
	encoded, _ := json.Marshal(edit)
	response := admin.do(http.MethodPut, fmt.Sprintf("/api/v1/backups/%d", local.ID), string(encoded), nil)
	if response.Code != http.StatusOK {
		t.Fatalf("edit = %d %s", response.Code, response.Body.String())
	}
	if edited := decodeBackupJob(t, response.Body.Bytes()); edited.TargetKind != backups.TargetB2 || !edited.HasCredentials {
		t.Fatalf("edited %+v", edited)
	}

	// A partner's destination is its pairing's, and an unknown job is not found.
	if _, err := s.Store.DB.Exec(`UPDATE backup_jobs SET peer = 'keeper' WHERE id = ?`, from.ID); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[int64]int{from.ID: http.StatusBadRequest, 999: http.StatusNotFound} {
		encoded, _ := json.Marshal(map[string]any{"name": fmt.Sprintf("from-%d", id), "sources": []string{s.Cfg.FileRoots[0]},
			"targetKind": "local", "target": map[string]string{"path": "/srv/x"}, "destinationFrom": id})
		response := admin.do(http.MethodPost, "/api/v1/backups/", string(encoded), nil)
		if response.Code != want || (id == from.ID && !strings.Contains(response.Body.String(), "a backup partner's destination belongs to its pairing in Just Hub")) {
			t.Fatalf("from %d = %d %s", id, response.Code, response.Body.String())
		}
	}

	// A host key sent with a new SFTP job is pinned as it is.
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	signer, _ := ssh.NewSignerFromKey(private)
	line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	pinned, _ := fileBackupJob(t, s, admin, "pinned-sftp", map[string]any{"targetKind": "sftp",
		"target":  map[string]any{"host": "backup.example.test", "username": "ops", "path": "/srv/b", "hostKey": line},
		"secrets": map[string]string{"password": "fixture-password"}})
	if pinned.Target.HostKey != line || pinned.Target.HostKeyFingerprint != ssh.FingerprintSHA256(signer.PublicKey()) {
		t.Fatalf("pinned %+v", pinned.Target)
	}
}

func TestBackupJobNamesAreDistinctAndShort(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "name-admin", auth.RoleAdmin)}
	job, _ := fileBackupJob(t, s, admin, "Nightly", nil)
	create := func(name string) (int, string) {
		encoded, _ := json.Marshal(map[string]any{"name": name, "sources": []string{s.Cfg.FileRoots[0] + "/n"},
			"targetKind": "local", "target": map[string]string{"path": filepath.Join(t.TempDir(), "out")}})
		response := admin.do(http.MethodPost, "/api/v1/backups/", string(encoded), nil)
		return response.Code, response.Body.String()
	}
	for name, want := range map[string]string{
		" nightly ":              "A backup called nightly already exists.",
		"Nightly":                "A backup called Nightly already exists.",
		strings.Repeat("n", 121): "A name is at most 120 characters.",
	} {
		if code, body := create(name); code != http.StatusBadRequest || !strings.Contains(body, want) {
			t.Fatalf("%q = %d %s", name, code, body)
		}
	}
	// Its own name is not another's.
	edit := requestForBackupJob(job)
	edit.Retention = 9
	encoded, _ := json.Marshal(edit)
	if response := admin.do(http.MethodPut, fmt.Sprintf("/api/v1/backups/%d", job.ID), string(encoded), nil); response.Code != http.StatusOK {
		t.Fatalf("edit keeping its name = %d %s", response.Code, response.Body.String())
	}
}

// ownEngine is a Docker daemon whose containers are the dashboard's own
// stack and a shop, each with a volume.
func ownEngine(t *testing.T, s *Server) {
	t.Helper()
	container := func(id, name, project, service, volume string) string {
		return fmt.Sprintf(`{"Id":%q,"Names":["/%s"],"Image":"img:1","ImageID":"sha256:x","Labels":{"com.docker.compose.project":%q,"com.docker.compose.service":%q},"State":"running","Status":"Up","Mounts":[{"Type":"volume","Name":%q,"Source":"/var/lib/docker/volumes/%s/_data","Destination":"/data","RW":true}]}`,
			id, name, project, service, volume, volume)
	}
	list := "[" + container("abcdef0123456789", "just-dashboard-caddy-1", "just-dashboard", "caddy", "caddy-data") + "," +
		container("0123456789abcdef", "shop", "shop", "web", "shop-data") + "]"
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := r.URL.Path
		if i := strings.Index(path, "/containers/"); i >= 0 {
			path = path[i:]
		} else if i := strings.Index(path, "/volumes"); i >= 0 {
			path = path[i:]
		}
		switch {
		case strings.HasSuffix(path, "/_ping"):
			w.Header().Set("API-Version", "1.47")
		case path == "/containers/json":
			_, _ = w.Write([]byte(list))
		case strings.HasPrefix(path, "/containers/") && strings.HasSuffix(path, "/json"):
			name := strings.TrimSuffix(strings.TrimPrefix(path, "/containers/"), "/json")
			_, _ = fmt.Fprintf(w, `{"Id":"%s","Name":"/%s","Image":"sha256:abc","Config":{"Image":"img:1"},"State":{"Status":"running","Running":true},"HostConfig":{},"NetworkSettings":{"Networks":{}},"Mounts":[]}`, name, name)
		case path == "/volumes":
			_, _ = w.Write([]byte(`{"Volumes":[{"Name":"caddy-data","Driver":"local","Mountpoint":"/var/lib/docker/volumes/caddy-data/_data"},{"Name":"shop-data","Driver":"local","Mountpoint":"/var/lib/docker/volumes/shop-data/_data"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"not here"}`))
		}
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close() })
}

func TestTheDashboardsOwnContainersAreNeverPaused(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "own-admin", auth.RoleAdmin)}
	ownEngine(t, s)
	create := func(name string, pause []string) (int, string) {
		encoded, _ := json.Marshal(map[string]any{"name": name, "sources": []string{filepath.Join(s.Cfg.FileRoots[0], name)},
			"targetKind": "local", "target": map[string]string{"path": filepath.Join(s.Cfg.FileRoots[0], name+"-out")}, "pauseContainers": pause})
		response := admin.do(http.MethodPost, "/api/v1/backups/", string(encoded), nil)
		return response.Code, response.Body.String()
	}
	for _, ref := range []string{"just-dashboard-caddy-1", "abcdef0123456789", "abcdef01"} {
		if code, body := create("own", []string{"shop", ref}); code != http.StatusBadRequest ||
			!strings.Contains(body, "just-dashboard-caddy-1 is one of the dashboard's own containers; pausing it would stop the dashboard that has to resume it.") {
			t.Fatalf("pausing %s = %d %s", ref, code, body)
		}
	}
	if code, body := create("shop", []string{"shop"}); code != http.StatusCreated {
		t.Fatalf("pausing the shop = %d %s", code, body)
	}

	// Nothing the report suggests pauses them.
	response := admin.do(http.MethodGet, "/api/v1/backups/resources", "", nil)
	var report backupResourceReport
	if err := json.Unmarshal(response.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, res := range report.Resources {
		switch res.ID {
		case "caddy-data":
			seen++
			if len(res.Suggest.PauseContainers) != 0 {
				t.Fatalf("the proxy's volume pauses %v", res.Suggest.PauseContainers)
			}
		case "shop-data":
			seen++
			if !slices.Equal(res.Suggest.PauseContainers, []string{"shop"}) {
				t.Fatalf("the shop's volume pauses %v", res.Suggest.PauseContainers)
			}
		}
	}
	if seen != 2 {
		t.Fatalf("volumes not listed: %+v", report)
	}

	// A run of a job saved before leaves the container running.
	pauser := &backupContainerPauser{docker: s.modules.docker, own: s.dashboardsOwnContainers}
	if _, err := pauser.PauseContainer(t.Context(), "just-dashboard-caddy-1", ""); err != backups.ErrOwnContainer {
		t.Fatalf("a run paused the proxy: %v", err)
	}

	// With Docker gone, a job that pauses nothing still saves.
	s.modules.docker = dockerx.New("tcp://127.0.0.1:1")
	if code, body := create("down", []string{"shop"}); code == http.StatusCreated {
		t.Fatalf("a pause saved unchecked: %d %s", code, body)
	}
	if code, body := create("down-plain", nil); code != http.StatusCreated {
		t.Fatalf("a job pausing nothing = %d %s", code, body)
	}
}

func TestAForgottenConnectionLeavesTheBackupsThatDumpedIt(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "forget-admin", auth.RoleAdmin)}
	connection := func(name, dsn string) int64 {
		sealed, err := s.Sealer.Seal(dsn)
		if err != nil {
			t.Fatal(err)
		}
		result, err := s.Store.DB.Exec(`INSERT INTO db_connections(name,driver,dsn_enc,created_at) VALUES(?,'postgres',?,1)`, name, sealed)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := result.LastInsertId()
		return id
	}
	shop := connection("shop", "postgres://fixture:fixture@127.0.0.1:1/shop")
	server := connection("pg-server", "postgres://fixture:fixture@127.0.0.1:1")

	// A connection to a server names nothing to dump, and is not offered.
	files, _ := fileBackupJob(t, s, admin, "files-and-shop", map[string]any{"databaseDumps": []int64{shop}})
	encoded, _ := json.Marshal(map[string]any{"name": "server", "targetKind": "local", "target": map[string]string{"path": filepath.Join(s.Cfg.FileRoots[0], "o")}, "databaseDumps": []int64{server}})
	if response := admin.do(http.MethodPost, "/api/v1/backups/", string(encoded), nil); response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "pg-server does not name a database, so there is nothing to dump.") {
		t.Fatalf("a server's dump = %d %s", response.Code, response.Body.String())
	}
	if response := admin.do(http.MethodPost, fmt.Sprintf("/api/v1/backups/%d/database-dumps", files.ID), fmt.Sprintf(`{"connectionId":%d}`, server), nil); response.Code != http.StatusBadRequest {
		t.Fatalf("a server's dump added = %d %s", response.Code, response.Body.String())
	}
	response := admin.do(http.MethodGet, "/api/v1/backups/resources", "", nil)
	if strings.Contains(response.Body.String(), `"pg-server"`) || !strings.Contains(response.Body.String(), `"shop"`) {
		t.Fatalf("resources: %s", response.Body.String())
	}

	encoded, _ = json.Marshal(map[string]any{"name": "only-shop", "targetKind": "local", "target": map[string]string{"path": filepath.Join(s.Cfg.FileRoots[0], "o")}, "databaseDumps": []int64{shop}})
	response = admin.do(http.MethodPost, "/api/v1/backups/", string(encoded), nil)
	if response.Code != http.StatusCreated {
		t.Fatalf("only-shop = %d %s", response.Code, response.Body.String())
	}
	only := decodeBackupJob(t, response.Body.Bytes())
	forgotten, err := s.forgetConnection(t.Context(), shop, "operator")
	if err != nil || !forgotten.removed {
		t.Fatal(err)
	}
	if !slices.Equal(forgotten.backupJobs, []string{"files-and-shop"}) || !slices.Equal(forgotten.backupJobsKept, []string{"only-shop"}) {
		t.Fatalf("forgotten %+v", forgotten)
	}
	if got, _ := s.modules.backupStore.Get(t.Context(), files.ID); len(got.DatabaseDumps) != 0 || got.Revision != files.Revision+1 {
		t.Fatalf("the job with files still dumps it: %+v", got)
	}
	kept, _ := s.modules.backupStore.Get(t.Context(), only.ID)
	if !slices.Equal(kept.DatabaseDumps, []int64{shop}) {
		t.Fatalf("the dump-only job lost what it was for: %+v", kept)
	}
	run, err := s.modules.backupRunner.Execute(t.Context(), only.ID, "test")
	if err != nil || !strings.Contains(run.Log, fmt.Sprintf("this backup dumps only database connection %d, which has been removed; give it something else to back up, or delete it", shop)) {
		t.Fatalf("run %+v %v", run, err)
	}
	// The edit that takes it off saves.
	edit := requestForBackupJob(kept)
	edit.DatabaseDumps = nil
	edit.Sources = []string{filepath.Join(s.Cfg.FileRoots[0], "x")}
	encoded, _ = json.Marshal(edit)
	if response := admin.do(http.MethodPut, fmt.Sprintf("/api/v1/backups/%d", only.ID), string(encoded), nil); response.Code != http.StatusOK {
		t.Fatalf("the edit taking it off = %d %s", response.Code, response.Body.String())
	}
}

// Two forgets of one connection at once: the row and the jobs' dumps go
// together, so one of them removes both and the other finds nothing, and each
// job's revision moves on once.
func TestBackupsForgettingAConnectionTwiceAtOnceChangesEachJobOnce(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "forget-twice", auth.RoleAdmin)}
	sealed, err := s.Sealer.Seal("postgres://fixture:fixture@127.0.0.1:1/shop")
	if err != nil {
		t.Fatal(err)
	}
	result, err := s.Store.DB.Exec(`INSERT INTO db_connections(name,driver,dsn_enc,created_at) VALUES('shop','postgres',?,1)`, sealed)
	if err != nil {
		t.Fatal(err)
	}
	shop, _ := result.LastInsertId()
	job, _ := fileBackupJob(t, s, admin, "files-and-shop", map[string]any{"databaseDumps": []int64{shop}})

	// A forget that cannot change the jobs removes nothing.
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER refuse_backup_edit BEFORE UPDATE ON backup_jobs BEGIN SELECT RAISE(ABORT, 'refused'); END`); err != nil {
		t.Fatal(err)
	}
	if forgotten, err := s.forgetConnection(t.Context(), shop, "operator"); err == nil || forgotten.removed {
		t.Fatalf("a forget whose jobs could not change = %+v %v", forgotten, err)
	}
	var left int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM db_connections WHERE id = ?`, shop).Scan(&left); err != nil || left != 1 {
		t.Fatalf("the connection went without its jobs' dumps: %d %v", left, err)
	}
	if _, err := s.Store.DB.Exec(`DROP TRIGGER refuse_backup_edit`); err != nil {
		t.Fatal(err)
	}

	answers := make(chan forgottenConnection, 2)
	failures := make(chan error, 2)
	for range 2 {
		go func() {
			forgotten, err := s.forgetConnection(t.Context(), shop, "operator")
			answers <- forgotten
			failures <- err
		}()
	}
	removed := 0
	for range 2 {
		if err := <-failures; err != nil {
			t.Fatal(err)
		}
		if forgotten := <-answers; forgotten.removed {
			removed++
			if !slices.Equal(forgotten.backupJobs, []string{"files-and-shop"}) {
				t.Fatalf("the forget that removed it named %v", forgotten.backupJobs)
			}
		} else if len(forgotten.backupJobs) != 0 {
			t.Fatalf("the forget that found nothing changed jobs: %v", forgotten.backupJobs)
		}
	}
	if removed != 1 {
		t.Fatalf("%d forgets removed the row", removed)
	}
	got, _ := s.modules.backupStore.Get(t.Context(), job.ID)
	if len(got.DatabaseDumps) != 0 || got.Revision != job.Revision+1 {
		t.Fatalf("job after two forgets: dumps %v revision %d, was %d", got.DatabaseDumps, got.Revision, job.Revision)
	}
}

func TestCoverageCountsWhatAJobLeavesOutAsNotCovered(t *testing.T) {
	res := backupResource{Kind: "volume", ID: "big", Paths: []string{"/var/lib/docker/volumes/big/_data"}, CoveredBy: []backupCoverer{}}
	coverResource(&res, []*backups.Job{{ID: 1, Name: "volumes", Sources: []string{"/var/lib/docker/volumes"},
		Excludes: []string{"/var/lib/docker/volumes/big"}, Enabled: true}})
	if res.Protected || len(res.CoveredBy) != 0 {
		t.Fatalf("an excluded volume was counted: %+v", res)
	}
	coverResource(&res, []*backups.Job{{ID: 2, Name: "volumes", Sources: []string{"/var/lib/docker/volumes"},
		Excludes: []string{"*.log"}, Enabled: true}})
	if !res.Configured || res.Protected {
		t.Fatalf("an unexcluded volume was not counted: %+v", res)
	}
}
