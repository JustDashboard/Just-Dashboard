# Changelog

Every release of Just Dashboard, newest first.

**This file is generated.** The source is [`backend/internal/selfupdate/changelog.json`](backend/internal/selfupdate/changelog.json), which is the same file the dashboard reads — both the copy compiled into your build and the one it fetches to find out whether a newer version exists. Edit that, then run `scripts/release.sh <version>`.

## 0.10.3 — 25 December 2026

**Updated controls and menus**

Buttons, fields and menus now match Just Hub. Selected checkboxes and switches turn blue, and controls show stronger borders when you request more contrast in your system settings.

### Changed

- Use consistent controls across the dashboard
  - Buttons, search boxes, text fields and dropdowns share a darker background and finer borders. Menus have more rounded corners and highlight the current item as you move through the list.
- Show selection and contrast preferences more clearly
  - Checked boxes and switches use a blue fill with a dark mark. With higher contrast enabled, field borders stay visible both at rest and under the pointer.

## 0.10.2 — 24 December 2026

**Faster pages, Docker tools and tighter access controls**

Pin the pages you use most, trace a published port and review Compose changes beside the editor. This release also fixes backups of folders containing sockets and tightens checks on sessions, proxies and API requests.

### Security

- Tighten session checks and protect saved credentials
  - Opening or attaching to a shell as another host account requires an administrator session. Use a local administrator session to change assistant settings or the dashboard’s app domain. The assistant also masks saved server credentials in tool results when there are no deployments.
- Check trusted proxy addresses and reject ambiguous requests
  - If you use a custom trusted proxy, send a valid final address in X-Forwarded-For or use X-Real-IP when that header is absent. Forwarded alone is refused. The bundled Caddy configuration already supplies the address.
- Check which process wakes a sleeping app
  - The dashboard checks the proxy’s executable and credentials on each connection. The wake socket follows changes to the nginx worker group. Newly provisioned Caddy proxies use a pinned image.

### Added

- Pin frequently used pages in the sidebar
  - This browser remembers the pages you pin for your account. A compact view picker keeps more room for Files, Terminal, Git and databases on smaller screens.
- Trace published Docker ports and review Compose changes in place
  - Administrators can follow a port through Docker, the firewall and the proxy without sending traffic. In a stack, compare a draft with the saved file and open the deployment preview or history below the editor.

### Changed

- See useful readings sooner
  - Pages can show the first results while slower checks finish. Docker and database views keep the last readings visible when a refresh fails.
- Review Docker configuration without losing an edit
  - Inspect containers, networks, images and volumes alongside their settings. Credentials start masked. Resume an unfinished container edit after checking another tab.
- Use the final dashboard address with the CLI
  - The CLI refuses redirects. The Go SDK returns an error for non-JSON responses larger than 64 MiB, including CSV exports. The TypeScript SDK honours cancellation while waiting to retry.

### Fixed

- Keep backups running when a source contains Unix sockets
  - The archive skips socket files and identifies the path when a file cannot be archived. Run history and log output now share one page scroll.
- Avoid false configuration warnings during a dashboard rebuild
  - The dashboard ignores temporary helper containers when it checks the installation and uses the defaults when the settings file is absent.

## 0.10.0 — 18 December 2026

**Signed releases and a lighter installation**

Verify official updates, pull prebuilt images on supported Linux servers and adopt existing services one at a time.

### Security

- Require a signed tag for official updates
  - Starting with this version the updater verifies the requested tag with an embedded SSH public key. Earlier versions still use their previous checks when installing this release.

### Added

- Install the prebuilt backend and frontend on amd64 and arm64
  - Setup and updates use the image digests in the signed tag. If either image is unavailable or the build inputs have changed, both services build locally.
- Rehearse and rotate the dashboard master key offline
  - Back up the matching key separately. Copies created before rotation still need the old key.
- Plan a migration for an existing service
  - Review occupied ports, backup and rollback options, open the tool that manages the service, then return and check the result.

### Fixed

- Keep the same exit logs open across the hour
  - When a restart loop moves into a new hour in Docker Events, Last lines keeps the original request and output without fetching them again.

## 0.9.28 — 18 December 2026

**Follow operations and prepare for recovery**

Come back to a running Compose job, see which alert deliveries still need a retry, and check recovery readiness. A new server inventory helps you get started without disturbing existing services.

### Added

- See recovery checks and urgent server problems together
  - Recovery links to missing or overdue copies, failed restore checks, remote destinations, backup key export and current host alerts.
- Inspect what is already running during setup
  - Found on this server lists containers, Compose projects, databases, reverse proxies and occupied ports. The review is optional and leaves the services running.
- Find active work and recent failures in Operations
  - Filter jobs, deployments, backups and maintenance together. Reopen the job output or the run that needs your attention.

### Changed

- Reconnect to a Compose operation after closing the tab or losing your connection
  - Open the stack or Operations to follow the same job. If the backend itself was interrupted, check the stack before retrying. The dashboard never replays the command.

### Fixed

- Retry host, database, proxy and traffic alerts for each destination separately
  - Pending sends survive restarts. A channel that already accepted the alert is skipped on retry. Editing a channel or rule cancels its pending sends.

## 0.9.27 — 18 December 2026

**See what you can recover**

Tell a configured backup apart from one that ran and one that passed a restore check. See when an update could not copy the dashboard database, and keep the evidence an alert linked to through sign-in.

### Changed

- See which backups ran and which passed a restore check
  - A job definition alone no longer counts as a successful backup. Coverage distinguishes a recent copy, a verified restore, a failure and an overdue job.
- Check the pre-update database copy on the Version page
  - The last update shows the path or explains why there is no copy. Updates can still succeed when the copy fails. Automatic rollback restores only code and images.
- Load backup job details in batches
  - Opening Backups no longer needs a separate set of database queries for every job.

### Fixed

- Recover containers left paused by an interrupted backup
  - After a restart the dashboard checks for unfinished backup pauses. It leaves containers you had already paused alone.
- Open a deployment comparison or traffic alert after signing in
  - The link keeps the selected releases and optional run, or the request window around the alert. Unrelated form values and commands are discarded.
- Retry failed backup schedule reloads and report the problem
  - A saved change that the scheduler could not apply is visible until scheduling catches up.

### Removed

- Remove ten unused frontend declarations and correct stale contributor references

## 0.9.26 — 17 December 2026

**More room for details and guided setup**

Open an item with the full page to work in. Review a new proxy site or a backup import before committing, and reopen a deployment comparison from its link.

### Added

- Reopen a comparison between two releases
  - Copy the comparison page address to return to the same project, environment and pair of releases.

### Changed

- Give the selected item the full width of the page
  - Process, package, account, database, network, proxy, backup and deployment details no longer repeat the list alongside the item. Use Back to return to the list and pick another item. The previous and next arrows and their Alt shortcuts are gone.
- Review a new proxy site in three steps
  - Starting from scratch or copying a site opens a dedicated page. Choose what to serve, set the address and routing, then check the server preview before saving.
- Choose how to handle backup copies before importing
  - Open Import from Backups to select a destination and browse the available backups. Review the selected archives and choose whether to keep local copies before importing.
- See what Just Hub can do on this server
  - The Hub page shows current grants and separates activity, permissions, personal sign-in and shared data. Administrative controls remain limited to administrators.
- Keep column headings in sight while reading the audit log
  - On wide screens the records scroll together with the page, with the column headings pinned above them.

### Fixed

- Protect original backups when keeping a copy
  - Import refuses a local copy folder that points to the source folder. Using the same folder could remove the original archive before it was read.

## 0.9.25 — 17 December 2026

**Start with Essentials and add features as you go**

New installs start with a shorter sidebar and fewer host packages. Pick Full or Custom during setup, or change what you see later in Settings → Features. Upgrades keep your workspace.

### Added

- Choose Essentials, Full or Custom during installation
  - Essentials uses the existing shell and skips optional tools including certbot, GitHub CLI and packet capture. Custom adds the tools for the features you pick. Full keeps the previous package selection. All three use the same dashboard images.
- Choose server defaults without changing other accounts
  - A local administrator can change the starting workspace for new accounts and turn background file indexing on or off. Essentials and Custom start with on-demand file searches. Existing backups, deployment schedules and certificate renewals keep running.

### Changed

- Start with the server’s selection and add individual features
  - First sign-in suggests tools for existing projects, databases and nginx sites. Settings → Features controls your sidebar, Overview and how many tabs you see. Search and saved links can still open the other pages your role permits.

## 0.9.24 — 16 December 2026

**Server outage alerts and on-demand wake sockets**

An independent monitor can alert you if this server goes offline. Deployments that sleep now use a temporary socket outside the nginx configuration directory.

### Added

- Get a Telegram or Slack alert when the whole server goes offline
  - Under Monitoring → Alerts, enable Server heartbeat with a public HTTPS ping URL. The dashboard checks in every minute. Set up notifications on an independent monitor so it can alert you when those pings stop. The heartbeat starts off.

### Changed

- Keep the nginx wake socket under /run/just-dashboard
  - Sleeping routes move to the new socket during the upgrade. JD_WAKE_SOCKET_DIR sets a different runtime directory. The Docker Caddy ingress keeps its existing socket location.

### Fixed

- Create the wake socket only when an environment can sleep or is already asleep
  - An installation that never uses Sleep when idle no longer leaves a listening socket under /etc/nginx. The dashboard also cleans up unused wake sockets left by older versions.
- Keep the default shell selector labelled while account settings load
  - The Shell control on Account defaults now carries its own accessible name even before a shell is selected.

## 0.9.23 — 16 December 2026

**Website checks, deployment logs and approved scripts for Just Hub**

Choose what a linked Just Hub can ask of this server. Each of the three new switches starts off under Settings → Hub.

### Added

- Check public websites from another server
  - With Operate or Maintain access, Just Hub can ask this server to confirm whether a public website responds. Dashboard checks every address before connecting and repeats that check for each redirect.
- Set up a deployment log drain from Just Hub
  - Let the linked Hub configure a drain for deployment output and request logs. Turning off the switch blocks further Hub changes and leaves delivery running. Pause or remove the drain to stop delivery. Disconnecting the Hub leaves your own drains alone. Before downgrading, use Disconnect drain in Hub to revoke its token and remove any remaining managed drain in Dashboard.
- Approve an exact script revision for Just Hub
  - The original administrator can review, save and approve a script installed locally by root. With Maintain access, Hub can request that revision and see the job outcome. The script runs as a restricted systemd user. Editing the file requires fresh approval.
- Match completed backups to Hub requests
  - The linked Hub can tell which backup run finished for its request. Backups started elsewhere keep their own status. A restore test is still needed to check that the backup can be recovered.

### Changed

- Show up to 1,000 servers in the Hub switcher
  - The switcher and command palette can now list twice as many servers when the Hub shares its directory.
- Update the release images and dependencies
  - The backend image uses Go 1.26.12 with updated networking and cryptography libraries. The frontend includes updated dependencies for diagrams, formulas and build tools.

## 0.9.22 — 15 December 2026

**Docker details, backup checks and security history**

Inspect containers, images, volumes, networks and stacks on their own pages. Try a backup destination before saving a job and see which sign-ins failed even on servers without lastb.

### Added

- Share a container’s local port on the tailnet
  - A port published on 127.0.0.1 can be shared with your tailnet.
- Try a backup destination before saving the job
  - Set up a job in three steps. The dashboard checks the settings and explains what needs to change if the job cannot run.
- Search a repository’s branches and tags
  - The search covers local branches, remote branches and tags.
- Inspect bans, alerts and login history
  - Open a fail2ban jail to see its bans or switch to the journal. Upgrade the CrowdSec hub, read Suricata rules and end a session that has no process. Where lastb is missing, the dashboard looks for failed sign-ins in the journal or authentication log.

### Changed

- Before going back to 0.9.21 or earlier, confirm or restore any pending SSH change
  - Use scripts/manage.sh rollback after you confirm or restore the change in the dashboard. SSH settings now live in 00-just-dashboard.conf. Rollback moves them back to 99-just-dashboard.conf for the older version. It stops if an SSH change is still open or the move would change the settings sshd uses.
- Inspect Docker resources on pages of their own
  - Containers, stacks, volumes, images and networks have dedicated views. Reclaim space from the lists. Compose actions use the stack’s project name, files and environment files and refuse to change the dashboard’s own stack.
- Read details directly on the page
  - Open a VPN peer, network namespace, preview or DNS record by its own address. GitHub repositories, Remote Desktop and the proxy overview put the current state and actions first. Backups and Security open on the records and findings that used to sit below a diagram.
- Node deployments leave development tools out of the runtime image where possible
  - The recipe uses standalone output for ordinary Next.js starts and keeps tools needed by start commands such as migrations.

### Fixed

- Use the words on a button or link to activate it by voice
  - Accessible names now include the visible labels. Views keep their place as data arrives.
- See job output even when a job ends immediately
  - A fast job could finish before the console knew to read its output. The console now sees the start of the job even in that case.
- A restore from the hub keeps its project name
  - A second request during a restore could mistake the project for an unrelated one and suggest deleting it.
- Unexpected output from ss no longer takes down the dashboard
  - Only the affected socket reading fails.
- Terminal changes take effect in the order you made them
  - When you change a tmux session option twice in quick succession, the last value wins.

## 0.9.21 — 6 December 2026

**Reboots are noticed again, and restore tests without Docker are not failures**

In the Docker install, the dashboard and a linked Just Hub can once again see when the server waits for a reboot. A restore test that could not run because Docker did not answer is no longer reported as a failed backup.

### Fixed

- A server waiting for a reboot says so again
  - In the Docker install the dashboard never saw the host's reboot flag, so Packages and a linked Just Hub always said no reboot was needed, even after a new kernel. Just Hub's update runs now reboot the servers that need it.
- A restore test that could not run is not a failed backup
  - When Docker does not answer, a restore test now says it could not run, on the Backups page, to a deployment's backup gate and to Just Hub, which no longer raises a backup alert for it. A test that ran out of room or was cut short by a restart reads the same way.

## 0.9.2 — 5 December 2026

**Who used the machine, graphics cards, a calmer Docker and Just Hub can do more**

Processes shows who used the server over time and how much each process sends and receives. Metrics reads graphics cards. The Docker overview and Containers page are simpler lists with bulk actions, network shares show beside disks, and the map keeps its systems apart. A linked Just Hub can now do more for a server, but only what you turn on in Settings, Hub.

### Added

- Processes shows who used the machine over time
  - Once a minute the heaviest workloads by processor, memory, disk and network are recorded, so the Processes page can show the past as well as now. Recording follows JD_METRICS_RETENTION; 0 records nothing.
- Network use per process and workload
  - The Processes page says how much each process and workload sends and receives, and the recorder keeps the same figures every minute.
- Graphics cards on Metrics
  - On a server with an NVIDIA, AMD or Intel card, Metrics and a process's page show how busy each card is, its memory, temperature and power where the driver reports them, and which processes hold its memory, with a week of history.
- Network shares beside disks
  - NFS, SMB and other mounted shares are listed with the server's disks, without the sign-in in their names.
- Just Hub can do more, only where you allow it
  - A linked hub can now add and remove SSH keys, install updates and reboot servers in turn, test that backups restore, pair two servers as backup partners, and copy, move, stop, start and deploy apps. Each power is off on every server until an administrator turns it on in Settings, Hub, and unlinking turns them all off again.

### Changed

- The Docker overview is four calm lists
  - The processor and memory band and the engine picture are gone; the overview opens on its containers.
- The Containers page is the list itself
  - Every container with its owner, grouping by project, filters and actions on many containers at once.
- The map keeps its systems clear of each other
  - Frames no longer overlap or show through each other, a box dropped on another moves to the nearest free spot, each frame can be shaped, and saving the arrangement is shown. Two maps open side by side keep each other's arrangement.
- Sign-in and first-run screens stand on plain black
  - As Just Hub's do, without the coloured background.

## 0.9.1 — 29 November 2026

**App addresses, a GitHub page, a Trash for Files and faster deploys**

A linked server can give every app an address under just-dashboard.com. A GitHub page manages your repositories beside Local Git. Files deletes to a Trash and keeps earlier versions of what it saves. Deploys are faster, builds can read their database, requests are kept for 30 days and a media server is set up in one go. The dashboard also takes on the look of Just Hub. Read the warning first: older release images are now removed.

> **Needs attention before you upgrade.** About a minute after this version starts, each deployment environment keeps the images of its live release and the five successful ones before it, and older ones are removed for good. Pin any older release you want to keep before updating. The source folders of earlier releases are removed too: if a Compose app writes into a folder of its own repository (a mount such as ./data), copy what earlier releases wrote there first. Builds can now reach a linked database, and may create missing tables or seed an empty one before the release is live. A connected Just Hub is sent more about this server. A backend run outside Compose with a network list that admits every address no longer starts.

### Security

- Published databases say when they are not encrypted
  - Publishing warns about it, the connection string for another machine asks for TLS once the server speaks it (not for MySQL), and new PostgreSQL servers log who connects. A database that requires TLS keeps its pooler on this server.
- The variable list no longer shows parts of values
  - Every value is drawn as the same mask, whatever its length.
- HSTS is sent only for real host names
  - The default localhost address no longer tells your browser to use HTTPS on every localhost port. A browser that already learnt it keeps it until it expires or you clear it.
- Database passwords stay off command lines
  - Rehearsals, data copies and preview branches now replay SQL dumps over a database connection. A Postgres server whose password is given only as a file (POSTGRES_PASSWORD_FILE) can no longer be copied this way.
- Tighter network list, audit and limits
  - A backend run outside Compose refuses to start if JD_ALLOWED_CIDRS admits every address. Downloading or exporting an Nginx site is audited, and agent mode's request for information before enrolment is rate limited.

### Added

- An address under just-dashboard.com for every app
  - A linked server can hold a handle, and its apps answer over HTTPS at names such as shop.acme.just-dashboard.com, with no DNS records to create and one certificate that renews by itself. Nothing happens until a handle is chosen; claiming one publishes the server's IPv4 address in public DNS, and JD_APP_DOMAINS=false turns it off.
- A GitHub page, and Git is now Local Git
  - An administrator sets up a GitHub App once and each person connects their own account: contributions, repositories, pull requests, issues and READMEs, merging, Actions, collaborators and settings, and cloning onto the server. The checkouts on this server stay under Local Git.
- A media server set up in one go
  - The new Stacks tab deploys Jellyfin and Seerr, or the full set with Radarr, Sonarr, Prowlarr, FlareSolverr, qBittorrent, Bazarr and Recyclarr, connected to each other, each at its own HTTPS address under your domain with one login. No content comes with it, and it fetches only from sources you add.
- Earlier versions of every file you save
  - Each save from the dashboard keeps what it replaced, with a diff and a restore: up to 50 versions a file and 512 MiB in all (JD_FILE_VERSIONS, JD_FILE_VERSIONS_MB). Text since removed from a file, a secret included, stays in its earlier versions until they age out.
- Live folders, large uploads and downloading from a link
  - Folders update as programs change them, uploads of any size pause and carry on after a dropped connection, and a link can be fetched straight onto the server.
- Files knows what a folder is, and Find is indexed
  - Volumes, site roots, Git checkouts, deployment sources and database data are named and linked, Markdown, CSV and pictures have better previews, and Find answers from an index of every name on the server (JD_FILES_INDEX=false turns it off).
- 30 days of request history
  - Routed deployments are recorded whether or not anybody has the page open, with a People or Bots filter, and a request opens with what the proxy logged about it. The record holds visitors' addresses, paths, queries and user agents, and can grow to about 800 MB.
- The assistant can change and push a deployment's code
  - It works in a checkout of its own, shows each diff, then commits and pushes without force, asking first unless you gave it full access. Full access now covers these edits and pushes without asking, and allows longer runs. Questions sent while it answers wait their turn.
- Rename the server from the Overview
  - The new name is set on the machine itself and kept across restarts. Its Tailscale name is left as it was.
- Tested on 24 Linux distributions
  - The README lists them, and setup installs Docker and the host tools on more of them. An in-app update does not run setup: run sudo ./install.sh again to add what an existing server is missing, such as certificate renewal on openSUSE.
- Clean up what the proxy has left over
  - A deploy takes over a domain still held by a deleted deployment's route, those routes can be removed in one step, and Caddy's certificates show who uses them so unused ones can be deleted.
- Move boxes and shapes without dragging
  - Buttons move what you picked on the server map, a database diagram and a drawing. They are not offered on phones.

### Changed

- Deploys and builds are faster
  - Dependencies and caches are reused between commits, readiness is noticed sooner, certificates are ordered while the build runs and Compose services build in parallel. Newly detected standalone Next.js apps ship a much smaller image. The run page says where a build's time went.
- Old release images are removed automatically
  - Each environment keeps its live release, the five successful ones before it and any you pinned. An image a container still uses is never removed.
- Deleting in Files goes to a Trash
  - Items are kept 30 days (JD_FILES_TRASH_DAYS), with Restore and Undo; Shift+Delete still deletes for good. Space is freed only when they leave the Trash, and replacing a folder no longer merges the two. Backups leave the Trash out. Scripts that call the delete API now trash unless they send permanent=true.
- A deployment's Logs page is rebuilt
  - Requests is a full-height list that scrolls back through the record, and the figures and chart are on Insights. The Builds view is gone: a build's log is on its run page.
- A run's page shows only what happened
  - A failure shows the lines that explain it, and Details lists the steps that ran.
- Deployments are shown as cards only
  - The list view, the commit line and the traffic chart are gone, the last hour is written in words, and search no longer matches commit messages.
- Vulnerabilities says what you can fix
  - The overview names what an upgrade or a newer base image would fix, and the report sorts the rest into your app's packages, development tools and the base image. Existing releases are scanned again after the update, so counts change.
- A new look, matching Just Hub
  - Text is a pixel larger, the page sits as an inset sheet beside the sidebar, buttons, tabs and the sidebar are redrawn, and the colour bars beside names and rows are gone.
- Menus are words, without icons
- The Databases page is simpler
  - Plainer cards, and two lines that say whether every database is backed up on a schedule and watched by an alert, each with one press to cover the rest.
- A connected Just Hub is told what each server needs
  - It now receives pending package updates and sign-in counts and, at the operate scope and above, certificate expiry dates and image findings a newer base would fix. JD_HUB_LINK=false turns the link off.
- The server switcher opens in the same tab
  - Choosing another server, or Just Hub, leaves this one. Ctrl-click or Command-click still opens a new tab.

### Fixed

- Apps whose build reads their database can deploy
  - The build reaches the linked database. A table the migrations create is created before the build reads it, and a new, empty database gets the project's seed when the build needs its rows. Such builds keep their builder running for 15 minutes and a cache per environment.
- The DNS hosts editor saves on a Docker install
  - Saving from Network, DNS failed with "device or resource busy".
- Long host names no longer fail at the certificate step
  - The dashboard raises Nginx's name limit when a name does not fit, and a failed proxy step now says the proxy's reason.
- A changed build value takes effect
  - Redeploying the same commit could ship the old bundle. Dockerfile and Compose builds now reuse their cache.
- A crash-looping new container fails early
  - The run no longer waits out every readiness attempt.
- Installing on arm64 no longer fails at MongoDB's tools
- Pasted two-factor codes keep all six digits
  - A code pasted with a space in it was cut short.
- Pages that showed something wrong
  - Search lists a PM2 cluster once, an IPv6 /32 is not shown as one address, a cron job's page follows the job after an edit, and Docker events count unhealthy checks as failures.
- Keyboard, screen reader and high contrast
  - Rows are one Tab stop, the save bar no longer covers the focused field, chosen controls show in Windows High Contrast, Pause animations reaches pages already open, and pages that failed to load offer a retry.

### Removed

- The Ask button beside Search
  - Press Ctrl or Command and K, then choose "Ask the assistant about this page".

## 0.9.0 — 18 November 2026

**One design system across every page, and a calmer phone**

Every page now draws from the same set of parts, and a test opens every page and checks it for accessibility problems. On a phone, each page has one header row, its commands are icons, and pages that show several panels show one at a time with a bar at the bottom. Arrow keys now move around the server map, the database diagram and a drawing, and animations can be paused from the account menu.

### Added

- Arrow keys on the map, the diagram and drawings
  - Arrows slide the canvas, and move the box you have picked. Shift takes a longer step. Typing in a field never moves anything.
- Pause animations
  - One switch in the account menu stops every moving thing in the dashboard, the same as a device set to reduce motion.

### Changed

- A phone's header is one row
  - The page's state and its facts stand on a single line, danger and warnings first, and a command is its icon with a tooltip. Terminate, Kill and other destructive commands sit behind the ⋯ menu and are never the page's main button.
- One panel at a time on a phone
  - A run's logs, the server map, the assistant and similar pages fill the screen with a bar at the bottom to switch between their parts, instead of stacking them.
- Shortcuts are drawn as keys, and single-key shortcuts can be turned off
  - A shortcut shows one cap per key, and is hidden on touch screens. Links inside a sentence are underlined.
- Errors stay until you close them
  - A failure's message no longer disappears after a few seconds, and the terminal has a screen reader mode.
- Easier to press and to read on a touch screen
  - Small controls have a finger-sized press area, hints and small text are larger on touch screens, the menu closes when you open a page, and form fields have a clearer edge.
- Tables sort and tab alike
  - Every sortable table has one sort control in its head and one keyboard stop per row.
- Pictures of how things connect fit a phone
  - The proxy, ports, tunnels, remote desktop and alerts pictures keep their names whole on a narrow screen.

### Fixed

- A domain's expired certificate is never cut off
  - A domain row keeps one height whether a password or a redirect is set, and a certificate that is expired or missing is always shown whole.
- Shortcuts' ? on the page header
  - Firewall, Git and Logs show the shortcuts button at the end of their header line, not on a row of its own, and Git's four views fit their tab strip.

## 0.8.7 — 14 November 2026

**Never published: everything in it shipped in 0.9.0**

0.8.7 was merged but never released. Its Verify run on main was cancelled, so it has no tag and no GitHub release, and installs on 0.8.6 or later, which take only tagged versions, were never offered it; installs on 0.8.5 or older, which took what the branch named, were offered it until 0.9.0 replaced it on 18 November. The next release, 0.9.0, carries every change below. The rest of the dashboard now opens the way a project's pages do: one line that says what the page is about, pictures that carry the facts, and a page of its own for each item, with its list as a rail beside it. Network, the proxy, Security, Docker, the databases, settings and the account pages were all rebuilt this way, and Files, the terminal and remote sessions show one pane at a time on a phone. A first HTTPS deployment on Ubuntu 22.04 or 24.04 no longer fails at its last step.

### Added

- An item has a page of its own
  - Ports, streams, certificates, connections, egress groups, VPN tunnels, network devices, DNS engines, captures and saved runs, PM2 applications, packages, Docker images, volumes and networks, database accounts, and a database's statements, tables and sessions each open on their own page, with the list beside them.

### Changed

- Pages open on what they are about, not on a row of tiles
  - Each page starts with one line naming its subject and its state, then a picture or a list. Readings that were tiles are reading lines or a sentence.
- Network is rebuilt page by page
  - The overview, Firewall, Gateway, Drift, Routing, Traffic, DNS, Interfaces, Protection, VPN, Connections and the network tools follow the deployment pages' look, and a picture that is still loading already has the shape it will have.
- The proxy pages read alike
  - Sites are edited on their own page and listed one line a row; TLS opens on the chain it was served; Traffic reads like a project's Logs page; Configuration, Tunnel and the overview with its alerts open on what they are about.
- Security, the audit log and Backups
  - Logins opens on a picture of who is in, Intrusion shows one engine at a time, SSH is set in one column, and a backup job's readings are said in words.
- Docker opens on a picture of its engine
  - Stacks are listed as cards, and the list stays beside a container, a stack, an image, a volume or a network.
- A database's pages share one header
  - Every page of a database opens on the same header; its settings have one Save and a strip of what waits; Alerts, Backups, Import, Generate, Search and the four workbenches follow the same look.
- A project's Logs, Deployments, runs and settings
  - Logs opens on four reading lines for the last hour, a run's row says its time once, and a project's console and six settings pages read like its other pages.
- The dashboard's and the account's settings take a project's shape
  - Profile, Security, Workspace, API keys and the dashboard's own settings, the Overview, Metrics, host Alerts and the assistant's settings follow the deployment pages.
- Something that is not there has one screen
  - Docker, systemd, the logs and the map say the same way that what they show is not installed or not running.
- One pane at a time on a phone
  - Files and its editor, the terminal and remote sessions fill the screen with a bar along the foot, and the editor's commands are grouped.
- The sidebar lights the page an item was opened from
  - On an item's page two levels down, the row it belongs to is lit, and the save bar says in one rule when each change applies.
- Log drains, Secret stores, Templates, Shared variables and System users
  - These pages are drawn the way Notifications and the deployment pages are.

### Fixed

