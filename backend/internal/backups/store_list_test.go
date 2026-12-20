package backups

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// Count statements at the SQLite connection, including queries issued by a
// helper while assembling a job. Keep the counter local to this store.
type listConnector struct {
	source  driver.Driver
	path    string
	queries atomic.Int64
}

func (c *listConnector) Driver() driver.Driver { return c.source }
func (c *listConnector) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.source.Open(c.path)
	if err != nil {
		return nil, err
	}
	return &listConn{conn, conn.(driver.ConnBeginTx), &c.queries}, nil
}

type listConn struct {
	driver.Conn
	driver.ConnBeginTx
	queries *atomic.Int64
}

func (c *listConn) Prepare(query string) (driver.Stmt, error) {
	c.queries.Add(1)
	return c.Conn.Prepare(query)
}

func TestListBatchesHistoryAndCronReadsOnlySchedules(t *testing.T) {
	dir := t.TempDir()
	st, err := storetest.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.DB.Exec(`
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<250)
		INSERT INTO backup_jobs(name, sources, target_kind, created_at, schedule)
			SELECT printf('job-%03d',i),'[]','local',1,'@daily' FROM n;
		INSERT INTO backup_runs(job_id, started_at, status, artifact, size_bytes)
			SELECT id, 2, 'success', 'archive', id FROM backup_jobs;`); err != nil {
		t.Fatal(err)
	}
	count := &listConnector{source: st.DB.Driver(), path: filepath.Join(dir, store.DatabaseFile)}
	db := sql.OpenDB(count)
	defer db.Close()
	db.SetMaxOpenConns(1)
	s := NewStore(&store.Store{DB: db}, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	jobs, err := s.List(ctx)
	if err != nil || len(jobs) != 250 || count.queries.Load() != 2 {
		t.Fatalf("list: jobs=%d statements=%d err=%v", len(jobs), count.queries.Load(), err)
	}
	for _, job := range jobs {
		if job.LastRun == nil || job.LastRun.JobID != job.ID || job.Stored.Bytes != job.ID || job.Stored.Runs != 1 {
			t.Fatalf("wrong history for %s: %+v", job.Name, job)
		}
	}
	if _, err := st.DB.Exec(`DROP TABLE backup_runs`); err != nil {
		t.Fatal(err)
	}
	count.queries.Store(0)
	schedules, err := s.schedules(ctx)
	if err != nil || len(schedules) != len(jobs) || count.queries.Load() != 1 {
		t.Fatalf("schedules: jobs=%d statements=%d err=%v", len(schedules), count.queries.Load(), err)
	}
}

func TestListPreservesLastRunAndRetainedArtifacts(t *testing.T) {
	s, job := jobUpdateFixture(t)
	storetest.OneConnection(s.st)
	if _, err := s.st.DB.Exec(`
		INSERT INTO backup_jobs(id,name,sources,target_kind,created_at,imported,origin_json)
		VALUES(2,'absent','[]','local',1,0,''),(3,'imported','[]','local',1,1,'{"host":"archive-source"}');
		INSERT INTO backup_runs(id,job_id,started_at,ended_at,status,artifact,size_bytes,manifest_json)
		VALUES(1,1,10,12,'success','first',9,'malformed old manifest'),
			(2,1,20,21,'success','second',17,'{}'),
			(3,1,25,26,'success','',100,'{}'),
			(4,1,25,28,'failed','partial',50,'{"version":1,"complete":false}'),
			(5,1,15,16,'failed','',0,'{}'),
			(6,3,30,31,'success','other',31,'{}');
		UPDATE backup_runs SET trigger='hub_link',log='last log',hub_command_id='command',hub_server_id='server' WHERE id=4;
		UPDATE backup_runs SET imported=1,local_copy='/copy' WHERE id=6;
		INSERT INTO backup_restore_tests(run_id,state,owner_key,workspace,record_json)
		VALUES(4,'failed','','','malformed old evidence'),(4,'passed','','','{"state":"passed"}');`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	jobs, err := s.List(ctx)
	if err != nil || len(jobs) != 3 {
		t.Fatalf("list: %v, %v", jobs, err)
	}
	empty, imported, nightly := jobs[0], jobs[1], jobs[2]
	if empty.Name != "absent" || empty.LastRun != nil || empty.LastSuccessAt != nil || empty.Stored != (StoredSummary{}) {
		t.Fatalf("empty job: %+v", empty)
	}
	if !imported.Imported || imported.Origin.Host != "archive-source" || !imported.LastRun.Imported ||
		imported.LastRun.LocalCopy != "/copy" || imported.Stored.Bytes != 31 {
		t.Fatalf("imported job: %+v", imported)
	}
	if nightly.ID != job.ID || !nightly.HasCredentials || nightly.Stored != (StoredSummary{Runs: 2, Bytes: 26}) ||
		nightly.LastSuccessAt == nil || nightly.LastSuccessAt.Unix() != 20 {
		t.Fatalf("retained summary: %+v", nightly)
	}
	last, err := s.LastRun(ctx, job.ID)
	if err != nil || last.ID != 4 || last.Duration != "3s" || last.RestoreVerification.State != "passed" ||
		!reflect.DeepEqual(nightly.LastRun, last) {
		t.Fatalf("list run=%+v, last run=%+v, %v", nightly.LastRun, last, err)
	}
	if _, err := s.st.DB.Exec(`UPDATE backup_runs SET manifest_json='broken' WHERE id=4`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.List(ctx); err == nil {
		t.Fatal("a malformed newest manifest was silently discarded")
	}
	if _, err := s.Get(ctx, imported.ID); err != nil {
		t.Fatalf("one job read another job's broken manifest: %v", err)
	}
}

// The response includes history. A refusal to build it after updating the
// row must leave the original definition intact, safe for a later save.
func TestJobPublicationRollsBackIfTheAnswerCannotBeRead(t *testing.T) {
	s, job := jobUpdateFixture(t)
	if _, err := s.st.DB.Exec(`CREATE TRIGGER break_answer AFTER UPDATE ON backup_jobs
		BEGIN INSERT INTO backup_runs(job_id,started_at,status,manifest_json)
		VALUES(NEW.id,1,'failed','malformed'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetEnabled(t.Context(), job.ID, false); err == nil {
		t.Fatal("accepted a save whose response could not be read")
	}
	saved, err := s.Get(t.Context(), job.ID)
	if err != nil || !saved.Enabled || saved.Revision != job.Revision || saved.LastRun != nil {
		t.Fatalf("a refused save changed the schedule: %+v, %v", saved, err)
	}
}

func TestRecentRunsBoundsEachJobAndPreservesRunOrder(t *testing.T) {
	s, job := jobUpdateFixture(t)
	storetest.OneConnection(s.st)
	if _, err := s.st.DB.Exec(`
        INSERT INTO backup_jobs(name,sources,target_kind,created_at) VALUES ('another','[]','local',1);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20)
        INSERT INTO backup_runs(job_id,started_at,status,size_bytes,log,manifest_json)
        SELECT id,i/3,CASE WHEN i=20 THEN 'failed' ELSE 'success' END,i,'private','broken'
        FROM backup_jobs CROSS JOIN n;`); err != nil {
		t.Fatal(err)
	}
	runs, err := s.RecentRuns(t.Context())
	if err != nil || len(runs) != 2 || len(runs[job.ID]) != 14 {
		t.Fatalf("runs=%v err=%v", runs, err)
	}
	for owner, strip := range runs {
		if len(strip) != 14 || strip[0].Status != StatusFailed {
			t.Fatalf("wrong strip for %d: %+v", owner, strip)
		}
		for i, mark := range strip {
			if mark.SizeBytes != int64(20-i) || mark.StartedAt.Unix() != int64((20-i)/3) {
				t.Fatalf("job %d run %d: %+v", owner, i, mark)
			}
		}
	}
}
