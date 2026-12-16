package store

// Install after the deployment columns exist. The fence is in SQLite so
// even a previous Dashboard binary cannot enqueue a run on partial data.
// The project remains undeployable across crashes. Once the job ends an
// operator can inspect, archive and delete it before attempting recovery.
const hubRestoreSchema = `
CREATE TABLE IF NOT EXISTS deploy_restore_holds (
  project_id     INTEGER PRIMARY KEY REFERENCES deploy_projects(id) ON DELETE CASCADE,
  environment_id INTEGER NOT NULL UNIQUE,
  command_id     TEXT NOT NULL,
  actor          TEXT NOT NULL,
  name           TEXT NOT NULL,
  variable_count INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS deploy_restore_no_run
BEFORE INSERT ON deploy_runs
WHEN EXISTS (SELECT 1 FROM deploy_restore_holds WHERE project_id=NEW.project_id)
BEGIN
  SELECT RAISE(ABORT, 'deployment awaits verified volume recovery');
END;
CREATE TRIGGER IF NOT EXISTS deploy_restore_keep_plan
BEFORE UPDATE OF project_id, desired_revision, live_release_id, slug, kind ON deploy_environments
WHEN EXISTS (SELECT 1 FROM deploy_restore_holds WHERE environment_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'deployment awaits verified volume recovery');
END;
CREATE TRIGGER IF NOT EXISTS deploy_restore_keep_project
BEFORE UPDATE OF name, archived_at ON deploy_projects
WHEN EXISTS (SELECT 1 FROM deploy_restore_holds h JOIN hub_link_jobs j ON j.command_id=h.command_id
             WHERE h.project_id=OLD.id AND j.state='running')
BEGIN
  SELECT RAISE(ABORT, 'verified volume recovery in progress');
END;
CREATE TRIGGER IF NOT EXISTS deploy_restore_keep_owner
BEFORE DELETE ON deploy_projects
WHEN EXISTS (SELECT 1 FROM deploy_restore_holds h JOIN hub_link_jobs j ON j.command_id=h.command_id
             WHERE h.project_id=OLD.id AND j.state='running')
BEGIN
  SELECT RAISE(ABORT, 'verified volume recovery in progress');
END;
`