- HTTPS deployments work on the nginx that Ubuntu 22.04 and 24.04 ship
  - Sites and deployment routes were written with "http2 on;", which nginx before 1.25.1 refuses, so the route switch failed with proxy_cutover_failed. The dashboard now asks the host's nginx which spelling it reads and writes that, and a refused route says nginx's own reason.

## 0.8.6 — 13 November 2026

**Updates that wait for a tag, and a page for every process and service**

An update is now offered only once its release is tagged, the dashboard copies its own database first, and an update cut off halfway is put back. Every process, service and schedule has a page or sheet of its own, the Databases map is drawn on the server map's canvas, and ranked lists read as figures. A full audit of the dashboard fixed 97 findings across the API, the store, the assistant and the pages.

> **Needs attention before you upgrade.** About a minute after this version starts, each deployment environment keeps the whole output of its newest 200 runs and older runs are cut to their last 200 lines. That cannot be undone. To keep everything, set JD_DEPLOY_HISTORY_RUNS=0 in .env before updating. An install that follows another branch of this repository through JD_UPDATE_BRANCH is no longer updated in the app to that branch's head: it is offered tagged releases only.

### Security

- The dashboard's database files are private from the first start
  - The store's file, its log and its index are readable by the owner only, and the data directory loses read and write for group and others.
- The documents say plainly what each role can reach
  - SECURITY.md and the role picker say that limited and admin are both root on the machine, and what read-only can read. The master key still cannot be rotated, and the documents record why.
- Go 1.26.11 and three updated modules
  - Advisories that reach the code go from six to two. The two left are in the Docker client and have no fixed version yet.

### Added

- The dashboard copies its own database before an update
  - The copy is kept under pre-update/ in the data directory, the newest two kept. An update that was cut off halfway is put back at the next start, and build cache unused for a week is pruned after an update.
- Update, roll back and read the version from a shell
  - scripts/manage.sh gains update, rollback and version, and the administration guide says what an update trusts and how to recover one over SSH.
- The installer looks at the server first
  - install.sh stops on a host without systemd or on an architecture other than x86_64 and arm64, and warns with the numbers when memory plus swap or free disk is short.
- Every process and every service has a page of its own
  - Opening a process or a systemd service leads to its own page, with the table as a rail beside it, instead of a sheet over the list.
- Turn slow-statement recording on from the Queries view in one press
- The Overview says when the dashboard itself is in trouble
  - A full disk under the dashboard or a background task that keeps failing is named on the Overview. A reserve keeps sign-in possible on a full disk, and a failing background task is restarted instead of restarting the dashboard.

### Changed

- An update is offered only once its release is tagged
  - An install that follows the project's repository is offered, and installs, a version only when the tag v<version> exists, which is made after every check has passed. A fork named in JD_UPDATE_REPO still follows its branch.
- Every base image is pinned to the one this release was tested with
  - The images the stack is built from, Caddy included, are named by tag and digest, so an update no longer builds from whatever the registry serves that day.
- Scheduled shows the next hours as a chart, with one sheet for every schedule
  - An hour chart stands over Up next, cron jobs and timers open the same sheet, and the tables are plainer.
- The Databases map is drawn on the server map's canvas
  - One diagram per database, left to right: what reads it, a pooler, the database, what it runs in, the volume that keeps its data and the backups that cover it. It pans, zooms and drags like the server map. The overview keeps its cards; the cards and table switch is gone.
- Ranked lists on the Databases and Logs pages read as figures, not bars
  - Largest tables, busiest statements, Redis namespaces and MongoDB collections show each value with its share. The logs page's Insights is drawn the way a project's Logs Insights is.
- What nothing claims stands in rows on the server map
  - What no system claims used to stand in one long column.
- "Ask before changes" asks more often
  - A shell line counts as a read only when everything in it is known to be one, and a read that sends text to another machine (a certificate check, a DNS lookup, a ping, a database connection test) waits for an Allow too.
- API errors say what happened
  - Every answer carries X-Request-Id and a server error names it. A missing nginx, Docker or systemd is 503 not_installed everywhere, a fault on the server's side is no longer reported as the caller's mistake, and a 429 says the real wait, which jd and both SDKs wait out. A browser session and each API key have a rate budget of their own.
- Pages hold still, name their item and read with a keyboard
  - A browser tab names the item as well as the section, what sits under a loading block no longer jumps when it lands, the sidebar shows keyboard focus, faded text meets WCAG AA, and closing a dialog gives the keyboard back to what opened it. On a phone, Logs and the network tools show one pane at a time.
- Build output is written in batches
  - A build's lines are stored once and in batches, so long builds cost less. After a power cut the last moments of build output or metrics can be missing; accounts, sessions, audit entries and deployment state are still written at once.
- A build that is not a release says so
  - Anything built from a commit other than the tagged one reports its version with the commit, as 0.8.6+98c9349.

### Fixed

- A preview flag spelled the other way no longer runs the real change
  - On two database routes a preview flag spelled a way the route did not expect ran the change. A boolean query flag is now 1, 0, true or false on every route, and anything else is refused.
- Two reads that could stop every other request
  - Both could hold every connection to the dashboard's own database at once. A test now calls every read of that shape with a single connection.
- A slow or throttled session check no longer signs you out
  - A throttled or failed check on page load used to send a signed-in person to the sign-in page. Pages also back off when the server asks them to, and a link opened while signed out returns to its page after sign-in.
- Disks are measured as the host sees them
  - /boot, /boot/efi and second disks appear with their own sizes. A filesystem alert may fire for the first time, and a chart can show a step until older samples age out.
- Files stays quick in a large folder
  - The page no longer redraws every row every two seconds or on every click.
- Backup job cards no longer jump as the Backups page loads
  - A card could be drawn in its narrow shape for one frame and then widen, moving every card under it.

## 0.8.5 — 6 November 2026

**Just Hub, and an assistant on every page**

A dashboard can now connect to a Just Hub on its tailnet, so every server is in one place: you choose what the hub may do, and it is visible under Settings, Hub. An assistant on each deployment and database can look into a problem and act on it as far as the mode you pick allows. The Git workspace, a project's Overview, Insights and the variables list read more clearly, and long commands no longer drop behind a proxy.

### Security

- A hub can only do what you allowed
  - A hub link is approved with a one-time code and the hub's fingerprint, both shown on both sides. Commands are checked against the hub's pinned key and the scope you chose, and a hub never sees passwords, sessions or secrets.

### Added

- Connect a dashboard to a Just Hub
  - Settings, Hub connects this server to a Just Hub on the same tailnet with a one-time code you type into the hub, or with sudo ./scripts/manage.sh hub connect over SSH. You choose what the hub may do: watch, operate, or also run updates. Every action it takes is recorded as hub:<name>, and you can disconnect at any time.
- A tip to turn off Tailscale key expiry
  - Tailscale gives every new machine a key that expires after 180 days by default, and a server whose key expires drops off the tailnet, and out of a hub. Settings, Hub and Network, VPN, Tailscale now suggest turning key expiry off for this machine, with a link to the Tailscale admin console.
- Sign in from the hub, if you turn it on
  - With JD_HUB_SIGNIN=true, an account that opted in can be opened from the linked hub without signing in again. It is off by default.
- An assistant on every deployment and database
  - Each deployment and database connection has an Assistant page, and the SQL editor's column is the same chat. It can read logs, files and structure, and change things as you, as far as the mode you choose lets it: ask every time, ask before changes, or full access. Chats are saved, a screenshot can be pasted in, and the model and API keys are set up once for the whole dashboard.

### Changed

- A clearer Git workspace that works on a phone
  - Pull requests show their screenshots, videos and folds in place, list rows say one thing each, and the workspace has a phone layout.
- Overview, Insights and variables read as words and figures
  - A project's Overview reads as one page of sentences with four shortcuts. Insights shows figures in columns that update in place when a filter moves, and the delivery charts answer each day with a tooltip. Variables are one line each, and revealing a value no longer moves the page.
- The bands over list pages hold still
  - Each band is a bar with one reading and one strip of marks, the same height in every state, instead of rows that reordered on every poll. A container's usage is drawn the way the Metrics page draws the host, and each domain's controls sit on one line.

### Fixed

- Long commands keep their answer behind a proxy
  - A command that ran for minutes could end in a network error, because a quiet stream was closed by the proxy in front of the dashboard. The stream now keeps the connection alive.
- A disk scan of / answers with what it counted
  - A scan that reached its limits returned nothing. It now reports what it counted.
- Update, restart and uninstall reach the right Docker
  - Their helper containers now use JD_DOCKER_HOST like the rest of the dashboard.
- Chrome no longer offers saved passwords on variable forms
  - Secret fields on a project's variables are no longer taken for a sign-in form.

## 0.8.4 — 30 October 2026

**Passkeys that sign in, updates that roll back**

Passkey sign-in works again behind the dashboard's own proxy, and the backend stops reporting unhealthy. An update now installs exactly the release it offered and goes back to the previous version if it fails. Sign-in, audit records and job controls are tighter, pages say when they could not read something, and Next.js and Go are on current patch releases.

### Security

- Copies of .env are kept in check and removed on uninstall
  - Port changes now keep the newest five .env.jd-port-previous-* copies, and a wiping uninstall removes them all.
- Repeated wrong two-factor codes lock the second factor for 15 minutes
  - Recovery codes count too. A correct code is refused while it lasts, and an administrator's reset clears it.
- Forms that ask for your password share one attempt budget
  - This covers changing your password, turning two-factor off and registering a passkey. Wrong attempts on one form can briefly delay the others.
- New recovery codes ask for your password
  - An open session is no longer enough, as with turning two-factor off.
- Stopping a job takes the capability that started it
  - A limited account can still stop database dumps, base backups and package index refreshes. The job console hides Stop on the others.
- Audit fields have a size limit, and failed sign-ins always count
  - Usernames, targets and paths are capped in the audit log and the process log. Sign-in failures arriving together are each counted.
- A password typed on a saved domain stays out of browser storage
  - It is held in memory until you save, so a reload clears it. The rest of the draft is kept.

### Added

- A failed update goes back to the previous version
  - The images it replaces are kept under a :previous tag. If the build or health check fails, they are restored and the checkout returns to where it was, without discarding local edits. This applies from the update after this one.
- Missing and broken pages have a way back
  - An unknown address inside the dashboard keeps the sidebar, and errors outside it get their own page instead of the browser's default.
- Browser tabs are named after the page
  - A tab reads like Files · Just Dashboard, so several open tabs can be told apart.

### Changed

- An update installs exactly the release it offered
  - It uses the release's tag when there is one and checks the changelog before changing anything. A branch that has moved past the offered version is refused until you check again.
- Next.js, Go and other dependencies are on current patch releases
  - Next.js 16.4.3, Go 1.26.10 and updated x/net, with overrides for DOMPurify, lodash-es and nanoid.
- Installs need fewer leftovers and containers run with less
  - A fresh install removes the first password from .env once the dashboard answers. Logs rotate, the proxy has a health check, and the frontend and proxy drop capabilities they do not need. The first start on this release recreates all three containers.

### Fixed

- Passkey sign-in works in Chromium browsers behind the proxy
  - The proxy's Permissions-Policy forbade using a passkey, though not enrolling one. If a page's policy still forbids it, the page now says so.
- The backend no longer reports unhealthy after working with host files
  - The main thread could stay in the host's mount namespace, so Docker's health check looked for the binary in the wrong filesystem.
- Timeouts stop host commands
  - A cancelled command run through nsenter could keep running and hold its request open. It now stops at its deadline.
- The dashboard's own ports stay put across lifecycle runs
  - A helper container that could not see the backend's process took its port for someone else's and moved it. A port that has already moved stays where it is.
- The installer checks the full password rule up front
  - A password the backend would refuse no longer leaves a half-finished install, and a kept .env without JD_SITE no longer ends the script silently.
- Documented ACME and ingress settings reach the backend
  - JD_ACME_DIRECTORY, JD_ACME_CA_ROOT and JD_INGRESS_CONTAINER were ignored when set in .env. If you set one, it now takes effect.
- Failed reads no longer look like nothing there
  - Passkeys, Promote and Docker cleanup show the error with a retry. The archive confirmation names what it could not read and waits for its reads to finish.
- Coming back to a hidden tab refreshes it right away
  - Polled pages used to wait for their next timer, which browsers slow down in the background.
- Sizes under one byte no longer read undefined
  - Very quiet network rates showed as 512.0 undefined.
- A release can no longer be skipped by a failed first run
  - The release workflow now publishes any version main carries that has no release yet.

## 0.8.3 — 30 October 2026

**A map that unused volumes cannot bury**

On a server with many unused Docker volumes, the Map's Everything else section grew into a column hundreds of boxes tall. The Map now leaves those volumes to the Volumes page. The Git page can also bring a checkout back in line with its remote in one step, and switching to a branch far behind its remote now brings it up to date.

### Added

- Match origin cleans up a checkout in one step
  - The Branches tab fetches, shows what would change, then updates every branch, deletes the ones origin no longer has and ends on the default branch. A branch with commits origin lacks is kept unless you tick it, and uncommitted work goes into a stash.

### Fixed

- Unused volumes no longer fill the Map's Everything else section
  - A volume that nothing mounts and nothing backs up is no longer drawn on the Map. A volume with a backup or one in use is still drawn, and the Volumes page still lists every volume.
- Switching to a branch behind its remote brings it up to date
  - A local branch behind its remote now offers Switch and update, and a remote branch keeps its Check out button when a local copy exists.

## 0.8.2 — 30 October 2026

**Staging, canaries and warm rollbacks, and a map of the whole server**

Deployments gain what hosted platforms put between a commit and production: a staging environment and one exact image promoted from a pull request's preview through staging to production, release tasks rehearsed on a restored copy of the database, recorded traffic replayed and a canary tried before the cutover, and the previous release kept warm and switched back to on its own when the new one does worse. Domains get redirects, sign-in, maintenance pages, edge rules, rate limits, wildcard certificates, DNS records and Cloudflare Tunnel; releases can run as replicas, sleep when idle or live only on the tailnet; variables can come from six secret stores; output, requests and traces ship to the tools you already run, and every image is scanned for known vulnerabilities. Deploy keys, the jd command line and an OpenAPI description with generated Go and TypeScript clients open it all to pipelines, and the catalogue grows by a hundred templates and keeps your own. Beside deployments: a Map of the whole server, host alerts, passkeys, SFTP and rclone backups that another server can import, and a session cookie that no longer reaches the apps the dashboard publishes on its own name.

### Security

- The dashboard's session cookie no longer reaches the apps it publishes on its own name
  - Browsers send a cookie to every port of a host name, so a browser signed in to the dashboard on its tailnet name sent the session to every preview and tailnet app served on that name, a pull request's own code included. The cookie is now __Host-jd_session, and every tailnet address goes through a front that takes the dashboard's cookies out of the request before it reaches the app. Upgrading signs nobody out: the old cookie is swapped for the new one on the next request.
- A deploy key never reads a variable's value and reaches nothing outside deployments
  - It lists variable names, never values, and generated values are not returned to it; reveals, saved registry and Git credentials, pull request merges and comments, and the removals that take a typed phrase stay a signed-in person's. A deploy key cannot point a variable at a saved credential, a database or a secret store, and a narrowed key reaches only routes about its own deployments.
- The audit log names the API key behind every request made with one
  - Every request made with any API key records the key as well as its account, the audit page shows it beside the actor, and a deploy key refused at the gate is recorded too.
- An MCP key is offered the whole deployment API as tools only when its owner turns them on
  - Every route a deploy key may call can now be an MCP tool, 100 beside the 13 written by hand, held to the key's grant, its owner's role and the deployments it is narrowed to, and run through the dashboard's own routes and audit as a deploy key's request would be. Offer every deployment route as a tool, in Databases → MCP server, is ticked for a new key and off for every key made before this release, which keeps exactly the tools it had; an MCP key's deployments can now be narrowed as a deploy key's are.
- Scan every release's image for known vulnerabilities, and rebuild it on a newer base
  - Each release's image and the bases it was pinned on are scanned with Trivy after the build and daily while the release is live, and the project overview's Vulnerabilities panel lists the findings that have a fix beside Rebuild, which builds again on the base's current digest. A host alert fires when a live release has a fixable finding at or above the environment's floor, High unless set in Build settings, and a newer base exists. The vulnerability database is downloaded by the dashboard from mirror.gcr.io, or ghcr.io, about once a day.
- The image scanner runs with no network and never sees the Docker socket
  - Trivy runs as a one-shot container as nobody, with no network, no capabilities, a read-only root and limits on memory, processors and processes, reading only the image archive it is handed. The dashboard downloads and checks the database itself, so the scanner has nothing to reach.
- The last way in cannot be closed from System users
  - Deleting, disabling, locking, removing the last key, changing the shell or taking away sudo is refused when nobody else could sign in over SSH and become root. Accounts a package made are read-only until editing is turned on for them, a login shell has to be one the host lists, and a new person's account has to be given a way in or be said to need none.

### Added

- Add a staging environment and promote its exact image into production
  - Staging is a second, long-lived environment of a deployment with its own branch, domain, variables, volumes and database links, built and deployed exactly as production is. Promote to production runs a staging release's image, with nothing rebuilt, under production's own configuration, variables, release tasks, readiness checks and cutover, and production's history says which staging release each promotion came from. One switch makes production take only promotions, so new code reaches it only as an image staging already ran.
- Promote a pull request preview's exact image into staging
  - A preview whose live commit carries the pull request's current approval can be promoted into staging, never straight into production, and runs there with staging's own plan and variables, never the preview's. With staging's promotion to production, the image that was reviewed in the preview is the image production runs.
- Rehearse a release's tasks against a restored copy of the database before they touch production
  - With rehearsal on in Build settings, the linked database is restored from its point-in-time archive or newest backup dump into a throwaway copy, the release tasks run there with the same image, variables and timeout, and the run reports how long each took and which locks it held. A task that fails against the copy stops the release before production is touched, and a promotion rehearses production's tasks the same way. It is off by default, because it holds a second copy of the database for as long as it runs.
- Replay recorded requests against a new release before traffic moves to it
  - Traffic replay sends the last distinct GET and HEAD requests your domains answered to the candidate's own address, before anything is routed to it, and compares its answers and p95 with the live release's. Requests whose answer depended on who asked, that carry a credential in their query or that scanners sent are left out. It is set beside the release strategy in Runtime settings and is off by default.
- Try a canary release on a share of the live route before its cutover
  - The Canary strategy sends between 1 and 50 percent of the live route's requests to the candidate for the window you choose, records the two releases' answers apart and judges the candidate by the rule the warm rollback uses. One that does worse is removed with the live release untouched; one that does not is promoted at the end of the window when Promote on its own is set, or by Promote now. The run page shows the countdown, both releases side by side, and Abort.
- Keep the previous release warm after a cutover, and switch traffic back to it on its own
  - After a blue/green cutover the release it replaced is paused rather than removed, for ten minutes by default, while the new release's 5xx share and p95 are compared with the old one's from the ingress's own request record. If either crosses its line over enough requests, traffic goes back to the warm container in seconds, with no build or cold start, and the rollback is recorded with its measured reason and told to your notification channels. It is on by default for blue/green releases and is turned off per environment under Runtime settings → After a release goes live; while a window is open the project overview offers Roll back instantly and Keep release.
- Keep each visitor on the release that first answered them
  - With skew protection on, a cookie keeps a visitor on the release that served their page for as long as that release is kept warm, so a page loaded before a cutover never asks the new release for scripts, styles or data it does not have. A cookie naming a release that is gone is ignored and replaced.
- Bring a linked database back as it was when an older release went live, into a copy beside production
  - Each release now records, for every database it links, the moment in the point-in-time archive or the backup it can be brought back to, shown as a data point on the release's row. Restore data as of this release restores each linked PostgreSQL, MySQL or MariaDB database from that point into a side copy to compare with or restore from; production's data is never touched.
- Preview a pull request of a Compose stack, with every service isolated
  - Pull request previews of Compose releases were refused. Each service of a preview now gets the preview's own network, fresh volumes and no published ports, the public service is reached only through the preview's route, and anything that cannot be isolated, such as a host path mounted into a service, is left out and named in the run transcript.
- Give a pull request's preview its own branch of a linked database
  - Settings → Databases → Previews can give each preview a copy of a linked database restored from its newest backup, with chosen columns masked in their own shape before anything reads them. The branch sits on the preview's own network with a generated password, production's database is never reachable from it, a fork's preview never gets one, and it is removed with the preview.
- Redirect a deployment's domains, set response headers and allow only listed addresses
  - A domain can send its visitors to another of the deployment's hostnames with the path and query kept, the way an old www. name is kept for links, with the status code you choose. Settings → Domains → Access and headers sets headers on every answer and limits the route to listed addresses and ranges, refused with 403 before any password prompt, on nginx and on the Docker Caddy ingress alike.
- Require sign-in through Authelia, Authentik or oauth2-proxy before a deployment's domains answer
  - Every request is checked with the forward-auth server first: the application is told who signed in as Remote-User and Remote-Email, a visitor who is not signed in is sent to the sign-in page, and the request is refused while the auth server is down. The gate can cover production and previews or previews only, and a rollback restores the sign-in its release had.
- Switch a deployment's domains to a maintenance page at once, and give them their own error pages
  - The maintenance switch on Settings → Domains answers every visitor with the maintenance page and a 503 immediately, without a deployment or a reload, except the addresses you let past, and no release, rollback or cutover turns it on or off. Custom 404, 502, 503 and 504 pages replace the proxy's, and optionally the application's own, edited in the editor Proxy sites use. A route written before this release needs one deployment before its maintenance can be switched.
- Decide requests at the proxy with ordered edge rules
  - Settings → Domains → Edge rules blocks, answers with a status, lets through or redirects requests by path, method, user agent and client address, the first matching rule deciding, before the application sees them, and each rule counts what it decided in the last day. The rules are part of the release, so a rollback restores them; matching by country stays with Network → Protection, since neither proxy carries a location database.
- Limit each client address's request rate, and refuse the addresses CrowdSec has banned
  - On nginx the limit answers 429 with Retry-After, counting the visitor rather than a proxy in front once JD_TRUSTED_PROXIES names it. The Docker Caddy ingress has no rate-limit module, so its page offers Apply on the host instead and says what that is: a host-wide limit on new connections at the network gateway. With CrowdSec on, the route refuses every address its local engine has banned, read again each minute, firewall bouncer or not.
- Send HSTS from a deployment's HTTPS domains
  - Access and headers can send Strict-Transport-Security with the age, subdomains and preload you choose, held to the rules a Proxy site's HSTS is held to, on the HTTPS domains only; preflight says which served domains receive it. It replaces the application's own header and is off until chosen.
- Issue a deployment's wildcard certificate over DNS-01 during the run, on nginx and Caddy hosts
  - A plan serving a wildcard name such as *.example.com stopped at the certificate step until the certificate was issued by hand. The run now reuses a certificate that already covers the name, a preview under a wildcard included, and otherwise proves the wildcard over DNS-01 with the credentials saved under Proxy → Certificates; the Docker Caddy ingress serves it from a copy. Without credentials that answer for the zone, preflight and the Domains sheet say what to save and where.
- Create a deployment domain's DNS record from its settings
  - Open the DNS record, in a domain's menu, shows what the name should hold beside what its zone holds and creates or corrects the A, AAAA or CNAME record through the DNS credentials the Certificates page already keeps: Cloudflare, Route 53, DigitalOcean, Google Cloud DNS, Linode, OVH, Gandi or RFC 2136. A record this dashboard did not write is replaced only after you press Replace the record, and no record is ever deleted.
- Serve deployment domains through Cloudflare Tunnel, with no port open on this server
  - Proxy → Tunnel connects one tunnel, from a pasted token or created with the Cloudflare API token already saved for certificates, and runs cloudflared beside the ingress with no published port. A domain switched to the tunnel skips the certificate and public-address checks and gets its ingress rule and CNAME when the release goes live, never replacing someone else's record. The page shows cloudflared's own state, and a Tunnel down host alert says when it loses Cloudflare's edge.
- Publish an environment only on the tailnet, and admit only the Tailscale logins and tags it lists
  - A tailnet-only environment gets an address on this server's tailnet the way previews do, with no public domain, certificate or routable address. With a list of logins and tags, each visitor's Tailscale identity is checked before the application answers, without a sign-in server.
- Run a stateless release as up to eight replicas behind one route
  - Runtime settings → Releases runs 1 to 8 containers of the same release on this server, without Swarm or Kubernetes, and both proxies spread requests across them. The replicas are one release for readiness, cutover, the warm window and rollback, and a plan only one container can hold, with a fixed host port, a writable mount or a Compose build, is refused with the reason.
- Let an idle environment sleep, and wake it on the first request
  - With Sleep when idle on in Runtime settings, the live container is stopped after a quiet spell, 15 minutes unless set, and the route keeps answering: the first visitor's request is held while the container starts and then answered as usual. It never sleeps while a run is queued, a warm window is open or the request record cannot be read; the overview shows Asleep with Wake now, and every sleep and wake is audited.
- Choose the user a release container runs as, a read-only root, ulimits and kernel parameters
  - Runtime settings → Inside the container sets the user, a read-only root filesystem with writable temporary paths, ulimits such as nofile and memlock, and the network and IPC kernel parameters Docker allows per container. A bad value is refused with the field it is about, and a Compose plan keeps these in its own file.
- Give a release container NVIDIA GPUs
  - Container access passes every GPU, a number of them or chosen devices to the release, and preflight warns when the server has no NVIDIA container runtime.
- Suggest each deployment's memory and CPU limits, and forecast when a disk fills
  - A Right-size card on the project overview suggests limits from the container history the server already records, beside the p95, peak, OOM kills and throttling it rests on, and Apply suggested limits saves them. Metrics gains a Capacity forecast with the days until each mount is full and the apps growing fastest.
- Deploy the Minecraft templates as game servers
  - Both Minecraft templates deploy instead of showing as not available: their settings file is written before the first start, so Server settings edits now survive restarts, and they publish UDP where the game needs it, on loopback until you choose every interface. The game pages say what stands between a player and the server, with an Allow button that adds the firewall rule, and the console is RCON.
- Define variables once for the server or a project, and read them by reference
  - Deployments → Shared variables holds values any project reads as ${{server.NAME}}, and a project's Settings → Variables holds values its environments read as ${{project.NAME}}. A shared value is read at each run, so a change reaches a release on its next deploy, and each list says which variables read it and which of them are not live yet.
