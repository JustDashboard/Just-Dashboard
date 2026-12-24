package api

import (
	"database/sql"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// A database a backup job dumps every night is backed up, though nothing is
// in its dump directory: the fleet and the connection's own summary say when
// it was last backed up by the newer of the directory's newest dump and the
// newest successful job run that holds the connection's dump. Either alone
// was wrong one way or the other, and a reader sees the same answer.
func TestFleetLastBackupIsTheNewerOfADumpAndABackupJobRun(t *testing.T) {
	h := newConnHarness(t)
	reader := h.as(auth.RoleReadOnly)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	ids := map[string]int64{}
	for _, name := range []string{"shop", "crm", "logs", "notes"} {
		path := filepath.Join(h.s.Cfg.FileRoots[0], name+".db")
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`CREATE TABLE rows (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO rows(body) VALUES ('one')`); err != nil {
			t.Fatal(err)
		}
		db.Close()
		ids[name] = h.add(name, dbx.DriverSQLite, path)
	}
	// crm was dumped by hand before the job last ran, logs after it.
	dumpedAt := map[string]time.Time{"crm": now.Add(-30 * time.Hour), "logs": now.Add(-time.Hour)}
	for name, at := range dumpedAt {
		dir := h.s.dbDumpDir(name)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, name+"-by-hand.sql")
		if err := os.WriteFile(file, []byte("CREATE TABLE rows (id INTEGER PRIMARY KEY, body TEXT);\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(file, at, at); err != nil {
			t.Fatal(err)
		}
	}

	job, err := h.s.modules.backupStore.Create(ctx, &backups.Job{
		Name: "nightly", DatabaseDumps: []int64{ids["shop"], ids["crm"], ids["logs"]},
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(h.s.Cfg.FileRoots[0], "archives")},
		Schedule: "0 3 * * *", Enabled: true,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	run, err := h.s.modules.backupRunner.Execute(ctx, job.ID, "schedule")
	if err != nil || run.Status != backups.StatusSuccess {
		t.Fatalf("the job's run = %+v, %v", run, err)
	}
	jobRanAt := now.Add(-10 * time.Hour)
	if _, err := h.s.Store.DB.Exec(`UPDATE backup_runs SET started_at = ? WHERE id = ?`, jobRanAt.Unix(), run.ID); err != nil {
		t.Fatal(err)
	}
	// A later run that failed backs up nothing.
	if _, err := h.s.Store.DB.Exec(`INSERT INTO backup_runs(job_id, started_at, status, manifest_json) VALUES(?,?,?,?)`,
		job.ID, now.Add(-2*time.Hour).Unix(), string(backups.StatusFailed), `{"databaseDumps":[]}`); err != nil {
		t.Fatal(err)
	}

	logsDumpedAt := dumpedAt["logs"]
	want := map[string]*time.Time{"shop": &jobRanAt, "crm": &jobRanAt, "logs": &logsDumpedAt, "notes": nil}
	same := func(got, want *time.Time) bool {
		return (got == nil) == (want == nil) && (got == nil || got.Equal(*want))
	}

	fleet := readJSON[struct {
		Connections []struct {
			Name       string     `json:"name"`
			LastBackup *time.Time `json:"lastBackup"`
		} `json:"connections"`
	}](t, do(t, reader, http.MethodGet, "/databases/fleet", ""))
	if len(fleet.Connections) != len(want) {
		t.Fatalf("fleet = %+v", fleet.Connections)
	}
	for _, entry := range fleet.Connections {
		if !same(entry.LastBackup, want[entry.Name]) {
			t.Errorf("fleet: %s last backed up %v, want %v", entry.Name, entry.LastBackup, want[entry.Name])
		}
	}
	for name, id := range ids {
		summary := readJSON[struct {
			LastBackup *time.Time `json:"lastBackup"`
		}](t, do(t, reader, http.MethodGet, pathf("/databases/%d", id), ""))
		if !same(summary.LastBackup, want[name]) {
			t.Errorf("summary: %s last backed up %v, want %v", name, summary.LastBackup, want[name])
		}
	}
}

func TestReadFleetRowsBoundsProbesWithoutWaitingOnOneSlowServer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var finished [9]atomic.Bool
		release := make(chan struct{})
		go readFleetRows(len(finished), 4, func(i int) {
			if i == 0 {
				<-release
			} else {
				time.Sleep(time.Second)
			}
			finished[i].Store(true)
		})
		synctest.Wait()
		time.Sleep(time.Second)
		synctest.Wait()
		for i := range finished {
			if finished[i].Load() != (i > 0 && i <= 3) {
				t.Fatalf("unexpected completion state of probe %d after the first second", i)
			}
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		for i := range finished {
			if finished[i].Load() != (i > 0) {
				t.Fatalf("unexpected completion state of probe %d with one slow server", i)
			}
		}
		close(release)
		synctest.Wait()
		if !finished[0].Load() {
			t.Fatal("the slow server was skipped")
		}
	})
}

func TestTopologyProbesSerializeTheSameEngineAcrossAddresses(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		conns := []*dbConnection{
			{Driver: dbx.DriverRedis, Host: "127.0.0.1", Port: "16379", Database: "0"},
			{Driver: dbx.DriverRedis, Host: "localhost", Port: "16379", Database: "1"},
			{Driver: dbx.DriverRedis, Host: "[::1]", Port: "16379"},
			{Driver: dbx.DriverRedis, Host: "172.20.0.2", Port: "6379"},
			{Driver: dbx.DriverRedis, Host: "shop-cache", Port: "6379"},
			{Driver: dbx.DriverRedis, Host: "cache", Port: "6379"},
			{Driver: dbx.DriverRedis, Host: "db.example", Port: "6379"},
			{Driver: dbx.DriverRedis, Host: "DB.EXAMPLE.", Port: "6379", Database: "1"},
			{Driver: dbx.DriverRedis, Host: "db.example", Port: "6380"},
			{Driver: dbx.DriverPostgres, Host: "db.example", Port: "6379"},
			{Driver: dbx.DriverSQLite},
		}
		server := &dbServer{port: 6379, container: &dockerx.Container{
			ID: "redis-id", Name: "shop-cache", ComposeSvc: "cache",
			Ports: []dockerx.Port{{PrivatePort: 6379, PublicPort: 16379, IP: "0.0.0.0"}},
		}}
		book := topoAddresses(conns[0], &dbx.ConnInfo{Host: conns[0].Host}, 16379, server,
			[]string{"172.20.0.2"}, []string{"127.0.0.1", "localhost"})
		aliases := topologyAliases{}
		aliases.add(dbx.DriverRedis, server.container.ID, book)
		began := make(chan int, len(conns))
		release := make(chan struct{})
		go aliases.readSessions(conns, func(i int) {
			began <- i
			<-release
		})
		synctest.Wait()
		first := map[int]bool{}
		for len(began) != 0 {
			first[<-began] = true
		}
		close(release)
		synctest.Wait()
		if len(first) != 4 || !first[0] || !first[6] || !first[8] || !first[9] {
			t.Fatalf("concurrent probes = %v, want only the first on each engine", first)
		}
		next := 1
		for len(began) != 0 {
			i := <-began
			if i == 7 {
				first[i] = true
				continue
			}
			if i != next {
				t.Fatalf("probe %d started while waiting for database %d", i, next)
			}
			next++
		}
		if next != 6 || !first[7] {
			t.Fatal("a connection lost its own session check")
		}
	})
}
