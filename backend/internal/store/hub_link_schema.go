package store

// Every command a linked Just Hub has delivered, kept so the same signed
// command cannot run twice. It is account_link_commands under another name:
// the hub link is a second instance of the same engine, and the two links
// never share a replay record, so one link's ids can never block the other's.
const hubLinkSchema = `
CREATE TABLE IF NOT EXISTS hub_link_commands (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  status      TEXT NOT NULL,
  finished_at INTEGER,
  error       TEXT NOT NULL DEFAULT '',
  issued_by   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_link_commands_received ON hub_link_commands(received_at);
-- The jobs a long kind of protocol 2 started (hub-link-protocol.md 7.5),
-- keyed by the command that started each. state is running, then succeeded
-- or failed; a job still running when the dashboard starts is settled by its
-- kind, or failed. resume is what the kind keeps to find its work again (a
-- detached run's id), never a secret. One job of a kind runs at a time, which
-- the partial index holds.
CREATE TABLE IF NOT EXISTS hub_link_jobs (
  command_id  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  server_id   TEXT NOT NULL,
  state       TEXT NOT NULL,
  phase       TEXT NOT NULL DEFAULT '',
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT NOT NULL DEFAULT '',
  data        TEXT NOT NULL DEFAULT '',
  resume      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_link_jobs_started ON hub_link_jobs(started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_link_jobs_running ON hub_link_jobs(kind) WHERE state = 'running';
`
