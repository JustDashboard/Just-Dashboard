package store

// tailnetShareSchema holds the container ports shared on the tailnet from the
// Docker pages (internal/tailnetshare). Kept apart from `schema` so the block
// is read in one place; it is concatenated into `schema`, so the same rules
// hold: CREATE ... IF NOT EXISTS only, and a column this table gains after it
// has shipped goes into addedColumns.
const tailnetShareSchema = `
-- One shared port. port is the tailnet port tailscale serve publishes, from
-- the dashboard's share range, and the loopback port the share's front
-- answers on; upstream_port is the container's loopback publication the
-- front forwards to. follow_key names the container across its restarts and
-- releases (a deployment's environment, a Compose service, or its name) and
-- container_port the port inside it, so a container that comes back on
-- another loopback port is followed there and one that is gone is taken off
-- the tailnet rather than left pointing at a port something else may take.
-- container_id and container_name are the container last followed, for the
-- pages. published is whether tailscale serves the port now; last_error is
-- why it does not, when it should.
CREATE TABLE IF NOT EXISTS tailnet_shares (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  port           INTEGER NOT NULL UNIQUE,
  upstream_port  INTEGER NOT NULL,
  follow_key     TEXT NOT NULL,
  container_port INTEGER NOT NULL,
  container_id   TEXT NOT NULL DEFAULT '',
  container_name TEXT NOT NULL DEFAULT '',
  url            TEXT NOT NULL DEFAULT '',
  published      INTEGER NOT NULL DEFAULT 0,
  last_error     TEXT NOT NULL DEFAULT '',
  created_by     TEXT NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE(follow_key, container_port)
);
`
