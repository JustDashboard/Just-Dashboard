# Application restore verification

Backups can extract an exact recorded artifact into private temporary storage and run a pinned
application checker against the restored files. This gives deployment restore policies a usable
evidence path. It proves the checks that application performed for that artifact and schema; it
does not make all filesystem archives transactionally consistent or prove every application record.

## Configuration and operator flow

Open **Backups → New job/Edit → Consistency and recovery checks**. A recovery plan contains:

- An immutable local image ID (`sha256:…`) or repository digest (`registry/app@sha256:…`). The image
  must already be retained or pulled on this server. The checker runs its resolved image ID.
- A checker executable and explicit arguments, entered one per line. It runs inside that image.
- The expected application schema version and canary output. Only the output's SHA-256 fingerprint
  is persisted; leading/trailing whitespace is ignored. Output must be nonempty and under 64 KiB.
- An optional automatic check after each successful backup. The API also accepts `timeoutSeconds`
  (1–300, default 60) and `maxBytes` (up to 1 TiB, default 16 GiB) for larger checks.

The application must supply a checker that opens its restored data, checks the actual schema and
canary record through its usual data access code, prints the expected result, and exits zero. A
command that merely prints a constant does not establish recovery. `JD_RESTORE_SCHEMA_VERSION`
contains the configured schema expectation. `JD_RESTORE_ROOT=/restore` points to the restored data;
sources retain their manifest namespaces (`/restore/source-0001`, `/restore/source-0002`, etc.).
See the [SQLite fixture's shared application/checker code](../../../backend/internal/api/testdata/sqlite-recovery/app.py).

Run **Verify restore** in backup history to test an existing artifact. Status and cleanup results
appear with that run; Log includes the check ID, schema and actual application image ID. A failed
check can be retried. The session/API must have `system.admin`. This operation creates and removes
its own temporary copy; the existing destination restore still uses the destructive route and ordinary
confirmation because it overwrites operator-selected data. A run imported from another server's
archives is verified the same way, against the recovery check its job carried when the archive was
taken (the import takes it from the archive's manifest, validated), reading the archive from the
destination it was imported from ([importing](../backend/git-backups-users.md#importing-what-a-destination-holds)).

One restore test runs at a time on a server, whoever starts it. One refused because another holds the place is
`backups.ErrRestoreTestRunning` ("a restore test is already running on this server", still `ErrAlreadyRunning` to
`errors.Is`): **Verify restore** answers `409 already_running` with that sentence; a deployment whose policy needs a
fresh test fails its backup gate saying a restore test was already running (`deploy.ErrRestoreTestBusy`), not that
the test did not pass; and the automatic test after a run is not run, the run's log ending with a `SKIPPED:` line
that says so (the next run or **Verify restore** tests it). Its record keeps who did (`trigger`:
`manual` from **Verify restore**, `automatic` after a run, `deployment` for a restore policy, `hub_link` for
Just Hub), and the run shows it as **Started by**. A linked Just Hub with **Test that backups restore** on asks
for one with the hub link's `backup.verify`, which tests the job's newest successful run through this same code,
under a 2-hour limit rather than the page's request time
([hub link protocol 7.9.4](../backend/hub-link-protocol.md)). A test a restart cut short is recorded as failed
and `interrupted`; it is never resumed. The next start removes what it left: its workspace and container by the
record's owner key, and the `read-*` folder in staging an archive from a remote destination was fetched into
(`Runner.removeStaleReads`, which takes only folders older than the process, so a restore of this one is never
touched).

Staging is on the disk that holds the dashboard's database, so a restore test always leaves 1 GiB or 5% of that
filesystem free, whichever is larger (`keepStagingRoom` in `backups/recovery.go`): it is refused with
`ErrNoSpace` before an archive is fetched from a remote destination (room for its recorded size, or the plan's
`maxBytes` when unknown) and before it is copied and unpacked (room for twice its size), and stopped while unpacking
when a file would leave less, recorded as `failed` with `noSpace` and its sentence. A person's **Verify restore**
shows the refusal's sentence; Just Hub's `backup.verify` reports both as a job that could not run. Neither is read
as a failed backup elsewhere: a deployment's backup gate fails saying staging is short of free space
(`deploy.ErrRestoreTestNoSpace`), and an automatic test after a run ends the run's log with a `SKIPPED:` line saying
to free some and use **Verify restore**. The free and total bytes are held at the largest int64 (`fsBytes`), so a
filesystem that reports a vast block count does not wrap to a negative free space.

The recovery image runs on Docker, so a test with no Docker to run on is not a failed backup either. The runner
asks the checker's `RecoveryReachable` (the Docker owner pings the daemon) before anything is fetched or recorded,
and refuses with `ErrRuntimeUnreachable` when it does not answer; when the application check fails it asks again,
and a daemon that has stopped answering records the test with `unreachable` and "the restore test stopped: Docker
stopped answering" (`cleanup_failed` too when its clean-up could not run, finished at the next start or test).
A check that passed and a clean-up that then failed are asked about the same way. Just Hub's `backup.verify`
reports these as a job that could not run and its `backupJobs` says `couldNotRun`, as for `noSpace` and an
interrupted test (`RestoreVerification.CouldNotRun`); the Backups page shows them as **could not run** rather than
a failure; a deployment's backup gate fails saying Docker does not answer (`deploy.ErrRestoreTestUnreachable`);
and an automatic test after a run ends the run's log with a `SKIPPED:` line saying Docker does not answer. Only a
test cut short by a restart is marked `interrupted`: one that had ended and left only its clean-up keeps its
verdict, sentence and end time when the clean-up is finished.

Deployments with **Require restore evidence** first check coverage and artifact integrity, then
reuse a matching successful check or execute the job's configured checker. Missing configuration,
corruption, incompatible schema, wrong canary, command failure or incomplete cleanup blocks activation.
Backup success and recovery verification remain separate statuses: a usable archive is retained even
when its application check fails. Gate evidence includes the exact restore-test ID, image and schema.

## Isolation, persistence and cleanup

Backups pins retention while reading, copies and re-hashes the archive into private staging, and
extracts without accepting skipped unsafe entries. An encrypted archive is copied and re-hashed as it is
stored and decrypted only while it is extracted, so the workspace never holds a second plaintext copy of
it; the evidence's artifact digest is the ciphertext's
([archive encryption](../backend/git-backups-users.md#archive-encryption)). Verification extraction limits entries to 200,000,
enforces the configured byte limit and reserves 256 MiB of free space before each file. File ownership
is restored when running as root, so a non-root image can access its own data. Source paths and local
artifacts continue through the file resolver. Staging must be outside the capture or explicitly excluded.
Manual and automatic restore tests accept the suggested dashboard job's exact exclusions when
both the job and archive cover only the local dashboard directory and the manifest records
all required database snapshots. Deployment gates, hub checks, imports and moves still require
an unfiltered archive. The usual pinned image, canary, digest, extraction and cleanup checks apply.

The Docker owner runs one disposable container with only the restored directory bound at `/restore`.
It supplies no deployment variables or database credentials, publishes no ports, and uses
[`network none`](https://docs.docker.com/engine/network/drivers/none/). The checker has a 512 MiB memory
limit, one CPU and 128 PIDs. The image's own environment and restored files still belong to that
application; operators choose and retain the checker image. No request-built host shell is added.

The additive `backup_restore_tests` table records artifact SHA-256, full manifest digest, recovery-plan
digest, actual image ID, schema, canary-output digest, timing, extraction counts and cleanup state.
Private workspace paths and ownership keys are not returned. The job's `recovery_json` and `sqlite_paths`
columns have additive defaults. Older jobs remain ordinary filesystem backups and old manifest-less
archives cannot acquire verified coverage.

Cleanup matches the recorded restore-test ID and random ownership label, removes only those containers
and their anonymous volumes, then deletes the owned workspace. A cleanup failure is never accepted as
a passed check. Passing requires the image and canary checks to finish successfully. If the checker
panics, successful cleanup still leaves a failed check. The finished archive keeps its own status
and an interrupted Hub worker issues no receipt. Startup or a later retry cleans interrupted checks
and records them as failed. Evidence survives request cancellation. Jobs and retention cannot
discard an active or cleanup-pending check's ownership records. A fresh server marks unfinished archive
runs failed before scheduling new work; it cannot resume a partial archive as successful.

## SQLite consistency and current limits

`sqlitePaths` lists regular database files inside the job's sources. Backups asks the Databases owner
for a native `VACUUM INTO` snapshot before archiving. The snapshot replaces that database's bytes in
the archive, and its live `-wal`, `-shm` and `-journal` sidecars are omitted. The immutable manifest records
the source, method and snapshot digest. Missing, excluded or failed snapshots make the backup fail.
The protocol produces a transactionally consistent SQLite copy, as described in
[SQLite's VACUUM INTO contract](https://www.sqlite.org/lang_vacuum.html#vacuum_with_an_into_clause).

Each SQLite file has its own transaction boundary; several databases and arbitrary files are not one
atomic application snapshot. SQLite warns that VACUUM can change implicit ROWIDs in tables without an
explicit INTEGER PRIMARY KEY. Applications depending on those identities need a suitable alternative
capture protocol. Other files retain ordinary filesystem capture and its changed-file refusal.

Native dumps of saved PostgreSQL/MySQL/MongoDB/Redis connections are supported through the Databases
owner and recorded manifests, including jobs with no filesystem source; see
[deployment backup coverage](backup-coverage.md). Multi-container restore orchestration and
external-service recovery remain outside this implementation. Point-in-time recovery of a PostgreSQL
server is not part of it either: it is the database Backups page's own archive of the write-ahead log,
recovered into a new container, described in
[Databases → Point-in-time recovery](../backend/databases.md#point-in-time-recovery). Copying live database data
directories is not promoted to an application-consistent backup by this feature. Application checker
coverage and actual production RPO/RTO must be established for each supported workload.

## Verification

`JD_DEPLOY_LIVE=1 go test ./internal/api -run TestLiveSQLiteApplicationRecoveryVerification -count=1 -v`
builds a real application, reads its canary over loopback HTTP, captures a live WAL-mode SQLite snapshot,
drops only the fixture's original table, and verifies the archived record through the same application
data access code in an isolated container. It checks sandbox configuration, exact-artifact gate reuse,
rejection of an incompatible schema, and cleanup preserving the source application. This is a local
application recovery drill, not a clean-host install or a public traffic/RPO/RTO acceptance result.

Component tests cover artifact/manifest/image/schema/canary binding, corruption, extraction limits,
cancellation, restart cleanup, retention pinning, concurrent checks and role enforcement. Browser
coverage saves the profile, exposes a failed check, and retries to display successful evidence.

## Interrupted isolated Hub tests

The [experimental Hub profile](../backend/hub-link.md#testing-exact-archive-recovery)
also boots a private spare. The checker uses `jd-restore-<id>-<suffix>` and the spare uses
`jd-spare-<id>-<suffix>`, with the verification ID and the first twelve characters of the
owner key in lowercase. The Docker page also recognises the checker by its name when labels
are missing. Each container create records an empty
`.creating-<container-name>` directory beside the extracted data under
`staging/restore-check-<owner-key>/`. A timeout or interrupted response can
precede a successful daemon create. Startup and subsequent checks retry cleanup.
Keep the workspace while an operation may still be in flight. Exact checks
store the owner in a versioned envelope (`move.v1:<nonce>`) while paths and
Docker labels use the bare nonce. A 0.9.23 downgrade cannot clear this
workspace. Return to a compatible build to settle pending cleanup before
running another test.

If cleanup stays pending, examine the daemon and match the verification ID and
owner labels to this workspace. Leave unrelated containers untouched. Only after
establishing that the request has ended and no matching container remains can an
operator remove the corresponding empty marker and let cleanup retry. A single
empty listing is insufficient. Reconcile any interrupted permanent promotion
and all live writers before considering a new move.
