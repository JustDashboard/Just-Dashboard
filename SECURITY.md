# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[**Security → Report a vulnerability**](https://github.com/JustDashboard/Just-Dashboard/security/advisories/new)
on this repository. Fixes ship in the newest release, which **Update now** in the dashboard installs.
Only the newest release is supported: there are no fixes for older versions, so the way to get one is to
update.

## How updates are verified

An update builds and runs code as root, so this is what it relies on. The dashboard reads the changelog
and the release tag over HTTPS from the project's repository on GitHub and from nowhere else; no other
host can be configured, and `JD_UPDATE_REPO` only names a different repository there. The code itself
is fetched from the `origin` of the checkout you installed from. A version is
offered and installed only once it has a release tag (`v0.8.6`), which the project's release job makes
after the checks pass on `main`, and the update installs exactly the tagged commit by fast-forwarding
your checkout, never by resetting it. From **0.10.0**, the official updater requires a signed SSH
tag with the exact requested name and verifies it against the public keys embedded in the running
version. The initial Ed25519 fingerprint is `SHA256:IEzJOnd56j+BBp1JWwXfYY/9cE0ABfyIkIYd5hud2/0`.
The SSH update command uses the keys committed in the current checkout. An update from an older
version still depends on GitHub and its maintainers for this first trusted copy. Protect the initial
checkout, the release workflow and its signing secret. Someone who controls the release job can sign
a release. A fork configured with `JD_UPDATE_REPO` has its own trust boundary.

