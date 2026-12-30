# Administration

[← README](../../README.md) · [Features](../../FEATURES.md) · [Install](install.md) · [Configuration](configuration.md) · [Command line](cli.md) · [Administration](administration.md) · [Linking & usage count](linking-and-usage.md) · [GitHub](github.md) · [Security](../../SECURITY.md)

Manage accounts and API keys, set up outage alerts, update the dashboard, back it up or uninstall it.

## Terminal admin scripts

Run these on the server from your checkout. They manage **dashboard accounts** (not Linux users) and
use the built backend image, so neither Go nor a browser login is needed — account commands work even
while the backend is stopped.

| Script | What it does |
| --- | --- |
| `sudo ./scripts/reset-password.sh admin` | Recover an account by setting a new password |
| `sudo ./scripts/create-user.sh alice limited` | Create an account (`readonly`, `limited` or `admin`) |
| `sudo ./scripts/manage.sh users` | List accounts, roles and two-factor status |
| `sudo ./scripts/manage.sh revoke-sessions alice` | Sign out every browser session for an account |
| `sudo ./scripts/manage.sh link [observe\|operate\|maintain]` | Link this server to your just-dashboard.com account (prints a code to approve there) |
| `sudo ./scripts/manage.sh unlink` | Unlink it |
| `sudo ./scripts/manage.sh link-status` | Say whether it is linked |
| `sudo ./scripts/manage.sh hub connect hub.example.ts.net` | [Connect this server to a Just Hub](linking-and-usage.md#connecting-to-just-hub) on its tailnet (prints a code to approve in the hub; `--scope`, `--token-stdin`, `--wait`) |
| `sudo ./scripts/manage.sh hub disconnect` | Disconnect it |
| `sudo ./scripts/manage.sh hub status` | Say whether it is connected |
| `sudo ./scripts/manage.sh rotate-master-key --dry-run` | [Rehearse a master key change](#rotate-the-master-key) with the backend stopped |
| `sudo ./scripts/manage.sh status` | Show the containers and their health |
| `sudo ./scripts/manage.sh logs [backend\|frontend\|proxy]` | Follow logs (Ctrl+C exits) |
| `sudo ./scripts/manage.sh restart` | Recreate the stack to apply `.env` edits |
| `sudo ./scripts/manage.sh install-cli` | Install (or reinstall) the `jd` command line at `/usr/local/bin/jd` |
| `sudo ./scripts/manage.sh version` | Say what is installed: the checkout's version and commit, what the built images call themselves, and the last update |
| `sudo ./scripts/manage.sh update [0.8.6]` | [Update over SSH](#if-an-update-fails) to the newest release tag, or to the one named, when the dashboard is not there to do it |
| `sudo ./scripts/manage.sh rollback [COMMIT]` | [Go back](#if-an-update-fails) to the images and the commit from before the last update |
| `./scripts/manage.sh --help` | Usage, no sudo needed |

A role is a set of buttons, not a level of trust: `limited` writes any file as root and so can become
root, and `readonly` reads every file as root, the dashboard's own key and database included. Read
[Roles](../../SECURITY.md#roles) before giving an account to someone you would not give the server.

Passwords are entered twice with hidden input and must meet the dashboard's strength rules. The
password a script sets is the one the account signs in with — the dashboard does not ask for another
at sign-in. An account an admin creates from Account → Dashboard users, and a bootstrap password the backend
generated, are the ones replaced on first sign-in, after any required two-factor step. A reset
clears failed-login and failed-code lockouts and revokes that account's sessions, API tokens and passkeys, while keeping
two-factor enrolment, recovery codes, role and disabled state. A reset and `revoke-sessions` also end the
account's choice to be [signed in from Just Hub](linking-and-usage.md#signing-in-from-just-hub), with every
session the hub opened. Account changes are audited as local root; `revoke-sessions` leaves API tokens
unchanged.

For automation, append `--password-stdin` to either password command and pipe one password line from
a trusted source — never put passwords in arguments or shell history. The scripts find the checkout
from their own path and let Compose read `.env` without executing it. Run `restart` from SSH, since it
disconnects the web terminal; it recreates containers with current settings, which
`docker compose restart` alone does not.

## Package jobs and virtual machines

Run one package change at a time. The dashboard coordinates installs, removals, system package
upgrades, Certbot installation and [VM provider setup](vms.md) with maintenance jobs from Just Hub.
If another job is running, follow it to completion and review the next plan again. A package job can
outlive a dashboard restart. Avoid starting a second installer in a shell.

Before removing an administrator, inventory any cloud resources billed to their connections. Removing
a connection or the dashboard account leaves the provider's resources and credentials in place.
Revoke the API credentials at the provider and transfer responsibility for those resources.

## API keys

Under **Account → API keys**, search by name, prefix, role or owner and filter keys
that have never been used, have been unused for 30 days, expire soon or have no expiry.

The dashboard shows a new key only once. Copy it into your tool and choose **I have saved it**
when you are ready to leave. If you try to dismiss the dialog, **Go back** keeps the key available
to copy. **Close** clears it from the screen.

**Replace key** creates a new credential for your account. The previous key keeps working until
you revoke it or it expires. Check that your tool uses the new key before choosing **Revoke
previous key** and confirming. This leaves the new key on screen. Revocation immediately stops
access and keeps the old record in the folded **Revoked or expired** history. An administrator
can use **Delete record** there to remove inactive metadata. The dashboard keeps the audit trail.

## Check whether an alert arrived

In **Monitoring → Alerts**, select the name in a firing alert to inspect the affected resource.
For example, a stopped container opens its container page. **Mute** controls notifications
separately.

Open **Deployments → Notifications** and choose a channel to see its attempts and next retry.
Host, database and proxy alert histories also count how many channels are still pending. Automatic
alerts, including traffic alerts, survive a dashboard restart. Each failed channel gets up to two
retries, after one minute and then five minutes. No new attempt starts after 30 minutes. **Send test**
always sends once.

A channel with a recorded success gets no retry. If the provider accepted a message but its reply was
lost, that channel may receive a duplicate. Editing or pausing a channel or rule stops its outstanding
alerts. Muting a subject stops pending messages for it, even if you unmute it later. A message already
on its way can still arrive.

If you roll back to 0.9.27 and it sends and records a recovery, upgrading again skips older
queued alerts for that rule and subject. During normal operation a recovery waits for the
earlier firing on each channel.

In a rule's **Tell** list, an **Unavailable channel** is still selected if its switch is on.
If you removed that channel, turn its switch off and select a replacement before saving.
Leaving the selection empty tells every enabled channel.

## Hear when the server goes offline

A server that has lost power or its network connection cannot send its own alert. **Server heartbeat**
lets another machine notice the silence. It starts off and works independently of the dashboard's
local alert rules and notification channels.

1. On a separate machine or a hosted monitor such as [Healthchecks.io](https://healthchecks.io/docs/),
   create a check that expects an HTTP GET every minute. Allow two or three extra minutes for delays.
   Give each host its own check so a second server cannot hide an outage.
2. Connect Telegram or Slack **on the monitor**. Enable alerts for missed pings and recovery.
3. Sign in directly as an administrator and open **Monitoring → Alerts → Server heartbeat**.
   Choose **Set up heartbeat**. Paste the check's public HTTPS ping URL and choose **Enable heartbeat**.
   Treat the URL like a password. Anyone who has it can make the server appear online.
4. Confirm the first ping on the monitor. **Ping now** sends a real ping and resets its timer.
   An HTTP success alone cannot confirm the right check received it or that your chat is connected.
   To test the whole path, pause the heartbeat here, wait for an alert, then resume and check for recovery.

The dashboard sends a ping at startup and once a minute while enabled, even when nobody has the page
open. A gap can mean a server outage, a stopped dashboard, or a network or monitor problem. A successful
ping cannot tell you whether a particular website or container is up. Check the last attempt, last
success and any delivery error on the Alerts page. These readings start over after a restart or edit.

For planned downtime, pause the check on the monitor first. Pausing here keeps the saved URL.
Replacing it or removing the heartbeat stops pings to the old address. The old check can still alert.
After restoring a dashboard backup on another machine, give the copy its own check before relying on
the original heartbeat.

## Updating

If you started the dashboard with several Compose files, keep all of them in the same order.
Update from the terminal with the same project and files, for example
`sudo env COMPOSE_FILE=docker-compose.yml:custom.yml ./scripts/manage.sh update`.
Keep the override and environment files inside the checkout so the installer can read them
when starting the stack. Use the same selectors for rollback and for any manual Compose
commands below. The terminal updater includes the selectors in its suggested commands. An in-app
update or rebuild cannot safely recreate those overrides and will direct you to the terminal.
The terminal verifier requires `ssh-keygen` and Git with SSH signing support.

You can override the backend data bind, for example with
`/srv/jd-data:/var/lib/just-dashboard`. Keep the services named `backend` and `frontend` and
their images set to `just-dashboard-backend:latest` and `just-dashboard-frontend:latest`
respectively. Both terminal commands check the effective Compose configuration before changing
the checkout or the tags. Custom image names require a manual update or rollback using your
own tags and the [compatibility checks below](#if-an-update-fails). Keep the commit printed by
`update` so you can pass it to `rollback` if the host has no update record at the default path.

The dashboard is not at 1.0 yet because the API is still moving. Every release is in
[CHANGELOG.md](../../CHANGELOG.md) and in the dashboard itself. Choose **Update to …** on the
Version page or **Update now** in the sidebar elsewhere. Review any manual steps and the restart
before confirming. The updater fetches the release, pulls or builds both images and restarts
from a container that outlives the restart. A version is offered only once it has a release
tag (`v0.8.6`) on the project's repository, which is made after that version's checks have passed, and
the update installs exactly the tagged commit. The Version page says so beside the offer, and names a
version that is on `main` but not released yet. The update check is one unauthenticated GET of one file
from GitHub and a second small request for the tag, every two hours and at most every five minutes
while pages are being opened; `JD_UPDATE_CHECK=false` turns it off.

### What an update trusts

The updater runs as root. Its trust starts with the copy you installed.

- **GitHub and the checkout.** Version checks read the project's repository over HTTPS. The actual
  commit comes from the checkout's `origin`. Setting `JD_UPDATE_REPO` to a fork trusts that fork,
  including its branch head when there is no tag.
- **The signed tag.** From 0.10.0 the official updater verifies the exact tag name and SSH signature
  against the keys in the running version before fast-forwarding. The first upgrade from an older
  install relies on the older version's checks. A tag can appear in an offer and still fail verification.
- **Prebuilt images.** On a clean release the updater pulls from `ghcr.io/justdashboard` using the
  two digests in the signed tag. It pulls both before replacing either local image. If either is
  unavailable, or local edits affect the build, both services build locally. Rebuild from Settings
  always builds from source. A failed signature check stops the update.
- **Docker Hub.** The Caddy proxy and the base images for a local build are pinned by digest.
  A registry changing a tag cannot silently change those images. Installing the prebuilt services
  skips the base image downloads. Docker still needs to pull Caddy if its digest is missing locally.
- **Your own checkout.** The update fast-forwards it and never resets it, so your edits stay; it
  refuses, changing nothing, when one of them collides with the new version.

`JD_UPDATE_CHECK=false` stops the dashboard asking GitHub at all. Updating is then yours to do by hand,
with `manage.sh update` below.

An update fetches the branch your install follows and the release tag, and nothing else the repository
has. Up to 0.8.5 it fetched every branch, and the project keeps the screenshots of its pull requests on
branches of their own, so an install made with a plain `git clone` carries a few hundred megabytes it
never reads. They stay until you drop them, which is safe at any time, from the directory you installed
into:

```bash
git remote set-branches origin main
git for-each-ref --format='delete %(refname)' refs/remotes/origin \
  | grep -v -e ' refs/remotes/origin/main$' -e ' refs/remotes/origin/HEAD$' \
  | git update-ref --stdin
git gc --prune=now
```

Name your own branch in place of `main` if `JD_UPDATE_BRANCH` names another. An install cloned as the
[install guide](install.md) now says, with `--depth 1 --single-branch`, never had them. Such a checkout
has no history below the commit it was cloned at; `manage.sh update` fetches that history once if it
ever needs it to compare a release with what you have.

A dashboard built from anything other than a release, such as a patch branch, a fork or a clone with
commits of your own, shows the commit it was built from after the version: `0.8.5+98c9349` on the
Version page and in `jd version`, where a release shows `0.8.5`. Quote the whole of it when you report
a problem.

### Restore the database after an update

Before an update builds anything, the dashboard tries to copy its own database to
`/var/lib/just-dashboard/pre-update/`, as `vpsd-<the version you were on>-<when>.db`, and keeps the
newest two. If the new version does not come up the update goes back to the previous one by itself; it
puts back the code and the images, and leaves the database as it is, because the previous version can
read it. The copy is for the case where the data itself is wrong afterwards. The Version page and
the update transcript show the path when the copy succeeds. If the copy fails, the update continues.
The Version page warns you and gives the reason even if the update succeeds. Check your independent
backups before attempting data recovery. To put back an existing copy, from the installation directory:

```bash
sudo docker compose stop backend
cd /var/lib/just-dashboard
sudo mkdir -p set-aside
sudo mv vpsd.db set-aside/
sudo mv vpsd.db-wal vpsd.db-shm set-aside/ 2>/dev/null       # there only after an unclean stop
sudo cp pre-update/vpsd-0.8.5-20261110T053000Z.db vpsd.db    # the copy you are going back to
cd - && sudo docker compose start backend
```

Move the `-wal` and `-shm` files away with the database, never leave them beside the restored one:
they belong to the file you set aside. Everything the dashboard recorded after the copy was taken is in
`set-aside/` and not in what is now running. The copy opens with the same `JD_MASTER_KEY`, which has not
changed. A copy uses as much disk as the database. To reclaim space, remove only the
`vpsd-*.db` copies you no longer need. The same directory can hold recovery copies from
[master key rotation](#rotate-the-master-key), each of which needs its original key.

## If an update fails

Most failures need nothing from you. The update runs in a container of its own,
`just-dashboard-updater`, which keeps the images that were running as `just-dashboard-backend:previous`
and `just-dashboard-frontend:previous` before it builds. If the build fails, the old version never
stopped. If the new version starts and does not answer, the updater puts the `:previous` images back,
moves the checkout back to the commit it started from and starts the old version again; the Version
page then shows the update as failed, with the reason and the whole transcript.

When the dashboard is not there to show that, look from SSH, in the directory you installed into:

```bash
sudo ./scripts/manage.sh version                       # what is checked out, what is built, the last update
sudo ./scripts/manage.sh status                        # which containers are up
sudo less /var/lib/just-dashboard/self-update.log      # the last update, as it ran
sudo docker logs just-dashboard-updater                # the same, from the container a failed update leaves behind
sudo ./scripts/manage.sh logs backend                  # why the backend is not answering
```

**Rolling back to a version before 0.9.24.** These versions send no server heartbeat. If you set
one up, pause the check on the independent monitor before a planned rollback.
Resume it once a version that supports the heartbeat is checking in again.

If you use **Sleep when idle** with host nginx, older versions listen only on the socket under the
nginx configuration directory. Rolling back the dashboard leaves nginx pointing at the new socket.
Docker Caddy keeps the same socket across versions and needs no preparation.

- **Before a planned rollback**, while 0.9.24 or later is still running, temporarily move the wake
  socket back. From the installation directory, run the command below. If you changed `JD_NGINX_DIR`,
  replace `/etc/nginx` with that directory.

  ```bash
  sudo env JD_WAKE_SOCKET_DIR=/etc/nginx/jd-wake docker compose up -d --no-build --no-deps backend
  ```

  Wait for a successful `deploy.environment.migrate-wake` entry in the audit log for each route
  that needed to move. Check that the destination is `jd-wake/wake.sock` under the nginx directory.
  If a move fails, resolve it before rolling back. The override applies to this command only.
- **If the old version is already running**, including after an automatic rollback, use **Wake now**
  on the project's Overview for any sleeping app. Redeploy each affected environment on the restored
  version to regenerate its nginx route before relying on a visitor to wake it.

If the old version did not come back by itself, `rollback` finishes the job. It says what it is about
to do and asks first:

```bash
sudo ./scripts/manage.sh rollback
```

That puts each `:previous` image back as `:latest`, moves the checkout back to the commit the update
started from (your own edits stay) and recreates the containers without building anything. Going back
to 0.9.21 or earlier, it first stops the backend and moves the dashboard's SSH settings from
`/etc/ssh/sshd_config.d/00-just-dashboard.conf` back into `99-just-dashboard.conf`, the only file those
versions read, and checks with sshd that nothing it uses changes (the move is in the audit log as
`ssh.downgrade`). It refuses, changing nothing, while an
SSH change is still waiting to be kept or put back (keep it or restore it in the dashboard first), or
when another drop-in such as `50-cloud-init.conf` would decide a setting once the lines move (it names
the line), or when `sshd -T` cannot read the files as they are (or there is no sshd at all), so the check has
nothing to compare. Name the
commit, `rollback 98c9349`, when it cannot tell which one: `manage.sh version` and the transcript both
show it.

**Before a manual rollback**, finish any pending key rotation. Manual image changes bypass
the compatibility guard. Before moving to a version older than 0.10.0, run
`sudo docker compose run --rm --no-deps -T backend --admin check-key-downgrade` with the
rotation-aware image. Stop if it refuses. A rotated store needs a compatible backend.

For the standard image names, switch the images and checkout by hand after those checks with

```bash
sudo docker image tag just-dashboard-backend:previous just-dashboard-backend:latest
sudo docker image tag just-dashboard-frontend:previous just-dashboard-frontend:latest
git reset --keep 98c9349                               # the commit you were on before the update
sudo docker compose up -d --no-build
```

By hand, or by rebuilding with `install.sh`, going back to 0.9.21 or earlier, first let the running
version make the same checked move, before the checkout changes:

```bash
sudo docker compose stop backend
sudo docker compose run --rm --no-deps -T backend --ssh-downgrade 0.9.21
```

It refuses, changing nothing, in the same cases as `rollback`, and says why; start the backend again
with `sudo docker compose start backend` and settle what it names before going back.

**Before going back from 0.9.23 to an earlier version**, use **Disconnect drain** in Just Hub to
revoke its token. Check **Deployments → Log drains** and remove the managed *Just Hub* row if it is
still there. Earlier versions may list that row with an empty destination and no streams. They
cannot use it to send logs. If you leave it in place, delivery can resume when you upgrade again.

A rollback leaves the database alone. Finish any pending [master key rotation](#rotate-the-master-key)
first. `manage.sh rollback` checks the data directory inside a one-off backend container, including
when the service is stopped. If it cannot find a nonempty database, check the selected Compose files
and the data mount before retrying. After rotation, it refuses a backend that cannot use the saved derivation
key for passkeys and pending alerts. If the first build fails before replacing the backend,
identical image IDs let the previous checkout be restored without requiring a newer binary.
The terminal updater also checks that it can keep both images
for rollback before moving the checkout. If the data itself is wrong, restore a database copy with
the **matching** key as [Updating](#updating) describes. Rotation removes generated pre-update copies.

To move forward instead, for example to a release that fixes what failed, while the dashboard is still
down:

```bash
sudo ./scripts/manage.sh update            # the newest release tag on origin
sudo ./scripts/manage.sh update 0.8.6      # or a version you name
```

It fetches the tags, fast-forwards the checkout to the release, keeps the running images as
`:previous`, pulls or builds the new images, restarts, and prints the `rollback` command that undoes it. It installs only
a release tag, and checks its signature against the checkout's committed keys. Unlike **Update
now** it copies no database first and does not go back by itself, so use the Version page whenever the
dashboard is up. Use `sudo JD_BUILD_FROM_SOURCE=1 ./install.sh` to rebuild from the current checkout.

## When the server's disk fills

The dashboard's own database lives on the server's disk, so a full disk used to mean nobody could sign
in to find what filled it. It now keeps 32 MB back (`/var/lib/just-dashboard/staging/disk-reserve`) and
gives that space up the moment its database is refused room, so signing in and deleting things keep
working for a while. The Overview then opens with **The server's disk is full**, the free space and
where; a save that still fails says the disk is full rather than "internal error". Free space (Files,
Docker's image and build-cache cleanup, old backups) and the reserve is written back by itself once
about 256 MB is free. The container stays "healthy" throughout on purpose: restarting the dashboard, or
rolling back an update, would not empty a disk.

## When Overview warns about backup schedules

If **Backup schedules may be out of date** appears, the dashboard could not read the saved schedules.
It checks again every 30 seconds. A saved change still stands. If **A backup schedule is invalid**
appears, check the backend log for the job id and edit that job in **Backups**. In either case, check
the run history. The dashboard does not replay missed runs. Use **Run now** if a copy is due.

## When the dashboard itself is slow or large

An administrator can ask the dashboard what its own process is using, with an API key of theirs
(**Account → API keys**) from a machine the dashboard lets in:

```bash
curl -s -H "Authorization: Bearer $JD_KEY" https://dashboard.example/api/v1/dashboard/self
```

The answer has the process's memory (`rssBytes` is the figure `docker stats` shows; `memory` is how
much of it is Go's heap), its goroutines, threads and open files, the processor time it has taken, the
size of its database and write-ahead log, and every background task with its last failure. To see
where memory or processor time goes, take a profile and open it with Go's own tool:

```bash
curl -s -H "Authorization: Bearer $JD_KEY" -o heap.pb.gz https://dashboard.example/api/v1/dashboard/debug/pprof/heap
curl -s -H "Authorization: Bearer $JD_KEY" -o cpu.pb.gz "https://dashboard.example/api/v1/dashboard/debug/pprof/profile?seconds=30"
go tool pprof -http=: heap.pb.gz
```

`…/pprof/goroutine?debug=2` is every goroutine's stack as text, which is the thing to attach to a
report of a dashboard that hangs. Profiles are an administrator's alone, each one is in the audit log,
and none of this is reachable without signing in.

## Uninstalling

**Dashboard settings → Configuration → Danger zone → Uninstall** takes the dashboard off the server and asks one
question first:

- **Keep for a reinstall** removes the dashboard's containers and images, with the build cache nothing
  has used for a week, and closes its web-terminal sessions. Deployments keep running, and the data in `/var/lib/just-dashboard`, the backups and the
  `.env` (with a copy of it beside the data) stay where they are. `sudo ./install.sh` in the checkout —
  or in a fresh clone, which offers to restore the kept `.env` — brings everything back.
- **Wipe everything** also removes every deployment with its containers, managed volumes and folders,
  images, networks, routes and the public ingress, and deletes the data directory and every copy of the
  `.env`. Whether the backups go too is a separate switch, off by default. A wipe asks for the server's
  name to be typed.

Either way, databases the dashboard created, proxy sites, firewall rules, WireGuard and other network
settings are left as they are, and so is the checkout. The page follows the uninstall until the
dashboard stops; the whole transcript is in `/var/log/just-dashboard-uninstall.log`.

## When a backup pauses containers

A backup can briefly pause a container while copying its files. The dashboard leaves a container
you had already paused alone. A second job needing the same container fails if the first still has
it paused. Let the first job finish before retrying. Avoid changing the pause yourself during a run.

If the backend restarts, it checks the original container by its full Docker ID. A failed resume
appears in the run log and the dashboard retries every minute. During a long backup it checks Docker's
recent events every five seconds. If the dashboard lost Docker's reply, the container restarted
during the request or there is a gap in the event history, the dashboard leaves the container paused
for review. A retry needs Docker to remember the last check. After a backend restart the original
pause event must still be available. Compare the ID in the run log with Docker
and check with anyone else who uses the server. Resume it manually
only if it should be running. The dashboard clears the outstanding check when it sees that the
pause has ended. Run the backup again to get a complete archive.

## Check recovery readiness

Open **Dashboard settings → Recovery** as an administrator. Follow the urgent items first. Check the archive
for the dashboard itself and use the link to a specific run to review its restore test. Review the
server alerts and check any resources missing from discovery before relying on the list. If a rule
loses its readings, Recovery shows its last known alerts under **Unknown** until it can check again.

For a filtered dashboard backup, inspect the archive for `vpsd.db` and `requests.db`.
The remote check needs a current scheduled copy whose recorded destination matches the job.
After switching destinations, run a new backup. For **Unknown**, check the rclone account or verify
the SFTP server key and the copy yourself. The page also shows when a backup key was exported.
Check separately that a usable copy and the right keys are somewhere you can reach if this server
fails. Test a restore on
an isolated machine. A pass for one archive does not establish that later archives can be restored.

## Rotate the master key

Run this over SSH from the install directory. Allow downtime and free space for a database copy,
a rewrite and the SQLite write-ahead log. Finish any update, rollback or configuration change
first. **Keep the existing key separately in a secure place** and check your backup before
starting. Never paste a key into a command or change it by hand. The command generates the new
one and preserves enrolled passkeys. A sign-in already in progress may need to start again.

The checkout and data directory must support creating anonymous temporary files
(`O_TMPFILE`) and linking them into place (`linkat`).
This lets the command stage a key without leaving a partial key file after a crash. The
dry run checks both filesystems. If either check fails, leave the existing key in place.

1. Stop the backend and close any SQLite readers. Leave the backend stopped between commands.

   ```bash
   sudo docker compose stop backend
   sudo ./scripts/manage.sh rotate-master-key --dry-run
   ```

   The rehearsal takes the same exclusive lock, checks a temporary copy, rewrites and verifies
   that copy, then rolls the transaction back. Read the counts per table and the proposed
   cleanup. An active backend, a mismatched configuration or no verifiable existing seal stops
   the command. It can recognize only values that still open under the current key. Resolve any
   already unreadable credentials separately.

2. Run the change and confirm at the prompt. For unattended use, `--yes` skips the prompt.

   ```bash
   sudo ./scripts/manage.sh rotate-master-key
   ```

   Record the recovery path printed under `JD_DATA_DIR/pre-update/`. The command replaces the
   key in `.env`, compacts the store, truncates its write-ahead log and removes recognized
   pre-update database copies and generated configuration copies containing the previous key.
   These include installer backups named `.env.backup.<10-digit Unix timestamp>` (including
   those with the old `VPSD_MASTER_KEY` name), `.env.jd-port-previous-<number>`, Settings
   rollback files and `install.env`. Check any skipped paths manually. Other backups,
   `set-aside/`, filesystem snapshots and copies you made yourself stay in place.
   Deletion cannot guarantee physical erasure.

3. **After success**, secure the new key separately. Move the printed recovery copy outside
   the directory you back up and protect it until verification. Recreate the containers so
   Docker discards the stopped backend's old environment.

   ```bash
   sudo ./scripts/manage.sh restart
   sudo ./scripts/manage.sh status
   ```

   Sign in, check your connections and take a fresh dashboard backup. Verify it and then
   delete the recovery copy. The first fresh backup of the rotated database is the first one
   the old master key cannot open. **Every earlier dashboard backup needs its own original
   master key**, including the recovery copy. Retain each key separately until you retire the
   last backup that needs it. Archive encryption uses a separate age identity which rotation
   preserves. Replace any credentials that someone may already have copied
   ([security advice](../../SECURITY.md#when-someone-who-had-an-account-should-no-longer-be-trusted)).

**If interrupted**, keep the backend stopped and rerun the real command from the same checkout.
Leave `.env`, `master-key.pending`, any staged configuration and the recovery copy alone.
The pending file in the data directory is private and contains the new key. Startup refuses
while it exists. If the copy or configuration no longer matches, preserve all files, including
the SQLite sidecars, and restore the matching files before retrying. For a full rollback, set
aside the interrupted database, its sidecars and pending file together and follow the restore
procedure below with the original recovery copy and its original key. A rollback loses later
writes. Never start an older backend that lacks rotation support against a rotated database.
An interruption before staging can leave an extra `master-key-recovery-*.db` under
`pre-update/`. Inspect and retire any extra copies after verification.

## Backing it up

The dashboard's own state is a SQLite database in `JD_DATA_DIR` (`/var/lib/just-dashboard`). Back up
that directory **and** keep `JD_MASTER_KEY` somewhere separate; either alone will not restore. The
Backups page lists the dashboard itself under Coverage and writes that job for you.

Keep all four suggested exclusions. They leave out temporary folders, the saved install
environment and `pre-update/`, which can contain older databases sealed with previous keys.
Check custom jobs and jobs created before 0.8.6 for the `pre-update/` exclusion before
rotating the key. Coverage accepts the suggested exclusions when the job snapshots the main
store and the archive records all the required database snapshots. For automatic and manual
restore tests, give the dashboard its own job with no other sources or database dumps.
Choose a trusted checker image that can read
the restored store and verify a known record. Recovery checks every current copy separately.
Inspect the archive for `vpsd.db` and, where present, `requests.db`. For any resource,
**restore verified** means the displayed archive passed the job's
current recovery check. A newer backup needs its own test. **Schedule not loaded** means the
saved schedule is waiting for the dashboard to start running it. Check Overview for a warning.

After changing a database connection's target or upgrading from a version before 0.9.27, take a
new native dump. Older dumps remain available to restore. Coverage needs a dump that identifies
the current database server and database. For Oracle, changing the user can also change the
schema to be backed up. Take a new dump after that change too.

To put the dashboard's own data back, onto the same server or a new one:

1. Install the dashboard if it is not there (`sudo ./install.sh` in a clone), with the **same**
   `JD_MASTER_KEY` in `.env` as the server the backup came from. The installer asks for the earlier key
   when it finds the data without a `.env`; on a new server put the key in `.env` before you start.
2. Stop the backend: `sudo docker compose stop backend`.
3. Set aside what is in `/var/lib/just-dashboard` now (`vpsd.db`, with `vpsd.db-wal` and `vpsd.db-shm`
   when they exist), then copy the backed-up directory's contents into it. `vpsd.db` is the database.
   If the backup has `vpsd.db-wal` and `vpsd.db-shm` beside it, restore all three together, and never
   leave the ones you set aside next to a restored `vpsd.db`: they belong to the file they were taken
   with. `requests.db` beside it is the deployments' request history (30 days); restore it the same
   way with its own `-wal` and `-shm`, or leave it out and the dashboard starts a new one from what
   the proxy still holds.
4. Recreate the stack with `sudo ./scripts/manage.sh restart`, then check `sudo ./scripts/manage.sh status`.
   A rotated database refuses to start under a different master key.

If you install again on a server that still has that directory but no `.env`, `install.sh` asks for
the earlier key. Only a database that has never been rotated can still start without it. In
that case, connections the dashboard made from containers on the server can repair themselves
under the new key. Other stored secrets have to be entered again.

A backup job can encrypt its archives, and a new one that writes to S3 or B2 does unless you turn it
off. They are sealed with [age](https://age-encryption.org) to one backup key this server keeps, itself
sealed with `JD_MASTER_KEY`, and restores, recovery checks and downloads here decrypt them as they read.
**Export the key** — Backups → Backup key → Export key… — and keep the file somewhere other than the
server: if the server is lost, that file is how its encrypted archives open. On any machine with `age`:

```bash
age --decrypt --identity just-dashboard-backup-key.txt NAME.tar.gz.age > NAME.tar.gz
tar -xzf NAME.tar.gz    # source-0001/, database-0001/…: one folder per source and per dump