- Read deployment variables from HashiCorp Vault, OpenBao, Infisical and Doppler
  - A connection saved once under Deployments → Secret stores lets a variable hold a reference such as ${{store.vault-prod/apps/web#DATABASE_URL}}, read at every run, or pinned to a version with @4. The variable becomes secret, and its row shows the store and where the key is, never the value.
- Read deployment variables from AWS Secrets Manager and Azure Key Vault
  - A reference reads a whole secret, one field of a JSON secret with #KEY, or a version or staging label with @, as in ${{store.aws/prod/db#DATABASE_URL}}. AWS signs in with an access key and Azure with an application's client secret, and Test names the first secret the identity can read.
- Deploy a template as a stack: the application with the database, cache or worker it needs
  - A template can now be a multi-service Compose stack. Only its public service is reached through the domain; its databases and queues sit on a private network with nothing published and no route out, and the passwords they share are generated here.
- Choose from a hundred more one-click templates
  - The catalogue grows from 62 templates to 162, 56 of them stacks, among them WordPress, Ghost, Nextcloud, n8n, Plausible, Gitea, Forgejo, Mattermost, authentik, Keycloak, LibreChat, LiteLLM, Flowise, Paperless-ngx, Excalidraw, Pocket ID, Garage and GitLab. Every one was started on real Docker and answered its own checks before it was offered, and an application whose first account would be the same for everybody is not offered.
- Keep your own templates beside the built-in ones
  - Deployments → Templates makes a template from a pasted Compose file or imports one as JSON, and Settings → General → Save as template… makes one from a deployment that runs published images, with its secrets turned into inputs and any password written in a file generated instead. An added template is held to every rule a built-in is held to and deploys through the same path, and each deployment keeps its own copy, so editing or removing the template changes only the next one.
- Build a repository with Railpack when no recipe or Dockerfile does
  - Railpack 0.43.0, pinned by digest, is a build method beside the fifteen recipes: detection offers it beside a recipe and chooses it where nothing else builds, and its plan is built through the same BuildKit path, so previews, promotion, rollback and the image scan treat the release as any other. Its planner reads the checkout read-only, with no capabilities, and the run page shows what Railpack decided. Railpack chooses its own base images by tag rather than by digest, and preflight says so.
- Make deploy keys: API keys a pipeline can deploy with
  - Account → API keys → New key → Deploy key, made by an administrator in the browser, does on the deployments what used to need a browser session: create and commit drafts, change configuration, source, Git policy and triggers, set variables, deploy, promote, roll back, switch back to the warm release and switch maintenance. A key can be narrowed to chosen deployments, and a narrowed key can create deployments that become its own.
- Deploy from a terminal or CI with jd, the dashboard's command line
  - jd login, deploy --wait (its exit code is the run's result), logs --follow, rollback, vars set, config set and the rest work with a deploy key, and every read takes --json. install.sh puts jd in /usr/local/bin and the dashboard keeps that copy current after updates; another machine downloads it from the dashboard or builds it from the repository.
- Let an AI client list, deploy, roll back and read the runs of deployments over MCP
  - An MCP key has a deployment grant of None, Read or Deploy in Databases → MCP server. Read lists deployments, runs, run logs and releases, and Deploy can also deploy and roll back production; every existing key reaches no deployment until it is given a grant.
- Describe the deployment API as OpenAPI 3.1
  - Every deployment route is described from the router and the handlers' own types, served at /api/v1/deploy/openapi.json and openapi.yaml, printed by jd openapi and committed to the repository, and tests fail when it drifts from the code. It carries the shapes of requests and answers, never a value from this server.
- Call the deployment API from Go and TypeScript clients generated from its description
  - sdk/go, a Go module of its own, and sdk/typescript, a client over fetch, have one typed method per operation with its requests, answers and the API's whole error envelope, and need nothing beyond each language's standard library. They are generated from the OpenAPI description, and a test fails until they are regenerated after a route changes.
- Report releases to GitLab, Gitea and Forgejo, and keep a comment on their merge and pull requests
  - A run on a GitLab, Gitea or Forgejo source posts pending, then success or failure, on the exact commit, and a preview keeps one comment on its merge or pull request from Building to Ready, Failed or Removed, as GitHub already had. The source's own token or a saved provider token for the host is used, and Settings says where the last status went or why the host refused it.
- Ship deployments' output and requests to OpenTelemetry, Loki or any JSON-lines endpoint
  - Deployments → Log drains copies every line a deployment's containers write and every request the ingress served, as they happen, in OTLP, Loki's push format or JSON lines, compressed and with each line's level read from the line itself. Each drain says what it shipped and when or, in amber, the destination's own answer and how much is waiting.
- Trace each request from the ingress into the application with OpenTelemetry
  - The ingress sends every routed request a W3C traceparent, continuing the client's trace when it brought one, and records the ids beside the request, so the application's own spans join the request at the edge; an OpenTelemetry log drain can send each request as a span too. A route is traced from its next deploy, and a Caddy ingress older than 2.8 stays untraced.
- Keep deployments' crashes and OOM kills past a restart, and scrape deployments with Prometheus
  - A deployment's container events are stored for at least 30 days instead of being lost when the dashboard restarts, and the project overview shows its availability over a day, a week and a month. /api/v1/metrics/deployments serves runs, releases, containers, restarts, OOM kills, request errors and latency to a key limited to reading metrics.
- Ask the assistant why a deployment run failed
  - Under a failed or rolled-back run, Ask why it failed sends the run's record, with secret values masked and variables by name only, to the provider an administrator set up for the assistant, and shows the likely cause, the transcript lines that show it and what to try. Nothing leaves the server until someone presses, nothing in the answer is applied, and the answer is kept with the run.
- Diagnose a deployment with the assistant, which reads only with your leave and runs nothing
  - Diagnose on the project overview asks the assistant about an environment and the server under it. Each read it wants, from run transcripts and container logs to lifecycle events, host alerts and firewall rules, waits for your Allow and runs with your role, masked, and what it proposes is a card whose press is the page's own audited request.
- See the whole server on the Map, one diagram per system
  - Server → Map finds each system the server runs, this dashboard, every deployment, Compose stack, PM2 app and wired service among them, and draws it left to right the way a request travels: tailnet, domains and certificates, the application and its containers, databases and volumes, backups. Every line comes from a link the server records, never a guess from a name; a database several systems share is drawn in each with where else it is, and names stay readable however far out you zoom. The map changes nothing on the server, and each box opens its own page.
- Alert on the server's CPU, memory and disks, containers going down and failed backups
  - Monitoring → Alerts holds rules for host CPU and memory over a window, each mount's space or inodes, each container and each backup job, told to the channels the deployments use once when a rule starts firing and once when it recovers. A container counts as down when it crashes, is killed for memory, loops on restart or turns unhealthy, never when someone stopped it.
- Send notifications to ntfy, Gotify, Pushover, Mattermost and Microsoft Teams
  - Deployments → Notifications offers ten kinds of channel for deploy runs and every alert, each field checked as it is typed. The push services raise priority only for bad news: a failed run or an alert firing.
- Back up to SFTP servers, and to Google Drive, OneDrive, Dropbox, WebDAV and the other services rclone speaks
  - An SFTP destination takes a password, a private key or both, pins the server's host key the first time and refuses another key before any credential is sent. An rclone destination takes the remote's section as rclone config show prints it, and one that could write to this server's own disk or run a program is refused; both are encrypted by default, like S3 and B2.
- Import a destination's backups on a fresh server and restore them there
  - Every archive now has a manifest beside it naming the server, job and run that wrote it; for an encrypted archive, the paths and database names in it are sealed to the archive's key. Backups → Import… lists what a destination holds that this server did not write, grouped by server and job, and imports one archive or a job's whole history after checking each against its digest, with Import key… bringing in the key exported on the old server. An imported job is a record that never runs, schedules or prunes, a restore of its run in place first makes what is missing, a Docker volume with its labels or a directory, and archives taken before this release have no manifest to import them by.
- Sign in with a passkey in place of the password
  - Account → Security registers passkeys after asking for the password and, with an authenticator, a fresh code, and the sign-in page offers Sign in with a passkey and the browser's own autofill. A passkey replaces the password, never the second factor, so an account with an authenticator still gives its code, and a password reset from the terminal removes the account's passkeys.
- Link this dashboard to a just-dashboard.com account, outbound only, at a scope you choose here
  - Settings → Connect, a question in install.sh or scripts/manage.sh link asks for a code you approve on the site; the server then sends a signed heartbeat and polls for commands, and nothing on it listens. Observe shows the site health, version and counts, Operate also lets it start, stop and restart containers and stacks and run backups, and Maintain also update and restart the dashboard; the dashboard's own containers are refused at every scope, and every command is audited. Nothing is linked until someone links it, JD_ACCOUNT_LINK=false removes the feature, and the page draws the link live with what the last heartbeat sent.
- Install nginx and certbot from the Proxy overview, and the modules nginx is missing
  - On a server without nginx the overview opens on Install nginx and certbot, with the exact command beside it, streams the install and redraws as the engine view. A module a host package provides gets Install in the modules list, and every install shares one console, so two never race for the package manager.
- Paste files, screenshots and text from your computer into the Files page
  - Ctrl or Cmd+V uploads files copied in Explorer or Finder into the open folder through the usual upload review, a copied picture as a Pasted image named with the time, and copied text as a text file. Copying in the dashboard puts the selected paths on your clipboard, one per line.
- Count this server in the public install numbers, if an administrator says yes
  - An administrator is asked once on the Overview, and nothing is sent until somebody says yes. A yes sends one report a day: the version and whether anybody signed in today and this week, with no ID and no hostname. Settings → Configuration prints the report exactly as it is sent and has the off switch, and JD_USAGE_PING=false means nobody is asked and nothing is ever sent.
- Set, generate and remove an account's password, and disable an account outright
  - Passwords go to chpasswd over stdin and a generated one is shown once. A password can be required to change at the next sign-in, given an expiry and rules for its age, and a faillock lockout can be cleared. Disabling expires the account, which stops keys as well, where a password lock does not.
- Grant and take away sudo from an account's page
  - With a password, without one, or for named commands. A grant is its own file in /etc/sudoers.d, checked by visudo before it can take effect and taken back if the whole configuration stops parsing, because one bad line stops sudo for everyone. Rules in other files, cloud-init's included, can be removed from the account they name.
- Manage SSH keys properly
  - Import a person's public keys from GitHub, generate a pair and download the private half once, label a key, limit it by address, command or expiry date, copy it to another account, and see when each was last used and whether it is too weak to keep.
- Manage groups, an account's identity and its limits
  - Create, rename and delete groups and choose their members, each saying what it grants. Rename an account, which takes its private group, crontab and sudo rule along, change its full name, shell, home, main group and number, and cap its CPU, memory, processes and, where the filesystem has quotas on, its disk.
- Open a terminal as any account
  - An administrator can open a shell as a chosen account, root included, and every window opened from it stays that account.
- See what an account is doing and has done
  - Its sessions, which can be ended, its busiest processes, cron jobs and disk use, with its sign-ins, refused attempts and sudo commands as the host recorded them.
- Be told when the host's accounts change
  - A new host alert, Accounts changed, reports a new account, SSH key or sudo rule that reaches root, and root signing in, whether or not the dashboard made the change.
- Set the rules new accounts start under, and start from a template
  - Password age and length, the default shell and days of inactivity are edited in the host's own files with everything else in them left alone. Accounts can start from a built-in template or one of your own, and several can be locked, disabled, re-enabled or moved between groups at once.

### Changed

- Say when a release goes live without a readiness check, and propose one for services
  - Preflight now warns when nothing checks a release before traffic moves to it, and the run page says the release went live unverified, with a link to the health-check settings. A new service or image deployment with a known port is offered the image's own health check, an HTTP check on a path detection found, or a TCP check on the port; plans without a check keep deploying as before.
- The proxy pages draw a deployment's route with its project's name and icon
  - A deployment is reached at its container's network address, so the overview's routes, route map and traffic band drew a bare address under a cube.
- The Proxy overview says each thing once, and its alerts have a page of their own
  - The header is one bar with the engine's version and state, Refresh and an Alerts link with the firing count; facts that are the expected answer move into tooltips, and an empty block is a card that says what is missing and offers the fix. Proxy → Alerts replaces the sheet and is drawn the way Notifications is.
- A clean nginx configuration test answers with a toast
  - Test config opened a full-height panel just to say Valid. A pass is now a toast with Show output, and a warning or failure still opens the panel.
- The Git workspace strip folds into two full rows on a narrow screen
  - Below a set width it shows the name, account and menu on one row and the branch beside Fetch, Pull and Push on the next, instead of wrapping wherever it ran out of space.
- An install checkout cloned with sudo is handed to the owner of its directory
  - A checkout cloned with sudo into a home directory belonged to root, so its owner's git refused it for dubious ownership and git worktree add failed. At start the dashboard gives it to the account that owns the directory, leaving other accounts' files and files only root may read, such as .env, as they are, and signs that account in to GitHub with the dashboard's own login when it has none.
- Found on this server lists only what there is to take
  - Servers and the files an application keeps are listed; other programs' state, backups and copies, data directories with no server and ignored items sit behind one Set aside fold, and ignore marks for things that are gone are one line with Forget them. Every row has the same two lines.
- Add a site takes the Overview's eighth shortcut
  - It counts the sites served and opens a blank site on Proxy → Sites, for administrators who keep Proxy in their sidebar.
- The dashboard draws itself with the new brand logo
  - The wordmark, the start-up splash and the browser icons use the new mark, and the dashboard's own stack, containers, sockets and routes show it where they showed Docker's or Caddy's.
- Deleting an account says what it would leave behind and lets you choose
  - It counts the home, the files the account owns elsewhere, its running processes, cron jobs and sudo rules first. The home can be kept, archived or deleted, and the account's files handed to another; its sudo rules, crontab and limits go with it, so they cannot land on whoever is next given that name or number. Deleting a home with no archive now takes the account's name typed.

### Fixed

- A deployment domain with HTTPS off is served over plain HTTP, as its switch says
  - One HTTPS domain turned TLS on for the whole route, so a domain marked HTTP only was redirected to an HTTPS it had no certificate for, and the run asked for a certificate covering it. Each domain is now served on its own scheme, and the certificate covers only the HTTPS names.
- The Caddy ingress serves a renewed certificate as soon as certbot renews it
  - A certbot or imported certificate reused on a Docker Caddy host was served from a copy made when the release went live, so after a renewal Caddy kept serving the old one until the next deploy, past its expiry if none came. Each copy now records where it came from, and a renewal refreshes every route served from it.
- A deployment on the Docker Caddy ingress can serve more than one hostname over HTTPS
  - The ingress refused a TLS deployment with a second hostname; each name now gets its own certificate from Caddy.
- A deployment's HTTP-01 certificate is ordered from the ACME directory you configured
  - The path a host nginx deployment takes ignored JD_ACME_DIRECTORY and ordered from Let's Encrypt, and a private authority refused it for want of a contact. It now orders from the configured directory through the Certificates page's certbot, as the DNS-01 path and Caddy already did.
- A deployment run's certificate order waits for the Certificates page's certbot, and the page's for a run's
  - Two certbots at once failed whichever started second with Another instance of Certbot is already running. Each now waits its turn and says in its transcript what it is waiting for, and a run that waited reuses a certificate the page's job has just issued.
- Deployment routes from the tenth environment on no longer fail nginx's configuration test
  - A route's variable names passed nginx's default length from environment 10 on, and from shorter lengths for long Proxy site and stream names, which failed nginx -t and every other site's reload with it. Names that would be too long are now shortened with a hash, and files that already load keep theirs.
- Remove the routes, domains and certificates a deleted deployment left behind
  - A Caddy route whose deployment was deleted or archived kept serving its domain and renewing its certificate, with no way to remove it. Proxy → Sites now offers Remove route for a deployment route with no live owner, and the certificate only that route served goes with it.
- Saving a deployment check that nothing runs is refused
  - DNS, TLS and backup-freshness checks could be saved through the API but never ran, so a required one stopped every deploy. They are now refused when a configuration is saved, each with what to use instead, and plans saved before keep deploying as they did.
- Deploy a Compose stack, on an empty Projects page, opens the Docker tab
  - It opened whichever tab was used last in the session, since the source strip has no Compose tab.
- The Files page opens every path on the host, not only those the backend's container mirrors
  - Paths outside /home, /opt, /srv, /root, /etc, /var/log and Docker's volumes came back not found, or showed the container image's own files. Every Files operation now runs in the host's own view of its disks, held to the same path checks as before.
- New files and folders made on the Files page belong to the owner of the folder they are made in
  - The backend runs as root, so a folder created or uploaded into a checkout belonged to root, and the Git page's pull, which runs as the checkout's owner, could not replace it. Entries made in another account's folder now belong to that account, as the same action in its shell would make them.
- The Git page offers to give back a root-owned folder before a pull, even one holding only untracked files
  - The Git page's check looked only at folders holding tracked files, so a root-owned folder of untracked copies made Discard and pull fail with Permission denied. It now offers to give such folders to the checkout's owner and pull.
- The Files list's header stays opaque when rows scroll under it
  - Rows drew straight through the Name, Size, Modified and Owner header as the list scrolled.
- MongoDB 8 starts on Linux 6.19 to 7.0.13
  - MongoDB 8 refuses to start on these kernels, so its container restarted for ever. A new server is started with the glibc setting that lets it run, the Databases page offers a one-click fix to a server made before, and MongoDB 7.0 and 6.0, and kernels from 7.0.14 on, need nothing.
- Upgrading packages that restart Docker no longer leaves dpkg interrupted
  - Package commands ran inside the backend's container, so an upgrade of docker-ce restarted Docker, killed the dpkg configuring it, and left every later apt command refusing to run. Installs, upgrades and removals now run as host systemd units that a restarted backend reconnects to, an interrupted dpkg is finished first, and a command waits for unattended-upgrades to let go of the lock instead of failing.
- Closing a terminal window no longer crashes its reader or leaves its shell running
  - A window closed while its output was being announced could crash the loop reading it, and a lost hangup let the shell outlive the window. The close and the announcement are now ordered, and the window waits for the shell to exit.
- The version check says how often it really runs
  - Configuration and the README said four times a day. It runs every two hours, and at most every five minutes while pages are being opened.
- System users no longer says a password was unlocked when nothing changed
  - An account with no password behind its lock, which is every account this page created and the login on most cloud images, has nothing to unlock. usermod said so on stderr, changed nothing and exited 0, so the page reported success. It now says there is no password to unlock and offers to set one.
- System users tells you who can really sign in
  - Each account now says whether SSH would let it in by password and by key, and what stands in the way, read from the shadow file, its keys and sshd's own configuration for that account. Root is always listed: it was hidden as a system account, so a host where root signs in with a password read as having no way in at all. Who can become root comes from the sudoers files rather than from group names, so cloud-init's passwordless rule shows and a sudo group member with no password to type does not read as root.

## 0.8.1 — 19 October 2026

**A streamed Mac that connects once and lines up**

0.8 made a streamed Mac reconnect up to three times, come out stretched, and leave the pointer off where it was drawn. A stream now stays at one size for the whole session, Sunshine's black padding is cut off at the frame's edges instead of avoided by asking again, and the pointer lands where the screen is drawn.

### Fixed

- A streamed Mac connects once, unstretched, with the pointer where it is drawn
  - 0.8 read the screen's shape off Sunshine's black padding and loaded the stream again at that shape. Sunshine kept the first session's capture for the overlapping new one, so the picture came out stretched, the stretched padding read as yet another shape, and the pointer met the Mac's own only at the centre. The stream is now asked for at the quality's 16:9 size and never loaded again for a new shape; the picture is drawn past the frame's edges by the padding, so the frame still takes the computer's shape and fills the content area. The shape is read for the whole session, and shapes remembered from 0.8's stretched streams are not reused.

## 0.8 — 19 October 2026

**Drawings edited together, and an Overview that opens onto everything**

Excalidraw becomes the Workspace's one board: a drawing is edited together live, keeps its images and the shape library on the server, and can hold live cards of your hosts, projects and databases, YouTube, Vimeo and Figma embeds, and diagrams written from a description. The Overview opens on shortcuts to every part of the dashboard, with the open shells, the drawings edited last, the databases and every backup job. A project is drawn by its website's icon wherever the dashboard names it, the web terminal finds what ssh finds, and a reinstall that lost its master key repairs its saved database connections instead of adding a second copy of each. Stickyboard and the schema comparison page are gone.

### Added

- Edit a drawing together with everyone who has it open
  - Everyone with a drawing open joins its live room, a relay that keeps nothing: changes, pointers and names reach the others as they are made. Once an editor has joined, its saves merge with the stored drawing element by element instead of being refused because another editor saved first, and an element someone deleted stays deleted.
- Keep a drawing's images and the shape library on the server
  - Images are stored apart from the drawing and sent once, as soon as they are placed; an older drawing's embedded images move out on its next save. The shape library is kept on the server, one per install, and packs from libraries.excalidraw.com are downloaded by the server, since the page's security policy keeps the browser from fetching them.
- Put live cards of hosts, projects and databases in a drawing, embed YouTube, Vimeo and Figma, and describe a diagram to have it drawn
  - A server card reads its host, project or database as it is now, each time the drawing is open. Describe a diagram writes Mermaid through the SQL assistant's provider and places it on the canvas, and the menu and the empty canvas are the dashboard's own.
- Open the Overview on shortcuts to everything the dashboard does
  - Terminal, Excalidraw, Files, Remote Desktop, Databases and Backups were nowhere on the landing page, or one figure each. It now opens on shortcuts that count what each adds to, pairs the open shells with the drawings edited last and the databases with every backup job, and each row opens the thing it names; a shell opens the terminal on that session.
- Draw a project by its website's icon wherever the dashboard names it
  - A database's reader, a site's application, a port's owner, a backup's source and job, the Overview's activity, the logs' request records, the command palette and a drawing's card picker drew a deployment as a cloud or its container's image. They now show the project's icon, and keep the old mark where a project has none.
- Show a database a deployment variable reaches by its address
  - A project whose DATABASE_URL was written out as this server's address and the port its database publishes had no link to that database, so Settings → Databases & backups said none was linked. The page now matches the project's variables against the databases on the server and draws each one it names as a card reached by address.

### Changed

- The web terminal logs in through the account's own shell, so it finds what ssh finds
  - A bash account keeps ~/.local/bin in ~/.profile, which the terminal's zsh never read, so commands such as claude were not found in the dashboard while ssh ran them. The login now runs the account's own shell first, and the bundled zsh adds ~/bin and ~/.local/bin when they exist.
- A remote desktop session takes the whole content area, and a stream keeps the computer's screen shape
  - A 16:10 Mac was letterboxed twice, by Sunshine and again by the bridge. The stream is now asked for in the computer's own shape, read once and remembered per computer, and drawn in a frame of that shape.
- Seed data says what it inserts before it inserts anything
  - The panel opens with a notice that it inserts made-up test rows, keeps the rows already there and inserts nothing before the review, named with the connection's environment label and amber where that is production. Each table says what it references and its row count now and after, and each column head fits on two lines.
- Server parameters are readable and say which ones can be changed, and Extensions shows each project's own mark
  - Extensions are grouped under category glyphs with the real logos of the projects behind them.
- Metrics draws its network interfaces on the page's own ground, two to a row, the way it draws disks
- A person with no picture is drawn as a silhouette on a solid colour
- The database import page is centred with its step bar sized to the panel, and the results find strip matches the buttons beside it
- The SQL assistant no longer shows a privacy note under the composer at all times

### Fixed

- Database connections sealed under another master key are repaired instead of saved again beside the broken one
  - A reinstall that kept the data directory but not the .env left every saved connection unreadable, and connecting its server again added a second connection beside the red one. A connection made from a server the dashboard found is now resealed in place from that server's own credentials, whenever it is signed in to and by a background pass, and the installer asks for the earlier key when it finds the data without one.
- Discard on a deployment's settings works when the saved Git credential is a GitHub App credential
  - The credential picker does not list GitHub App credentials, so restoring one made the form dirty again however often Discard was pressed. A select no longer reports an empty choice when its value is one its items do not hold yet.
- The Overview's Backups figure no longer hides a failed job behind another job that succeeded after it
  - It read the newest run on the server, so a failed nightly job vanished under an hourly one; every job is now ordered and counted by its own last run.

### Removed

- Stickyboard
  - Excalidraw is the Workspace's board. Stickyboard's pages, routes and place in the sidebar, command palette and Overview are gone; the boards made with it in 0.7.2 to 0.7.5 stay in the dashboard's database through the update.
- The database schema comparison page
  - Schema → Compare, added in 0.7.5, and the backend that wrote its migrations are gone.

## 0.7.5 — 18 October 2026

**Remote Desktop, and databases you can run end to end**

Remote Desktop opens your own Windows PCs, Macs and Linux desktops in a browser tab over Tailscale, with no one at the computer, and can stream a screen as video from Sunshine. Databases becomes the place to run them: an assistant beside the SQL editor and an MCP server for your AI clients, point-in-time recovery, TLS, PgBouncer, major-version upgrades, row-level security, schema comparison, measured plans with index trials, seed data, and imports kept current until you cut over. Automatic attention panels and settings recommendations are gone; the tools, updates and safety checks they sat beside remain.

### Security

- Keep passwords and other values out of PostgreSQL's statement list
  - Databases → Performance → Statements and the busiest statements on Home showed PostgreSQL's CREATE ROLE and ALTER ROLE with the password in clear, and SET, COMMENT, DEFAULT and DO statements with their values, to any account that may read. Every value in PostgreSQL's statement text is now replaced with a placeholder before it leaves the server, a password or a setting written without quotes included, and the $1 markers the server writes stay, so a statement's plan is still asked for with values put back in. A role created or changed from Access is no longer kept in pg_stat_statements at all when the connection signs in as a superuser.
- A SELECT that runs other SQL or outlives its rollback is no longer a read
  - PostgreSQL's query_to_xml, cursor_to_xml and table_to_xml families, ts_stat, crosstab, connectby and every dblink function run text they are handed as SQL, which can spell a function's name in pieces that no reading of the statement sees. Advisory locks, statistics resets, replication and WAL functions, MySQL and MariaDB named locks and := assignments, sequence values on every engine, and Oracle's DBMS_XMLGEN, DBMS_SQL, UTL_HTTP and similar packages act past the read-only transaction a read runs in. All of these now ask for the destructive capability and a confirmation in the query editor, and are refused on a protected connection.
- Oracle and SQL Server statement lists no longer show what comments said or the literals after one
  - Oracle keeps a statement's text with its line breaks turned into spaces, so a -- comment hid everything after it from the literal masker and the rest of the statement was shown as it was run. Comments are now dropped from the text of Oracle and SQL Server statements, optimizer hints are kept with their literals replaced, and SQL Server's nested comments are read the way it reads them.

### Added

- Open your own PCs, Macs and Linux desktops in a browser tab, unattended, over Tailscale
  - Workspace → Remote Desktop draws this browser, this server and each computer you add, with whether its Remote Desktop, Screen Sharing or VNC answers, and offers the tailnet's Windows, Mac and Linux devices not added yet. Control opens a session through guacd with the clipboard both ways, file upload, the key combinations a browser keeps, and a Mac's own account asked for on the page. Stream plays the screen as video from Sunshine on the computer, up to 120 fps, over WebRTC on the tailnet. A session stays connected while you use other pages, and its column says where its round trip goes. The computers are reached over the tailnet, so nothing is opened to the internet.
- Limit the memory and processors a database's container may use
  - A new database can be limited when it is created, with sizes filled in for its engine and held to this server's memory and processors. Settings → Resources changes the limits of a container the dashboard may change, in place and without a restart, beside its peak in the last hour and the engine's own buffer (shared_buffers, innodb_buffer_pool_size, maxmemory and their kind), saying what a limit under that buffer does. Lifting a limit replaces the container after asking, keeping its data. Every change is audited, and a replacement made by the dashboard keeps the limits.
- Recover a PostgreSQL server to any moment, not only to its last dump
  - Databases → Backups can archive the write-ahead log of a PostgreSQL server the dashboard runs with WAL-G, into a directory, S3 or Backblaze B2 — or a backup job's destination — encrypted to a key only a recovery opens, beside base backups on a schedule and as many days kept as asked. The page shows the moments it can go back to, how archiving is going and WAL-G's own words when it fails. A recovery to the latest moment, a moment to the second or a named restore point starts a new server beside the old one, which is never touched; keep both, or switch the copy in for the server, and archiving carries on into an archive of its own.
- Switch a database to TLS with a certificate from the dashboard's own authority
  - Databases → Settings → Network turns TLS on for a PostgreSQL, MySQL, MariaDB, MongoDB, Redis or Valkey server the dashboard started, or off again. The first time, the dashboard makes a certificate authority and seals its key with the master key; each server gets a one-year certificate naming loopback, its db-N.jd.internal name and the address it is published on. TLS can be allowed beside plain text or required, except on Redis and Valkey, where the port then speaks TLS only. The dashboard's own connection verifies the certificate, the CA certificate downloads from the same section with a connection string and command for another machine, and certificates are renewed a month before they end, with an audit entry, by asking the running server to read the new one. The container is restarted only if the server cannot, and the renewal checks the certificate the server presents before it records it. Turning TLS on, off or to required recreates the container; if the server does not come up with it, it is put back as it was. Applications linked to the database keep the connection string they had while TLS is allowed, and are given one that encrypts without checking the certificate once it is required.
- Create, edit and drop functions, procedures and triggers from the schema browser
  - Databases → Schema opens a function, procedure or trigger with Edit and Drop, and the schema offers New function, New procedure and New trigger (a table's Triggers reading has its own). The form has the fields the engine has a word for, the body in the editor and the exact statement under it, sent as one statement, so a MySQL BEGIN … END block, an Oracle PL/SQL block or a SQLite trigger needs no delimiter. PostgreSQL, MySQL, MariaDB, SQL Server and Oracle take all three; SQLite takes triggers. An edit uses CREATE OR REPLACE or CREATE OR ALTER where the engine has one and otherwise drops and creates in one transaction, or puts the old definition back if the new one is refused; Oracle's result is checked for compile errors. A program whose text holds something the form cannot state is shown with the reason and left to the Query tab. Writing one asks for the destructive capability, as the Query tab does for the same CREATE.
- Compare two database schemas and write the SQL that makes one like the other
  - A new Compare page under Schema lists what differs between this connection's schema and another schema of the same engine, side by side: tables with their columns, keys, indexes, constraints and foreign keys, views, sequences, enum types, and functions and procedures as text. The migration is ordered so tables exist before the keys that point at them and a key is dropped before its table, destructive steps are marked, and what the engine cannot change in place is said so in a comment. It is text to copy, save or open in Query and is never run by the dashboard. PostgreSQL, MySQL and MariaDB, SQL Server and SQLite.
- Fill tables with believable mock rows from the Generate page
  - Seed data, beside the code generators, plans rows for every table or the ones chosen: each column filled by what its name and type say it holds (names, emails, addresses, prices, dates in the past or ahead), an enum's labels or a CHECK's list or bounds, and a column the server numbers or computes left to it. Tables are written parents first so every foreign key points at a row that is there, a table that points at itself points at its own earlier rows, and unique columns stay unique when the seed is run again. A tab per table shows its first rows and lets each column's generator be changed; the rows shown are the rows written, by the seed number both carry. Writing shows the statements first and runs as one transaction; a row the table refuses is left out and counted with its reason. Addresses, domains and telephone numbers are the ones reserved for examples and fiction. The preview is open to every role and on a protected connection; writing needs a role that may change data and is refused on a protected one. PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle and ClickHouse, which has no transaction and writes each table on its own.
- Keep each database's statement statistics over time
  - Databases → Performance → Statement history lists what each statement cost over the last hour, six hours, day or week, with its time drawn across the window, and orders the list by its share of the time, calls, mean time, p95, rows or rows examined. A statement opens on charts of its time, calls, time per call and rows. The dashboard reads the statement list every five minutes, including while the page is closed, and keeps what each statement added for seven days. ClickHouse and MySQL 8 give p50, p95 and p99 from their own run times; PostgreSQL, MariaDB, SQL Server and Oracle keep no distribution, and the page says what each figure is made from. Only a statement's shape is kept, as the Statements view shows it, never one execution of it.
- Edit a PostgreSQL table's row-level security and try it as a role
  - Databases → Schema → a table has a Row security reading. Turn security on or off, hold the owner to it, and add, change and drop policies from templates (owner only, owner by a setting, tenant isolation, read-only for a role), each with the statement shown before it runs. Try it as a role runs one SELECT as that role with the settings its policies read, in a transaction that is rolled back.
- Grant EXECUTE on functions and privileges on single columns
  - Databases → Access → an account's PostgreSQL grants list Functions and Columns beside Tables. Press EXECUTE on one function or on every function of a schema, and the ones made later, or SELECT, INSERT, UPDATE and REFERENCES on chosen columns of a table.
- Bring a database over from another server, keeping it current until you cut over
  - A database's new Import page takes the source's connection string, says what stands in the way, and brings the database into a new one on that server. On PostgreSQL it uses logical replication: the structure is copied, the dashboard publishes the tables on the source (or gives you the statement to run yourself), subscribes the target, and shows each table's copy and how far behind the target is. The cutover waits for zero lag, sets the sequences to the source's positions and takes the subscription and its slot away. Every other engine that can restore under another name reads a dump from the source and loads it as it is read. The source's password is sealed for as long as a replication needs it and is never shown again.
- Copy a database to another saved connection of the same engine
  - The Backups page's Copy database dialog can now send the copy to another server saved here. SQL databases go from one to the other as they are read, without being written to this server's disk; MongoDB and Redis stage the dump in a directory of their own and remove it.
- Let AI clients reach the databases you choose through an MCP server
  - Databases → MCP server makes keys for Claude Code, Cursor, VS Code or any client that speaks the Model Context Protocol over Streamable HTTP, and writes each client's configuration. A key opens the MCP endpoint and nothing else, and reaches only the databases it was given, each to read or to change. Its tools list the databases, read their tables and structure, sample rows, explain a statement and run read-only queries inside the engine's read-only scope; where the key may change a database it runs one statement at a time, held to what its owner may run in the SQL editor. Protected databases are never reachable, results are bounded, and every call is in the audit log as the shape of its statement without its values. A key's databases can be changed without making a new one.
- Run PgBouncer in front of a PostgreSQL database from its Pooling settings
  - A one-click connection pooler in its own container on a private network with the database, published on this server only until the database is opened to anywhere under Network, which moves the pooler with it. Choose transaction or session pooling, the pool size and the client limit, and authenticate through a userlist kept in step with the connection's password or through auth_query. Connect shows the pooled string beside the direct one, a deployment variable can hold the pooled reference ${{database.ID.pooled}}, and the page reads the pools and statistics. The pooler starts, stops and is removed with its database.
- Enable, update and disable PostgreSQL extensions with their options, and load the ones that need it at start
  - Databases → Settings → Extensions lists extensions by what they are for, with what the server's image does not ship and which have a newer version, searchable and filtered by category. Enabling one chooses its version, its schema and CASCADE for what it needs; an update goes to the server's default or another version it ships; disabling lists what depends on the extension before CASCADE can drop it too. Each shows its statement before it runs. An extension such as pg_cron, pg_stat_statements, TimescaleDB or auto_explain, which works only once the server loads its library at start, is enabled in one dialog: the library is added to shared_preload_libraries with every library already there kept, the server is restarted when you say so, then the extension is created.
- Count a new PostgreSQL server's statements from its first start, and turn the statistics on for one that never loaded them
  - Every PostgreSQL template, pgvector, PostGIS and TimescaleDB among them, now starts with pg_stat_statements loaded and the extension created in its new database, so Performance ranks statements at once; TimescaleDB keeps its own library beside it, and the list stays one the Parameters page can change. Logging the plan of every statement slower than a second (auto_explain) is a choice when the database is created. On a server that never loaded the module, Turn on statement statistics adds it to the libraries the server loads at start, keeping the ones it has, then asks before restarting the server and creates the extension once it answers again; where the dashboard cannot restart the server, it says where that happens instead.
- Keep a database to a list of allowed addresses, or publish it on one address of the server
  - A database's Network settings offer four answers: this server only, one of the server's tailnet, VPN or local-network addresses, a list of allowed addresses, or anywhere. The list takes IPv4 and IPv6 addresses and networks, and the server's own gateway table refuses every other address before Docker forwards the connection, which a firewall rule alone cannot do for a published port. The firewall gets a rule for each listed address, the change is shown with the exact rules before it runs, the picture draws who may connect and who is refused, and every change is in the audit log.
- Tell your notification channels when a database stops answering, fills its disk, runs out of connections, falls behind or misses a backup
  - A database's new Alerts page holds rules for that database or for every database: the server not answering, the disk its data is on, its connections against its limit, replication lag, and a backup job that failed or has not succeeded by its time. Each rule has its line, how long it must hold, a cooldown and whether its recovery is told, and reaches the webhook, Discord, Slack, Telegram and e-mail channels the deployments already use, with a test from the rule's menu. Rules are judged on the activity recorder's thirty-second reading and the backup runs, a reading must fall a margin under the line before it recovers, and the page lists what was told lately.
- Run stored procedures, triggers and PL/SQL blocks from the query editor
  - The editor and the server now end a statement where its engine does: MySQL and MariaDB scripts with DELIMITER, or a procedure as SHOW CREATE prints it; SQLite triggers; SQL Server batches separated by GO, with GO 3 running a batch three times; Oracle PL/SQL blocks, procedures and packages ended by a / line; and PostgreSQL functions with BEGIN ATOMIC bodies. Running the statement under the cursor sends the whole body, the strip says which lines it covers and warns when a block runs on to the end of the text, Format leaves separators and bodies as written, and an Oracle procedure that does not compile fails with the compiler's errors. A statement with a body is never treated as a read, so a protected connection refuses it.
- Claim a stream's idle pending entries in one step
  - Databases → Keys → a stream's consumer groups hands everything pending longer than a number of minutes to one consumer, a hundred entries a press, on servers with XAUTOCLAIM. A single entry's claim and a hash field's expiry now go through their own routes rather than the console's.
- Encrypt backup archives, with a key you can export
  - A backup job can seal its archives with age before they are written to disk, S3 or Backblaze B2, and a new job that writes to a bucket does unless told otherwise. One backup key, sealed with the master key, opens them: restores, database restores, recovery checks and downloads decrypt them on the way, and archives taken before keep restoring as they were. Backups → Backup key exports the key behind a confirmation, recorded in the audit log, so an archive also opens with the age command where the dashboard is not.
- Try an index on a PostgreSQL plan from the Explain view, and list SQL Server's missing indexes on request
  - What if? on a plan proposes indexes for the columns it filters, joins and sorts on, skipping any an existing index already leads with. It then tries one with HypoPG, planning the statement again beside the plan without it, so the cost before and after sits side by side. Nothing is created: the real CREATE INDEX CONCURRENTLY is offered only on a click, shown before it runs. A server without the hypopg extension says so. On SQL Server, Missing indexes lists what the optimizer has wished for, with the CREATE INDEX each implies. Both are tools the reader presses for; the Advisor's automatic findings stay removed.
- Upgrade a PostgreSQL server to a newer major release, and revert it
  - Databases → Settings → Version checks a newer release of a server Databases started before anything changes, then copies its roles, databases, extensions and parameters into a new server beside it, counts every table, and puts the new server in its place under the same name, port and password, so connections and deployments keep working. The old server is kept, stopped, until the upgrade is finished or reverted, and an upgrade that fails, or a dashboard that stops in the middle of one, puts the old server back.
- Scrape database metrics with Prometheus
  - Databases → Metrics export gives the address of a Prometheus endpoint that serves the recorded activity of every database, one set of series per connection labelled with its driver, name and id, with a scrape config to copy. It answers only to an API key, and a key can be made there that is limited to reading these metrics and nothing else.
- Start PostgreSQL 18 by default, and a full PostgreSQL built on the server with seven extensions
  - New PostgreSQL, pgvector, PostGIS and TimescaleDB servers start on 18, which keeps its data in the volume where the image expects it. PostgreSQL full is the official image with pgvector, PostGIS, pg_cron, pg_partman, pgaudit, hypopg and pg_repack from the PostgreSQL project's own packages: its image is built on the server the first time, with the build's output shown, and pg_cron and pgaudit are loaded at start. TimescaleDB is pinned to 2.30.2, and MySQL 9.7, MariaDB 12.3 and ClickHouse 26.8 are offered.
- Show where a measured query plan spent its time and which steps the planner misjudged
  - Databases → Query → Plan draws each measured step's own time beside the time of everything under it, against the whole statement's, and can list the steps slowest first. A step whose rows came out ten times more or fewer than planned says so under its name, as "est 12 · actual 48,210 (×4,000)". Oracle's, ClickHouse's and an older MySQL's printed plans are drawn as the same tree.
- Ask an assistant in the SQL editor to write a statement, explain an error or a plan, or draft a row-level security policy
  - It is off until an administrator chooses who answers: Claude with an Anthropic API key, or an OpenAI-compatible server such as a model on this machine; the key is sealed with the master key and checked before it is saved. The assistant is told the structure of the schema — names, types, keys and references — and sees rows only in a result attached to a question. What it writes opens in a tab or at the cursor and runs only with your own Run, and reading more tables waits for your Allow. It is refused on protected connections, and every question is audited with its connection, who asked and the tokens it cost.

### Changed

- Show updates in a compact notice and a dedicated installation dialog
  - The update notice compares the installed and available versions, opens the installation progress in its own dialog, and leaves the complete patch notes on the Version page.
- Start the first-run question with the stable purposes and mark the experimental one
  - Ship apps (Deployments, Proxy & TLS), Run databases (Databases, Backups), Work on the server (the Workspace tools), Manage containers (Docker) and Secure the server (Security) are chosen to begin with; Route the network (Network) is marked Experimental, working but still being tested. Every section belongs to one purpose only, so each choice adds something, and Packages, System users and the audit log stay in every answer. Account → Workspace shows the same purposes beside the sidebar itself, with a switch on every section it can hide.
- Redraw the account pages without tiles, as pictures of what is signed in
  - Profile wires every session and your own API keys into your face, with what guards it, and shows the three roles as a ladder lit up to yours. Sessions draws each session through the network it came in on to the server. API keys draws each key, as the product that holds it, through its role into the API, with chips for keys used this week, never used or about to expire. Every picture is drawn at the size of the one on Configuration, with a label over each name and the address under it. Users opens on the accounts and how many a password alone opens, straight over the accounts themselves. Security opens on what a sign-in passes, with an amber line past a missing second factor.
- Count backups and certificates on one bar instead of a track under every row
  - Databases → Backups shows how many databases were backed up today, this week, over a week ago or never on one bar, over a single line per database with the age of its newest dump. Proxy → Sites → Certificates counts valid, due for renewal and expired the same way, over a line per site with its days left.
- Draw the Databases pictures like the Configuration stack
  - The control center's picture of what the databases feed and the map use full-size marks, a wide lane for the wires, lanes centred on each other and state dots on the marks, without the dotted background. Databases nothing reads are listed as links under the picture.
- Draw every wiring picture without the dotted background
  - The pictures on Configuration, Proxy, Docker, Databases, Backups, Network, Security, Remote desktop, Account and Deployments stand on the page's own background. The database diagram and Stickyboard keep their grid settings.
- Keep database activity for 7, 14, 30 or 90 days
  - Databases → Metrics export chooses how long the recorded activity is kept, with the space each window takes. Readings older than a week are thinned to the last of every five minutes so a long window stays small, and the activity charts offer the longer ranges. Choosing a shorter window deletes the history outside it.
- Say how long each database release is maintained
  - Add a database says beside each release when its support ends, and keeps the releases already past it, such as MySQL 8.0 and MariaDB 10.6, behind Older versions. A database's Home and General settings say the same beside its version. Databases already running on any release keep working.

### Fixed

- Keep an Oracle import going past more than a few refused rows
  - An import into Oracle that was told to skip bad rows lost its connection when its first several rows were refused (ORA-03138), and imported nothing. Each refused row's statement is now prepared again before the next row.
- Count a backup job's run as a database's last backup
  - The Databases cards, table and Backups band, and the last dump a database's delete confirmation names, take the later of its newest dump and the newest successful backup job run that dumped it, so a database a nightly job protects is no longer shown as never backed up or a week old.
- Show a deployment as the reader of the database it reaches through a published port
  - Databases → What they feed and the map now recognise a deployment whose connection string names this server's own address with the database's published port, and draw a deployment's release as its project. The dashboard's own PostgreSQL sessions are no longer drawn as this server reading every database.
- Stop offering browser profiles and temporary files as databases found on the server
  - SQLite files inside browser or browser-automation profiles and temporary directories are counted under Kept by other programs. Found servers are listed in the order they can be connected, and a file row shows the folder it is in.
- Open the Databases page without waiting for the server to be re-scanned
  - The fleet reading answers from the last inventory of the machine and refreshes it in the background, and returning to the page draws the last reading at once while the new one loads.
- Describe the Redis backup as what it is
  - A Redis dump is the dashboard's own gzipped JSON Lines of each key's DUMP payload, which only the dashboard restores. The backup job form and the documentation no longer call it a snapshot or an RDB file.
- Keep the dashboard's own database from being corrupted by another program reading it
  - Reading the dashboard's database file outside SQLite, as the Databases page's file scan did with its first bytes, released the locks SQLite held on it. A sqlite3 shell or another program that opened the database afterwards could then delete its write-ahead log while the dashboard was still writing through it, leaving a table unreadable, and Deployments → Credentials answered Internal error. The dashboard now holds a lock no other read can release for as long as its database is open, and the scan no longer reads the dashboard's own database.

### Removed

- Remove automatic attention panels, issue badges and settings recommendations
  - Docker, databases, security, deployments, proxy, networking, backups and PM2 keep their operational readings and controls without proactive advice panels. The database Advisor page and recommendation comparisons in SSH, kernel protection and nginx settings are removed.
- Retire advisory detectors and their API endpoints
  - Docker diagnosis/anomalies, security posture, database Advisor, optional project checks, certificate hygiene and proxy finding snoozes are removed. Network attention collection no longer runs in the background. Existing database migration entries and historical records remain compatible with upgrades.

## 0.7.4 — 12 October 2026

**A shorter first sign-in**

The question a new account is asked after its first sign-in is one screen now, and its answer is the next. Pick what the server is for from big cards, press Continue, and the server appears wired to each purpose you chose, with one button to the dashboard. Choosing sections one by one has moved out of the first sign-in to Account → Workspace, where it always was.

### Changed

- The first-run question is two screens instead of three
  - The purposes are big cards with nothing beside them. Continue saves your sidebar and shows your server in the middle of the screen, each purpose you chose drawn around it, with Go to dashboard under it. The screen of fifteen section switches is gone from the first sign-in; Account → Workspace still has it.
- Account → Workspace draws the sidebar preview without a label

## 0.7.3 — 12 October 2026

**A first sign-in that fits the sidebar to what you use**

Every new account is now asked, once, what it will use the server for, and its sidebar, Overview and search keep only those sections. A hidden section is out of the sidebar, never out of reach: links from other pages still open it, search still finds it, and the role still decides what the account may do. Account → Workspace changes the answer or asks the question again, and accounts that existed before this release keep every section.

### Added

- New accounts are asked what the server is for after their first sign-in
  - Shipping apps, running databases, containers, the network, security or working on the box, each drawn as the products it means: any number of them, with what the server already runs chosen in advance and the server drawn wired to each one picked. The answer becomes the sections themselves beside a preview of the sidebar they draw, and Finish saves it to the account, so it follows the person to every browser. Show me everything hides nothing.
- Account → Workspace chooses which sections the sidebar shows
  - The same sections and preview after the fact, and Ask me again goes back to the question. Overview, Monitoring and Settings are always shown, and a section the role cannot open is not offered.

### Changed

- A hidden section stays one link or one search away
  - A link into a hidden section, such as a deployment's domain opening its proxy site, still opens it; the sidebar shows the section while you are in it and offers to keep it. Search lists hidden pages as soon as you type, and the Overview leaves out a hidden section's tiles and the reads behind them.
- Sign-in is redrawn, and fits a phone
  - One card, with the server and the products it runs drawn beside the form on colour instead of a grid. The steps it shows are the ones your account actually has, Forgot it? gives the command that resets a password on the server, and a password you are asked to change signs you straight back in.
- The first-run question fits a phone
  - Purposes are rows rather than tiles, each step's button stays at the foot of the screen, and the last screen puts the count and Open the dashboard on one line instead of a row of its own.

### Fixed

- A password set from the server is not asked for again at sign-in
  - scripts/reset-password.sh and scripts/create-user.sh set the password the account signs in with. They marked it temporary, so the dashboard demanded a new one the moment you signed in with it.

## 0.7.2 — 12 October 2026

**Stickyboard, an uninstaller, and findings that lead to their fix**

Stickyboard adds endless boards of sticky notes that link, group into sections and autosave, beside Excalidraw's drawings. Configuration can now uninstall the dashboard, keeping its deployments and data for a reinstall or wiping them. Findings across Docker, Databases, Deployments, Network and Proxy keep only what needs attention and each action opens the control that fixes it. A pull blocked by local changes or root-owned folders offers the ways past it, log panes share one filter row and time window, and the dashboard spends far less work in idle and hidden tabs.

### Added

- Stickyboard: endless boards of sticky notes that link, group into sections and autosave
  - A new Workspace page lists every board as a picture of itself and creates boards blank or from a Kanban, retrospective or mind-map template. Notes take Markdown with tickable tasks, nine colours, sizes and typefaces, links are dragged between notes with labels and arrows, and sections carry their notes, with undo, find, clipboard and keyboard shortcuts. Each save is checked by the server and guarded by a revision.
- Uninstall the dashboard from its Configuration page
  - The Danger zone asks one question: keep the deployments, data, backups and key for a reinstall, or wipe the deployments and the dashboard's data, and the backups only when asked and after the server's name is typed. The stack is taken down by a sibling container that writes its transcript to /var/log/just-dashboard-uninstall.log, and a kept install is restored by install.sh on a fresh clone.
- A blocked pull offers the ways past it
  - When local changes or folders owned by another account stop a pull, Git shows what is in the way and offers to stash, discard or give the folders back, each as one step that pulls afterwards. A self-update hands back to the checkout's owner whatever it wrote as root, so the next pull is not blocked by it.

### Changed

- Findings keep what needs attention and lead to the control that fixes it
  - Attention lists on Docker, Databases, Deployments, Network, Proxy and Security keep critical and warning findings, show the problem and its consequence before the evidence, and name each action by where it goes. Routine advice stays in the settings or reports it belongs to, and certificate, backup and MongoDB cache wording says only what is known.
- Every log pane has one filter row and one time window
  - Search, Live or a typed span, levels, fields and quick views share one row, and a pane's commands sit after its views as icons. Request Insights counts distinct visitors apart from bots and scripts, and Network DNS, VPN and Interfaces, a deployment's output and a site's upstream gain the logs that belong to them.
- Databases, Boards and Proxy open on what they hold
  - The Databases control center opens on the server's databases as one line, a band of storage, sessions and backups, and cards in each database's hue. Boards is named after Excalidraw, with /boards redirecting to /excalidraw, and its cards are previews of each drawing. The proxy overview counts the Docker Caddy ingress's requests, so Traffic and Live traffic are no longer empty on a host where it holds ports 80 and 443.
- Notable moments group into incidents that pin the charts
  - Metrics gathers notable moments into incidents that pin the charts to their window, with zoom as its own action, and the scanners notice ranks the addresses and the paths they tried, with Block in a column of its own.
- The dashboard does less work while idle, and builds its images one at a time
  - The network-change banner, live metrics, RecentJobs and reconnecting sockets stop spending requests and renders in idle or hidden tabs, sign-in hashes use far less memory, and an idle job queue no longer takes the database's write lock. install.sh, the updater and Settings' rebuild build one service at a time, so the frontend's and backend's compile peaks no longer add up.

### Fixed

- A live preview offers Visit at its own address
  - A preview run was compared with production's live release, so every live preview read as superseded with no address. It now reads its own live release and address, and the run header names its PR environment.

## 0.7.1 — 10 October 2026

**A Network section, every database as its own engine, and every page redrawn**

Network is now a section of its own that can run the server as a router: devices and tunnels, routing, port forwarding and NAT, blocklists, WireGuard and Tailscale, DNS and traffic shaping, with each change checked against your own connection and restored at boot. Databases finds every database on the machine and opens each one as its own engine, with a table editor and SQL editor for SQL servers, a key browser and console for Redis, documents and pipelines for MongoDB, protected connections and dump backups. Nearly every page was redrawn without its row of summary tiles: Overview, Metrics, Processes, Logs, Docker, Deployments, Files, Git, Packages, Backups, Security and Proxy open on what is running, with live readings and tables that update as you watch. The terminal splits in four directions and docks windows by dragging, and the command palette searches the containers, sites, repositories and services on the server, with a preview of each. The host Health panel is gone, and deployment projects can no longer be created from an existing container or Compose stack.

> **Needs attention before you upgrade.** GET /api/v1/system/health is removed. Deployment projects created from an existing container or Compose stack become read-only and their queued runs fail without running; manage those workloads with Docker or Compose directly, and let active deployment runs finish before upgrading. New terminal sessions need the dashboard's restart protection (systemd, with the data directory mounted at the same path on the host) and are refused with a reason when it cannot be set up.

### Security

- Database errors no longer repeat passwords, and read-only accounts cannot read password tables
  - A driver's error for a failed connection is returned and audited with the password taken out, and the table browser, cell reader, counts, export and value search refuse the engines' own credential tables, such as PostgreSQL's pg_authid and MySQL's mysql.user. An audit entry is now kept even when the client disconnects after its change has been applied.

### Added

- Network is a section of its own, and the server can act as a router
  - Network brings together a live topology, interfaces and namespaces, routing and policy rules, the firewall, port forwarding and NAT, protection, VPN, DNS, traffic, connections and tools, with Proxy & TLS beside it. Bridges, VLANs, VXLAN and GRE tunnels, routes, forwards, rate limits, country and feed blocklists, kernel hardening and speed limits are made from forms and restored at boot by a unit of their own, with or without the dashboard. A change that would move the path back to your browser is undone and refused, and covered changes can be held until you reconnect and confirm them within ninety seconds.
- Run a WireGuard server, offer Tailscale routes and choose the resolver
  - A WireGuard server is set up in one step, with a QR code per device, site-to-site peers, an exit node, peer editing and usage alerts; Tailscale can offer this server as an exit node or advertise subnet routes. DNS names who writes the resolver configuration, sets upstreams with DNS over TLS, DNSSEC and ad-blocking presets, edits host records and per-link split DNS, and traces a name's DNSSEC chain. AdGuard Home, Pi-hole and Technitium can be connected, read-only unless you choose otherwise.
- Find out why traffic does or does not get through, and what the network is carrying
  - Connection path explains one source and destination layer by layer, from DNS and routing through the firewall, NAT and proxy to whatever answers, and Tools gains route lookup, path MTU, packet snapshots, Wake-on-LAN and a host support check, for twenty-six diagnostics whose results can be kept as saved runs. Traffic charts each device live and over up to a week, splits bytes by program and container, and sets queues, upload and download limits, CAKE download shaping and BBR per device. Egress groups switch between gateways or tunnels on measured latency and loss, with a simulation before anything switches on its own; Drift compares the saved network with what is running and offers reviewed repairs, and Address planning reserves subnets for Docker networks and WireGuard.
- Every database on the server opens as its own engine
  - Databases finds containers running or stopped, servers installed on the machine and SQLite files on disk, names what answers behind them, such as TimescaleDB, CockroachDB, Valkey or FerretDB, and says what keeps any of them from opening. Each database has its own address and a home with seven days of recorded activity, Start, Stop, Restart and Protect, and only the pages its engine supports.
- Edit tables, write SQL, browse Redis keys and build MongoDB pipelines
  - SQL servers get a table editor whose edits are staged, shown as statements and applied in one transaction, a SQL editor in tabs that asks before a statement that destroys data, draws plans as a tree and can cancel a run, value search across tables, a schema browser with structure editing, code generation and a Performance page of sessions, locks, costly statements and maintenance, now on SQL Server and Oracle too. Redis and its forks get a key browser, a console that classifies each command before it is sent, live feeds for administrators and memory and latency readings. MongoDB gets documents behind a query bar, an aggregation builder with a command console, schema analysis, indexes, validation rules and a performance page.
- Protect a connection, keep dumps as backups, and start more database servers
  - A connection marked protected refuses every change to its data or schema for every role, while reading, taking a dump and stopping a runaway query still work. Backups are dumps taken as jobs that can be downloaded, uploaded from elsewhere and restored into the same database, after a safety dump if asked, or into a new one, and Access and Settings edit accounts, grants, server parameters and where a database can be reached from. Add a database can start Valkey, KeyDB, Dragonfly, TimescaleDB and ClickHouse in a chosen release, publishes a new database on loopback unless told otherwise, and New project's Database source now uses the same catalogue with animated startup stages.
- Split, detach and dock terminal windows, and start Codex or Claude in one press
  - Split a terminal above, below, left or right, resize it with the divider, drag a window tab onto a pane to dock it at the hovered edge, and open any pane again as its own window without restarting its shell. The Codex and Claude buttons start the agent in the focused shell's directory, the window strip scrolls when it fills, and the Git tab beside the shell switches branch and checks out an open pull request. A new session opens only when it can outlive a dashboard restart, says why when it cannot, and no longer ends after sitting idle.
- The command palette searches what is running on the server
  - Ctrl/⌘K finds containers, stacks, proxy sites, saved databases, repositories, services, PM2 apps, backup jobs and boards by name, domain, ID or path, narrows with scopes such as domain: and container:, and tolerates small typos. Enter on an empty search returns to the previous page, recent places come first, and on a wide screen the selected result is previewed with what it is connected to.
- Files works like a desktop file manager
  - Folders have their own addresses, so Back, Forward and the mouse's history buttons walk through them, and the page adds keyboard shortcuts, typing to jump to a name, marquee selection and drag-and-drop that copies with Ctrl or Alt. Text and image editors open beside the listing or in a full workspace with a folder tree, and Find searches this folder, its home or everywhere.
- Docker findings come with a prepared fix
  - A container's findings can add a health check, pin its image, bind ports to loopback or set a restart policy, each shown before it is applied, and a container that Compose owns is pointed at its Compose file instead. Docker networks show who owns them, preview a change against what depends on it and can be created dual-stack, and a published port's inbound path can be traced from the container's page.
- Deploy the images and Compose stacks already on this server
  - New project's Docker tab lists the Compose stacks whose files are on this server and images built here that no registry knows, and several images ticked together become one project with a service for each.
- A proxy site can sign visitors in through your auth server and choose who reaches it
  - A site can send visitors to Authelia, Authentik, oauth2-proxy or another auth server on every path or only chosen ones, sending them to sign in on a 401, refusing when the auth server fails and telling the application who signed in. It can also let allowed addresses in without its password, take in a shared access list, require client certificates, refuse AI crawlers, scanners and hotlinked media, and serve its own security.txt and robots.txt.
- Proxy alerts say when a renewal fails or a site serves the wrong certificate
  - Proxy alert rules notify the same channels deployments use when a certbot renewal or its reload hook fails, a certificate is expiring or has expired, a TLS site serves a certificate other than the one it should, or a watched endpoint falls below its chosen TLS grade, and again when it recovers.
- Manage dashboard accounts and the stack from the server's own shell
  - scripts/reset-password.sh recovers an account with a temporary password, scripts/create-user.sh creates one with a role, and scripts/manage.sh lists accounts, signs an account out everywhere, shows the containers' health, follows logs and recreates the stack after an .env edit. They use the built backend image, so account commands work while the backend is stopped, and passwords are only ever read from hidden input or --password-stdin. The installer now shows its progress as four labelled stages, previews them with --help and honours NO_COLOR.

### Changed

- Security is about who may get in, and draws the ways onto the machine
  - The Security overview opens on its seven checks and a picture of the ways onto the machine; the firewall, connections and tools pages moved to Network, and their old addresses redirect. SSH draws its doors from the settings being edited and gains a jump-host section, and Intrusion adds CrowdSec decisions, alerts and bans and Suricata's alerts and setup beside fail2ban, whose jails now explain their policy. The firewall, now under Network, reads each rule as the opening it makes or the address it denies, and its changes are reviewed before they apply, with a history and timed recovery.
- The monitoring pages read live and say who is using the machine
  - The Overview opens on readings that move with every frame, a bar per core, each filesystem's capacity, the deployed projects and the last day's activity, and Metrics shares those readings with one section per resource. Processes, Services and PM2 open on the workloads using the most processor and memory, with live detail sheets and rows that hold their place while you inspect them, and PM2 says when its saved startup list is out of date. Scheduled lays out the next day of cron jobs and timers as lanes with a countdown to the next run, and Logs opens on its source with live counts over its views.
- Docker's pages show what is running and what just happened to it
  - The overview, Containers and Stacks open on what uses the most processor and memory and the last thing that happened to each container, over live tables with failing containers first and a stop said in words, such as killed for memory rather than exit 137. Images shows what each registry says and where each layer's size went, and gains Tag; Volumes names who holds the data and exactly what a prune would delete; Networks shows the address pool and every member; Events groups what failed and who acted. A container's page opens on whether it works, how it is reached and the rest of its Compose project, and a stack's page shows what Deploy will do beside its Compose file.
- Deployment pages are shorter, save from one bar and show the run's steps
  - Every project page shares one compact header, settings save from a single floating bar or with Ctrl/⌘S, and project cards keep one height. A run opens on its steps beside an inspector of the chosen one, with a failing step's reason and last lines, while runtime logs and metrics live on the project's Logs and Runtime pages. Runtime maps domains, containers and their data over live charts, each container gains Start, Stop, Restart and Pause, Settings gains stop signal, grace and drain periods, and the console chooses its shell and whether to run as root.
- Git, Packages, Backups, Proxy and the settings pages show what they hold
  - Git shelves each checkout as its forge would show it, with its languages, linked worktrees in a section of their own and pull requests rendered with a comment box, and a checkout can be removed from the server once you type its name. Packages groups everything by the software it belongs to with security updates first, Backups draws what the server holds wired to where each job writes, Configuration draws a request's path to the dashboard and edits the allowlist as a list of networks, and System users shows who can become root and whose SSH keys open the host. The proxy overview, Sites and each site's page show the application every domain reaches, the last hour's traffic and each certificate's days left, and the route resolver explains who may reach a URL from a given address.
- Pages keep your place and answer the same keys
  - On Processes, Git, Logs, Docker, Packages, Backups, deployment setup and the audit pages, ? lists the page's commands, Ctrl/⌘F finds on the page, F5 refreshes its data, and focus returns to where it was after a sheet or dialog closes. A table that is only partly on screen comes fully into view before its rows scroll, every menu and dropdown shares one design, and the sidebar stays expanded on a desktop.
- A typed confirmation is kept for what cannot be undone
  - Deleting a deployment project, a database, a Docker stack or a Git checkout asks for its name, checked on the server; other risky actions use an ordinary confirmation.
- The dashboard is set in Source Sans 3
  - One typeface throughout, chosen for figures and dense tables that stay readable at small sizes.

### Fixed

- Reclaiming Docker disk takes only what it names, and a finished pull stays finished
  - Reclaim beside Images or Build cache ran the whole sweep, which also removed stopped containers and unused networks; each now prunes only its own kind. A completed image pull started again about once a second while the page stayed open, and a stopped container's volume was described as one a prune would delete when Docker keeps it.
- Pages, runs and processes say what is true
  - The Overview no longer fails to load on a server without Tailscale, WireGuard or another tunnel device, a deployment no longer reports saved changes waiting when what is saved matches what is live, and a Stop's run page reads as stopped and offers Start. Process CPU no longer alternates between 0% and a spike, nice values are read on their real scale, a cron step such as 5-55/10 is described correctly, and terminal panes keep their size and repaint after a resize or a return to the tab. An upload no longer replaces a file that appeared during the transfer, a backed-up single file restores to its original path, a rejected account edit leaves nothing half-applied, and a run's log replays its whole history.
- Pull works on a branch that has no upstream yet
  - Pull sets the missing upstream when the branch has one unambiguous remote match or a configured remote preference, and otherwise asks for one under Branches, Set upstream. It stays fast-forward only and never overwrites local work.
- Live pages work on an SSH-tunnel install served over plain HTTP
  - With JD_TLS=off, the same-origin check on WebSockets now expects the plain-HTTP address the browser actually uses, so terminals, logs and live readings connect on an install reached through an SSH tunnel.

### Removed

- The host Health panel is gone from the Overview and Metrics
  - The Health list and its verdict on the Overview and Metrics are removed, along with GET /api/v1/system/health. Metrics, recorded history, top processes, the storage band and Docker's attention findings are unchanged.
- New projects no longer start from an existing container, an existing stack, or a pasted Compose file
  - Projects already created from an existing container or Compose stack keep their records and running containers but are read-only, so manage those workloads with Docker or Compose directly; Git checkout imports are unaffected, and the projects page points to Docker stacks to see what is already running. A stack is deployed from the repository that holds its Compose file or from a stack already on this server, rather than from a pasted or uploaded file.

## 0.7.0 — 28 September 2026

**Logs on every service, a full Git workspace, and database management**

Read a service's logs on its own page, with events, fields and insights that understand what produced each line. The Git workspace gains conflict resolution, partial staging, local history editing and pull request reviews. Databases get a control center, connection strings, topology, server management and an advisor. Containers show live resource usage and recorded traffic rates, and their mounted files open in place. Boards keep server diagrams and notes, terminal sessions survive dashboard restarts, and Proxy and Security pages make routes, exposure and access easier to inspect. Deployment templates explain their first sign-in, while previews, request logs and traffic alerts connect a release to what it serves.

> **Needs attention before you upgrade.** Direct log API clients must replace the removed Docker container/stack, systemd journal and PM2 log endpoints with /api/v1/logs/search or /api/v1/logs/stream, using the corresponding source value from /api/v1/logs/sources. Targeted authentication-log reads now require system.admin. The dashboard's own pages already use these routes.

### Security

- Targeted authentication logs require administrator access
  - Authentication files and their rotated generations, SSH journal units, authentication journal identifiers and PM2 sources resolving to those files require system.admin on the log routes. Whole-journal access retains its existing read permission and can still include authentication records. Rotated log files must resolve inside the configured log roots, and request CSV exports neutralise spreadsheet formulas in client-supplied cells.

### Added

- Read each service's logs on the page that owns it
  - Databases, Docker containers and stacks, deployments, systemd units, PM2 applications, scheduled jobs, proxy sites, certificates, Security and Packages embed the same live, history and insights views. Twenty-one log readers recognise database messages, HTTP requests, authentication attempts, firewall decisions, service exits and application exceptions, with named events and filterable fields. Stack output is merged by time and labelled by service; crash windows, restart loops and the lines around an exit stay beside the service.
- Filter log fields and inspect the records behind a finding
  - Quick views narrow a log to slow statements, failed logins, upstream errors and other events its source can report. Field filters, top values and insights use the same parsed records as live output, history and export. Stack traces and continuation lines stay with their record, repeated lines fold together, and an opened line shows its fields, raw text and surrounding lines. The Logs page brings these views and deployment and proxy request records together.
- A database can show its own slow-query log
  - The Queries view reads PostgreSQL and MongoDB query records from their logs, Redis SLOWLOG, ClickHouse system.query_log, and MySQL slow_log or performance_schema. When logging is disabled, it explains the setting needed to enable it. A native server is followed from its port and process to its own log files, including rotated files, with its journal available as another source.
- Inspect live container usage beside recorded history
  - A container's Usage tab shows CPU, memory working set, cache, CPU throttling, block I/O and per-interface network rates and totals where Docker provides them. Pause keeps the readings on screen; disconnected or stale feeds clear current values, and reconnects start a new rate baseline. Host networking links to host metrics instead of claiming isolated container traffic. Live readings remain available when history retention is disabled.
- Keep boards of the server and the things it runs
  - The bundled Excalidraw editor saves multiple named boards in the dashboard's database, including images and linked cards for this host, deployment projects and database connections. Autosave detects conflicting revisions so an older tab cannot silently replace newer work.
- Terminal sessions keep running when the dashboard restarts
  - A terminal's shell used to end whenever the dashboard restarted — an upgrade, a settings change, a rebuild — taking whatever ran in it along, an agent included. Each session's terminal is now held on the server by a small process of its own, so a session keeps running with every browser closed and across restarts and upgrades, and the dashboard picks it back up, with what it printed meanwhile, when it comes back. A session ends when you close it or its shell exits. A dropped connection reconnects by itself instead of waiting for a click.
- Databases opens on a control center of every database at once
  - The databases as cards drawn as their engines and ordered worst first — each carrying what it holds, how many tables or keys and how many sessions are open, whether it answers, what it feeds and when it was last dumped — over an attention list (a server that refused, a port open to the internet, a database never dumped), the servers found running on this machine but not yet connected, and a map of what each database feeds. Every connection is dialled, sized and counted in one request. A press anywhere on a card opens the database.
- A database opens on its own overview, with the connection string first
  - Opening a database used to land on Browse with nothing picked. It lands on the database's overview now: the connection string as a hosted database's page draws it — read from this server or from anywhere where the port is published, as the URL, the .env line or the engine's shell command, masked until shown or copied — beside its facts as one list (whether it answers and how fast, the engine and version, where it runs, what it holds, sessions, what it feeds, where its port answers, the last backup), what needs attention, the largest tables as bars that open in Browse, and the things reading it. The Connection page keeps the facts and the maintenance rows.
- A Topology page draws what each database feeds, with light running along every live link
  - Databases on one side, everything reading them on the other — the deployment bound to one, a container whose environment names its address, a stack sibling, a process on this machine or another with a session open — joined by four sources at once and drawn with an animated beam per link: pulsing where sessions are open, still where declared and idle, dashed where a link could carry and has not, and in the warning or danger colour where a deployment's binding is stale or broken.
- A Server page manages the server behind a connection: accounts, databases, extensions and settings
  - Accounts on PostgreSQL, MySQL and MariaDB, ClickHouse, SQL Server, MongoDB and Redis can be listed, created with a generated password and handed a database at read, write or everything in the same dialog, given a new password, and dropped. Every database on the server is listed with its size and owner, created from a form, and opened as a sibling connection under the same credentials. PostgreSQL extensions are enabled and disabled from their catalogue; MySQL's plugins are listed. The parameters an operator looks for — connections, memory, listen address, SSL, data directory, timeouts — are read in one table. Each form shows the statement it will run.
- An Advisor reads the engine's catalogue for what is wrong, with the fix attached
  - Tables with no primary key and foreign keys with no index on every SQL engine; on PostgreSQL also indexes never read, duplicate indexes, tables the planner has no statistics for, dead rows, sequences near their ceiling, connections near the limit, a low cache hit ratio, sessions idle in a transaction, MD5 password hashing, extra superusers and a missing pg_stat_statements; on MySQL non-InnoDB tables, the slow log and performance_schema off, superusers open to any host and a small buffer pool; and, for an administrator, a server published to the internet. Each finding names its objects and, where one statement fixes it, carries that statement with Copy and Open in the console.
- Monitor lists the slowest statements, and Backups and Logs are pages of the connection
  - Monitor draws the statements that cost the most over their whole history from pg_stat_statements or performance_schema, as a ranked list with each one's calls, mean and cache share. Backups lists every dump of the database on this server with Dump now, download, restore (typed for) and delete, and says when the newest is over a week old. Logs reads a container's output or a native server's own log files and journal in place, with a Queries view for the engine's query records.
- A database installed on the machine is connected by making the dashboard its own account
  - A PostgreSQL, MySQL or MariaDB, MongoDB or ClickHouse running natively no longer has to be given a password somebody remembers: from the same dialog the dashboard runs the engine's own client as its system account over the Unix socket, where peer authentication needs none, creates or resets an account with a password generated and sealed on the server, and connects over TCP with it. A native Redis has its requirepass read from its configuration file. Every attempt is audited with the account it made, and the password never reaches the browser.
- Resolve a conflict side by side, and stage single lines
  - Merge, cherry-pick and revert started from the workspace keep their conflicts instead of aborting, and each conflicted file opens on its base, current, incoming and working result: edit the result, or take one side whole, then continue or abort. Taking a whole side and aborting discard work, so both ask for a typed phrase. The changes panel stages or unstages chosen hunks or individual changed lines, rebuilt on the server from its own snapshot of the diff and refused if the file moved underneath it. Binary files, symlinks and very large diffs keep the whole-file action.
- Rewrite local history with a recovery branch, and get a lost commit back
  - An interactive rebase over up to a hundred local commits reorders, rewords, squashes and drops them from a plan, writes a jd-before-rebase branch before touching anything, survives a server restart mid-conflict, and refuses commits already on a fetched remote. The reflog pages back through HEAD and rescues any commit into a new branch without switching to it. Blame jumps from a line to its commit, and a commit says whether its signature is verified, bad, expired, revoked or simply unchecked.
- Worktrees, submodules, Git LFS and patches open in the same workspace
  - Worktrees are listed, created on an existing or a new branch, opened in Git or the Terminal, and removed only when clean, unlocked, and neither the main checkout nor the one you are in. Submodules can be added, initialised, synced, deinitialised and removed; LFS lists its tracked patterns and files, tracks and untracks, and fetches the working objects without ever rewriting history; a patch can be exported, checked and applied. The backend image now ships git-lfs.
- Compare branches file by file, search the graph, and set upstream and remote URLs
  - A comparison lists its changed files and opens each diff against the exact base and head it was computed for. The graph searches, filters by ref and pages into older history; History filters by author. Remote URLs can be edited and a branch's upstream set or unset, a commit's message can be amended with nothing staged, and a clone can pick a branch or tag, a shallow depth and sparse directories.
- Review GitHub pull requests and read Actions job logs without leaving the dashboard
  - A pull request's changed files and its conversation page in beside the workspace. A comment, approval or request for changes is sent against the head you were reading, so a push in between cannot be approved by accident. A workflow run opens on its jobs and steps, and a step's log, or only its failure output, is read in the preview with a link back to GitHub when the log has expired.
- GitLab and Gitea merge requests, with a token kept per checkout
  - A checkout on GitLab or Gitea takes the provider, its address, the project and an access token. The token is sealed, belongs to that checkout and its Linux owner, and never becomes a git argument. Requests can then be listed, read with their files and conversation, opened, reviewed and merged the way GitHub's are.
- Test a pull request as a preview that only your tailnet can reach
  - Test this pull request, on the Git page's card or on a project's Overview, builds that pull request's exact head as a preview environment of the project: its own container, storage and network, production untouched. Pressing it is the administrator's approval of that commit, so nothing is built from a webhook alone, and a pull request from a fork says so and asks to be read first. Production's variables can be copied in for a pull request from the same repository (never for a fork; references to databases, credentials and domains are left out) and are dropped again when the preview closes. The preview answers at https://<node>.<tailnet>.ts.net:<port>, published by tailscale serve on a port between 21000 and 21999 and reachable from nowhere else; a tailnet without certificates gets http. Merging, on either page or on GitHub, closes the preview and production redeploys as it would for any merge, and the dashboard asks GitHub about every open preview once a minute, so this works on an install no webhook can reach. Close preview removes it by hand; a preview whose pull request moved on says Out of date and offers Update preview.
- Pull requests, their checks and the repository's issues, on the Git page and on a project's Overview
  - A repository's card on the Git page carries its first open pull request — author, title, how the checks stand, where its preview is — with Merge, Test this pull request and Open on GitHub on it and a count of the rest beside it, and a Pull requests chip narrows the list to the checkouts that have one. The workspace's GitHub tab lists the repository's open issues under the pull requests, with a comment box, and a pull request's preview reads its check runs against the exact head being looked at, each with a link to its details. A project deploying a GitHub repository shows the same pull requests on its Overview, with the preview built from each, and its card on the Projects page says how many are open. Merging from either page pins the commit that was read, so a push in between is refused rather than merged unseen.
- The installer sets up the host tools the terminal and the dashboard's pages rely on
  - The web terminal is a shell on the server itself, not inside the dashboard, so its git uses the server's packages. install.sh now installs whichever of gh (from GitHub's own signed repository on Debian and Ubuntu), git-lfs, whois and traceroute are missing, one at a time, and names any it could not get instead of stopping. That is what lets a GitHub sign-in on the Git page push from the terminal and over ssh, LFS repositories check out there, and Security → Tools look up and trace addresses. Re-running sudo ./install.sh on an existing install adds them.
- Every template says how the first sign-in works, before and after it is deployed
  - Each card carries a word for it — you create the first account, a password generated here, a token, no sign-in page, or no sign-in at all — and the chosen template the full sentence. Once it runs, the project overview's First sign-in card says what to do and reveals the generated username and password through the audited reveal.
- Nine more templates: Open WebUI, ntfy, Beszel, Opengist, Qdrant, NocoDB, DocuSeal, Seerr and SearXNG
  - Each is one image with its own store, each was started live before it shipped, and each was admitted only with a first sign-in the catalogue can state. Open WebUI is the interface Ollama shipped without.
- Decide auto-deploy, extra hostnames and an image's project type when the project is created
  - The configure screen draws the plan as source, build, runtime and address, each step opening the fields that decide it. Whether pushes deploy themselves, a second and third hostname, and whether an image is an HTTP application with a health-gated cutover are settled before the first release rather than found as settings afterwards. A name already taken is flagged while it is typed, a template's domain arrives filled in with the suggested hostname, and an abandoned or failed setup is deleted rather than left as unfinished work.
- A deployment's Logs page answers from the requests the proxy served
  - The page reads the access record the proxy keeps for the route: requests per minute, page views, the failing share, the slow tenth, bytes served and container events, over a chart that marks a release going live, an exit or a restart. Insights breaks the window down by page, client, agent, referrer and status, names scanners and offers to block them. An opened request shows related container output and, on a server error, the proxy's own error lines in place. Output follows one service or all services, Builds opens run transcripts, and Events records lifecycle changes. The window exports as CSV, and routes written before recording existed are switched on in place by the lifecycle pass.
- Traffic alerts, and the fleet's pulse on every project card
  - A rule watches one environment for its failing share, its p95, or silence from a route that used to be busy, and announces only when it starts firing and when it recovers, through the existing notification channels. Rules read as sentences on Automation settings and can send a test. Project cards carry the last hour as a sparkline, and a run's Metrics view compares requests, failures and p95 before and after activation.
- Browse a volume's files where the volume is named
  - A volume's page and a container's Storage tab embed the file browser, clamped to the mount, with Open in Files carrying the directory reached. Container storage opens directly onto a mount's contents, with mount rows switching the listing when there is more than one; tmpfs remains identified as memory-backed storage. Storage that looks like a running database's own files carries a warning above it. The backend mounts /var/lib/docker/volumes so named volumes can be read.
- Every page remembers what you were doing when you come back to it
  - Filters, chips, the page of results, the open row, the SQL in the editor, half-filled dialogs and a new project's source and settings survive navigating away for the life of the tab. Secrets are kept in memory only and never written to browser storage.

### Changed

- Proxy and Security pages put their inventories and controls together
  - The proxy workspace presents routes, sites, ports and certificates with their status and actions, and each site opens on its requests and errors. The overview includes the engine log and Certificates includes renewal activity. Firewall rules sit beside their defaults, SSH settings are grouped with account access, and Intrusion keeps active bans, repeat offenders and fail2ban activity in view. These pages retain their inline logs and fit narrow screens.
- Multiple viewers share Docker reads and large lists do less repeated work
  - Container-table viewers share one live inventory and stats sampler, while direct reads and mutation checks stay fresh. Database discovery can reuse Docker reads within one request. Files defers offscreen previews and heavier controls while keeping every filename available to browser search and selection, and log rows retain their identity as older lines leave the buffer.
- The terminal's sessions are opened and closed, and nothing else
  - The sessions rail has no folders, no renaming, no pinning and no menu on a row any more: a session is named after what it is running, so it is opened and closed. A window tab has no rename either, and its state dot sits at the end beside the close, where a session row has it.
- Action menus are one word to a line
  - Every overflow menu in the product — a deployment's, a container's, a process's, a branch's, a table's and the rest — drew a sentence of explanation under each verb, so a menu of eleven verbs stood taller than the card it opened from. The sentences are gone: each verb is its word, the menus are narrower and a third the height, and where a row carried a fact beside its word (a place's path, a saved command, a connection's host) the fact sits on the same line.
- The database pages carry their readings in the things they count rather than in tiles over them
  - The control center, the topology, a connection, its backups and its advisor each opened on a row of figures. The figures are on the cards, in the headers and at the heads of the map's lanes now, and the map itself is drawn as a node editor draws a graph: node cards in two lanes on the ER diagram's dot grid, with a lane kept clear between them for the wires, which leave and arrive level.
- The GitHub App also reads check runs
  - The App's manifest now asks for read access to checks, which is how a pull request's check runs are shown without a signed-in account. An App created before this does not have the permission until its owner accepts it on GitHub, under the App's settings, and each installation approves it; until then the dashboard shows the commit statuses and says the check runs could not be read.
- The Git page shelves its repositories by account, as cards
  - The four tiles are gone; every figure they carried was already on a filter chip, which also narrows the list. The checkouts sit on one shelf per account their remote belongs to, drawn as the account's own picture, three or four cards to a row; each card carries the branch, where it lives, the last commit with its author's colour, how far it stands from its upstream and the shape of its working tree, worst first on the shelf and the shelf with something wrong on it first. Every card is the same height, with or without a pull request on it. A repository checked out twice draws each pull request once. Branches, commits and pull requests are drawn with real git glyphs, and a diff numbers its lines in two gutters that stay put while a long line scrolls.
- New project opens on the question still open, and checks the plan when Review is reached
  - An unset port opens Runtime, a required variable with no value opens Variables with its references unfolded, and a name another project holds opens Project. A port the source did not name stays unset instead of becoming 3000, and what detection already found — a Dockerfile's single EXPOSE, an image's exposed port, a Go module, a Deno server, a static site's root — is no longer asked again. Review saves and runs preflight on arrival rather than inside the Deploy press, re-checks when the plan changes, and reads back kept mounts and their backup coverage, generated variables, the readiness target, the cutover's cost and every passed check.
- New project says which GitHub identity reaches each repository
  - The Git tab opens on the GitHub App and the CLI, each with its status, what it grants and the repair for whichever is missing, and repositories are grouped under the identity that clones them, newest push first. All six sources start on the page's own left edge instead of collapsing into a narrow column, and the whole flow is drawn in a register for deciding rather than reading: a question, a step spine, and one focused surface.
- Container events say who caused them, and can be searched, followed and linked
  - The deployment's Events view matches the audit log, container first and then the project, so a release can be seen causing a recreate. An exit, an OOM kill or a health flip is never blamed on a release. The feed covers the deployment's networks, follows new events live, links a release to its run, and keeps its view in the address.
- A release is a timeline, and the project overview draws the path a request takes
  - The release path is one bar whose segments are as long as each stage took, and a release that goes live while you watch it build gets a burst of confetti. Details rows open in place to what the engine recorded about each step. The overview shows the site as one linked tile beside a drawing of source, live release, containers and domains, and each project carries its website's own icon, fetched through the dashboard and bound to the recorded endpoint. The GitHub App and Notifications pages are drawn as what they connect.
- A deployment's Databases page says what the deployment would otherwise refuse too late
  - It names a linked database the declared backup job does not cover, with one press to add the dump; names the variables that carry each link and offers them with its removal; says why a binding could not be repaired; and gives links, jobs and volumes their engine, schedule, last success and mount.
- A container, a compose stack and a backup job are pages of their own
  - Each held a log stream, a shell, an editor or a restore inside a sheet over its list. They are /docker/containers/[id], /docker/stacks/[name] and /backups/[job] now, with a breadcrumb back and their tab in the address; the old ?container=, ?stack= and ?job= links redirect.
- The account pages draw who is signed in, and with what
  - Profile opens on one identity line — your picture, your role, the browser and network this session came in through drawn as themselves, and the second factor's verdict — and each reading names what it counts: sessions by their browsers, keys by what holds them, users by their faces. Sessions draws this device as its own line and every other session as its browser with its system in the corner, the network it came from (Tailscale by its mark) and whether it passed a code. API keys opens on what is in use, used this week, never used and expiring soon, over keys drawn as the service their name says holds them and, for an administrator, whose each one is. Users is four readings over the accounts as cards that open their editor, and a role is handed out as a card saying what it allows. Security is a form with its state in a rail, where the password rule lights as it is met. An account without a picture has its initials in its own colour wherever it is drawn.
- Files draws every folder and file as what it is, and folders take colours
  - Folders are drawn as folders, with what they hold pressed into them: git, Docker, Node, Go, Python and other products by their marks, keys, settings, logs and backups by theirs. Files are pages carrying their format's own logo and a band in its colour with the extension on it. Right-click a folder, use the swatches beside it or the folder in the top strip to give it one of nine colours; the colour is kept on the server, follows the folder when it is renamed or moved, and shows in the listing, the sidebar, the finder and the terminal's file tree. The page header is gone: Find, New, Upload and the GitHub account sit in the strip above the listing with the path, the sidebar has no header of its own and draws / as the host's distribution, and the details column shows the folder you are in when nothing is selected.
- Backups is its jobs and what they cover, and the terminal's second tab is the diff of your work
  - The four figures across the top of Backups are gone; each job is a card drawn as what it protects, with its last run in the colour of how it went, where it writes, its last fourteen runs as a strip and when it runs next, and the jobs that failed come first. Everything on the server is drawn as its product under a meter of how much is covered. Beside the terminal, the Git tab is now Diff: every changed file with its status and line counts and its diff under it, and a link to the Git page for the rest. Each terminal session and tab shows the program it is running by its logo, and a terminal where it has none.
- Logs are coloured by what is in them, and the Overview and Metrics draw the machine as itself
  - Every log line is drawn by its shapes: the level in its colour, the program in its own hue, addresses, request lines and paths told apart, a status read by its class and the words that say something failed in red, with error and warning rows washed so they are found by scrolling. A JSON line is its message and its fields rather than raw JSON, the line's own timestamp and this host's name are not repeated beside the time column, the sources are drawn as their products, and one toggle shows every line exactly as written. The Overview opens on one line naming the distribution, processor and hypervisor by their marks, each moving reading carries its last hour inside its tile, and the service tiles show the products they count; Metrics names its processor the same way and draws its top processes as what they are.
- Packages, System users and the audit log draw what they list as itself
  - Packages opens on the host's own line — its distribution, the package manager and how fresh the index is — and every package is drawn as the software it is: PostgreSQL's elephant beside postgresql-16, Python's snakes beside python3-requests, a library as its kind. An upgrade shows which part of the version changes, amber for a security fix, and where it came from. System users are cards you open, a person as their initials in the colour they have everywhere else and a daemon's account as its product, under readings of who administers the machine and who last signed in from where. The audit log opens on the last day — how much changed, what failed, who did it and who signed in — and each entry is drawn as the part of the product it touched and the person or automation that touched it, shelved by day, with chips that narrow it to a section.
- Restarts and rebuilds are read line by line, and the dashboard's own pages are about what they set
  - A restart's or an upgrade's transcript is the whole run in a console — every line numbered, each BuildKit step coloured by the service it builds, the line that failed washed where it sits — rather than the last 64 KB in a small box, and new lines arrive a few at a time instead of landing in one jump. Restart and Rebuild are the two cards beside the stack's three services, the run shows its stages, and the tinted banners around it are gone. Configuration is a form in five sections, each saying what it currently is; Version is one line about the install over the history, drawn as a timeline.
- The rail's top level is twelve rows instead of seventeen
  - Metrics, Processes and Logs sit behind Monitoring, and Proxy & TLS, Packages, System users and the Audit log behind Server configuration under a new Advanced heading. A group opens its panel over the page you are on, the breadcrumb names every level, and the command palette lists every nested page so they stay reachable with the rail collapsed.
- A terminal tab and session is one steady dot: green working, orange idle, red disconnected
  - Window tabs and session rows carried a breathing dot while something worked and a check once it finished, with nothing otherwise. They now carry one dot that does not move: green while working, orange when idle, and red when this browser's connection to the window dropped, until it reconnects. An agent at its prompt no longer flickers between the two: a single redraw, on a focus change or a resize, and a single spike of CPU no longer count as work.
- Every deployment page draws what it is about, and a project's settings read as forms
  - The projects page opens on what is live, how much traffic there is and how much of it fails, and how busy the builders are, with the projects that need you first; each card shows the project's own logo, where its code comes from, its last commit, its hour of traffic and its last fourteen runs. A project opens on one line describing it and its site, a run shows who started it and the stage it has reached, and the build log groups each step, counts its errors and can be downloaded. The Logs page's readings each carry their last hour, and the first alert can be added right there. Every settings page puts its section names down the left and a Save at the foot of each form, and saving one section no longer throws away unsaved edits in another. Credentials are drawn as the hosts they sign in to, and notification channels and webhooks as the services they reach with their last fourteen deliveries; a pasted token names the service it belongs to, a .env import shows what each line will do before anything is written, Add domain shows the DNS record to create and whether it already points here, schedules show their next five runs, and deleting a project for good asks for its name. Restart and Stop ask before they interrupt the site, and an archived project can be restored from its Danger zone. Along the way a long traffic window says how wide its points really are and keeps the minute happening now, a project's links to its backup job and database open them, and a build whose commit could not be described keeps the rest of that step's log.
- A deployment's page opens on the run itself
  - The bar above a run — a way back to the project, Cancel at its far end and the six-step spine carried over from New project — is gone. The run's verbs (Cancel, Retry, Redeploy, Visit and the release's menu) sit on its identity line beside its state, and the project is where it always was: in the rail, and under Open project in the menu.

### Fixed

- Recorded container traffic uses measured intervals and explicit memory budgets
  - Network and block I/O rates are calculated from consecutive Docker samples before they are grouped into chart buckets. Counter resets, missing data and long gaps remain unavailable instead of becoming spikes or false zeroes. A bucket can use the preceding sample to measure its first interval. Historical memory limits record the configured budget, including a budget equal to host RAM, without presenting Docker's default host ceiling as a limit somebody set.
- Docker caches refresh after changes and stop serving expired answers
  - Image update checks re-read local image identity, cache successful registry answers and invalidate them after pulls or forced checks; an unreachable registry is not kept as a cached answer. Disk accounting shares its refresh, invalidates after Docker mutations and reports unavailable once an old snapshot can no longer be trusted. User and group names in Files are refreshed between requests.
- Metrics, account menus and compact controls fit their rows
  - Metrics shows the host's real network interfaces by default and keeps the interface table within a bounded height. Metric tiles, Git cards, account menus and header controls align consistently, and the deployment wiring selector stays inside its panel. Folder colours are shared by the file browser, trees and embedded storage listings.
- Boards save, images included
  - Every board save was refused with "board revision and scene are required; scene must contain elements, appState, and files": the editor wrote the scene in Excalidraw's database format, which leaves out the images for a separate store this server does not have. It now saves Excalidraw's file format, so images are kept in the board. Opening a board no longer saves it, so two people looking at one board no longer put each other into a conflict. A blank name is not sent and comes back on leaving the field, Ctrl+S saves the board instead of downloading a file, a board deleted in another tab stops autosaving and says so, a scene over 16 MiB is refused as too large rather than malformed, and when a save cannot go through, Back asks before leaving instead of doing nothing. Deleting asks for the name the server has, so an untrimmed or unsaved name no longer makes the confirmation impossible.
- A container is drawn as what it runs after its image is pulled again
  - Pulling a newer image under the same tag — postgres:16-alpine, say — left every container started from the old one listed by a bare sha256 id, so the Docker page, the Overview, volumes and backups drew a Postgres database as Docker's whale, and database discovery skipped it. The container list now names it by the image it was created from, as its own page already did. A deployment's container, which is created from an image id and has no name to recover, is drawn as what its image's labels say it is — n8n, Bun, Caddy — where they say.
- Start brings back a deployment whose containers went down on their own
  - A deployment is drawn as stopped when every container of its live release is down, which also happens without anyone pressing Stop: a Docker daemon restart that does not bring the containers back, a crash, or a docker stop. Start was offered and then refused with "deployment runtime is not stopped", because only a Stop run marked the release stopped, and Restart was hidden. Start now accepts a live release whose containers Docker reports all down, and still refuses one that is running.
- The type list in Create table scrolls, and the diagram's grid no longer outshines the tables
  - The type picker is a popover inside a dialog whose scroll lock swallowed the wheel over it, so every type past the fold could only be typed; it registers its own scroll region now. The diagram's dots were drawn in the border colour and were the brightest thing on the canvas; they take the hairline.
- A preview could not fetch the pull request's head it was approved for
  - The ref a GitHub preview is configured to build, refs/pull/N/head, was refused by the source validator as an unknown namespace, and had it passed, the fetch would have looked for it under refs/heads. Both are fixed, so a preview fetches the pull request's head from the base repository as intended.
- Signing in to GitHub on the Git page also works from the Terminal and over ssh
  - The sign-in wrote a credential helper naming the dashboard container's own copy of gh, which does not exist on the host, so any git push from the Terminal page or an ssh shell failed with "/usr/bin/gh: not found" while the Git page said the account was set up. The helper now names gh without a path, so each side runs its own copy against the same token. An install signed in before this shows a warning on the account button once; Use this account for git rewrites the line. The installer now puts gh on the host, so a new install has it; an existing one gets it by running sudo ./install.sh again.
- Grafana's address and the Minecraft servers' EULA reach the container, and every template's pins are current
  - An optional input with no default rendered as an empty string, so Grafana's root URL was https:///, and an accepted EULA was recorded without ever reaching either Minecraft server. Both shapes are now refused for every definition. Image pins, digests, readiness paths and review dates were refreshed across the catalogue, among them Adminer 6 and Caddy 2.11.
- Container output is read for what it says
  - A healthy Next.js project's Logs read "13 errors", every one a notice on stderr, above a line of cursor-movement bytes. Stderr is no longer promoted to an error, terminal control sequences are resolved to what a terminal would have shown, and JSON log lines are read for their level, message and time.
- Token clones, most registry logins and the GitHub App setup work
  - HTTPS token clones sent a bearer header GitHub's git endpoint answers with a username prompt, so none ever worked; registry credentials were encoded without padding, so the daemon dropped most of them and pulled anonymously; and the page's Content Security Policy stopped the GitHub App manifest reaching github.com, while the callback it returned to could not see the session cookie. The Credentials page itself was rebuilt: kinds are chosen as cards, a pasted URL becomes the bare host, and Test asks every kind for something concrete to try.
- The database browser tells the truth about the rows it shows
  - Export takes the filters and order it was launched from, and states its row cap. A table with no row estimate no longer claims to be empty, and ClickHouse connections, which answered every catalogue read with an error, work again. Each row offers the tables that reference it, paging has First, Last, a page you can type and Refresh, and selecting rows to copy no longer needs write access.
- The terminal stays usable at narrow widths and on a phone
  - The git panel's commit row and repository strip no longer run past the column's edge, and below the large breakpoint the session rail and tools cover the terminal one at a time instead of squeezing it to one line.
- Every panel toggle says which side it opens and which way
  - The toggles for the navigation rail, the terminal's sessions and Files/Diff, the Files sidebar and details, the log sources and the database diagram's inspector were one three-column glyph whichever panel they moved. Each now draws a window with a bar on its panel's side: solid while the panel is open, an empty outline while it is closed. The terminal's three top strips are one height, so their rules meet as one line, and Files/Diff no longer carries a second copy of the toggle already in the terminal's strip.
- Installing or updating no longer runs out of memory on a 2 GB server
  - The image build ran the type-check in a second process alongside the compiler, which intermittently exceeded a small server's memory. The image build skips it; the application it emits is identical, and the developer's build still type-checks.

### Removed

- Per-service log endpoints are replaced by the shared log API
  - The Docker container and stack log endpoints, systemd journal endpoints and PM2 log stream endpoint are removed. Direct integrations should select a source from /api/v1/logs/sources and use /api/v1/logs/search for history or /api/v1/logs/stream for live output. The dashboard's service pages use the shared API.
- File Browser, wallabag, MinIO, Syncthing and Healthchecks are no longer offered
  - Each has a first credential nobody can know before the container starts: a password printed only into its own log, a fixed default account with no way to change it, an archived upstream, a web interface that is full control until someone sets a password, or a sign-up that needs mail. Deployments already made from them keep redeploying, because the definitions still ship and are still validated.

## 0.6.7 — 12 September 2026

**A deployment is a plan, a run, and a release you can go back to**

Deployments were a git pull and a compose up: no record of what was deployed, no way back except another build, and nothing that survived closing the tab. 0.6.7 replaces that with a persistent engine. Every deployment commits its plan before it answers, runs as a queued job with a permanent URL, and produces an immutable release that records its source revision, image digest, configuration and variables — so rolling back reactivates a retained artifact through the same checks and cutover path rather than rebuilding and hoping. Domains, storage, backups and databases are linked to the pages that own them rather than reimplemented, and a reviewed blueprint catalogue — including Minecraft — deploys through exactly the same machinery as a hand-built container.

### Added

- A detected Node service applies its database schema before it serves, and preflight says so when it would not
  - A database created in the dashboard is empty, and Prisma, Drizzle, Knex, Sequelize and MikroORM create no table until their migration step runs — so a freshly linked application answered every request with HTTP 500 and failed its readiness check. Detection now recognises the tool from the manifest and its configuration files and chains its schema step in front of the start command: prisma migrate deploy or drizzle-kit migrate when migrations are committed, prisma db push or drizzle-kit push when only the model is, knex migrate:latest, sequelize-cli db:migrate or mikro-orm migration:up for the rest. TypeORM is recognised and asked about, since its data source cannot be guessed. The command is visible in the configure form and Build settings and follows the package manager when that changes. When a database is linked and neither the start command, a release task nor the package's own start script runs the tool, preflight raises a warning on the start command that names the command to add.
- A backup can freeze the containers that write to it, restore one file, or put everything back in place
  - A job names the containers to pause for the archive step — a pause is a freeze, not a stop; dumps are taken first while the engines can still answer, and the containers resume the moment the archive is written, whatever happened in between. A run's archive browser lists what it holds without unpacking it, and any entries can be restored on their own; a restore can go into a directory as before or back over the original paths, typed with the phrase "restore in place". Schedules can be paused and resumed from the job's menu without re-sending its definition, retention can keep by days as well as by count without ever ageing away the newest archive, an overdue job is reported on the Overview tile, and an administrator can download any verified archive.
- An address is the same thing on every security page, and the failed logins say who is attacking
  - A remote peer on Connections, a repeat offender in the ban log and an attacker in the failed-login record take the same verbs: block at the firewall inline, and behind the menu who owns the address, the reverse lookup and a trace of the route — each of which opens Tools narrowed to that probe with the address filled in. Logins folds the failed record into attackers: each address with its attempts, the account names it tried most and when it started. The jail sheet bans an address by hand, and the tuning dialog offers to never ban the address you are reading it from, so hardening cannot lock you out.
- Certificates say which site uses them, the renewal timer can be switched on, and a passed test hands over to the real issuance
  - The installed list names the sites whose ssl_certificate points at each file. When nothing is scheduled to renew and systemd knows a certbot timer, the page enables and starts it. A staging issuance that passes offers the real one with the same names; the site form links straight to issuance when it names a certificate the dashboard has not seen; a watched domain can carry a port; the DNS providers list says which plugins are installed and which have a token saved, and a saved token can be removed. The TLS report runs from a link on any site, certificate or watched domain, and a listening port's process is one click away.
- Clone a repository onto the server, or start one, from the Git page
  - Add repository clones a URL — or one of the signed-in GitHub account's repositories, picked from a list — into one of the configured Git roots, as the account that owns that folder, or initialises an empty repository in a folder that already exists. Remotes can be listed, added and forgotten; the committer identity can be set per repository; a merge that would conflict is abandoned cleanly with git's own message saying which files clashed.
- The file manager is a cloud drive you can see
  - Pictures and videos are drawn as themselves in the listing, in the details view and the tiles alike, so a folder of screenshots or recordings is recognisable without opening anything; a video tile plays, muted, under the pointer. Space opens any file full screen — a picture fit to the window or pixel for pixel, a video, a PDF, the head of a script, what is inside an archive — and the arrow keys walk the folder. Drag rows onto a folder, onto the tree, onto a breadcrumb or onto a starred folder to move them (hold Ctrl to copy); drop files or whole folders from your desktop to upload them, each with its own progress bar, three at a time, with folders recreated as they were. Right-click a row for its verbs and the space between rows for the folder's; Ctrl and Shift select, the arrows move, F2 renames, Delete deletes, Backspace goes up, and Ctrl+C, X and V do what the menu does. The editor goes full screen and shows a diff of your changes before you save them.
- The schema diagram remembers how you arranged it, and does a great deal more
  - Every arrangement — a table dragged into place, a lookup table hidden, a note, a colour, the level of detail, the viewport — is saved against the connection and schema and comes back on the next visit, in the next browser and for the next operator. A table on the canvas is a place to go from: its menu opens it in Browse, Structure or a ready-made query, focuses its neighbourhood, hides everything unrelated, colours or annotates it; the inspector beside the canvas reads its relations both ways; search pans to the match; the whole picture goes full screen and exports as PNG, SVG, Mermaid, DBML or JSON. Three levels of detail, two layout directions, compact or comfortable spacing, snap to grid, a lock for a finished diagram, and Tidy to lay it all out again.
- The connection page hands out the connection string, and can open a database to the internet
  - The string an application needs is on the Connection tab, masked until you show it and copied whole with one press — reading it is audited, as the deployment link already was. A database started from the dashboard is published to this server only, which is right until you want to reach it from your own laptop or give a colleague access: Open to the internet under Maintenance recreates its container with the port on every interface, adds the firewall rule where there is a firewall to add it to, and a second connection string carrying the server's public address appears beside the first. Close puts it back and removes only the rule the dashboard wrote. A compose-owned database says where its binding is changed instead.
- Creating a project is one page
  - Pick a Git repository, a Docker image, a reviewed template, a database, a Compose stack or an existing workload; the dashboard detects what it is and fills in the build and output settings. Add variables, a database and the public address, open Advanced only when you need to, and press Deploy or Save. An unfinished setup is offered for resumption the next time the page opens.
- Stop a deployment, start it again, and deploy a specific version
  - Stop keeps the release and its data and takes the routes down; Start brings the same release back. Deploy a specific version builds a branch, a tag or a commit once, without moving the branch automatic deployments follow. A Git run now records the commit's subject, author and date.
- Archived projects can be restored, a release can be pinned, and a webhook shows its deliveries
  - Restore brings an archived project back with its history and its name; a pinned release is never pruned; a webhook's row lists what it received and what the dashboard decided, and its secret can be rotated. A pull-request preview can be rejected, older deployments load on request, a proposed hostname is the same on every visit, and a refused setting is marked on the field it concerns.
- Saved credentials, a source you can change, and a project you can duplicate
  - Credentials — a token for a Git host, an SSH key, a registry login or a provider token — are saved once under Deployments, sealed with the server's key, tested against the remote before you rely on them, and picked from a list when a project is created; one cannot be removed while a project uses it. A project's repository, branch, root directory or image can be changed from its General settings: the new source is checked before it is saved and the next deployment builds from it. Duplicate a project to get a draft with the same source and settings, variable names without their values, and no domains, ready to review and deploy under a new name.
- Deploying is one screen now: pick a repository, check what was detected, press Deploy
  - /deploy/new opens on three answers — a GitHub repository, a Docker image, a database — instead of eight outcome cards followed by a source mode, a clone URL and a credential id. Repositories are listed from the GitHub account this server is already signed in to, so a private project is picked from a list rather than transcribed, and its branches come from the same credential. Detection fills in the framework's build and start commands, the port and the public hostname; what is left is a name, an environment and one button, which saves the plan, applies the variables and starts the release. The five-step wizard has not gone anywhere — it is one link away at ?mode=advanced, it still owns Compose stacks, blueprints, game servers and adoption, and quick deploy hands it the draft it was working on.
- HTTPS is part of deploying, not something to arrange first
  - A deployment that asks to serve a name now gets the certificate for it as a step of the run. `provision_certificate` sits between the backup gate and starting the container: it reuses an existing certificate where one covers the name, and orders one over HTTP-01 where none does, before anything is started — so a run that cannot get one stops with nothing left behind, rather than building, starting and then failing its cutover. The hostname itself is generated from an address that already resolves to this server, so there is no DNS record to create and nothing to wait for; where the host already holds a wildcard certificate, that domain is used instead. Your own domain goes in the same field and takes the same path. Repeat deployments ask the authority for nothing: an order inside the renewal window is a no-op, and certbot renews on its own timer afterwards. Activation is unchanged and still the last word — it resolves a real certificate or refuses to move traffic.
- A database hands back its connection string
  - Starting Postgres, MySQL, MariaDB, Redis or Mongo already chose the port, the user and a password nobody has to type. Now it also gives you the URL to paste into the next deployment's DATABASE_URL, with a copy button, instead of leaving you to assemble a DSN from four fields and a password you were never shown. Reading it back later is an admin action with its own audit entry.
- Deployments are persistent runs that survive closing the tab, restarting the backend, and losing the connection
  - A run and its full step list commit to the database before the request answers, so a deployment that was accepted is a deployment that exists. Each run has a permanent URL, a sequenced event stream that resumes exactly where a disconnected browser left off, and a bounded transcript that cannot grow without limit. Environments serialise their own work, host capacity is bounded by configurable heavy and light slots, and expiring claim leases mean a worker that dies mid-build cannot leave a run believed to be running. Restart recovery reads the evidence each step recorded plus the owning feature's own state; it never guesses that a non-idempotent side effect is safe to repeat.
- Every deployment produces an immutable release, and rollback reactivates one rather than rebuilding
  - A release records the exact source revision, image digest, runtime configuration digest and per-variable value digests it was built from. Rolling back takes ordinary confirmation and runs the retained artifact through the same readiness checks and cutover path as a forward deployment, so the recovery path is the path that is exercised every day. Artifact retention keeps every release you could roll back to and reports why space is being held; a tag that moves under you creates a distinct release rather than silently changing an existing one.
- Start from a Git repository, a registry image, a Compose file, an existing container or a reviewed blueprint — and see the exact plan before anything runs
  - Detection is bounded and evidence-based: it says what it found, where it found it, and how confident it is, and re-running it against the same revision gives the same answer. Preflight then reads the host — tools, paths, ports, storage headroom, domains, DNS and certificates — without building, pulling, starting, stopping or writing a single line of proxy configuration. The plan it shows is the plan that runs, with no secret value in it.
- An HTTP service gets a health-gated cutover; anything holding a volume or a fixed port is told it will stop first
  - Where a candidate can run beside the live release, it does: the new container starts, its checks run, and the proxy moves only after they pass. Where it cannot — a database, a game server, a Compose stack, a fixed host port — the plan says so before you deploy rather than promising zero downtime it cannot deliver. A failure before cutover leaves the old release and its route untouched. A failure during cutover restores the previous proxy specification and verifies it before reporting recovery.
- Sixteen reviewed blueprints, including Minecraft Java and Bedrock
  - Nginx, Caddy, Uptime Kuma, Vaultwarden, PostgreSQL, MariaDB, Redis, MongoDB, Gitea, Adminer, Prometheus, Grafana, MinIO, Dozzle, n8n and Minecraft. A blueprint is data shipped and tested with the release, not a script downloaded when you click: unknown fields are rejected, rendering is a pure function, and the same version and answers always produce the same plan. None of them can ship a default password, publish a database port to the network, declare a stateful workload with nowhere to keep its state, or download anything without https and a checksum — those are refusals in the validator. The Docker page's starting points now come from the same catalogue, so there is one list rather than two that drift apart.
- Game servers get a console, a player list, safe settings editing and schedules that save before they back up
  - The console sends one game command at a time through the container's own client and refuses anything carrying a shell character — it is a console, not a shell. Players can be kicked, banned, opped and whitelisted where the server can actually report identities, and where it cannot the controls are hidden rather than shown doing nothing. server.properties is edited through the fields the blueprint declares while every other line keeps its own bytes, comments included. Minecraft versions come from Mojang's own manifest; when it cannot be reached the wizard says so instead of installing an unverified latest. The world lives in a volume named after the deployment rather than the release, so rolling back the server software leaves it untouched.
- Deploy on push, on a schedule, or for a pull request
  - GitHub, GitLab, Bitbucket, Gitea and generic webhooks with per-provider raw-body signature verification, repository, branch and event validation. A replayed delivery, a wrong repository, a wrong branch or an oversized payload never enqueues, and a duplicate delivery creates one run rather than two. Watch paths decide whether a change is worth deploying, with a simulator to check a rule before trusting it. Scheduled actions show their next three run times beside the cron expression they mean. Pull request previews open, update and clean themselves up without touching production.
- The workspace reads the modules that own your domains, storage, backups and databases — and says when it cannot
  - Domains show which proxy site actually serves them and which certificate actually covers them, not merely what you saved. Storage shows whether the volume the release names is still there. Backups show the last run and whether it is inside its maximum age. Findings state what was measured, what it means, and the action that follows, with a link into the page that owns the remedy. A module that could not be read is recorded as an unanswered question with its reason — never as a healthy result, and never as a problem that may not exist.
- Release comparison says what changed, without showing a variable value
  - Source revision, image, command, ports, strategy, storage, dependencies, checks and domains, compared between a release and the one it replaced. Variables are compared by name and value digest only. Beside it, whether the upstream image tag has moved since this release pinned its digest, and which artifacts are still retained so a rollback remains possible.
- The Docker pages explain themselves, and the overview names what is not running
  - Docker, runtime health, attention, exit codes and how CPU and memory are counted all have a definition a hover away, written for somebody who has never run a container. A server with nothing on it gets an introduction rather than four zeros. A stopped container used to be visible on the overview only as a digit changing in the Running tile, so it now has a panel that names it with a Start button beside it; disk is a breakdown of where the space went rather than a sentence about how little of it is worth reclaiming; and runtime health is one bar that shows how much of the estate nothing is checking. Filters on the containers page answer "which of these is down" without reading a column.
- The web terminal opens zsh with inline history suggestions and command colouring on a fresh install
  - The grey text that finishes a command from your history, accepted with the right arrow, used to depend on whatever the operator had set up for their own shell. The installer now puts zsh, zsh-autosuggestions and zsh-syntax-highlighting on the host and points the terminal at zsh through JD_TERMINAL_SHELL, so a clean server has it from the first window. The account's ssh login shell is not changed, an existing .env is asked before its terminal shell is changed, and a history file is kept for an account whose own shell never set one.
- Detection recognises the project and fills the form in, for twenty-one JavaScript frameworks, five Python frameworks, Go, Rust, Java, .NET and Deno
  - Import a repository and the configure form arrives with the framework named, the build and start commands, the port, static output where the framework builds a site, the interpreter or toolchain release, and a Procfile's web process honoured over every guess. The catalogue reads a meta-framework built on Vite (Remix, React Router, SolidStart, SvelteKit) before Vite itself, which is what used to turn a Remix server into a static site of client assets; Astro, Nuxt, Angular, NestJS, Gatsby, Docusaurus, VitePress, Eleventy, Create React App, Vue CLI, Ember and Parcel each get their own serving defaults, and a server framework's entry file is checked after the build so a wrong output path fails with the framework's name rather than at the readiness gate. Django starts by applying its migrations, FastAPI and Flask are started through the application object found in the source (factories included), Streamlit and Gradio through their scripts. Rust (axum, Actix, Rocket, warp, Poem), Java and Kotlin on Maven or Gradle (Spring Boot, Quarkus, Micronaut), ASP.NET Core and Deno build on digest-pinned images with the release the repository declares. Every detected value is an editable setting, and what the catalogue cannot serve automatically is a decision or a finding, never a silent guess.
- The variables your code reads and the database it connects to are listed before you deploy
  - Detection reads .env.example and its relatives (values kept as placeholders unless they look like credentials), a committed .env for names only, and the code's own reads of its environment in JavaScript, Python, Go, Ruby and PHP — never tests, fixtures or documentation — and the environment section opens with those rows, each saying where it was read. A row left empty is skipped rather than set to nothing, and the form says how many are unset. The engines the dependencies, a Prisma datasource or a documented URL name are each one button that opens the database sheet on that engine and the variable the connection belongs in.
- A single-page site answers deep links, and a deploy link opens the form with the repository filled in
  - Vite, Create React App, Vue CLI, Ember, Parcel and Angular sites are served with nginx's index.html fallback, so a client-side route opens directly instead of 404ing; the switch is on the configure form and Build settings whenever there is static output, and multi-page generators keep nginx's own configuration. /deploy/new?repo=<clone url>&ref=<branch> arrives on the Git tab with the URL filled in, which is what a “deploy to your server” link in a README points at.
- A Laravel, Symfony or plain PHP repository deploys with nothing typed in
  - Detection reads composer.json — the PHP version from Composer's own constraint syntax, the ext-* requirements, the framework from its packages and entry files — and builds on FrankenPHP with Composer, an asset stage when the package.json builds with Vite or Encore, migrations before the first request for Laravel and Symfony, and writable storage directories. The configure form mints APP_KEY for Laravel and offers a Generate button on any secret-shaped variable. A Laravel application and a plain index.php are built and served live by the test suite.
- A domain can ask visitors for a password
  - Ask visitors for a password on the public address step or the Domains settings, and the proxy — Caddy or nginx — asks for it before the application sees a request. The password is kept only as a bcrypt hash, so a plan, a release and a preview never carry it; previews inherit the protection, and a protected domain is tagged on the overview.
- Thirty-six more blueprints, every one started live before it shipped
  - Nextcloud, Jellyfin, Navidrome, Audiobookshelf, Kavita, Directus, Healthchecks, Gotify, Homepage, Shlink, linkding, FreshRSS, wallabag, Memos, Trilium, Actual, pgAdmin, phpMyAdmin, Mongo Express, code-server, Portainer, File Browser, Syncthing, Stirling PDF, Metabase, Jupyter, Ollama, Meilisearch, Typesense, RabbitMQ, InfluxDB, MySQL, IT-Tools, CyberChef, draw.io and whoami join the catalogue. A new sweep pulls every deployable definition's image, starts it with generated secrets and runs its own readiness checks, which is how five wrong health paths and settings were caught in review instead of on somebody's first deploy — and how three shipped pins (both Minecraft images and MinIO) were found to no longer exist and were repointed, and MinIO was found to have shipped without the server command it needs.
- A GitHub App: no webhook secrets to paste, private clones without a personal token, and a comment on every pull request
  - Create the App from the Credentials page through GitHub's own manifest flow and install it on the accounts whose repositories deploy here. Its repositories appear first in the import picker and clone with the installation's own short-lived tokens; a GitHub webhook created while it is connected needs nothing configured on GitHub, because the App's single webhook feeds every trigger that asked for it; deployment statuses are posted as the App wherever it is installed; and each preview keeps one comment on its pull request — building, ready with the address, failed with the reason, removed — edited in place as the run moves.
- Certificates can be ordered from a staging or private ACME authority, and object-storage backups are proven against a real S3 API
  - JD_ACME_DIRECTORY points the managed Caddy and certbot at another directory — Let's Encrypt's staging endpoint for a rehearsal that spends no rate limit, or a private authority with JD_ACME_CA_ROOT naming its roots — and the public-certificate journey is proven end to end against a Pebble that validates nothing. S3 and Backblaze B2 backup targets, which already existed, are now exercised live: target test, upload, retention and restore against a MinIO container.

### Changed

- A failed readiness check names the cause when the application's own output proves one
  - A freshly linked database is empty, and an application that queries it before anything applied its schema answers every request with HTTP 500 while its log says which table is missing. The failed check used to say only that the last output was in the build log; it now reads that output, names the missing table, and says what to do about it — apply the schema before the application starts, for Prisma with prisma migrate deploy, or prisma db push when the project has no migrations. Opening the run later shows the same sentence, and the step's evidence records the cause rather than the output.
- Backups reads like the host Overview and says what is not backed up
  - Four readings (jobs, last backup, next backup, stored), then what needs attention — a job whose last run failed, a job that has gone two intervals without a good run, the things on this server no job covers — then the jobs as a plain table and a Coverage list of every Docker volume, compose stack, deployment, Git repository, saved database, the proxy's configuration and the dashboard's own data, each with the job that protects it or a Back up button that writes one: the paths, the SQLite file to snapshot, the connection to dump and the containers to pause come with it. A job opens in a sheet with its facts, its verbs and its runs; the form picks sources from the same list, builds the schedule from presets with its next firings shown, and keeps archives by count and by age.
- The Security section reads as readings, findings and lists, like the host Overview
  - All eight pages open the same way: how this dashboard is reached — the grade, the allowlist, the tunnel interfaces and the address your browser arrived from — then a run of figures on the page's own ground, then what needs attention, then the detail as plain tables. The overview's five tiles carry the verdict of each area and go to it; the firewall opens on its rules, defaults and logging with the controls that set them in one block; SSH opens on the port, passwords, root login and keyed accounts before its settings; a below-recommendation setting is marked by a word rather than a coloured band. No block on any of the pages is framed, every icon-only control is named, and row controls are reachable on a phone.
- The proxy pages are readings, rows and verbs, and the overview says what needs doing
  - Proxy & TLS opens on the engine as a fact — version, whether its unit is running, the directory it reads, certbot and who renews — with test, reload, restart, start and stop beside it, four destination tiles, and an attention list folded from the conditions somebody would act on: an expired, expiring or unreadable certificate, a renewal timer that is off, a site proxying an application in plain text, a site on disk but not serving, streams nginx is not reading, and a database port answering on every interface. Sites, certificates, streams and ports each open on four readings over one plain filterable table, and every site's verbs are words with a sentence — edit, raw config, open, TLS report, access log, duplicate, enable, disable, delete — declared once and drawn by the table, the narrow list and the editor alike. The site form is built from the same vocabulary as every other dialog.
- The Git page is a list of readings and one working surface per repository
  - The list opens on four figures — repositories, uncommitted, behind, unpushed — with chips to filter by them, a plain table that becomes rows on a narrow screen, and the chosen repository in the address bar so a link into a checkout can be shared. A repository is one framed workbench: the file tree, a Changes / History / Branches / GitHub column and whatever you last clicked, separated by hairlines and resizable, with the repository's reading and its verbs in one strip — fetch, pull and push inline, the rest behind a menu where each verb carries a sentence. Changes keeps the stashes at the top, offers amend, and says who the commit will be recorded as with the fix beside it when git has no name. History is searched, paged and narrowed to one file; a commit opens as its message and the files it touched, each one a click from its own diff, with branch, tag, cherry-pick, revert and undo one menu away. Branches show which are merged and which have lost their remote branch, and offer switch, check out a remote branch, merge, compare, rename and delete here or on the remote; tags are listed, made and pushed. The GitHub tab shows each pull request's review and check state, merges or checks one out, lists the Actions runs on the branch, and counts what a new request would carry before it is opened.
- The Files page reads as one workbench, with a sidebar that is your files
  - The left column was a list of a dozen system directories over a folder tree that started at "/", each in its own half of a 256-pixel panel. It is one column now: a tree rooted at the place the folder you are browsing belongs to — home, nearly always — with your starred folders above it, and everything else (the configured roots, /etc, /var/www, the other accounts, the folders you were just in) behind one menu. The listing, the sidebar and the details column share one frame with a hairline between them and can be dragged to the widths you want; the footer says how many folders and files are here, what is selected, and how much of the disk is left; the listing refreshes itself every twenty seconds so a file that arrived by scp shows up.
- Processes is four pages, and every process, application, unit and cron job has its verbs as words
  - Live, PM2, Services and Scheduled each open on four readings — blocked and zombie counts, PM2 applications that are not running, failed units, enabled-on-boot — over one plain table with filters. A process opens to what it listens on, how many connections it holds, how close it is to its open-file limit, and the chain of parents above it; terminate, kill, pause, hang up and priority are words with a sentence each. PM2 says whether each account's applications survive a reboot (boot hook, last save), and adds scale, reset restart counters, flush logs, daemon-wide reload, restart and stop, and a dialog that starts a new application from a script or ecosystem file and shows the exact pm2 start it will run. Units gain clear-failed, reload where the unit supports it, a link to the unit file and daemon-reload. Scheduled lists cron jobs with the schedule in words and its next run, enables, disables, edits, adds and removes one job at a time, and puts systemd timers — with run-now — beside them.
- The database pages read as one product: the connection is the title, Browse and Structure are workbenches
  - The connection's name is the section's title and a switcher, with the engine, address and database as a row of facts under it. Browse and Structure share one table rail and each fill the window as a single working region — the grid takes every row the screen has room for, and Structure can pick a table without a detour through Browse. The connection page is readings, facts and maintenance rows that say what each verb does; Find, Monitor and Generate lost their frames; selections are the neutral fill everywhere rather than the primary tint.
- Every database dialog was rebuilt on one form vocabulary
  - Create table, add column, create index, rename, connect, new database, import and the row editor share labels, fields, hints, errors and options that read the same way. Create table has a column editor that grows with Enter, an id-key preset, duplicate-name checks and its CREATE TABLE beside the button; add column, create index and rename show their statement too. Connecting a database asks for host, port, user, password and database and renders the engine's connection string itself — a pasted string still works. Import takes a dropped file, counts the rows before sending them, and explains each option in a sentence.
- A database created from the Databases page is reachable from anywhere by default
  - New database starts its container with the port published on every interface and the firewall opened for it, the same two things Open to the internet does, so the string under "From anywhere" works the first time you paste it on your own machine or send it to whoever needs the database. A Reachable from anywhere switch in the dialog is on by default; turned off, the database is published to this server only and can be opened later under Maintenance. Where the firewall could not be opened, the dialog says so and the audit entry carries the exposure and what the firewall did. A database started by deployment quick setup stays on loopback: the application reaches it over the deployment network.
- Deployments were rebuilt as one product
  - The projects page is a grid of cards with one status word each, reachable from the command palette; a project has its own pages — Overview, Deployments, Logs, Runtime, Console and nine settings sections of setting cards — instead of a tab in a query string, and every old link redirects. The header carries one command and a menu of verbs as words: Restart, Stop and Start, Redeploy the live release, Rebuild without cache, Deploy a specific version, Open in Docker, Archive. A run's row reads status, duration, title and the commit it built, and the deployment page shows the release path with each stage's duration over the build console.
- Images already on this server can be picked from a list
  - Deploying an image meant typing a reference from memory and finding out at inspection whether it was the one you meant. The images this host has pulled are now listed with their sizes and filterable by name; the free-text field is still there for anything in a registry that is not here yet.
- Existing deployments keep working, and their history, hooks and environment come with them
  - The schema change is additive and the existing project id remains the deployment identity, so existing URLs, webhook endpoints, encrypted environment values and run history survive the upgrade. Legacy projects continue to deploy through the compatibility path while the new engine runs underneath.
- Containers are a list on a phone and a table on a desktop, and a container's actions are words rather than glyphs
  - The nine-column table narrowed by dropping columns, which left a phone reader looking at the remains of a table: a wide name cell, a wedge of space, and two stubs. Below 1280px the same containers are drawn down the row instead of across it, and nothing is left out — image, ports, live CPU and memory, and the issue count are all there. The row's controls changed with it: start, restart and stop stay as icons because they are pressed constantly, and update, pause, shell, copy-id and remove moved into a menu where each one carries a line of plain English saying what it does. A lifecycle button now also says that it is working — a stop reads "Stopping…" until Docker honours it, instead of the row sitting still for ten seconds and then jumping.
- The overview answers what is wrong and what is waiting, not only how busy the machine is
  - A fifth tile shows the fullest filesystem, which is the number that stops a server and the one the health checks never carried. The health list now includes a systemd unit that has failed and a container that is unhealthy or stuck restarting, beside the recorder's own findings. The Services row grew from four cards to the eight modules in the sidebar: security exposure, pending package updates and whether a reboot is owed, deployments that are running or failed, and the last backup run and the next one due. Stat tiles lost the small glyph before their label, service figures took the same 24px as the tiles, and a scrollbar that appeared under Recent activity is gone.
- The metrics page reads as readings on the page, and answers what happened before it shows the charts
  - Ten headline tiles from the newest frame — CPU, memory, load, pressure, network, disk I/O, storage, sockets, processes, and the hottest sensor or the open file handles — each with how it compares to the previous window; a row of facts naming the processor, memory, swap and how history is recorded; the health findings as a plain list; and, before any chart, a list of the moments the window would be remembered for — the CPU peak, a disk at 100% busy, a stall, a failed deploy, a reboot — each of which zooms the charts to the minutes around it. Top processes by CPU, memory or I/O sit beside it. Every chart lost its frame. A dragged span is now in the address bar, so an incident window is a link; the live feed can be paused; and the window on screen exports as a CSV with its peaks. The host now reports sensor temperatures and open file handles, and the health checks judge both: a sensor past its own critical mark, and file handles past 80% of a real ceiling.
- The logs page is one workbench, and a log line is read down its columns
  - The source rail and the lines share one frame with a hairline between them, the way the terminal does; the rail hides and resizes and remembers both. One pane holds the source's facts and the Live/History tabs, the filter with the window and the journal unit inline, the histogram, the lines and a footer that says whether the stream is open, how many lines and errors are on screen, what the search read and whether logrotate is trimming the file. Each line is columns — a level edge, the line number, the clock, a small-caps level mark in the level's colour, the journal unit, then the message in ink — so a page can be scanned down for the red ones instead of read across; the level chips above the lines carry the counts and share their colours with the level column and the histogram.
- Unpinned Python requirements deploy with a warning instead of a refusal, and an undeclared gunicorn or uvicorn is installed
  - Refusing a requirements.txt without exact versions turned the most ordinary Python repository there is into a manual Dockerfile. It now builds, and preflight raises dependencies_unpinned as a warning that says what a rebuild of the same commit may resolve differently and how to pin. uv and Poetry locks, and a bare PEP 621 pyproject, install the way their tools intend; the interpreter follows .python-version, runtime.txt or requires-python (3.10 to 3.13); a process manager the start command runs that no manifest declares is installed at a pinned release into the same environment as the dependencies.
- A blueprint's second port is published beside the routed one, and its startup budget is honoured
  - Gitea's SSH port and Syncthing's sync protocol used to replace the web port silently, so the proxy would have sent browsers to SSH; a second direct port is now an additional publication on its own number, shown on the Domains settings as Also published, and any plan with one activates stop-first. A definition's readiness timeout used to become ten instant attempts before the process had bound its port; it is now paced retries over the whole budget.
- Gradle, Streamlit and Gradio projects are built and served live by the test suite
  - The framework suite gained a plain Gradle jar, a Streamlit script checked through its health endpoint and its own static-serving setting, and a Gradio app checked through the page's embedded configuration, so every detected layout in the catalogue is proven by a real build rather than a rendered Dockerfile.

### Fixed

- Choosing a verb from a row's menu closes the menu
  - Every menu drawn through the shared verb menu — processes, services, timers, cron jobs and now backups — stayed open after a choice, so the action ran behind a menu that was still asking. It closes now, and where a sheet has its own menu above rows that each have theirs, every ellipsis is named after its row.
- Blocking an address now blocks it, and an iptables host is graded on the policy it actually has
  - The one-click block wrote a deny rule at the end of the list, where ufw's first-match rule meant it sat behind every allow and refused nothing. A source-only deny goes in front now — at 1 for IPv4, after the IPv4 rules for IPv6, exactly where ufw will accept it. On a host with raw iptables the inbound policy was read as "accept" where every check expected "allow", so an ACCEPT default was never reported, an exposed database was graded as though a firewall stood in front of it, and moving the SSH port was refused as a lockout the policy could not cause. fail2ban's log is read from its tail rather than whole, and the jail tuning dialog no longer says a change is lost at the next restart when it is written to a drop-in.
- The proxy reads hand-written nginx and Caddy files correctly, and the config editor no longer shows password files
  - A location written on one line — location / { proxy_pass http://x; } — lost everything after its brace and came back with no upstream. listen 4430 and 127.0.0.1:8443 were read as TLS, listen 443 ssl http2 read back as HTTP/2 off, and a hand-written file with no access_log line had logging switched off by its first save. A Caddyfile's handle, header and tls blocks were listed as server names. Enabling a site whose sites-enabled link pointed elsewhere reported success and changed nothing. A Docker Caddy route, which has no file on the host, was offered an editor that could only fail. A validation of a disabled site said valid about a file nginx never read; it now says so. The raw config route refused nothing inside the nginx directory, so a read-only account could fetch the bcrypt hashes in an htpasswd file; those are refused.
- Git could not stage a file with an accented name, hid a second edit to a staged file, and missed linked worktrees
  - Status was read in the form that quotes and octal-escapes any path with a byte outside ASCII, so café.txt was shown as caf\303\251.txt and could not be staged, diffed or discarded. A file staged and then edited again was listed once, under ready to commit, so the second edit went unnoticed until the commit went out without it; it is now listed under both headings with the letter for each side. A both-added or both-deleted conflict read as an addition ready to commit. A linked worktree's checkout carries a .git file rather than a directory and was never discovered. A file whose name contains two dots could not be staged. Polling the page could take .git/index.lock from under a commit typed in a terminal; reads no longer take optional locks. A fresh git init showed no branch at all. Discarding an untracked file did nothing; it is now deleted, and the dialog says so.
- Uploads, moves and pastes no longer overwrite a file that was already there without asking
  - An upload replaced whatever held its name and a move replaced the destination through rename(2), silently. The server now refuses an occupied name unless told to replace it, and the page asks once per operation — replace, keep both or skip — before anything is written; keep both gives the newcomer a numbered name. An upload is also written whole or not at all, so a transfer that drops halfway no longer leaves a truncated file where a complete one had been, and a replaced file keeps its owner and mode. New file and New folder refuse a name that is taken instead of reporting success about nothing; dropping a folder from the desktop uploads its contents rather than an empty file named after it; deleting a selection that contains a folder asks you to type for it exactly as deleting that folder alone does; the parent row is only offered where the parent can be listed; and an archive download of a selected symlink packs the link rather than its target under a path that could begin with "../".
- A database found running on the host was offered under the literal title "{server.driver}"
  - The dialog for a server installed on the machine rather than in a container is titled with the engine's name again.
- A database running on this server could be removed from the dashboard and came straight back
  - Every database found running here connects itself on the next page load, so the Remove row on its connection page forgot it for as long as it took to refresh. The row is only drawn for a connection the sync would not re-add — one on another machine, or one that needed a password typed.
- A database the dashboard could see but not sign in to could not be deleted
  - Delete signs in and asks the engine to drop the database, which fails with the engine's own refusal when the stored password no longer matches — what a container started over a data volume set up under an older password produces. The page now says so, explains why, and the delete dialog offers to remove the container and its data volume instead, which needs no password and is what deleting a database started from this page meant all along. The Delete dialog offers it ticked when the connection cannot sign in.
- A Next.js repository that uses bun, pnpm or yarn now builds
  - Detection wrote "npm run build" whatever the repository locked to, while the builder picked its base image from that lockfile. A bun.lock project therefore built on oven/bun, installed perfectly, and then died on `npm: not found` — with nothing in the configuration screen pointing at the field that was wrong. The detected commands now name the package manager the lockfile names.
- Web deployments are no longer blocked at the last step by a readiness check nobody was asked about
  - Preflight requires a readiness check for anything serving HTTP, and the wizard's defaults did not include one — so an ordinary web deployment reached Review and was refused over a control buried under Advanced. Detected web and static plans now carry an HTTP readiness check on the port they were detected on, and both flows render preflight's findings, with the setting each one is about, where the decision is made rather than on a later screen.
- Opening one deployment no longer loads every deployment on the host
  - The workspace polls every few seconds and was reading the whole fleet, then filtering it down to one row in Go — with a handful of extra queries per deployment for health and run history. Both reads are now batched into a fixed set of statements whose count does not grow with the number of deployments, and a test fails if a per-deployment query ever returns.
- A path validator checked a trimmed copy of the string its callers actually used
  - Found by fuzzing: a relative path with a leading carriage return passed the control-character check, because the check ran against the trimmed string while the caller joined the original onto a root. It now refuses input that is not already trimmed. Three further fuzz findings were fixed alongside it — a typed variable reference accepting a parent segment, the properties editor silently dropping trailing whitespace, and an archive-root helper that was safe only when called through its validator.

## 0.6.6 — 1 September 2026

**The process table tells you what owns the work**

The Processes page could rank a short list by CPU or memory and send SIGTERM, but it could not tell whether a row belonged to systemd, PM2, a container, a login or the kernel; its search silently ignored every process below the first 200; and disk pressure had no path back to the process causing it. The live inventory now identifies ownership from the host itself, chooses the resource that needs attention, exposes the counters behind that choice, and puts configuration and safe control beside the process instead of at the end of an SSH session.

### Added

- Live processes identify what owns them — PM2, systemd, a container, a login session, the kernel or nobody managing them
  - The owner comes from the cgroup the kernel assigned, with PM2's own PID list overlaid where cgroups cannot tell its children apart. Search and filters cover owner, user, state, name, command and PID, and the complete inventory supplies the counts in each filter rather than only the rows currently on screen. An unmanaged label is deliberate: it says a process will not come back through a supervisor after it is stopped.
- Automatic focus moves between CPU, memory and disk I/O when the host says the bottleneck moved
  - Blocked tasks, iowait or I/O pressure rank processes by their current disk rate; low available memory or memory pressure ranks resident memory; otherwise CPU stays the useful default. The header says which signal made the choice, and CPU, memory, disk I/O or longest-running can still be pinned by hand. Refresh cadence and the number of returned rows are configurable and remembered on this screen.
- A process opens into its executable, working directory, parent, uptime, threads, file descriptors, disk totals and scheduling priority
  - Working directories and executables link into Files. Administrators can adjust the Linux nice value, and the full safe signal set is available with plain-language names — reload, pause and resume as well as terminate — behind the same confirmation and audit boundary as before. Process environments are deliberately not returned; they routinely hold credentials.
- PM2 can gracefully reload an application and save the current list for its existing startup hook
  - Saving runs pm2 save; it does not install or rewrite PM2's platform-specific boot integration. systemd details now put the effective account, working directory, restart policy, resource limits, current resource use and unit file beside the live journal, with a direct route to the unit file in Files.

### Fixed

- A process search now reaches the whole host instead of searching only the 200 rows already selected
  - Filtering happens before sorting and the response cap, and the page separately reports how many matched, how many exist and whether the answer was truncated. The old page told you to filter to reach the rest, then made that impossible.
- A stale process row cannot signal or reprioritise a different process that reused its PID
  - Every control carries the start time of the process that was on screen. The server re-reads that PID immediately before acting and refuses with a refresh instruction if it now belongs to something else. Disk-rate sampling uses the same identity, so PID reuse cannot appear as an impossible I/O spike either.

## 0.6.5 — 30 August 2026

**A file manager, rather than a directory listing with an editor attached**

The Files page opened at "/", drew the same grey glyph on every row, and answered every click by loading the file into a code editor — which is the right answer for a config file and the wrong one for a picture, a tarball, a video and a two-gigabyte log. It now opens where your work is, shows what each thing is before you open it, finds a file from three letters of its name, and edits pictures without sending them to a laptop and back.

### Added

- One click shows you what a file is — the first lines of a config, the picture itself, what is inside an archive, how big a folder really is
  - Selecting a row asks the server what the thing is rather than loading it: a text file comes back as a trimmed head with line numbers, an image as its dimensions and the picture, a video or an audio file with a player, a PDF rendered, a zip or a tarball as the list of what is inside it without unpacking anything. A folder gets a Measure button — the recursive size the listing has always shown as "—", with the heaviest few children ranked underneath, which is the answer to "what is eating this disk". Opening the file is the deliberate second click. Media is served under a closed allowlist of types, so a page uploaded into a web root is still a download rather than something the browser will run.
- Three views — details, tiles and tree — chosen from one control and remembered
  - Tiles are for directories of images and for folders you would rather hit than aim at: thumbnails are the real files drawn small, in three sizes. The tree is now a view in its own right as well as the rail beside the listing. Sorting, hidden files and tile size moved into one Arrange menu, so the tile view can be sorted too rather than silently losing the ability.
- Files are drawn by what they are: source, data, keys and certificates, archives, media and configuration each get their own icon and colour
  - Roughly two hundred extensions plus the files that have none — Dockerfile, Makefile, authorized_keys, .env, a lockfile — and folders whose name says more than "folder", like .git, node_modules and a web root. It is by category rather than by language on purpose: eight colours is something the eye learns in a directory or two, twenty icons is a legend to memorise. An nginx.conf.bak is still a configuration file, and a symlink keeps its target's icon with a link badge in the corner.
- Find a file by typing three letters of its name — ngxcnf finds nginx.conf
  - Ctrl+P opens a fuzzy finder that ranks a match in the name above one in the folder above it, a run of characters above scattered ones, and a shallow path above a deep one, with the matched letters underlined so the ranking is legible rather than magic. Terms are ANDed, so "app tsx" narrows. It searches the folder you are in and widens to home in one click, skips node_modules and .git, and stops itself on a budget rather than walking a disk for a minute — saying so when it did.
- Type a path instead of clicking to it, with Tab completion
  - Ctrl+L — the browser's own chord for an address bar — turns the breadcrumb into a text field that completes on Tab to the longest common prefix, exactly as a shell does. The separators between crumbs became menus of the folders beside them, so moving from one site's public directory to another's is one click rather than three levels of walking back up.
- The page opens where your work is, with a rail of places to get back to
  - Home rather than "/", which is the one directory on a Linux server where nothing you own lives. The rail lists what the machine says about itself — home, the permitted roots, the account directories, and the handful of paths a server keeps its work in, each checked before it is offered — plus folders you star, which are kept on the server because which directory matters is a fact about the box and should be there from another browser, and the folders you were in recently, which are kept in this browser because they are not.
- Crop, rotate, flip, resize and re-encode a picture in place
  - The alternative was copying it to a laptop, opening something and copying it back — for a favicon forty pixels too wide, on the server whose job is to serve that file. Brightness, contrast and saturation, a format and quality choice for JPEG and WebP, ten steps of undo, and Save over the original or Save as a new name. Nothing needs to be installed on the host, and the saved file keeps the owner and mode it already had.
- The editor grew the things an editor is expected to have
  - Ctrl+S saves, find and replace and go-to-line are the editor's own, and there is now word wrap, a minimap, font size, a formatter, a language override for the files whose extension says nothing, a line and column readout, Save as — which is the cheapest possible backup before editing something that keeps a server up — and a prompt before closing with unsaved changes instead of losing them silently.
- A checksum, on the row, for the file you are looking at
  - sha256, sha1 or md5, computed on the server and copied with a click — the other command people keep a terminal open for.

### Changed

- One click selects and previews; two clicks open
  - The click model every desktop file manager uses. A single click used to open the code editor for anything, which is how a JPEG and a tarball both ended up in front of a text editor that would only refuse them.

## 0.6.4 — 29 August 2026

**Controls that do what the page says they do**

Docker's own accounting said forty-three gigabytes could be reclaimed on this server, and nothing in the dashboard could reclaim any of it. The button under that figure navigated to the image list, whose only control removes dangling images — of which a host that redeploys through compose usually has none — and the build cache, which was forty-one of those gigabytes, had no route in the product at all.

Pulling that thread ran through the proxy and security pages, which had the same shape of problem in a dozen places: a control that reported success and changed nothing, or changed something other than what it said. Deleting a proxy site left a copy the list showed as a second site, so deleting that produced a third called .bak.bak. Choosing an application profile in the firewall form wrote a rule for the wrong end of the connection. Allowlisting your own address in fail2ban lasted until its next restart. Under most of them was an assumption about what a Linux server looks like — that nginx keeps its sites in sites-available, that a machine knows its own public address, that a password file root can read is one nginx can read — each false on a large share of the servers this runs on, and each perfectly true on the one it was written against.

### Added

- The build cache can be emptied — on most servers it is the largest thing Docker is holding
  - BuildKit's cache lives outside the image store, so neither an image prune nor the "prune everything" sweep ever touched it, and no route in the product could. It is its own line in the disk panel with its own button, and it is part of the reclaim sweep. Emptying it costs a slower next build and nothing else.
- A disk panel on the Docker images tab: where the space went, split into images, build cache, containers and volumes
  - The `docker system df` view, which is the first thing anybody runs on a server that has filled up. Every figure in it was already being computed and none of it was on screen. Each line says what is reclaimable and carries the button for it — except volumes, which are the one line here that is data rather than a copy of something fetchable, and are still removed one at a time from their own tab.
- Buttons for removing stopped containers and unused networks, which had routes and no way to press them
  - Both endpoints have existed since their tabs did and nothing ever called either, so clearing up meant doing it one row at a time. An unused network also holds a subnet out of the pool, which is what makes a later `compose up` fail to find one.
- The warning about an uncapped log file now has a button that caps it
  - It described a fix the dashboard could perform and did not offer. Docker cannot change a log driver on a running container, so it rebuilds it with a 10 MB limit over three files — the same bargain the restart-policy fix makes, and the dialog says so.

### Fixed

- Reclaiming Docker disk now reclaims it, from the health finding, the Docker page and the new disk panel alike
  - The "Reclaim it" button under the health finding used to navigate to the image list rather than reclaim anything, and the prune it sent you to removes only dangling images — so on a server whose images all carry tags, every route to reclaiming disk freed nothing while the page promised tens of gigabytes. All three entry points now run the same sweep, and it is the one the figure describes: every image no container is using, plus the whole build cache, and never a volume.
- Reclaimable figures now match what a prune actually frees, rather than over-reporting by every shared layer
  - An unused image whose layers also belong to a running one frees almost nothing when it goes — python:3.11-slim measures 189 MB and gives back 2. The old sum counted the full size of everything unused, so the promise was always larger than the result. Both figures are now Docker's own, and a test drives a real daemon to keep them that way.
- The disk figures refresh after a prune instead of redrawing the number they had before
  - The reading is cached for a minute and served stale while it refreshes behind the request, so a successful prune was followed by a page still showing the pre-prune total — which is indistinguishable from a button that did nothing. Every prune now drops the cached reading.
- The networks tab shows how many containers are on each network, instead of zero for every one
  - Docker's network listing never fills in its container map — only an inspect does — so the count was structurally zero on every host, and the delete dialog told you nothing was attached to a network carrying a running stack. The membership is joined from the container list, which already carries it, and the dialog names the containers it would cut off.
- The warning about data written inside a container instead of a volume now fires
  - It reads the container's writable layer size, and Docker omits that from a container listing unless it is explicitly asked for — so the value was always zero and the check had never once run, on any host, while the panel advertised it. It reads the figure from the disk-usage walk instead, which already computes it. On the server this was found on, it immediately reported 28.3 GB sitting in one container's own filesystem, due to be destroyed by its next update.
- Editing or recreating a container keeps its logging settings instead of resetting them to Docker's unlimited default
  - "Edit" here means read the container back and build it again, and the shape it was read into had no room for a log driver — so a container someone had capped came back out of an edit keeping every line it would ever print, in one file that is never rotated, with nothing on screen having changed. The `docker run` and compose previews show the setting too, so a command copied out of this dashboard carries it.
- Deleting a proxy site no longer leaves a second site called <name>.bak behind
  - The delete keeps the previous file beside the original — validation catches a broken config, not a correct one that says the wrong thing, and the only cure for the second is the version before it — but the site list showed every file in the directory, so the copy appeared as a site of its own and deleting that one produced .bak.bak. nginx reads none of these: sites-enabled is a directory of symlinks and conf.d is included as *.conf. The listing skips them now, along with the .dpkg-old and .rpmsave files a package upgrade leaves next to a config it touched, which used to show as a duplicate of every site apt had ever updated.
- Sites can be deleted and edited on hosts that keep their nginx config in conf.d
  - Which is every RPM distribution, Alpine and Arch — most of the servers this runs on. There the site list reports a name that already ends in .conf, and both delete and save appended a second one and acted on app.conf.conf, which exists nowhere: delete answered "no such site" about a site plainly on the page, and save wrote a duplicate while leaving the original serving. The enable switch is gone on those hosts too, replaced by "always on", because conf.d has no symlink to toggle and the control could only ever return an error.
- Basic auth on a site now works — the password file is readable by the server that has to read it
  - nginx opens auth_basic_user_file in a worker, which runs as www-data, nginx or http depending on the distribution, not as the root that wrote it. The file was 0640 root:root, so every visitor to a password-protected site got a 403 and the error log said "Permission denied" — which reads exactly like a wrong password. The group is handed to whoever this host's nginx.conf names, and where that account cannot be resolved the file is world-readable instead, which is what htpasswd itself produces and is a great deal better than a login nobody can pass.
- Extra configuration and the probe blocks survive an edit instead of being deleted by it
  - The site form's escape hatch was the one field saving destroyed: anything typed into "Extra configuration" was written into the file and silently dropped the next time the form read it back, so opening a site and pressing save removed directives nobody was shown. The "Block common probes" switch was the same — it read back as off, so an edit turned it off. Both round-trip now, and a test renders, parses and re-renders to keep them that way.
- A restriction on one path stays on that path when a site is saved again
  - An allow list inside a location block was read back as the site's own, so editing a site whose /admin was limited to a private range and saving applied that limit to the whole site — locking every visitor out of a site that had been public.
- "Does this domain point here?" says it cannot tell, rather than reporting a correct domain as wrong
  - The check compared the domain's addresses against this machine's own routable ones. A VPS behind provider NAT has none — AWS, Google Cloud, Azure and Oracle all give the instance a private address and map a public one in front of it — so on all four the answer was always "this is not an address on this machine", in front of a domain that was configured perfectly. A check that could not run is not a failure any more than it is a pass, and it now says which it is.
- A DNS certificate plugin is found whatever Python the host ships
  - The search named two interpreter versions, so RHEL 9 on python3.9 and Debian 13 and Fedora on 3.13 were all told a plugin they had installed was missing — a refusal in front of a wildcard certificate that would have been issued. The renewal check grew the same treatment: Fedora and RHEL schedule certbot-renew.timer rather than certbot.timer, and Alpine runs it out of /etc/periodic, so all three used to be warned that nothing was renewing while something was.
- A new stream no longer silently replaces an existing one of the same name
  - "New stream" and "Edit this stream" post to one route, and only the site form was passing the flag that tells them apart — so a forwarding rule could stop pointing where it used to with nothing said. The stream page also stops reporting nginx as reading these when the include is present but commented out, which is exactly how it arrives when somebody pastes the snippet and thinks about it.
- Saving a site reports it as enabled only when it actually is
  - If the symlink into sites-enabled could not be written — a read-only directory, or a real file sitting where the link belongs — the failure was swallowed and the page said the site was live. A link left pointing at a different file was the same story with a worse ending: the new config was never in nginx's include tree at all. Both are handled now, and a save that cannot enable the site undoes itself rather than leaving a file nobody can see.
- Password files and stream configs follow JD_NGINX_DIR instead of assuming /etc/nginx
  - Both were written to a hard-coded path, so a host whose nginx lives somewhere else — which is the only reason that setting exists — got files in a directory its nginx never reads. The listening-ports page had a smaller version of the same problem: every connected UDP socket was counted as something the server was accepting on, so an ordinary DNS lookup showed up as an open port.
- Firewall rules written from an application profile now open the port they name
  - Picking "Nginx Full" or "OpenSSH" and nothing else was refused outright by ufw — "Need 'to' or 'from' clause" — so the profile picker never worked on any host for the case it exists for. Adding a source made it worse rather than better: ufw accepted the rule and bound the profile to the *source* port, so what landed in the firewall admitted traffic coming from port 22 rather than going to it. A profile is a destination, and it is written inside a `to` clause now. Each argument list this form builds is checked against a real ufw with --dry-run in the test suite.
- A rule with a destination address is read correctly, warnings and all
  - ufw prints the address in front of the port — "10.0.0.5 5432/tcp" — and the whole column was taken as the port. Everything keyed off the port went quiet with it: no service name, no "this database is open to the world" warning, and an edit that read the rule back with a port nothing could parse. Port lists and ranges get the same treatment, so a rule opening Redis as `6379,6380` now raises the warning it always should have.
- Forwarding rules are recognised instead of being read as inbound ones
  - `ufw route` rules print ALLOW FWD, and ufw-docker writes a great many of them. The word was read as part of the source address, and a rule with no direction counts as inbound — so a host whose only rules were forwarding rules satisfied the "something is allowed in" test that guards switching the inbound default to deny. They are also no longer editable from the rule form, which has no way to express one and would have saved it back as an inbound rule.
- Editing a rule that names only a source no longer tries to write it as an application profile
  - ufw prints "Anywhere" as the destination of a `deny from 203.0.113.9`, and the form read any non-numeric destination as a profile name — so reopening such a rule offered to save `app Anywhere`, which is not a profile on any host.
- fail2ban will not ban the address you are connected from
  - A ban installs a firewall drop, so banning yourself severs the session exactly the way an inbound deny rule would. The firewall page has refused that since it shipped and the ban route reached the same outcome with nothing in the way. Same guard, same narrowness: only the caller's own address is refused.
- A fail2ban allowlist entry survives a restart instead of disappearing at one
  - `addignoreip` changes the running server and nothing else, so the address an operator allowlists after banning themselves was gone the next time fail2ban restarted — silently, with the page still showing it. It is written into the same jail.d drop-in the ban time and retry count already used, which fail2ban reads last.
- The security verdict counts failed logins over a week, not over the whole of btmp
  - The figure was the length of a capped 500-record listing of the entire failed-login file. So the "sustained attempts" threshold of 2000 could never be reached however hard a host was being hit, and the 200-attempt notice fired permanently on every server with a public SSH port regardless of what happened this week. It is a count inside a window now, and where the sample runs out it says "at least" rather than quoting a floor as a total.
- The SSH port control shows the port SSH is actually on
  - On a socket-activated host — Ubuntu 24.04 and later by default — systemd holds the listener and sshd_config's Port is read, resolved and ignored. The panel header said "Port 2222 · held by ssh.socket" while the field under it said 22, and saving that displayed value read as a request to move SSH back onto it.
- Ports are checked for being ports, not for being five digits or fewer
  - 0, 99999 and a range written backwards all matched the pattern and were refused three layers down by whichever tool ran, with an error naming none of the four fields on the form.
- The login pages say why they are empty, and name the package that fixes it
  - "wtmp is not being written here" was the wrong diagnosis: the records are there and it is `last` and `lastb` that are missing, from util-linux-extra, which minimal cloud images leave out. The posture verdict already said so; the panel does now too. A null MX in the DNS tool also reads as a null MX rather than as a preference followed by a blank.

## 0.6.3 — 29 August 2026

**Every page comes back the way you left it**

Hide the file panel on the terminal page, go and look at something else, come back — and it was open again. Every page in this dashboard is thrown away the moment you navigate off it, so every panel you closed, folder you collapsed, tab you chose and sort you set was gone by the time you returned. That is the whole arrangement of a page you come back to all day, and it is answered everywhere at once rather than on the page that annoyed somebody most.

### Added

- Pages remember how you left them arranged — hidden panels, collapsed folders, the tab you were on, the sort you chose
  - One store behind the whole app rather than a fix per page, so it covers the terminal's session rail, its Files/Git companion and which half of that you had open, the folders you collapsed in the rail, the file manager's tree, hidden files and sort order, the tab on Processes, Packages, Account, Deployments, a container, a stack and a repository, the processor's total-or-breakdown switch, "show system accounts", the connections filter, and the sidebar itself, which now stays collapsed across a reload instead of springing back. It is kept in the browser you are sitting at, like the theme and the terminal's font, not on the account. What you were looking at is deliberately not kept: a search box, a selected row, an open dialog and a half-filled form all start empty, because a filter restored from yesterday is a table that looks broken for no visible reason.

### Fixed

- Cards, panels and stat tiles no longer press down like buttons when you click them
  - The lift that makes a control look like something you press is one rule shared by every raised surface in the app, and its pressed state never asked whether the surface was a control. So a click anywhere on a panel — selecting a line of log output, dragging across a table, pressing on a heading — sank the whole card a pixel and took its shadow away, which reads as pressing a button that does nothing. The press now applies only to what a pointer can actually activate: buttons, links, tabs, checkboxes, switches and sliders. Nothing about the resting look changed.

## 0.6.2 — 29 August 2026

**The updater runs an image that is still on the machine**

Pressing Update on a recent Docker daemon could fail immediately with "could not start the updater: No such image: sha256:…", on a dashboard that was working perfectly at the time. Nothing was damaged and no upgrade was half-applied — the run died before it fetched anything — but the button did not work, and the reason it did not was invisible from the page.

### Fixed

- The in-app update no longer fails with "No such image" on Docker's containerd image store
  - The updater runs the backend's own image as a sibling container — that image already carries git, the docker CLI and the compose plugin, so there is nothing to pull — and it took the reference for it from Docker's container listing. That listing reports a tag only while the tag still points at the same image: after a rebuild that moved just-dashboard-backend:latest onto the new build without recreating the backend, it reports a bare sha256 instead. On the containerd image store, which is the default on recent daemons, an untagged image is collected even while a container is running from it — the container keeps its unpacked snapshot and carries on working, which is why nothing looked wrong until the day you pressed Update. The name the compose file pins is used now: it is a tag, so it moves with the rebuilds rather than being orphaned by one.

## 0.6.1 — 29 August 2026

**The last panels that ended at a shell prompt, and a dashboard rebuilt around one design system**

Packages, logs and git history were the three pages that still sent you to ssh — to find out what a package is called, to grep the log that rotated last night, to see which branch a commit is on. They answer in the panel now. The shell around them was rebuilt at the same time: the four features that were a screen of tabs each became their own routes, twelve themes became one palette in light and dark, and every control in the app now looks like something you press.

### Added

- Packages: search the archive, install, remove, and see what a package actually put on your path
  - The reason people open a terminal instead of a package page is that they do not know the name — it is postgresql-client, not psql — so the list updates as you type, and a search that comes back thin is widened to the descriptions, because somebody who does not know the name types what the software does instead. Once a package is installed the second tab answers the question every other panel in this class leaves hanging: which commands it added, which units it registered, what it left in /etc, and its primary manual page rendered next to them. Nothing runs the package's own binaries to find out.
- The package pages work on apt, dnf, yum, zypper, pacman and apk, and say how old the index is
  - Every read answers from the package database already on disk, which is right — a search that refreshed first would take a minute per keystroke — and it means the catalogue is only as current as the last refresh. On a server nobody logs into, that is the first timer to stop, so the age is on screen with the button that fixes it. Removing a package is an ordinary confirmation; purging one, which also deletes the configuration it left in /etc, asks you to type.
- One log filter, applied to every source, over the rotated archives as well as the live file
  - The grep box and the level chips used to be applied to file tails only, so they silently did nothing on the docker, PM2 and journal sources. There is one filter now, compiled once and applied to all of them, and a filtered tail opens on n *matches* rather than n lines — "the last 400 lines" of a log where one line in a thousand is an error is an empty page in front of a file full of them. The rotated generations beside a file are read as part of it, gzip and bzip2 included, so "when did this start" can be asked past last night's logrotate run.
- Log retention is reported as a verdict rather than as logrotate's rule list
  - The file with no rule governing it is the one that fills the disk, and it is exactly the entry a rule list cannot show. A rule that exists and has not run in a fortnight is reported too, since that is the failure this panel is really for.
- A commit graph on the git page, drawn from the same walk that lists the commits
  - Which branch a commit is on, and where the branches met, is the part of git history that a flat list cannot say.
- The dashboard's own version has a page of its own
  - It used to be the top half of a page whose bottom half was the host's packages, on the theory that "what can be updated on this machine" is one question. It is not — one of them is your server and the other is the tool you are looking at it through — and the release notes, which are the part somebody actually reads before upgrading a root-equivalent panel, had nowhere to live but a sheet over a table of library versions.

### Changed

- Docker, Databases, Proxy and Security are each a set of pages now, not one screen of tabs
  - A sticky sub-nav strip, an Overview that points at the detail pages rather than piling everything onto one screen, and a sidebar entry that expands to its children instead of being both a link and a toggle. Metrics took over the old Overview body, which leaves Overview the landing it should always have been: host header, health, an hour of sparklines, recent activity, and a card per service.
- One palette in light and dark, instead of twelve themes
  - Twelve palettes meant twelve places for a colour to be almost right, and no way to tell which of them a screenshot came from. Every verdict in the app now renders through one accordion of findings rather than a stack of tinted alert boxes, and a live state is a coloured dot and a word rather than a filled pill — the tinted badges stay, but only for tags, which are a fixed property of a row and never a state.
- Every control looks like something you press
  - A button now has a face a shade lighter than the surface under it, a hairline of light along its top edge, a dark lip at the bottom and a shadow on the page below — inverting when you press it, so the control sits into the page. Cards make the same claim in the same language rather than in one of their own, and hovering settles a control towards the surface instead of lighting it up. The quiet actions at the end of a table row stay flat, because giving 142 of them a face turns every row into a strip of controls competing with its own data, and the nav stays a list for the same reason: the thing that should stand out in a column of forty-nine items is the one you are on.
- The typed confirmation is reserved for the actions that have no way back
  - A phrase in front of something recoverable is typed rather than read, and that habit is precisely what it is protecting on the routes that keep it. Deleting a proxy site, an nginx stream, an htpasswd file or a git branch, pruning images, networks or containers, and ending an SSH session all still stop you with a confirmation — they no longer ask you to type. What keeps the phrase is what costs you the machine or the data: the firewall and sshd, every DROP, TRUNCATE and restore, removing a volume, compose down, git discard and git reset --hard, and installing a new version of the dashboard itself.

### Fixed

- Clicking a pane in the terminal focuses it, and a killed pane stops leaving a chip behind
  - Both were the pane list being polled only once the window already reported more than one pane — a count up to five seconds stale — so for the seconds after a split there was nothing to click, and for the seconds after a kill there was a chip pointing at a pane that no longer existed.
- The terminal's jump-to-the-end button appears when tmux has actually scrolled
  - It used to appear on the first wheel-up whether or not anything moved — which under a full-screen program that wants the mouse is never — offering to return a terminal that had not gone anywhere, and its button called a scroll the emulator cannot perform under tmux. The pane now asks tmux whether the pane is in copy mode and believes the answer, in both directions.
- Terminal shortcuts only fire where the shell has the keyboard
  - They move sessions, close windows and kill panes, and they were firing from anywhere on the page — so Ctrl+Alt+W closed a tmux window while the operator was clicking around the file tree.
- Box-drawing characters in the terminal line up, and the terminal follows the theme
  - Block and box glyphs are drawn from a vector atlas rather than from the font, which spaced them wrong and broke the border of every full-screen program. The colours are derived from the live theme at runtime, with a neutral ramp mixed per mode so the dim colours stay legible on white as well as on near-black.

## 0.6 — 27 August 2026

**The security and proxy pages say what the machine's posture is, on whatever distribution it runs**

The Security and Proxy pages showed you facts and left the reading to somebody who already knew how. They now grade the machine and say what to do about it — and they work on Fedora, Rocky, openSUSE, Arch and Alpine as well as on Debian and Ubuntu, where before the firewall reported inactive on every host that had one and every non-apt server was told it had nothing to update.

### Security

- An nginx address restriction is now a fence rather than a suggestion
  - nginx reads its access directives in order, stops at the first match, and falls through to permit — so a site restricted to a private range was reachable from anywhere on the internet. The list is now closed with `deny all`, with explicit denials above it so first-match still means what it reads as. One case it still cannot cover is stated rather than papered over: nginx answers a redirect in the rewrite phase, before the access phase runs at all.
- An account list written into sshd_config can no longer carry a directive of its own
  - A newline inside a list of allowed users would have written a setting of the caller's choosing onto the next line of the file.

### Added

- The Security page grades the machine instead of only showing its settings
  - Exposure, firewall, sshd, intrusion prevention, open ports, certificates and pending patches become findings that carry what was measured, what it means, what to do about it, and — where the dashboard can carry out the remedy itself — a button. The rules are deliberately conservative: an exposed database behind a default-deny firewall is a warning rather than a critical, and "turn off password authentication" stops being offered when no account holds a key, because there it is not advice, it is a lockout.
- The firewall page writes firewalld as well as ufw, and says plainly when it can only read
  - firewalld's model is genuinely different — zones, services and rich rules rather than numbered lines — so a rule with a source becomes a rich rule, everything is written --permanent and reloaded, and the page numbers rules positionally. Raw iptables stays read-only on purpose: it has no persistence of its own, so a rule added from here would work until the reboot and then vanish, leaving a page that says protected in front of a host that is not.
- Package updates work on dnf, yum, zypper, pacman and apk, not only apt
  - Every RPM, Arch and Alpine host used to report no package manager, which renders as "nothing to update" rather than "never checked" — so the posture audit's patch check was silently dead on half the servers this runs on. Alpine and Arch publish no advisory data, so they now say the security count cannot be told rather than reporting zero, and a security-only upgrade is refused there instead of quietly applying everything.
- A site builder that writes the nginx for you, shown live beside the form
  - Proxy targets, static roots, redirects, extra paths, WebSocket upgrades, basic auth and address restrictions, rendered on the server so there is one implementation of what a site means. The symlink goes in before nginx -t, because a file not yet in the include tree is one the test has nothing to say about.
- Certificates can be issued over DNS-01 with eight provider plugins, and one you bought can be imported
  - DNS-01 is the only route to a wildcard and the only thing that works behind a CDN. An imported key is checked against its certificate first, because a mismatched pair is accepted by every text editor and refused by nginx at reload — on a live server, during an outage.
- A live TLS report grading what a visitor actually gets
  - Each protocol version is probed on a connection of its own, and reported as unknown where this client would not ask — calling it absent would be a false reassurance about exactly the versions that matter most.
- Streams forward the services that do not speak HTTP, and password files are managed here
  - nginx's stream is a top-level context a server file cannot reach, so these live in their own directory and the page says plainly when nginx.conf does not include it; nginx.conf itself is never edited from here. Passwords are hashed with bcrypt in process, so the credential never becomes an argv that /proc/*/cmdline makes world-readable.
- Long operations run as jobs you can leave and come back to
  - Issuing a certificate, upgrading every package and reloading sshd used to hold a browser request open for the length of the run, so a dropped connection left you with no idea whether your SSH configuration had been applied. The work now descends from the process rather than the request: closing the tab, navigating away and losing the connection all leave it running and the transcript complete, and a finished run can be reopened from a recent list. What stays synchronous is the refusal — a bad email, a wildcard asked for over HTTP, an sshd change that would lock you out — so it answers the click that caused it rather than arriving a minute later as a failed run.
- fail2ban jails can be tuned in place and survive a restart, with a fold of the repeat offenders
  - Settings are written to jail.d/*.local and merged rather than regenerated, so no other jail or hand-written line is lost. The repeat-offenders view answers what a ban list cannot: who keeps coming back.

### Fixed

- The firewall no longer reports itself inactive on every host that has one
  - ufw's parser takes exactly one of `status numbered` and `status verbose`, so asking for both returned an error and no rules — which the page rendered as a firewall that was not running.
- Deleting or editing a firewall rule affects that rule and nothing else
  - A ufw rule written without an address family becomes two entries and deleting by number took only one, leaving its IPv6 twin behind on a page that said the rule was gone. Editing a rule to an unchanged value was worse: ufw answers a duplicate add with "Skipping" and the old number was then deleted anyway, so the rule that vanished was the next one down. Rules are now found again by what they are, in a listing read after the change.
- Moving the SSH port works on Ubuntu 22.10 and later, where systemd owns the listener
  - Socket activation is the default on 24.04: sshd_config's Port is read, resolved and reported back by sshd -T, and ignored, so the control passed validation, reloaded successfully, read back the new value — and the machine went on answering on 22. The socket unit is now read and written alongside the daemon, on both address families, and restarted rather than reloaded, because systemd rebinds a socket's addresses only on restart. The page says which unit holds the port and which port it is actually on.
- The root login setting shows the value sshd reported on a stock Ubuntu
  - OpenSSH 9.9 prints the deprecated spelling of exactly the value the distributions ship as their default, which the control had no entry for — so a security setting read as "not set" on a host where it was set correctly.
- The fail2ban allowlist is readable again
  - Fail2Ban 1.x draws its answer as a tree where 0.x printed a list, so a jail with one allowlisted address showed six entries beginning "These", and a jail with none showed five beginning "No". That is every fail2ban shipping today.
- A check that could not be answered says so, rather than reporting a reassuring zero
  - `last` and `lastb` come from util-linux-extra, which minimal cloud images leave out, so the failed-login count stayed at zero and the verdict called the host quiet. Zero attempts and "the tool that counts them is not installed" are the same number and opposite facts. The check is now listed as skipped, with the package named.
- A failed job reports the code the command exited with
  - The exit code was in every response and nothing ever assigned it, so every failure read "exit 0" — which next to "failed" is a contradiction the reader resolves by ignoring one of the two.

## 0.5.9 — 27 August 2026

**The parts of the last release that only worked on the machine they were written on**

Connecting a database installed on the server asked for nothing and then saved a connection that could not authenticate. The terminal's files and git panel needed tmux to know where the shell was, and said nothing on a host that has none — which is every stock Debian.

### Added

- The terminal says when tmux is missing, and what that costs
  - Windows, panes and a session that survives closing the tab are all tmux's. Without it the split button did nothing and the window strip stayed empty, with nothing on screen explaining why. Debian installs no tmux by default, so the page now says so and names the one command that fixes it.

### Fixed

- Connecting a database that is not in a container asks for its password, and dials before it saves
  - It used to hand you a connection string with the password missing, which could be saved as it stood — the result was a connection that existed, looked connected, and answered "password authentication failed for user postgres" to everything afterwards. Now nothing is stored unless the engine accepts it, and its refusal is shown next to the field that caused it. If the account has never had a password, the dialog names the one command that gives it one.
- The terminal's files and git panel works on a host without tmux
  - The panel is rooted at the shell's current directory, which was only ever read from tmux — so on a machine without it the panel had nowhere to look and stayed empty beside a shell sitting in a repository. The directory is read from the process itself when tmux cannot answer.

## 0.5.8 — 26 August 2026

**Sign in to GitHub from the page that does the pushing**

The git page can now hold a GitHub account: the same one-time code flow gh auth login uses, rendered as a screen. Commits are recorded as you, pushes are authenticated, and a pull request can be opened from the branch you are on. A database installed on the server itself is no longer invisible beside the ones in containers, and the commit box stopped disappearing under a long list of changes.

### Added

- Sign in to GitHub from the git page
  - The same device-code flow as `gh auth login`, as a screen rather than a series of prompts: a one-time code, github.com, done. The token is stored where gh keeps its own — under the account that owns the repository, which is the account that pushes — so it is the same credential a shell on the server would use. A pasted token is the way in for GitHub Enterprise or a machine account.
- Commits and pushes are made as the signed-in account
  - Signing in sets git's credential helper and, when the account has none, a committer name and address from your GitHub profile. The account chip in the header says whether git here will actually use it — including the case where the remote is SSH and the push uses the server's key instead.
- Open a pull request without leaving the page
  - A Pulls tab beside Changes and History: what is open, which one belongs to the branch you are on, and a form that pushes the branch and opens the request as your account.
- Databases installed on the server itself are found, not just the ones in containers
  - A Postgres, MySQL, MongoDB, Redis, ClickHouse or SQL Server that apt installed is recognised from the process listening for it, on whatever port it actually uses. The ones that ship with no credentials connect themselves; the rest say they are there and open the connection form with everything except the password already filled in — a container states its credentials in its environment, a native server keeps them in its own catalogue, and guessing at them would be an authentication failure in your own logs.

### Changed

- Pushing a new branch publishes it instead of refusing
  - A branch with no upstream used to be answered with git's advice to run a command in a terminal. It now sets the upstream, which is also what makes a pull request possible from a branch created here.

### Fixed

- The commit box stays visible however many files have changed
  - The changes list scrolls inside its own panel now. It used to push the commit box off the bottom of a page that does not scroll, which put committing out of reach exactly when there was most to commit.
- A host with no Docker socket can still find its databases
  - Detection answered “unavailable” for the whole question when Docker was missing, which on a plain VPS meant every database on it.
- The search button sits on the same line as every other icon in the collapsed sidebar
  - The rail is 3rem and its buttons are 2rem; the header kept a wider padding than the nav below it, so the one button in it overflowed half a rem to the right.

### Removed

- The “Amend last commit” checkbox on the git page

## 0.5.7 — 26 August 2026

**Selecting and copying in the terminal, as everywhere else**

Text dragged in a terminal pane unhighlighted itself the moment the mouse came up, and the Copy button and its shortcut both answered that nothing was selected. tmux owned the pointer; it now owns only the wheel.

### Added

- Ctrl+C copies the selection, and interrupts when there is nothing selected
  - Copying clears the selection as it goes, so the next Ctrl+C is an interrupt again. Ctrl+Shift+C still works and is still rebindable.
- Ctrl+V pastes
  - It used to send a literal ^V instead. The multi-line paste confirmation still sees it.

### Changed

- Hold Alt to hand the mouse to the program in the pane
  - For vim, htop, less and anything else that wants to be clicked. The wheel still scrolls the session's history with no modifier at all.

### Fixed

- A plain drag selects text, and it stays selected
  - tmux's mouse mode was taking the drag, drawing its own selection and clearing it on mouse-up — so the browser never had one, which is why every way of copying reported an empty selection.

## 0.5.6 — 26 August 2026

**Connect the database your application already uses**

A database on a Docker network with no published port — how nearly every application ships its own Postgres — was refused as unreachable. It was never unreachable: the dashboard shares the host's network namespace, and a Docker bridge is routable from there.

### Changed

- A published port is still preferred where there is one
  - It survives the container being recreated. A container address does not, so a connection made that way needs reconnecting after a redeploy — the Databases page marks which is which.

### Fixed

- A database with no published port now connects at its container address
  - The commonest database on any server this runs on was the one database the dashboard declined, while psql from the same machine worked fine.

## 0.5.5 — 26 August 2026

**The updater can build again**

Installing an update failed while building, with "the --mount option requires BuildKit". The updater's image was missing the buildx plugin, so it quietly built with the classic builder — which cannot read this project's own Dockerfile.

### Changed

- Builds are slower the first time and correct every time
  - The Go build cache mounts are gone, because they are a BuildKit extension the classic builder refuses outright rather than ignores.

### Fixed

- Installing an update no longer fails with "the --mount option requires BuildKit"
  - Compose delegates builds to buildx and falls back to the classic builder without saying so when it is absent. The image now carries buildx, and the Dockerfile no longer needs it — so an install already stuck on this can update its way out.

## 0.5.4 — 26 August 2026

**A taken port fails loudly**

A port already in use now stops the stack with a message naming it, instead of leaving the dashboard quietly serving whatever already held the port. Upgrading installs get their ports filled in automatically.

### Changed

- Re-running install.sh fills in ports missing from an older .env
  - No hand-editing to upgrade an install made before the ports were settings. A port already recorded is never moved — that was a deliberate choice, and guessing whether the process holding it is this dashboard is how a working install gets broken.

### Fixed

- A port already in use stops the stack instead of serving the wrong application
  - The frontend runs on its own network with its port published, so Docker refuses to start it and names the port. Previously it failed to bind, restarted in a loop, and the proxy forwarded to whatever already held the port.
- install.sh no longer exits early on an .env without the port settings
  - Reading an absent variable aborted the script under set -euo pipefail, so a re-run stopped before printing how to connect.

## 0.5.3 — 26 August 2026

**Say why a database was not connected**

A database running on this server that the dashboard recognises but cannot reach — almost always a container on a Docker network with no published port — used to be skipped in silence. The reconcile now names it and says what is in the way.

### Added

- The reason a database was not connected, on the Databases page
  - Most often that its port is published only inside its own Docker network. Publish it on 127.0.0.1 and it connects itself on the next visit.

### Fixed

- A database that cannot be reached is named instead of silently skipped
  - Its credentials were read and its container recognised, then it was dropped without a word — so the Databases page appeared to do nothing about a database sitting in plain sight on the Docker page.

## 0.5.2 — 26 August 2026

**Ports that do not collide**

The dashboard's three ports — 8443, 8080 and 3000 — are the three most contested numbers on a Linux server, and a machine already using one of them got a dashboard that silently served somebody else's application. All three are now settings, and the installer picks free ones.

### Added

- JD_PORT, JD_BACKEND_PORT and JD_FRONTEND_PORT
  - Change any of the three in .env. The compose file and the proxy read the same variables, so they cannot drift apart.

### Changed

- install.sh checks all three ports and picks free ones
  - It says which port was taken and what it used instead, and the connection details it prints at the end carry the ports it actually chose.
- `bun dev` follows JD_BACKEND_PORT
  - A developer who moved the backend off 8080 no longer has to find a second variable to keep the dev proxy working.

### Fixed

- A port already in use no longer serves you the wrong application
  - Only the frontend and backend failed to bind; the proxy came up clean and forwarded to whatever already held the port, so you reached another app over the dashboard's own certificate with nothing anywhere saying why.

## 0.5.1 — 26 August 2026

**Updates, in the dashboard**

Just Dashboard now tells you when a new version exists, shows you exactly what is in it, and installs it for you. Until now the only way to find out was to visit the repository, and the only way to upgrade was to ssh in and rebuild by hand.

### Added

- A notice above your account in the sidebar when a newer version is out
  - It carries the version, what the release is called, and two buttons: install it, or read what changed first. It is not there at all when you are up to date.
- Release notes for every version between the one you run and the newest
  - An install three versions behind is upgrading past three sets of changes, so all three are shown rather than only the last.
- One-click install: pull, rebuild and restart the whole stack
  - The upgrade runs in a separate container so it survives the dashboard being rebuilt underneath it, and it waits for the dashboard to answer again before calling itself finished.
- A live transcript of the upgrade, and the outcome once it is done
  - The page keeps watching while the backend restarts, so you see the build output rather than a spinner and a guess.
- The dashboard's own version and history on the Updates page, beside the host's packages
- JD_UPDATE_CHECK, JD_UPDATE_REPO, JD_UPDATE_BRANCH and JD_UPDATE_DIR
  - Turn the online check off entirely, follow a fork, follow a different branch, or name the directory you installed into.

### Changed

- Local changes in the install directory are kept, not discarded
  - The upgrade fast-forwards rather than resetting, so an edited compose file or Caddyfile survives — and when one genuinely collides, the upgrade stops and says what is in the way instead of deleting it.

## 0.5 — 22 August 2026

**One panel for one server**

Metrics with history, Docker, processes, logs, a real terminal, files, git, eight database engines, the reverse proxy, the firewall, backups and deploys — behind one login with mandatory two-factor and a network allowlist in front of it.

### Added

- Overview with recorded history, saturation signals and a health verdict
- Docker: containers, stacks, images, volumes, networks, events and a diagnosis for each container
- A persistent terminal with tmux windows, panes, folders and colours
- Databases for PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, ClickHouse, Oracle, MongoDB and Redis
- Files, git, logs, processes, proxy and TLS, firewall, backups and deployments
- Capability-based roles, API tokens, an audit trail and twelve themes