The signed message pins both multi-platform image indexes by SHA-256 digest. The updater accepts
prebuilt images from the project's fixed GHCR repositories only at those digests. If either pull
fails, it can build from the verified source. A missing or invalid signature stops an official
in-app update before the checkout moves. The updater keeps the running images, attempts to copy the
database, and rolls back code and images when the new version fails its health check. A failed
database copy leaves a warning on Version and the update can still proceed. For data recovery see
[Restore the database after an update](docs/guides/administration.md#restore-the-database-after-an-update).

## How the dashboard protects your server

**This dashboard is root-equivalent.** Anyone who reaches it with a valid session has root on the
machine, so it is built to sit behind a VPN or an SSH tunnel — and that is enforced:

- The backend refuses to start on a non-loopback address without a `JD_ALLOWED_CIDRS` allowlist,
  or with one that admits every address (`0.0.0.0/0`, `::/0`, or ranges that add up to either), and
  the allowlist is checked **before** authentication. The Docker Compose stack goes further: the
  backend and the web app listen on `127.0.0.1` alone, and Caddy is the only thing it puts on an
  address other machines can reach.
- Two-factor is enforced for every account that has enrolled, except accounts that opted in to hub
  sign-in on a server whose operator turned it on (`JD_HUB_SIGNIN=true`, off by default; see below);
  `JD_REQUIRE_2FA` decides whether an account *must* enrol. A passkey replaces the password at
  sign-in, never the code.
- Repeated wrong passwords and repeated wrong two-factor codes each lock that part of an account's
  sign-in for fifteen minutes. Regenerating recovery codes and turning two-factor off take the current
  password.
- Capabilities are checked on every backend route, never in the UI alone.
- Destructive actions are confirmed and audited; deleting a project, database, stack, Git checkout, a
  host account's home or a repository on GitHub, and uninstalling with a wipe, asks for a typed phrase
  checked on the server.
- Compose commands started in the browser keep running after a disconnect. If a linked account
  or hub's restart command is cancelled or times out, the dashboard stops the Compose client.
  Only an administrator can use the jobs API to follow or cancel Compose jobs. Command output
  can contain secrets. The dashboard seals the records
  under the master key, keeps the last 50 finished Compose jobs and omits their output from the
  audit trail. Review transcripts before sharing them.
- Automatic host, database, proxy and traffic alerts keep a sealed copy of the pending message for
  each channel. The dashboard removes that copy after delivery or retirement. Editing the channel
  cancels outstanding retries. A send already in progress can still reach the old destination.
  HTTP notifications and test sends refuse redirects so that a receiver cannot forward the
  request to another address through the dashboard. Configure the final URL directly.
- A smart stack (the media server on the Stacks tab) creates its applications' API keys and one
  login itself: every application signs in as `admin` with the same password, generated here (or
  chosen when deploying, held to the dashboard's own password rule), sealed under the master key,
  handed to the applications through their own APIs, revealed and changed only by an administrator
  in a session (never through Just Hub) and audited without the value, and masked out of every
  recorded step. One password for every application means a person who learns it signs in to all of
  them; change it on the stack's page, which keeps the previous one only until every application has
  taken the new one. Its configuration runs reviewed code compiled into the dashboard against the
  stack's own containers only, as closed commands, never a shell string. Its web interfaces other
  than Jellyfin are published on 127.0.0.1 only and reached from outside through the proxy, each at
  its own HTTPS address and behind its own sign-in on every address; qBittorrent and Jellyfin trust
  only the stack's own Docker networks as proxies, so a visitor's refused sign-ins count against
  the visitor. No media source, catalogue or third-party credential ships with it.
  A source the person adds from the dashboard is chosen by them; what they type into its form (an
  account, a key, a cookie) goes to Prowlarr in that request only: the dashboard keeps no copy,
  audits the source's name alone, masks it out of Prowlarr's answer, and the dashboard's assistant
  may not send one.
- [Virtual machines](docs/guides/vms.md) reads this host's local managers. Limited users can change
  a guest's power state. An administrator can install providers, create and remove machines, change
  resources and open consoles. Host package installation and guest access are privileged operations.
  Review packages, images, clone sources, storage and networks before confirming. Use trusted media.
- Cloud VM connections belong to the locally signed-in administrator who saved them. Their credentials
  are encrypted under the master key. Tokens, hub sign-ins, other users and the assistant cannot use
  those connections through the VM API or follow private creation jobs. Account separation does not
  protect against someone who controls this host, the database and the master key. Revoke credentials
  at the provider on offboarding. Each new request using a saved connection checks the owner's
  administrator access and connection revision. Requests already sent can complete. Removing a
  connection leaves its resources and billing intact.
- VM console access requires the terminal capability and an enabled terminal. A guest can report an
  address it does not own. Verify the SSH fingerprint through an independent channel before signing in.
  The server handles an SSH private key for that connection only. The Libvirt display uses a socket
  supplied by the hypervisor. The dashboard opens no VNC listener. The shared audit records operations
  and connections, including local guest identities and local SSH destinations. Cloud machine actions
  use opaque references. Console traffic and login keys are excluded from these records.
- The GitHub page acts on GitHub only as the person who connected their own GitHub account, through
  this dashboard's own GitHub App (no personal access tokens). A connection is used only by the
  dashboard account that made it, administrators included. The App's client secret and private key
  and each connection's access and refresh tokens are sealed under the master key, never sent to a
  browser, a log or the audit trail. A sign-in carries a single-use state bound to the account that
  started it, and PKCE. A private clone gets a one-repository, read-only token through git's
  environment, never its arguments or the checkout's configuration, given only to git running as the
  dashboard in a repository of its own (never to a git of the folder's account, whose own Git settings
  could send it elsewhere), and the token is revoked when the clone ends. See [Connecting GitHub](docs/guides/github.md).
- Before a GitHub merge from a repository, Local Git or a deployment, the dashboard checks the
  reviewed repository, pull request number, base branch and full head commit against a fresh
  read. GitHub checks the head commit again during the merge. A base branch change between
  that last read and the merge can still take effect.
- Local Git uses the server's Git credentials. For a reviewed **Push and open** request, the server
  checks the local comparison commits and verifies the remote's actual fetch and push addresses
  against the source repository before publishing the reviewed commit to the named branch.
  For a fetched base, the comparison remote must fetch from the reviewed target repository.
  The server names that repository explicitly when creating the request, even if the GitHub CLI
  default changes during the push, and checks the repository in the returned link.
  A fork must belong to the signed-in GitHub user and point to the target repository as its
  parent. The two need separate remotes to preserve the parent's tracking refs. This check
  does not fetch changes from the remote.
- On the database settings page, only a dashboard administrator can see a saved value waiting
  for a restart, where the engine supplies one. The server omits that value for settings it
  identifies as sensitive, including for administrators. For other accounts, it also hides
  the running value and default of a sensitive setting. A saved value does not guarantee that
  the database will accept it on restart.
- Every state-changing request lands in the audit log.
- The Files page keeps the earlier contents of each file it saves over, so a save can be undone. They
  are copies of whatever those files held, `.env` files and keys included, kept under the data
  directory (`file-versions/`, folders 0700 and files 0600, root's alone), at most 50 per file and
  512 MiB in all by default (`JD_FILE_VERSIONS`, `JD_FILE_VERSIONS_MB`; `0` turns it off). They are
  served only to whoever may read the file itself, through the same roots, and a picture's version
  through the same closed list of types as the file. A backup run's copy of a file is listed beside
  them, and its content is read out of the archive only for an administrator, as downloading the
  archive is. A secret you rotate out of a file is still in its
  earlier versions until they age out.
- A delete on the Files page goes to a Trash instead of being final, and Find answers from an index of
  file names. Both live outside the folders you browse and are root's alone: the Trash is
  `.jd-trash` under the data directory (`/var/lib/just-dashboard`) for what shares its filesystem, and
  at the top of each other mount (folders 0700, records 0600), each item kept with its own owner and
  mode; the index is `/var/lib/just-dashboard/files-index/` (0700, its file 0600), because it lists
  every path on the server. The Trash is bounded by time (`JD_FILES_TRASH_DAYS`, 30 by default, every
  removal audited) and by Empty Trash; the index by the names on disk, one line each, rebuilt in place.
  No backup takes a Trash folder along unless a job names it as a source, so a deleted file does not
  travel on to a backup destination; nor does a backup copy the index, the picture thumbnails or the
  records of unfinished uploads. Earlier versions of edited files are part of a backup of the data
  directory.
  Deleting from the Trash, emptying it and a permanent delete need the destructive capability; a
  restore is a file write and lands only inside `JD_FILE_ROOTS`. A Trash folder is opened once per
  operation and used only through that open handle, checked to be the dashboard's own and closed to
  everyone else, because the top of a mount may belong to another account that could otherwise swap
  the folder for one of its own and choose where root moves a restored file.
- The assistant, when you set one up, sends your question and what it reads to the model you chose, with
  the master key, saved provider and connection credentials, deployment secrets and recognisable
  credential patterns masked in tool results. Treat other sensitive output as potentially visible to
  the provider. An image you paste into its chat is
  the exception: it is sent as it is, because masking reads text, so a secret in a screenshot reaches the
  model, as the box says while one waits to be sent. It acts through the dashboard's own
  routes as you, with your whole role — whatever you could do in the dashboard, including what runs commands
  on the host — and every change is in the audit log under your name, marked as the assistant's. If your role
  has the terminal, it can also run shell commands on the server as the terminal's account, in a terminal window
  of its own that you can open and watch on the Terminal page; a command that is not a plain read, and anything
  it types into a running program, waits for your Allow unless you gave it full access, and each one is in the
  audit log. When a command asks for a password, you type it into a field in the chat that goes straight to the
  terminal: the assistant and its model never see it, and it is not saved or logged. It cannot sign in, change your password, second factor, passkeys or sessions,
  let Just Hub sign you in (or stop it), make an API key, uninstall the dashboard, attach to your own terminal windows or a stream, or read a database
  connection you marked protected. It asks before any change unless you give it full access,
  which runs everything your role allows without asking; for an administrator that includes what outlasts the
  chat, such as a new account, an SSH key, a sudo rule or a VPN peer. Text it reads, such as a log line, can try to talk a
  model into something, so leave "Ask before changes" on where someone else's text can reach it. In that mode
  it also asks before a read that is sent to another machine, such as a DNS lookup, a certificate scan or a
  ping, because a name to look up can carry what it has read off the server; what it reads still goes to the
  model you chose. Its chats
  are yours alone, saved encrypted on the server.
- The session cookie stays the dashboard's. It is `__Host-jd_session` — HttpOnly, SameSite=Strict,
  Secure and sent to no other name — and the previews, tailnet-only apps and container ports the dashboard
  publishes on its own tailnet name, or a deployment on the dashboard's own domain, are never sent it: browsers send
  a cookie to every port of its name, so the dashboard's proxy takes it out before the app sees the
  request. Upgrading signs nobody out.
- **Sleep when idle** opens a Unix socket only while a live release can sleep or an app is asleep.
  Host nginx uses `/run/just-dashboard/wake.sock` by default. Docker Caddy uses its own volume.
  The dashboard checks the connecting process's kernel credentials and executable. Only root can
  use the Caddy socket. The nginx socket allows the configured worker group. If the group is unknown,
  other local processes can connect, but the dashboard still requires the host's installed nginx
  executable. A wake can only start an app asleep by design, the same action a visit to its domain triggers.
- A container port bound to `127.0.0.1` stays on this server unless an administrator shares it on the
  tailnet from the Docker pages. A share is served by Tailscale on this server's tailnet name alone,
  never funnelled to the internet, is audited, and is withdrawn while the container it follows is not
  running, so its address never reaches a container that took the port after it. A deployment that asks
  for a password or admits only named people on its tailnet address is never shared, since a share
  reaches the container past that check.
- The optional [server heartbeat](docs/guides/administration.md#hear-when-the-server-goes-offline)
  sends an empty GET to the public HTTPS ping URL an administrator supplies. The monitor sees the
  server's outgoing address and when each ping arrives. The dashboard seals the URL with the master
  key and omits it from responses and the audit trail. Keep it secret because another sender could
  mask an outage. Replace it at the monitor as well as in the dashboard if it leaks. Each connection
  checks all resolved addresses before dialing, verifies TLS and follows no redirect. A hub session
  cannot set, test or remove this heartbeat.
- Linking to a just-dashboard.com account is optional and outbound only. A command from the site runs
  only if its signature verifies against the key pinned at link time and its kind is within the scope
  you chose; linking is a browser-session action for an administrator, or root at the terminal.
- A just-dashboard.com address (app domains) is optional and held through the same link. Claiming a handle
  **publishes this server's public IPv4 address in public DNS** under just-dashboard.com, so claiming and
  releasing are browser-session actions for an administrator, never an API key or the assistant, and
  releasing is in the destructive budget. A handle can also be chosen by the account's owner on the site,
  on the link's approval page or the server's page; the server then claims that one by itself, with the
  same signed request from its own address, and `JD_APP_DOMAINS=false` ignores it. The new outbound calls are signed requests on the link
  (`GET/PUT/DELETE /domain`, the challenge values); the site keeps its DNS token and changes only this
  server's three names. The wildcard's certbot hook reaches the backend only on loopback with a credential
  the backend writes 0600 in its data directory, and can only publish a challenge for this server's own
  handle. No certificate is ever ordered for a single app name under the zone.
- Connecting to a Just Hub is optional and outbound only, to one machine on the server's own tailnet,
  reached only over the tailnet. It has its own key, pinned hub key, counter and audit name, separate
  from the just-dashboard.com link, and a hub's command runs only under the same checks and the scope
  you chose. The hub also receives pending package counts, reboot status and counts of successful and
  failed sign-ins over the last day. These counts contain no names or addresses. At any scope, the
  heartbeat separately lists opt-in Hub sign-in grants with the Dashboard user ID, username and chosen
  Hub user. From `operate` up it also reports certificate names with their days left and each deployment's
  fixable image-scan findings. The hub's key is pinned when you approve and nothing the hub sends later can change it. The
  hub's tailnet machine is pinned too, so if another machine takes the hub's name the server sends it
  nothing and the connection goes quiet until you reconnect. What the hub sends to show (notices, server
  names, its messages) is shown as the hub's, never as the dashboard's own prompt. The one-time token the
  hub gives for the terminal is read only from standard input, never from the command line. The hub's
  discovery probe is behind the network allowlist and answers nothing but whether the server can be
  connected. `JD_HUB_LINK=false` switches all of it off.
- What a hub may ask beyond its scope is off until you turn it on. Newer hubs can ask a server to install
  system updates, reboot, add or remove SSH keys of its users, keep backups on another of your servers, test
  that backups restore, check public sites, receive deployment logs, or copy, move and deploy apps. Each has its own
  switch on **Dashboard settings → Hub**, off until an administrator turns it on in a dashboard session (never an
  API key, a hub sign-in session or the assistant), and each says what someone who took over the hub could
  do with it. The SSH-keys switch amounts to giving the hub a shell. With that switch on at `maintain`,
  the heartbeat can include Linux usernames and public key fingerprints. SSH key management reaches
  only `root` and accounts people sign in to, never the dashboard's own. It writes a key with no options
  and refuses to remove an account's last way in over SSH. Turning a switch off stops the
  next request and never undoes what was done; disconnecting the hub turns them all off. A hub asks only
  for what a server's dashboard version supports, and only what is on; just-dashboard.com can never ask
  for any of it. The dashboard leaves credentials out of command results and heartbeat reports.
  An upgrade the hub asks for is the Packages page's own Upgrade and is listed
  there as the hub's; a reboot is asked of the host's systemd only after the hub has the answer, never while
  packages are being upgraded, installed or removed, and not at all if its switch was turned off in the seconds before; it is
  refused on a host where the dashboard cannot ask systemd for one. An app copied through it travels with
  every secret value left out. An app the hub opens with a secret to fill, or with a check that needs a
  decision, waits as a draft for a person on this server. A deployment the hub starts never gets
  host-equivalent access (privileged, the host's network, the Docker socket, added capabilities, devices or
  GPUs), nor this dashboard's own address or a domain another project here uses, without a person. With a hub connected at `operate` or above, it also sees each backup job's target, whether it is
  encrypted, the size of its newest backup and its last restore test.
- **Check public sites for the hub** lets a hub at `operate` or above request a GET from this server's
  network. A compromised hub could direct requests to public addresses and test for words on pages
  available from this server's IP. The dashboard sends no cookies or credentials and ignores proxy
  settings. It checks all addresses before every connection, including on redirects, and dials only a
  checked IP. A single non-public address blocks the hop, including private, loopback, metadata and
  tailnet addresses. The hub can request a check without certificate verification. It gets the outcome,
  status, timing, redirect count, certificate expiry and optional word match, never the page or headers.
  Keep secrets out of the URL and word, which can appear in the local audit log.
- [Approved scripts](docs/guides/linking-and-usage.md#approving-a-local-script-for-just-hub) require
  a separate switch, Maintain scope and the original administrator's local approval for this link.
  A compromised Hub can repeat an approved revision within the server's limits. It cannot supply
  source, arguments, a path, an account or environment variables. Dashboard checks the root-owned
  file and execution policy again before starting a restricted systemd service. Editing the file
  invalidates approval. Turning off the switch or unlinking clears approvals. Only the ID, digest
  and job status go to Hub. Review dependencies too, since local programs and data can change.
- *Send this server's deployment logs to the hub* lets a linked hub at `operate` or higher set up
  delivery of every project's output and HTTP request records. These can contain sensitive information,
  including secrets an app prints. The dashboard seals the hub's token and sends it only to the linked
  hub's HTTPS ingest address over the pinned connection. It ignores response text and keeps the token
  out of the audit log. Turning the switch off leaves delivery running. To stop delivery, pause or remove
  the managed drain under **Deployments → Log drains**, or disconnect the hub. Disconnecting deletes
  the managed drain and leaves manual drains alone. Starting or resuming a managed drain sends
  only records dated after that activation. A rollback to 0.9.22 leaves the managed row without a
  usable destination, streams or credentials in that version. Before a planned downgrade, disconnect
  the drain in Hub to revoke the token and remove any remaining managed row in the dashboard.
- Release builds refuse the experimental exact-archive recovery commands. A finished
  backup receipt alone cannot attest to isolated restoration. Never install a
  `hublinktest` build on a production server. That test profile can use a loopback
  Hub to start a disposable application from a local image and restored volume copies.
- Backup partners (*Keep this server's backups on another server*) let a hub pair two of your servers. The
  server that keeps the backups makes one account per sender, `jdpeer-…`, with no password, no shell and
  exactly one key, which its own SSH rule holds to SFTP inside a folder of its own: no shell, no forwarding,
  no tunnel, no terminal, nothing outside the folder. The key itself carries `restrict` and a forced
  `internal-sftp` as well, so it runs nothing but SFTP even if another SSH rule overrides that one. The rule is
  checked with `sshd -t` and against the server's effective configuration, for loopback and for connections from
  the tailnet, and put back if either fails. One limit remains: the keeper does not know the sender's own tailnet
  address, so an earlier `Match Address` block of your own on a narrow tailnet range could still take the folder
  limit (`ChrootDirectory`) away for that sender alone, leaving it SFTP to whatever its account may read; the
  dashboard writes no such block. **System users** will not edit such an
  account. The sending server writes only to an address on your tailnet, with the keeper's host key pinned
  from the start, and its partner jobs are always encrypted with its own backup key, which cannot be turned
  off for them: the keeper holds archives it cannot read. The sending key never leaves the server that made it.
  A partner's folder has no quota of its own, so the keeper keeps a disk floor for its own data: when less than
  the larger of 2 GiB and 5% of the disk is free for them, every partner's key is taken out of use and its
  sessions ended until there is room again, and the Backups page says so.
- Moving an app with its data (*Copy or move apps between this server and others*) lets the hub have a server
  hand its backup key to **a keeper it already sends its backups to**, and to no other. The key never passes
  through the hub, not even encrypted: the server reads the key to encrypt to from the keeper itself, over the
  link its backups already use (its own key, the keeper's host key pinned at pairing, an address on your
  tailnet), and writes the encrypted key back over that link. The hub names no key. Someone who took over the
  hub, with backup partners also on and a machine of their own on your tailnet, could first make that machine a
  keeper and then have the key sent there, which would let them read that server's backups; the switch says
  so. Each hand-over spends the destructive budget and is in the audit log beside the key exports. The
  receiving server reads the encrypted key once, without following a link, opens it only in memory, keeps it
  sealed with its master key as a key that opens archives (after making its own, so it never becomes its own),
  restores only an encrypted backup made after the time the hub says the app was stopped on the other server, and
  writes only into volumes it made and labelled for the very project that move made, never again once the app has run on them. A
  backup adopted this way is never restored in place from the Backups page, since the paths it names are the other
  server's word. Which app's volumes a restore takes from that backup, and the image the restored app runs, are the
  hub's word: the definition it hands over names them, and running a copied definition runs the images it names.
  With the switch on at both servers, someone who took over the hub could have any volume that one backs up to
  the other restored on the other, in a container of their choosing, and deployed at once; the switch says so.
- Hub sign-in is the one thing that comes in the other way, and it is off unless the operator sets
  `JD_HUB_SIGNIN=true`. Then the hub may open this server for an account that chose "Let Just Hub sign
  me in" (with its password and code), through one credential: a single-use ticket the hub signs with
  its pinned key, valid for about a minute, for one account, one hub user and the device that asked,
  redeemed at `POST /api/v1/auth/hub/enter`. The hub's own authenticator code stands in for this
  server's. Anyone who takes over the hub can then sign in as those accounts, so a session opened this
  way lasts at most two hours, is refused by the dashboard's own forms that make, change or reveal keys,
  accounts, passwords, authenticators, passkeys, Linux or database users, database passwords, secret
  variables, VPN peers, saved credentials or links, or change the dashboard's own settings, and ends as
  soon as its grant, the link or the switch does, or the link goes quiet, with every terminal or other
  live connection it opened. Everything it does is in the audit log as done through Just Hub, with the
  hub user and the session. What it does not stop: the Files page reads every file on the server as
  root for every role, so a hub session can read every credential on disk; with permission to change
  files it writes any file, and an administrator's hub session has the terminal, so for those accounts
  it is as good as root. The full list and its limits are in
  [the invariants](docs/internal/security/invariants.md#the-exception-hub-sign-in), and the security
  review the owner signs before turning it on is
  [docs/audits/2026-11-05-hub-signin/security-review.md](docs/audits/2026-11-05-hub-signin/security-review.md).
- The Files page can fetch a link onto the server (New → From a link), for accounts that may change
  files. The download is made by the server as the dashboard, so it can reach whatever the server can:
  the internet, and also the loopback, the private network, other containers and a cloud provider's
  metadata address. That is no more than such an account already has, since writing any file as root
  is root, but it means a link pasted from somewhere else is fetched from inside your network. Only
  `http` and `https` links are followed, through at most ten redirects that stay on those schemes; the
  request carries the link and a user agent and nothing else, no cookie and no header of the
  dashboard's; the audit log records the link without its query string, where signed download links
  keep their secret. A fetched file and an upload in pieces are staged root-only (0600) beside where
  they go, never visible under their name until whole, and never replace a file unless asked. An upload
  in pieces is recorded in the dashboard's data folder (`file-uploads`, 0700, one 0600 record each, at
  most 512), and one left untouched for a day is removed with its bytes. Every transfer stops, with a
  sentence, before it would leave the disk with less than two per cent free (between 64 MiB and 1 GiB).
- [The usage count](docs/guides/linking-and-usage.md#the-usage-count) is off until an administrator says yes, and is three fields with no ID.
- The Files page keeps small copies of pictures so a folder of photographs lists quickly. They are
  made only of a file the person could already open in Files, kept in `thumbnails` under the data
  directory (readable by root alone, at most 256 MiB, the least recently used removed first), and a
  picture claiming more than 50 megapixels is never decoded. A Markdown file is shown rendered but
  never as HTML: its script, styles and `javascript:` links are shown as text, and a picture from
  another site in it is not fetched.

### Roles

| | `readonly` | `limited` | `admin` |
| --- | :---: | :---: | :---: |
| View everything, and read any file as root | ✅ | ✅ | ✅ |
| Start / stop / restart, Git, write any file as root | | ✅ | ✅ |
| Terminal, delete, prune, restore, updates, accounts, firewall | | | ✅ |
| **Can become root on the server** | reads what root reads | **yes** | **yes** |

**A role decides which buttons an account has, not how far it can be trusted.** There is no role for
someone you would not trust with the server:

- **`admin` is root.** It has the terminal.
- **`limited` is root too.** The Files page writes as root, anywhere inside `JD_FILE_ROOTS`, which is
  the whole server unless you narrowed it. A `limited` account can therefore add its own key to
  `/root/.ssh/authorized_keys`, or write a sudo rule or a cron job, and from there do anything an
  administrator can. What it lacks is the terminal, the delete buttons and the accounts page, not the
  power. Give it only to someone you would give `admin`.
- **`readonly` changes nothing and reads everything root can read**: `/etc/shadow`, SSH private keys,
  every project's `.env`, and the dashboard's own `.env` and database (`/var/lib/just-dashboard`).
  Those two together hold `JD_MASTER_KEY` and everything sealed with it, so a `readonly` account can
  open every password, token and key the dashboard stores and every account's two-factor secret, and
  it has every account's password hash to guess at. The pages mask secrets; the Files page reads the
  files they are kept in. Give `readonly` only to someone you would let read the whole disk as root.

An API key carries its role's permissions subject to session checks. For example, opening or
attaching to a shell as another host account requires an administrator session. Assistant settings
and changes to the dashboard's app domain require a local administrator session.

This is how the dashboard is built, not something it overlooked, and it is the owner's decision to keep:
it is one panel for the people who run one server. `JD_FILE_ROOTS` narrows the Files page, for every
role at once, administrators included. Keeping the dashboard's own files and the paths that grant
root away from the roles below `admin` is not built;
[what that would take](docs/internal/security/invariants.md#what-a-role-is-and-what-it-is-not) is
written down with the decision.

### When someone who had an account should no longer be trusted

Anyone who had an account, of any role, could read `JD_MASTER_KEY` and the database, and so everything
stored in the dashboard, along with every file on the server. Remove their access and
[rotate the master key offline](docs/guides/administration.md#rotate-the-master-key). Replacing the
key in `.env` by hand loses access to stored secrets. Rotation protects future store contents.
It cannot take back passwords or keys already copied.

Change the passwords, tokens and keys saved in the dashboard (database connections, Git and DNS
credentials, backup destinations, deployment secrets), the server's SSH keys and account passwords,
and every dashboard account's password and authenticator. Revoke sessions and API keys and review
access to backup archives. Older copies of the dashboard database still open under their original
master key. The backup archive identity itself stays the same. See [the master key](docs/internal/security/master-key.md)
for the verification and recovery guarantees.

## Read further

- [The complete security invariants](docs/internal/security/invariants.md), which every change has to keep
- [What a deploy key can and cannot do](docs/guides/cli.md)
- [What linking to just-dashboard.com, or connecting to Just Hub, sends](docs/guides/linking-and-usage.md)
