package store

import (
	"strings"
	"testing"
)

func TestRecoveryReservationSurvivesReopen(t *testing.T) {
	dir := t.TempDir()
	first, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	_, err = first.DB.Exec(`
		INSERT INTO deploy_projects(id,name,repo_path,hook_secret,hook_id,created_at) VALUES(1,'shop','/srv/app','sealed','first',1);
		INSERT INTO deploy_environments(id,project_id,name,slug,created_at,updated_at) VALUES(2,1,'Production','production',1,1);
		INSERT INTO hub_link_jobs(command_id,kind,server_id,state,started_at) VALUES('restore','project.restore','keeper','running',1);
		INSERT INTO deploy_restore_holds(project_id,environment_id,command_id,actor,name,variable_count) VALUES(1,2,'restore','hub:home','shop',0);
	`)
	if err != nil {
		first.Close()
		t.Fatal(err)
	}
	if err = first.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	// The previous Dashboard cannot read the job and will mark it failed.
	// Neither that failure nor eventual job pruning admits a deployment.
	for _, step := range []string{"SELECT 1", "UPDATE hub_link_jobs SET state='failed'", "DELETE FROM hub_link_jobs"} {
		if _, err := st.DB.Exec(step); err != nil {
			t.Fatal(err)
		}
		if _, err := st.DB.Exec("INSERT INTO deploy_runs(project_id,started_at,status) VALUES(1,1,'running')"); err == nil || !strings.Contains(err.Error(), "awaits verified volume recovery") {
			t.Fatalf("unprotected after %q: %v", step, err)
		}
	}
	if _, err := st.DB.Exec(`
		DELETE FROM deploy_projects WHERE id=1;
		INSERT INTO deploy_projects(id,name,repo_path,hook_secret,hook_id,created_at) VALUES(3,'shop','/srv/app','sealed','next',2);
		INSERT INTO deploy_runs(project_id,started_at,status) VALUES(3,2,'running');
	`); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := st.DB.QueryRow("SELECT COUNT(*) FROM deploy_restore_holds").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("abandoned reservations=%d err=%v", remaining, err)
	}
}
