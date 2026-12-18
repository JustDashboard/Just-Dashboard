# Deployment backup coverage

The deployment gate collects writable top-level mounts, linked storage dependencies and the actual
merged Compose service mounts. Explicitly linked saved databases contribute their SQLite file or all
writable mounts of the matched local Docker database. Unresolved, external or ephemeral database storage
requires a supported native backup adapter and blocks a configured gate; an unrelated file archive
cannot silently satisfy a linked database dependency.
Compose normalization uses the release's source, ordered files and frozen runtime variables through
the Docker owner; normalized output is kept internal because it can contain secrets. Bind paths pass
through `files.Resolve`. Named volumes must inspect as local Docker volumes with a resolvable absolute
mountpoint, and are covered at the folder their files are always in (`gateVolumeFolder`): a plain
volume's mountpoint, a bind volume's bound folder. A job of a bind volume's mountpoint (what Back up…
made before it read the folder) no longer satisfies the gate; the job must take the folder or a parent.
Any volume whose folder the job does not take is named in the evidence with that folder and the way out
("persistent volume photos keeps its files in /srv/photos, which the backup job does not take; add that
folder to the job"), so an upgraded install's refusal says which volume and what to add; a bound folder outside the
allowed roots is named with its volume too.
A volume whose files are on a share, on another mount or with another driver blocks the gate rather
than counting a job of its empty mountpoint, and the evidence's detail names the volume, where its
files are and what can be done ("persistent volume media keeps its files on a network share, which no
backup job here can cover; remove the backup policy or keep its files in a folder on this server"),
whole on the hover of the project's Databases & backups evidence card, whose line cuts it. A tmpfs or ramfs volume of the application's own is memory and
is passed over, as Compose's own `tmpfs` mounts are. A linked database's data on such a volume (memory,
a share, another mount or driver) is not: like a database on a tmpfs mount it requires the
connection's native dump, and the detail says so (`deployment_backup_gate_volume_test.go`). Unknown,
anonymous or unresolved sources block the gate rather than disappearing from coverage.

Backups persist `manifest_json` on each successful run with a version, resolved source paths, disjoint
archive roots, exclusions, original destination and SHA-256 digest; since 0.8.2 also the archive's size,
its origin (install, host, job, run) and which sources are Docker volumes, with the manifest written
beside the archive at the destination for another server to import. The migration is additive; old runs
with no manifest remain listable/restorable but cannot satisfy the coverage gate. The gate checks both
the current job and the completed run: editing a job cannot make an old artifact cover new data. An
imported job and its runs ([importing](../backend/git-backups-users.md#importing-what-a-destination-holds))
are another server's: they cover nothing in the coverage report, and their dumps never answer when a
connection here was last dumped, since the connection ids they record are that server's.

The [coverage report on Backups](../backend/git-backups-users.md#backups) separates the current
configuration (`coverResource`) from retained manifest evidence (`Store.ReadCoverage`). It shows
the latest matching archive and restore test for each covering job and counts only current scheduled
copies. Project Storage compares the observed backup job's `lastRunId` with the volume's
`runId` before applying the policy's freshness verdict. A different or unknown run leaves the
volume unconfirmed. The report does not fetch archives. The gate below independently verifies the required data in the
actual archive and applies the deployment's own freshness and restore policies.

Full persistent-data coverage rejects any exclusion filter. Every requested path must be under a recorded
source and present in the verified tar archive. Checking actual entries prevents a directory created after
the backup from being considered covered merely because its parent was backed up. Missing, incomplete,
corrupt or filtered artifacts fail closed. Archive readers pin retention and validate the artifact before
using it; remote retrieval and retention use the original recorded destination after job edits.

Each source restores under its `source-NNNN` root. This avoids collisions between named volumes whose
physical directories are both called `_data`. A failed walk/read or a file changed during copying makes
the run fail; partial archives cannot be reported as complete coverage.

Coverage is not application consistency. Filesystem archives of running databases do not prove a
recoverable transaction boundary. Jobs capture explicitly selected SQLite files through the Databases
owner's native snapshot, and they capture **native dumps of saved database connections**
(`backup_jobs.database_dumps`, additive): every run asks the Databases owner (`backupDatabaseDumper`,
which opens the sealed DSN like every Databases route and calls `dbx.Dump`) for `pg_dump`,
`mysqldump`, `mongodump` or the built-in driver dump of each connection — for Redis always the built-in
one, gzipped JSON Lines of each key's `DUMP` payload, which only the dashboard restores and which is not an
RDB file — stores the
file under `database-NNNN/<file>` beside the `source-NNNN` trees, and records
`manifest.databaseDumps` (connection, engine, database, method, file, archive path, SHA-256, bytes).
A failed dump fails the run; a runner without the dump owner fails rather than pretending. The
deployment gate accepts a native dump as coverage for a linked database (`Manifest.CoversDatabase`
plus `Runner.VerifyDatabaseCoverage`, which checks the archived entry and its recorded size) before
falling back to the engine's files; a run taken before the dump was configured cannot satisfy it.
`POST /backups/runs/{runID}/restore-database` (destructive capability, ordinary confirmation,
audited) extracts one recorded dump bounded by its manifest size, verifies its digest
and hands it to the Databases owner; naming another database on the same server is the restore drill.
`JD_DEPLOY_LIVE=1 go test ./internal/api -run TestLiveBackupDumpsAndRestoresAPostgresDatabase` provisions
a real PostgreSQL server, dumps a canary row, deletes it live and restores it into a drill database.
Jobs can also run an isolated application checker against the exact artifact. The gate accepts only
persisted, matching application/schema/canary evidence with completed cleanup. Multi-container recovery
remains pending for F02. Never infer restore success from archive existence, checksum validity, or
source coverage alone. See [application restore verification](restore-verification.md) for
configuration, isolation and limits.

A project's Databases settings reads the same `databaseDumps` the gate reads and says before a
deployment what the gate would otherwise say during one: a declared job that takes no native dump of a
linked database is named there, with the fallback to that database's files spelled out and one press
to add the dump. The press uses `POST /backups/{id}/database-dumps` with only `connectionId`.
The Backups owner validates the connection and adds it to the latest list with a revision precondition
and bounded retry, preserving concurrent retention, schedule, source, recovery and destination edits.
Already-present connections are idempotent, and deleted/unavailable connections or a malformed stored
dump-list JSON value are refused. The helper never sends destination credentials or a full job
definition. Full dashboard job edits use `expectedRevision` and retain their draft on
`409 backup_job_conflict`; schedule pauses also advance
the job revision. See [backup editing](../backend/git-backups-users.md#backup-form-inputs-and-host-account-access)
for the conflict review and legacy-client contract. This is a reading of the job, not a second gate:
the refusal remains the activation step's.

Tests cover omitted binds/named volumes, changed job definitions, colliding basenames, corrupt artifacts,
filters and original destinations. The opt-in `TestLiveDeploymentComposeStorageUsesMergedMountsAndFrozenVariables`
uses the real Compose parser to verify merged mounts and frozen interpolation.
