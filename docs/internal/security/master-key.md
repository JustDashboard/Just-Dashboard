# The master key

`JD_MASTER_KEY` is 32 bytes, hex, in the install directory's `.env`. `cmd/server` builds one
`auth.Sealer` with `auth.SealerForStore` and removes it from the process environment. Everything below follows from that
one type (`internal/auth/crypto.go`).

## What it does

- **Seals.** `Sealer.Seal` is AES-256-GCM under the key itself, a fresh nonce per value, written as
  standard base64 of nonce, ciphertext and tag. Nothing else encrypts with the key: the cipher is a
  private field. About sixty call sites seal, across thirty-odd files.
- **Derives.** `Sealer.DeriveHMAC` uses the seed
  `sha256("jd-derive-v1" || original master key)`. Passkey handles, suggested deployment
  hostnames, the build value key and the subject key used to order and cancel
  [queued alerts](../deployments/notifications.md#alert-delivery) depend on that seed.
  The seed cannot open sealed data.

## Where sealed values are

There is no list, and a list kept by hand would be wrong. What is known:

- Most are a column of the store whose name ends in `_enc` or `_sealed` (about twenty distinct names
  over more tables). This includes `docker_compose_jobs.record_enc`, which seals the job and its output.
- Each dashboard administrator can save one cloud VM connection per provider. Every read and
  write checks that the owner is still an enabled administrator. The reader opens one sealed JSON
  document (`vm_connections.credentials_enc`) and checks its purpose, owner, provider and revision
  before using any credential field. Replacing the connection gives it a fresh random revision so
  a stale tab cannot replace or remove it. Rotation reseals the document and preserves that
  revision. Deleting the dashboard account removes its connections.
- Some are in a column named for something else, whole or as a field of a JSON document: the account
  link's identity and the host heartbeat configuration each fill the `value` of a `settings` row.
  The backup archive key is `Identity` inside
  the JSON of another.
- The queued alert envelope and the Compose job record, including saved output and audit context,
  are sealed. Reopening a queued alert also depends on preserving the subject derivation above.
- Some never rest: a passkey challenge is sealed and opened again within minutes.
- Copies of the store hold them too: `JD_DATA_DIR/pre-update/vpsd-*.db` from each update,
  `pre-update/master-key-recovery-*.db` from rotations, a store
  moved to `set-aside/`, and every backup of the dashboard itself, on this server and wherever its
  jobs send them. A backup restores only with the key it was made under.
- So do pages of `vpsd.db` that SQLite has freed and not reused, and the `-wal`.

The only complete way to find them is the cipher's own: a string that authenticates under the key is
a sealed value, and nothing else is (a false match is one in 2^128). A finder walks every text value of
every column of every table, every string inside one that parses as JSON, and every string inside what
it opens, and tries each.

## Where copies of the key are

`.env`; `.env.backup.<epoch>`, which `install.sh` writes with mode 0600 and never removes; up to five
`.env.jd-port-previous-*` (`internal/stackports`); `JD_DATA_DIR/install.env` after an uninstall that
kept the data, until the first start under the same key removes it; and the backend container's
environment, which `docker inspect` prints. Every role reads all but the last through the Files page
([what a role is](invariants.md#what-a-role-is-and-what-it-is-not)).

Settings also uses `.env.jd-previous`, `.env.jd-tmp` and temporary restore files. During rotation,
`JD_DATA_DIR/master-key.pending` and the checkout's `.env.master-key-recovery-<number>.db.pending`
hold the new key until the handoff finishes. The
[operator procedure](../../guides/administration.md#rotate-the-master-key) covers these copies,
the previous container environment, the recovery file and backups.

## Offline rotation

Use `scripts/manage.sh rotate-master-key` from the installation checkout. Only the root CLI
runs the rotation. Replacing the key by hand leaves stored secrets unreadable.
An account holder could already have copied those secrets. See [SECURITY.md](../../../SECURITY.md#when-someone-who-had-an-account-should-no-longer-be-trusted).

The ten conditions for a rotation (SEC-07) are enforced as follows.

1. **Prove the server is offline.** Open the existing file in `mode=rw`, without `store.Open`
   or migrations. Set SQLite exclusive locking mode *before* the first database access.
   `BEGIN EXCLUSIVE` alone only excludes other writers in WAL mode. After the transaction,
   `store.CheckExclusive` uses `F_OFD_GETLK` to prove this process still holds a write lock
   across the shared range protected by `walGuard`. The dedicated connection and probe
   descriptor stay open through cleanup. Closing another descriptor for the live file could
   silently release the lock.
2. **Check a recovery copy.** The locked connection uses SQLite's backup API to include
   committed WAL frames in a new private `pre-update/master-key-recovery-<number>.db`.
   Open the private directory without following a link, check its owner and pin it for
   creation, verification and rehearsal. Sync its entry in the data directory, then the
   file and its directory. Even an interrupted copy starts inside the suggested dashboard
   backup's exclusion. Update pruning only considers `vpsd-*.db`. Reopen the copy
   independently, check integrity and dashboard tables, and bind
   the copy's SHA-256 to any pending handoff. The CLI names the copy and when to delete it.
3. **Discover mechanically.** Enumerate all application tables with `pragma_table_list`,
   including `WITHOUT ROWID` tables. Use an unshadowed rowid alias or the ordered primary
   key. Inspect text and byte values in every column. Try authentication on each value,
   each quoted span of valid JSON (including object names, duplicates and strings that
   encode more JSON) and recursively on every plaintext. Empty optional fields never
   count. Excessive nesting of encoded documents or seals aborts the walk. A damaged or
   foreign token which already fails authentication cannot be identified by the cipher.
   The first rotation refuses a key that authenticates no existing value.
4. **Change one transaction.** Within sealed data, substitute only authenticated token spans. For an escaped
   JSON string, map offsets back to its original bytes. Rewrap nested tokens inside out.
   Close each table cursor before applying its ciphertext updates, each affecting exactly one row.
   [Database history](../backend/databases.md) identifies a saved target by its connection ID
   and the hex SHA-256 of the driver, a NUL byte and `db_connections.dsn_enc`
   (`store.DatabaseHistoryIdentity`). Resealing changes that hash. In the same transaction,
   update `identity` in `db_metric_samples`, `db_statement_intervals` and `db_statement_shapes`
   only where both the connection ID and its previous hash match. Earlier targets keep their
   own history. Updating shapes in place preserves the `shape_id` links from `db_statement_samples`.
   The immutable variable revision trigger guards the ciphertext itself. Drop it inside
   this transaction and reinstall it from the store's own DDL before verification.
   A rollback restores the guard too. The successful root CLI audit row shares the commit.
5. **Prove the result.** Compare per-table counts and a multiset of SHA-256 row digests.
   Include the resulting row identity (even when a primary key changes), column, storage class, complete
   replacement bytes and the hash of every expected plaintext after substituting children.
   Re-read the transaction and compute the same digests from actual new-key opens.
   Every candidate on that walk must also fail old-key authentication, even inside new
   envelopes. Separately compare a streaming digest of the history links before and after rotation.
   It binds each table, rowid and connection ID to either the current target, recomputed on each
   pass, or the exact identity of an earlier target. These links add nothing to the sealed-value
   counts. A mismatch rolls back. Logs and audit detail carry no tokens or plaintext.
6. **Preserve derivations.** The first transaction stores the domain-tagged original seed
   in `settings['auth.derivation.v1']` sealed under the current key. The same walk rotates
   this setting every time. `cmd/server`, `admin/link.go` and `admin/hub.go` all use
   `auth.SealerForStore`. A present but unreadable setting cannot fall back to a fresh seed.
   A test derivation must agree before commit.
7. **Recover the handoff.** Sync the private `master-key.pending` file beside the database
   and its directory before committing with `synchronous=FULL`. It holds the new key,
   store identity, recovery copy name and fingerprints of the copy and expected files.
   A normal open refuses a pending rotation. The next real invocation checks those
   bindings. If the pending key opens the saved seed the transaction committed. Otherwise
   the original configuration must still match and the transaction runs again with the
   staged key. Before a new rotation and during rehearsal, publish and remove an empty
   probe on both filesystems to check Linux `O_TMPFILE` and `linkat` together.
   Write and sync the journal and replacement configuration
   in unnamed files. A kill before `linkat` leaves no directory entry, even mid-write.
   Link each file directly to its one pending name without overwriting an existing entry.
   Where `AT_EMPTY_PATH` requires privileges the container lacks, link through the
   open file's `/proc/self/fd` entry. A retry syncs the journal directory again before commit.
   After commit, sync a private replacement next to `.env`, check the original
   bytes again, rename and sync the checkout. A retry accepts either exact configuration.
   After cleanup the installed environment must still match the committed replacement.
   Keep the journal on a mismatch. Only a completed handoff removes it and syncs the data directory.
   Agent mode permits the same two root-only key maintenance commands while continuing to refuse
   account commands.
8. **Retire old copies.** Run `VACUUM` and verify `wal_checkpoint(TRUNCATE)`. Cleanup only
   considers regular, single-link files. It checks generated configuration names and the
   previous key's fingerprint, and exact updater names plus the dashboard schema in
   `pre-update/`. For a leftover private rotation stage containing the new key,
   require the entire file to match the verified replacement. Only a ten-digit
   Unix timestamp no later than now qualifies as an
   installer backup suffix. Report ambiguous names for manual inspection. A wipe also
   checks staged configurations, including older `.jd-rotation-<number>` files, for
   a master key assignment before removal. The named recovery file, earlier
   recovery files, operator copies, `set-aside/`, snapshots and backup archives require
   operator attention. Never promise physical erasure. A new backup of the rotated
   database with the suggested exclusions leaves out the recovery copies. Old dashboard backups require
   their original key. The archive encryption identity remains unchanged.
9. **Rehearse.** `--dry-run` takes the same lock and verifies the copy, runs the complete
   transaction on that copy, prints the counts and cleanup candidates, rolls back and
   removes the temporary copy. It refuses to act on an unfinished handoff.
10. **Exercise writers and readers.** `internal/keyrotation` tests use actual stores,
    a software WebAuthn authenticator, two rotations, TOTP and package writers and
    readers. Package-private paths use `rotationtest` and `TestOfflineMasterKeyRotation`
    beside their writers. Additional tests cover byte-preserving nested JSON, nested
    seals, substitution at equal counts, database history across two rotations and rollback
    on a missed history update, a live WAL guard, a damaged recovery copy,
    bounded cleanup and subprocess death at the handoff boundaries.
