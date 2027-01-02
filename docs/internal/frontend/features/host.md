# Features: Host

The route areas of the Overview, the server map, Backups, Docker, Metrics, Packages, Processes and
System users: what each page is responsible for, then, under **Implementation**, the files that own
it and the specs that check it.

## `/`

Host overview. While the dashboard itself has a problem (`GET /dashboard/health`: a full disk under
its data, a database that refuses writes or reads) a danger `Notice` says so first, to every role,
with the free space or the store's own error; a background task that panicked in the last half hour
is a warning `Notice` naming the worst one and counting the rest. A warning about backup schedules
says when the scheduler is retrying a failed read or when an administrator needs to repair a schedule.
It clears after the next successful reload. For an administrator, until one
answers, the [usage count](../../backend/usage-ping.md)'s one question comes first, with the report
printed in it. Then the machine's identity line, laid out as a project's header (its distribution,
processor and hypervisor drawn as their marks, kernel, uptime, processes; *Online* while the socket
is open, and *Restart needed* beside it while the packages owe one; **Open terminal** as its command
for an account that has the terminal, and behind `⋯` *Update to …* (the sidebar notice's dialog,
while there is a version an administrator can take), *Update N packages*, *Rename this server* (an
administrator's: the shared `PromptDialog` opened on the name the machine has, the rules of
`lib/server-name.ts` under the field, one line saying the tailnet name stays where there is one, a
refusal kept in the dialog with the host's words, and the machine's line and every page's title
following once the host has taken the name) and *Restart the dashboard*,
which goes to Configuration where the restart is confirmed and followed: there is no route that
restarts the machine).

The Shortcuts section offers New project, New terminal (in the account's home), New drawing
and Browse files.
Each needs its section in the sidebar and the account's permission. Destinations are links.
New drawing creates the drawing before opening it. Only creation shortcuts show a plus when
space allows. Cards fit two across on a phone and four across at 42rem. At narrow widths with
enlarged text they stack, with each detail spanning the card below the icon and name.
`tests/browser/overview-ui.spec.ts` checks the host actions and shortcuts at 320px with
100%, 150% and 200% text.

The Resources section has an All metrics link and five live
readings as `ReadingLine`s, each a link to Metrics (CPU with a bar per core, memory, load, network
and disk I/O: a glyph on the measurement's hue, which takes amber or red past its line, the reading
as words, the detail underneath and each figure gliding to the next two-second frame). Memory
has a meter showing the share used. From `xl` the readings sit two across. Capacity bars show
free space and total size for up to four filesystems, including network shares. A single bar
sits beside disk I/O. Multiple bars sit two across below the readings. When there are more
than four filesystems, show those past their threshold first, then the root, then the largest.
Until the socket's first frame the identity line
and the readings are bones at their heights. The other sections have their own places and never
wait for that frame. The databases and backup jobs start reading near their shared row. Near the
Services list, the page asks for Git, Remote Desktop and the Docker and systemd summaries
(`?view=summary`). These readers leave their shared polls when scrolled away. Health, exposure,
certificates, updates and the shortcuts' counts start immediately. Then the Deployments section
(up to six of the fleet's own project cards, three below `lg`, worst first, with each project's
product, address, traffic, run strip and a light round the edge while one deploys, a count of those
left out, New project and All projects, or the first-project empty state); the shells open on the
server (worst-first by work: working, holding a program, idle, ended; each drawn as the program in
it, its directory and windows, opening `/terminal?session=`) beside the drawings edited last, up to
four, each its own preview; the databases (the control center's fleet read, worst first, engine and
version, size and objects, environment and whether it answers, opening its home) beside every backup
job (a failed last run first, then running, then by next run, with its destination's mark, next run,
last run and Back up now for `service.control`); the top processes (the Metrics page's `RankList`,
by CPU, memory or I/O, each drawn as its product and opening `/processes/[pid]`) beside the last 24
hours of recorded events (shared audit
product marks, coloured source names, common action labels with literal targets, explicit outcomes,
exact/elapsed times and an administrator-only link to the full audit log); and one `ChoiceRow` per
module, two to a line from `lg`, each the product it is, one sentence and a state (unit-tested in
`service-words.ts`: *9 containers running, 2 stopped*) — Docker (with the products its running
containers are), proxy certificates (amber while one is late to renew, red once one expired),
security exposure, package updates and reboot state, System services (a failed unit leads the
sentence, in red), Git (its checkouts, what is uncommitted or behind, and the forges they push to),
Remote Desktop (its computers drawn as their systems and how many are open, for administrators) and
the dashboard's own version. A row is one height in every state: a bone while its read is out, *Not
on this server* for a module that is absent, *Its reading did not arrive* for a read that failed.
Each block, row and shortcut — with the read behind it — is left out for a
section the account keeps out of its sidebar, and two blocks that share a row take the whole of it
alone

**Implementation:** dashboard root page plus `components/overview/` (`shortcuts.tsx`,
`workspace.tsx`, `data.tsx`, `resources.tsx`, `services.tsx` with `service-words.ts`,
the unit-tested orders in `order.ts` and filesystems in `filesystems.ts`, `activity.tsx` and
`activity-event.ts` (unit-tested), `storage.tsx`, and the readings' figures in the shared `components/live-figure.tsx`,
`health-notice.tsx` with its unit-tested wording in `lib/dashboard-health.ts`),
`components/section-link.tsx`, `components/identity-header.tsx`,
`components/metrics/top-processes.tsx`,
`components/deploy/fleet-card.tsx`, `components/database/fleet/read.ts`,
`components/product-logo.tsx`

## `/map`

The server map (Server → Map, beside the Overview and, like it, never hidden): every system the
server runs drawn as its own diagram — this dashboard (its tailnet, address, stack, store and
backup), each deployment, each Compose stack nobody deployed, each PM2 app, a service something is
wired to, a container or a database on its own, and *Everything else* (what nothing claims, in rows
by kind) — found from the links the server knows and laid out left to right: where traffic arrives,
the thing itself, what it runs, what that keeps, what backs it up. Every kind is its own shape (the
deployment a large card, a domain rounded like a trigger, a database a cylinder, a volume a disk, a
container by its role — a web container's browser bar, a proxy's point), a release stack a frame
round its containers, a checkout, a certificate and the logs round sub-nodes under what they belong
to; what two systems share is drawn in each and marked. A rail lists the systems by what anchors
them and flies the canvas to one (`?system=` opens on it); choosing a box lights its wiring and the
inspector names each line; boxes drag and stay where they were put, and a whole system is carried by
its head, per account (the arrows move what Enter or a click picked, and the inspector's four Move
buttons move the chosen box or system for a pointer that cannot drag). When the inspector
shows a system on an editable map, its **⋯** menu offers the frame actions at full size
at every zoom. The canvas moves like a whiteboard's (two fingers slide it, a pinch zooms, a
mouse drags open ground). Names and states scale with their boxes, including when the reader
enlarges the surrounding text. The inspector and controls still follow the reader's text size.
Below `lg`, or with less than 56rem of available workspace, a switcher under the title offers
**Systems**, **Map** and **Inspector**. The desktop keeps editing controls in this layout.
On phones, **Fit** frames the current system. A tap on a box offers **Zoom to node** to read
its labels and **Open** for its page. Systems and Inspector share one history step above the mounted
canvas (`?pane=list` or `?pane=inspector`). Switching between them replaces that step. **Map** or
browser Back uncovers the selection at the same position and zoom. Forward reopens the pane.
For a direct link to a pane, **Map** closes it in place.
Read-only: every box opens its own page. With no place left behind and every system at once too
small to read, it opens on the dashboard's own system; what a source did not answer for is one
line per cause in the inspector ("Docker is not answering: containers, stacks and volumes not
drawn", **Open Docker**); and the inspector's *On this server* is a row per kind that lights that
kind's boxes

**Implementation:** `app/(dashboard)/map/`, `components/map/`, `lib/server-systems.ts` and
`lib/server-map.ts` (unit-tested). See the [server map](../../server-map.md),
`components/map/pane-navigation.test.js`, `tests/browser/server-map.spec.ts` and
`tests/browser/map-panes.spec.ts` for both maps' phone navigation.

## `/backups`

Job cards share one request to `/backups/runs/recent` each minute for the latest fourteen marks per job.
The card reserves room for two overlapping product marks, or three on a wide card with more than
two sources, so late readings leave the title in place. `JobCard` shows the destination, encryption
and one timing from `jobTiming` — the next run, a paused schedule's interval, manual operation or
an import's origin. A paused schedule still shows a running or failed attempt. On narrow cards
multiple actions, including **Resume schedule**, share one menu. For an rclone target the saved
remote type identifies Azure Blob Storage or Files, Backblaze B2 and Google Cloud Storage
(`rcloneProduct`). S3 and WebDAV alone cannot identify a provider. Open the job for its history,
full schedule and archive totals. An open job reads its history every five seconds without the
runs' logs. Once the selected run ends, `RunOutput` reads its log separately every fifteen seconds.
A failed first read offers a retry. If a later read fails, `StaleNotice` shows when the retained log
was last read and offers **Retry backup log** until a refresh succeeds.

Routes: `/backups`, `/backups/new`, `/backups/import`, `/backups/[job]`, `/backups/[job]/edit`

Backup coverage, jobs, destinations, schedules, next runs and recorded outcomes. The page opens on
an identity line: how the jobs stand as its state (a job that failed, one being taken, every job
backed up, with paused ones after), the jobs, what they hold, the next backup and, only when it is
true, that no copy leaves this server as its facts (`components/backups/readings.ts`, unit-tested),
New backup as its command for an administrator (a link to `/backups/new`) and a `⋯` menu holding
Import from a destination… and Refresh. Once the server confirms the list is empty, **New backup**
moves into the empty list. It stays in the header while loading or if the first read fails.
Under it come the jobs, Coverage, the Backup key and the
servers this one keeps copies for. The jobs can be opened before coverage and the container
identities (`/docker/containers/?view=summary`) arrive. Coverage counts "N of M current"
with "· N paused" when paused schedules alone cover some. **Needs attention** shows every local resource without a current
scheduled copy, including jobs configured without a matching archive, manual-only and paused jobs,
filtered file jobs, overdue or failed schedules and failed restore tests. **Everything** also shows current copies as
**backed up** or **restore verified**. The card opens the first job in `coveredBy` and uses that job's
own archive time and verification. Hover for the other jobs and their individual readings
(`components/backups/coverage-model.ts`, unit-tested). No picture
stands on the page (the wiring picture that opened it was removed on 11 Dec 2026 at the operator's
request) and no card on it ends in an arrow: a job's card is its own link, a covered thing's card
names the job it opens, and a thing nothing covers carries the face of a button, Back up, and opens
`/backups/new?resource=<kind>:<id>` with it picked. `?source=` and `?database=`, which other pages
linked until then, are passed on to `/backups/new`; a `?source=` folder that is exactly one thing's
(a volume's data folder, from its menu or its page) arrives with that thing picked
(`resourceForFolder`), so its name and the containers to hold still come with it. Manual runs, restore, retention and job
configuration keep their confirmed controls.

**A new backup is three questions** (`/backups/new`, `components/backups/new-backup.tsx`, the flow
register): what to back up, where the copies go, when it runs. Each is one screen of one focused
surface with a default that works (`job-what.tsx`, `job-where.tsx`, `job-when.tsx`), the step in
`?step=`, Continue held with the reason in the foot until the step is answered, and what the
answers add up to in a column beside it from `xl` when the content has at least 56rem.
Otherwise the summary follows the choices. With enlarged type the filters can scroll on their
own line and long lists use the page scroll. Below `xl`, `StickyFlowFooter` keeps the focused
source clear of **Continue** and [releases the footer](../recipes/flow-page.md#the-regions-in-order)
when the reader needs the space. In short touch layouts the heading and actions take less room
and the source picker uses the editor’s type menu. On phones the source list leaves space to
reach Options. A keyboard that shrinks the visual viewport moves the active field above both
the keyboard and the action bar. Long destinations and encryption choices wrap in the summary.
On the first step the live count beside **Continue** includes each chosen resource once,
even when it brings several paths and a dump, plus each extra folder and direct dump selection
(`selectedSources` in `resource-picks.ts`). New backup and Import share `backup-question.tsx` to
focus the question and scroll to the top as the step changes. *What* offers searchable resource
cards by kind, a folder typed by hand and an Options fold for what is left out, the
SQLite files and the containers to pause (the dashboard's own are not offered); what is left out is read as the
run reads it (`exclusions.ts`, a port of Go's `filepath.Match` that reads UTF-8 bytes as Go does,
checked against Go's own answers, which `exclusions_form_test.go` draws again from a seed, for a
line trimmed as a save trims it, with Go's `TrimSpace` rather than JavaScript's `trim`),
so a malformed pattern, a relative one and one that leaves a whole source out are said on this
step, and a folder on this server inside a source counts as left out exactly when a run would pass
over it; a pick brings its
paths, its native dump and the containers that write to it. *Where* is one choice: a place another
job already writes to off this server (saved with that job's keys, `destinationFrom`), this server,
S3, Backblaze B2, SFTP or a cloud drive, with that kind's fields, the encryption switch and Test,
which tries the destination before anything is saved (`POST /backups/test`) and pins an SFTP
server's host key; a try of a folder on this server takes away the folders it had to make. *When*
is the schedule, its next runs said in the zone the server fires it in (the coverage report's
`timeZone`), how many to keep, the name, whether to take the first backup now, and the recovery
check behind a fold. The draft is one value (`job-draft.ts`, unit-tested: what each step is
missing, the body it saves) held for the tab in `sessionStorage`, so it survives a reload of the
step and a look at another page; the keys typed into it and the recovery check's canary
(`SECRET_FIELDS`) are held apart, in the page's memory only, never written to Web Storage. The tab
keeps only which of them were typed, so after a reload their step waits for them again, saying so
(`lostKeys`), rather than letting Create save an S3 job without the keys typed for it; a stored draft
of another shape starts again (`readHeldDraft`). Create, Start over and signing out let it go; another arrival
(`?resource=`, `?source=`, `?database=`) starts a new draft rather than carrying the last one's
answers or keys to a different pick. It replaced a dialog of five sections and some thirty controls that
the operator called intimidating.

**A job's settings are a page** (`/backups/[job]/edit`, `components/backups/edit-backup.tsx`): the
saved job's identity line gives its name, state, schedule, destination and encryption status.
Below it the three groups share one settings column and save bar. In a narrow editor
**All**, **Picked** and the **Source type** menu can wrap below the search field. The
new-job flow keeps its own filters on taller screens. Both pickers show one column of sources below 32rem.
Below 16rem the name, path and coverage note can wrap under the mark. Each heading summarises
the original values as *Saved*, or *Saved when opened* during a revision conflict. The same field
differences drive the save bar count and the unsaved or refused state on changed sections.
The job is saved whole with the revision it was opened at; a save the server
refuses because somebody else saved first keeps the draft and compares the two setting by setting
(`job-save-review.tsx`) before writing over or discarding; while that notice is up the save bar's
Save is held, since it could only be refused again. The edit's draft and keys are held in memory
only, under `editDraftKey(id)`. A job may encrypt its
archives (on by default for S3 and B2): its card and identity line say so, an encrypted run carries
a lock in the run list and an Encryption block in its inspector, and the Backup key panel under the jobs
shows the server's key, what depends on it and whether a copy has been exported, with a confirmed
Export key… for an administrator (`components/backups/backup-key.tsx`, `encryption.ts`), and Import
key… for one exported elsewhere, listed beside it. Import asks the reader to compare the public
key and protect the private key before submitting. The standalone dialog groups Cancel and
Import in the footer. Closing discards the draft, and a refusal leaves the guidance in place.

**Import from a destination** opens `/backups/import` for an administrator
(`components/backups/import-backup.tsx`, `import-destination.tsx`, `import-catalogue.tsx` and the
unit-tested `import-model.ts`). Pick a saved destination by its path or bucket and job name, or
enter one with its keys. The catalogue
groups archives by server and job, showing what each covers, when it ran, its size and which key
opens it. Import a missing key here to read the catalogue again. Review one archive or all eligible
archives of a job, then choose whether to keep a local copy before importing. The review names
the destination, archive count, bytes and exclusions. Local copies must go to a different folder
from the originals. Only reviewed keys are submitted. Each result links to that job’s newest
imported run. The page
holds credentials, the SFTP host key and the selection in memory. Changing the destination
discards the old archive selection. Reload starts at Destination.

An imported job's card and page show its origin and offer only Test destination and Remove
imported job. Its runs restore through the same dialogs. An in-place restore says what it
overwrites and what it creates first for each source, including Docker volumes and directories
(`tests/browser/backup-import.spec.ts`).

**A backup job** (`/backups/[job]`, `components/backups/job-detail.tsx`) puts its runs directly under
its identity line. The shell scrolls the whole page. The history shows three attempts at a time from `lg`
and five from `xl`, above the full-width run. A lone run needs no picker there. On a phone the selected run
replaces the list until Back, which returns focus to the run. The selected id in `?run=` determines
the group even when a poll adds a new run (`run-model.ts`). If a linked run is missing from recent
history, the page offers the available runs and leaves restore closed. Choosing another run clears
the restore request from the link. Backups returns to the list of jobs.

For files the reader chooses a different directory or an in-place restore. For a database the
reader selects a dump and names its target. Both dialogs offer **Cancel** and **Continue**.
Only the following confirmation offers the destructive action, with the final target and what
will change. Cancelling review returns to the filled-in form. A restore check remains a separate
drill.

`job-runs.tsx` uses Deploy's `Segment` for each attempt and `TranscriptRow` for numbered, wrapping
output. A running backup shows elapsed time while it waits for the log. The job header and
Run now also use the runner's `running` flag from the history response. The job stays busy
during automatic restore checks and pruning, even when the archive already shows success.

Logs over eight lines can be filtered by text and, when present, errors. Line numbers stay fixed
and Copy takes the full log. Browse files opens under the selected run's actions. Below the history,
Backup sources lists paths, dumps and exclusions (`job-takes.tsx`), named from the resources report
once it lands.
**Storage** shows the destination including any bucket prefix, the archive totals, retention
and the size of the last successful archive. Below `sm` it also shows the schedule or
import origin when the run list is visible.
Automatic overdue/attention recommendations were removed in 0.7.5

Coverage shows **schedule not loaded** if the saved revision has no active cron entry.
A volume in the coverage is backed up from where its files always are: a bind volume's card names
the folder it binds, and its Back up opens New backup with that folder as the source. A share's,
a tmpfs's, another mount's or another driver's volume (the report's `elsewhere`) is listed, so
the reader sees the server has it, but is never counted: its card has no action, says "not backed
up here" (a tmpfs's "nothing to back up") in the notice ink with the reason on hover
(`KEPT_ELSEWHERE` in `components/backups/shared.ts`), and it stays out of the Coverage head's "N of M
current" count, the Needs attention filter and the New backup picker
(`tests/browser/backups-ui.spec.ts`). A job that takes only a volume's mountpoint (the report's
`emptyBy`, what Back up… made of a bind volume before it read the folder) is named on the hover of
the card's status, as on the volume's line and its row in Volumes: it is why a job made for the
volume does not count.

**Implementation:** `components/backups/`, including `readings.test.js` and `resource-picks.test.js`.
`tests/browser/backups-ui.spec.ts`, `backups-new.spec.ts` and `backup-import.spec.ts` cover the
lists and forms. See the [backend contract](../../backend/git-backups-users.md).

## `/docker/*`

The container and stack pages load the overview directly. Opening a secondary tab, including by
its URL, brings in that panel's code. Container usage, storage, shell, logs, environment and
configuration, and stack Compose, files and logs each have their own loading boundary.
Both details use `DockerIdentityWaiting` in `docker/docker-identity.tsx` to reserve the 48px
mark, state and command while the identity loads. Opening a single mounted file keeps the
Mounts or Reads pane behind the editor or viewer, so closing it returns focus to the same row.
Opening a directory switches to Folder on a phone. In the shared Files `TextContents`
preview, **Show the source** and **Open in editor** each have their own 44px touch target.

Native inventory, container state/health/events, live usage, logs, inspect, shell and storage;
images, volumes, networks and Compose projects with their existing ownership guards and confirmed
changes. Configure retains the administrator-reviewed replacement specification for standalone
containers and opens the owning Compose file for Compose containers. Automatic overview findings,
issue badges, failure/anomaly suggestions and recommendation cards were removed in 0.7.5.

Container, stack, image, volume and network pages share the
[embedded workbench layout](../recipes/workbench.md#embedded-workbenches). The back link and
identity share a frame up to 1640px wide. From `xl` with at least 1024px inside the page insets, the
resource's views form a 176px list beside the active panel. Below that width a picker sits
above it. **Focus** switches to the picker and expands the tool across the sheet, keeping the
same view mounted. **Exit focus** restores the available layout. Every panel starts at the
same left edge. Settings columns are centred within their panels. Each tool owns its scrolling.
`DOCKER_TOOL` in `docker/detail-views.ts` keeps the panes and toolbars on the page background.
`DETAIL_SCROLL` from `detail-frame.tsx` uses the page's inset for a phone's configuration
panels, including Compose. Container and stack readings share `READING_SCROLL` with guest
overviews and snapshots to leave room for the row margins.
Configuration views on containers, images, volumes and networks open directly on the centred
settings column with contextual Reveal and Edit actions on the opening section's head and an
expandable **Docker inspect** section at the foot (`docker-configuration.tsx`,
`container-inspect-tab.tsx`). Following `?tab=inspect` on the same resource opens the inspector
even if Configuration is already on screen. History changes between these addresses reset both
reveals. A volume reads its raw document only when the inspector opens.

The overview starts its reads and streams alongside the layout's `/docker/ping` check.
A failed request offers Retry, while an unavailable daemon opens the Docker diagnostic.
An empty container list is a successful inventory.

Containers, Stacks, Images and Volumes share `InventoryToolbar` in
`docker/inventory-toolbar.tsx`. Search has its own Clear button. **Clear** also resets the
filters. A compact row uses **Sort** with the same column keys, direction and saved order as
the table. Picking the current key again reverses it. The two live lists share
`InventoryStream`. Each inventory provides its other controls and filters.

`useInventoryLayout` in `docker/use-table-room.ts` measures the column in root ems so that
increasing text size switches to the compact list before the fixed tracks crowd out the name.
The wide table requires `xl` and 58rem of column width, or 74rem when the `2xl` tracks apply.
The same decision controls loading rows, selection and both Network tables and the Events
timeline. Leaving the wide layout clears a bulk selection. Container and volume grouping
requires `md` and 36rem of room and returns with the last choice when space allows. Below
32rem, the Containers and Stacks lists show the first published binding and a count that
opens the rest.

`docker/inventory-ghosts.tsx` keeps the same mark, identity, actions, row height and column
insets as loaded rows. Each list supplies its own widths, tracks and compact reading lines.
`MissingReading` in `docker/owned-row.tsx` names an unavailable value. Its optional reason
opens on focus or press. A zero memory sample contributes to a stack's reading and order
even before CPU usage can be calculated.

The four inventories share a sticky `InventoryHeading` in
`docker/sort-heading.tsx`. Each list passes only the visible rows eligible for selection.
Its `SortHeading` pairs `SortButton` with the column's `aria-sort` state. On touch screens
the 48px heading keeps the 44px targets for selection and sorting separate. Wide rows use
`VerbActions`. In the compact layout each row groups its available commands in one `VerbMenu` beside the name.
The owner, image ID or stack path then gets the full line under the name and the next line
holds the readings. `RUN_ROW` and `RUN_FACTS` in `docker/owned-row.tsx` keep real and loading
rows aligned. When the list has less than 16rem, Containers, Stacks and Volumes put the name
below the mark and menu. This keeps the part that distinguishes two names visible. Readings can
wrap and loading rows reserve the same space for the menu. Below `sm` each inventory puts the
main group of filters and its counts in one
**Filters** radio menu. The second filter and Sort stay independent. Clear resets the
filters while keeping the current sort.

The overview, Containers, Stacks, Images, Volumes, Networks and Events share the same
identity line (`docker-identity.tsx`). The overview pairs the Docker mark with the engine
name and version. Inventory pages lead with the page name and put the engine version
in the facts. The server comes last from `sm` to `lg` and is hidden below `sm`.
The verdict follows the name and the command sits at the far end. The overview
(`app/(dashboard)/docker/page.tsx`) reads: that line;
then four lists, two to a row from `xl`: the containers worth naming as cards
(`overview-containers.tsx`), what is failing first and then the running by the memory they hold,
five of them, each with its state, how long it has been up and its memory over its processor, the
head saying what they hold together against the machine; beside them what happened to the containers
lately (`overview-activity.tsx`), one row a container, newest first, opening the container where it
is still there; then the compose projects as one-line cards beside the disk (with the volumes
nothing mounts) or the cleanup. With enlarged text on a phone the engine version can sit
under Docker and a container's memory beside its mark, leaving the whole card width for its
name and state. Each Docker list page opens on `DockerIdentity page="…"` (the page's name
as the title, "Docker 29.x" as the first fact); the container and stack pages put one command and
`⋯` on the identity line. The table of every container is `/docker/containers` only: the section's
title links to it and the verdict opens it narrowed to what is failing. The page is drawn before
anything is read, every list as the ghosts of as many rows as it drew last time. Stacks (`stacks-tab.tsx`) lists each stack as a row of a grid read as a
table (`stack-list.tsx`): marks, name and owner or directory, its state with what is wrong, then a
strip of its services' states (`serviceSegments`: an exit reads as the container cards read it, a
137 stop grey and the kernel's kill for memory red, from the event log or, where it has lost the
exit, Docker's flag on the listing) with how many declared services are up, summed cores and
memory, from `2xl` network and ports, and the row's verbs and menu; nothing expands in place, and a
stack found by a service's name or image says which matched. The overview's compose projects keep
the one-line cards (`stack-row.tsx`), failing first and saying Failing in red as the list does.
Since 0.9.22 the stack page omits the list of other stacks and its Alt+↑/↓ shortcuts.
Overview is a reading view. Logs and Files fill the active panel in
`stack-detail.tsx`. Compose centres its sections in the same column as Docker Configuration. The old links
`?tab=services`, `?tab=preview` and `?tab=history` land on the Overview and on Compose's Preview and
History. Shared links with `?tabs=` redirect to the same view under `?tab=`, keeping the other
parameters. An explicit `tab` takes precedence. An old address that names the stack's folder
(`/docker/stacks/My.Blog`, now `myblog`) opens the stack and moves to its Compose name, keeping
the query. A stack whose one-shot job ran and exited 0 on its own counts it done, in the list as on its
page: *Running · 1/2 services · 1 finished*, and *Finished* (grey, `stack-state.tsx`) when every
service has; the list's strip draws the job grey as *finished*, and a finished stack is left out of
a bulk Deploy, its Deploy in its row's menu. The State chips count it as its row says it: a stack
whose services all finished under *Finished* on the list, a finished job under *Finished* on the
page's services, never under *Stopped*. **Finished** stays available while selected or
while it has matches. A scaled service is read the same way on the list as on the page: by the replica that says the most
(failing, starting, running, stopped, finished), whatever order Docker lists them in, and up while
any replica is. The page reads it from the stack's newest 300 events
and, where they hold no exit of the job (a sibling's restart loop pushed it out), takes the server's
`finished`, read from the whole log as the list's is (`stack-service-readings.ts`). Since 0.9.22, Docker gives each
container, stack, image, volume and network the full page.

An image is a page of its own, `/docker/images/[id]` (`image-page.tsx`; the old `?image=` address
redirects there): its identity line with Pull or Tag and the rest in a menu, and three views in
`?tab=`. **Update available** appears once in the identity line. On the Overview, **Source** keeps
the registry, check time when known, moving tag and **Check** action. The containers made from the
image and its largest layers follow. Layers shows each build step, with
the selected step beside the list when the tool has 696px or more. In a narrower panel a
step opens with a back arrow. The arrow and supported phone Back both return focus to the
selected step. Configuration holds the settings and their inspect document.
`?tab=history` and `?tab=containers` land on Layers and the Overview.
`tests/browser/docker-images.spec.ts`, `tests/browser/docker-image-page.spec.ts`

Docker overview cleanup and Images Reclaim use `cleanup-scope.ts` to derive the reviewed rows
and submitted keys together. Choosing unused images also reaches untagged images. A refusal or
an unavailable selection holds the action. Changed warnings, counts or example names require
another acknowledgement. A new byte estimate alone does not. `sendCleanup` checks the preview
again before posting. The overview never selects volumes automatically and warns when removing
stopped containers first can leave more volumes eligible. See `docker-overview.spec.ts` and
`docker-images.spec.ts`.

A volume is a page of its own (`/docker/volumes/[name]`, `components/docker/volume-page.tsx`),
with the same frame as a container and no list of other volumes. When no backup covers it,
**Back up…** opens New backup on the data folder. For a bind volume `backUpFolder` in `volumes.ts`
chooses the bound folder over the empty mountpoint. The selected view is in `?tab=`. Overview
shows who mounts the volume, what backs it up, what fills it and whether a prune would delete it.
Files and Configuration fill the active panel. The old `mounts` and
`backups` views open the Overview. `/docker/volumes?volume=<name>`, which opened the sheet this
replaced, redirects to it. The Volumes page (`volumes-page.tsx`) is drawn as the
Containers page is: the identity line, then a toolbar (search; List / By holder; Reclaim with the
bytes it frees, whose rows are washed while a mouse or the keyboard is on it) over chips by
standing and a holder menu (`volume-toolbar.tsx`), then the list (`volume-list.tsx`), a grid read
as a table with no frame and a heading that holds to the top of the sheet. Below `sm`, **Filters**
groups the same choices and counts in a radio menu, including **No current backup** when known
and applicable. The active filter remains available to clear after a failed or empty refresh.
Containers and Volumes share `OwnedRowIdentity` in `docker/owned-row.tsx`. The name opens the
detail page and the owner filters the list. The owner spans the row under the name on smaller
screens. Both have separate 44px targets on touch screens. Loading rows reserve
both lines. Links to mounting containers share this spacing. Below 16rem of list width,
Volumes gives the name and owner a line each below the mark and menu. Status, backup
coverage and size then stack, with long names wrapping.
A volume is named by whose it is
(`use-volume-owners.ts`: a deployment's by its project, the dashboard's own as Just Dashboard), and
in the wide table the volumes nothing mounts can be chosen and deleted together (`volume-bulk.tsx`).
Both deletion dialogs follow the latest reading (`volumeDeletion` in `volumes.ts`). They leave out
volumes that disappeared, acquired a mount or whose mounts or identity could not be read, and
hold Delete when none remain. If a name now identifies a replacement, the reader must acknowledge
the change. `volume-deletion.ts` checks the page's list or detail again before the first deletion,
inspects later choices and retries individually and sends the reviewed identity with each DELETE.
The backend checks it against the Engine immediately before removal. Reclaim reads the full
list again before requesting a prune and stops on a changed set or unread mounts.
A volume whose files are not in a folder here (a share, a tmpfs, another mount or driver:
`volumeKeptElsewhere`) has no Back up… on its line, its row's menu or the palette; its backup fact
and the reading under State say "not backed up here" (a tmpfs "nothing to back up").
The narrow list shortens these to "kept elsewhere" and "in memory". The list's
"N of M backups current" leaves these volumes out of M. **No current backup**
uses the same scheduled coverage as Backups. A volume with an existing active job shows its state
without suggesting a second job. The volume's job rows use each job's own time for this volume.
Specs: `tests/browser/docker-volumes.spec.ts`, `tests/browser/docker-volume-page.spec.ts`.

A volume's **Files** view (`volume-files-tab.tsx`, `VolumeFilesTab`) is the Files manager held
inside the volume's data, as a container's Storage holds it inside a mount: `FileManager` with a
`scope` whose layout keys are `docker.volume.files.*`, the crumbs starting at the volume's (short)
name, the parent row and Alt+↑ stopping there, no typed path, no `/files` address or remembered
folder written. Where it opens is `volumeFilesRoot` (`volumes.ts`): the inspect's `dataPath` (a
plain volume's mountpoint, a bind volume's folder, the reason on hover), else a share's, a tmpfs's
or another driver's mountpoint only while a running, paused or restarting container uses it, and
otherwise one sentence with the reason on hover rather than an empty folder; a volume with no
mountpoint has no Files view (`volumeFilesRoot` returns nothing). The side column is the volume
(its size, the bound folder where that is not the mountpoint) and **Mounted by**, each container a
one-height link to its Storage (`?tab=mounts`) with its mark and state, the path it sees the volume
at and `ro`. Over the rows, a running database's volume says so in one line and a volume every
container mounts read-only says that (`DatabaseLine`, `ReadOnlyLine`, `Unreachable` from
`container-storage-tab.tsx`). A folder outside `JD_FILE_ROOTS` and a vanished one say so in place.
The embedded [Files manager](workspace.md#files) measures the space left by the volume page.
Details opens in a drawer when its column would leave the folder less than 480px. Below 680px
a `PaneBar` switches between Volume, Folder and Details. Fixture:
`tests/browser/docker-volume-files-fixture.ts`.

**Implementation:** `components/docker/`; checked by `tests/browser/docker-overview.spec.ts`,
`stacks-ui.spec.ts`, `stack-detail.spec.ts`, `container-page.spec.ts`, `docker-events.spec.ts` and
`docker-ui.spec.ts`. The Events tests use the fixture clock so the restart loop stays within its
ten-minute window even when a worker loaded the events earlier in the run. The volume list
also tests backup age against the instant its coverage report was prepared. See
[`host.md`](host.md#docker-panels) and
[`../backend/docker-files-logs.md`](../../backend/docker-files-logs.md)

## `/metrics`

The machine identity line (§15) pairs the processor with the socket's live status. The hardware
facts include cores, memory, swap, hypervisor, distribution and recording cadence. A phone keeps
the details behind the processor control, marked with an information icon. The header offers
Export and, for administrators, the alert count with a path to Alerts. **Resources** groups
the window and live pause control. The selected preset gives the duration. A caption adds
the span for Live and the endpoints while zoomed in. The range fills a separate phone row.
The five live lines on Overview and Metrics use `HostReadings`. Each page keeps its subscription.
`hostResourceValues` reads one host frame. Missing capacity, a missing CPU reading, no interfaces
or no local disks produce *Not reported* for the affected reading. An idle device still shows zero.
Remote shares appear in filesystem capacity but contribute no I/O counters. CPU busy includes a bar per core. Memory shows free space, load gives the share per
core, network shows the incoming rate and disk I/O includes how busy the disks are. Each figure
glides to the next frame. `ReadingLevel` shows CPU, memory, load and disk utilisation, and GPU
utilisation when measured. On a recorded range the detail includes a delta against the previous
window where available. The notable moments list groups peaks, stalls, failed deploys and reboots
that arrived together into incidents — each led by its heaviest signal (an event outweighs any
spike) with the rest as keyed signals beside it and, where the recorder kept that minute, the
workload heaviest in the lead's resource ("api heaviest"; one `/system/metrics/workloads/at` read
for every incident, a network signal naming the workload heaviest by its recorded traffic where
one was measured), the window
drawn above them as a timeline of marks — where pressing an incident pins its instant on every chart
(pressing again releases it), hovering one previews it as the charts' crosshair, and a zoom glyph
narrows the charts to it and keeps the pin, beside top processes by CPU, memory or I/O as a
`RankList` that answers for what is on screen: the processes now on Live (each opening its own
page), the workloads heaviest over the window on a recorded range, and the workloads at the pinned
moment while one is pinned (each opening Processes, at that moment), its head saying which; where
nothing is recorded it stays on now, and where the record could not be read it says so with Try
again rather than answering for now; then one section per
resource, each reading what it is now beside what it did: Processor (utilisation, total or broken
down, beside every core as a column and the temperatures, a sensor carrying its vendor's mark),
Memory (four `ReadingLine`s beside the chart for Available, Programs, Cache and Swap), Graphics —
only on a server with a GPU (`components/metrics/graphics-section.tsx`):
utilisation, memory and temperature over the window, one line per card, each chart only where some
card's driver measures it, beside the cards by name with their power and the processes on them by GPU
memory as a `RankList` opening each one's page; the Resources run then gains a GPU line
(`GraphicsReading`) and reads as three rows of two where a card has a busy or memory figure or a
driver that gives one (`nvidia`, `amdgpu`; `gpuTileShown`), so an Intel card, named in the list,
puts no line reading "not measured" in the run, and the CSV export gains each card's columns — Network (throughput beside sockets, whose head carries TCP, TIME_WAIT and open file
handles; then how connections fared as three recorded charts — resent segments, whose head carries
the current resent share and median RTT, connection RTT and failed connections — and the interfaces
— the host's real devices by default with Docker's veth pairs and bridges behind an Everything
toggle, as on the Network section's Interfaces page, each its owner's mark and a bar of its in and
out, two to a row on the page's own ground as the filesystems are), Storage (the Overview's
filesystem rows, a disk's with its scan, beside capacity; disk throughput, operations, latency and
inodes)
and Saturation (pressure, its head the three stalls now, beside load, its head the processes it
counts). Every series takes its measurement's hue; live and recorded windows, annotations, a
synchronized cursor and pinned moments run across every chart, the pinned moment's strip holding at
the top of the scroll. A dragged span is mirrored into the URL as `from`/`to` so a window is a link,
the live feed can be paused, and the window on screen exports as CSV. Under Storage, the **Capacity
forecast** says when each filesystem fills at the rate the record shows, with the fit's confidence,
beside the five deployments whose volumes grow fastest ([capacity
forecast](../../deployments/right-sizing.md#capacity-forecast)).

In Memory, **Available** includes reclaimable cache and turns amber or red as it runs short.
Programs and Cache show their shares of memory. Swap shows the percentage in use or explains
that there is no fallback when memory runs out.

**Implementation:** metrics page, `components/metrics/` (`notable-moments.tsx` with
`lib/metrics/moments.ts`, `top-processes.tsx`, `hardware-panels.tsx`, `moment-inspector.tsx`,
`capacity-forecast.tsx` with `lib/capacity.ts`), `components/live-figure.tsx` and
`storage.tsx` (shared with the Overview), `lib/metrics/summary.ts`, `lib/metrics/export.ts`

## `/metrics/alerts`

The host's Alerts (administrators; under Monitoring beside Metrics, whose identity line links here
with the firing count): the proxy Alerts page's layout over the machine's own readings — CPU,
memory, filesystems, Docker's containers and backups, a reading line an area saying whether a
rule watches it (`AlertsWatched`) — under an identity line laid out as a project's header: what the rules are doing now as its state
(*N firing*, *N holding*, *Watching*, *No rules*), how many are on, how many channels they tell and
when they were last checked as its facts, **Add rule** as its command and *Check now* behind `⋯`.
In Firing and Muted the subject reading opens the affected page, with a separate Mute or Unmute
control. `hostAlertHref` follows the destinations used by `hostAlertPage` in the notifications
service. A malformed identifier opens its section. Rule rows open their form in a sheet.
Each kind's thresholds and duration are checked against the server's ranges before sending.
A rule that cannot be judged says why on its own line. Beside the rules is what was told lately (channels
reached, pending and failed, shared with proxy alerts) and a test
per channel (a channel no enabled rule tells says *No rule tells it*); a rule's menu also sends its own test. With no rule the kinds are offered as cards, a
name and one fact each; with no channel the section shows the services a channel can be and the way
to add one. The **Firing** placeholder and its all-clear share a minimum height, so **Rules** stays
in place as the page loads. A longer message can still wrap. Only administrators can view Alerts.
Other accounts see an explanation without a request to the server.

The Server heartbeat panel shows the independent monitor's last ping attempt, last successful response
and any error. A direct administrator can set up or replace the write-only URL in a side panel, send
a real ping, pause, resume or forget it. A hub session sees status only. An older backend that omits
this field leaves the panel out. See [outage alerts](../../../guides/administration.md#hear-when-the-server-goes-offline).

**Implementation:** `app/(dashboard)/metrics/alerts/`, `components/metrics/alerts-page.tsx`,
`heartbeat-panel.tsx` and `alerts-link.tsx`, the [alerts kit](../components/alerts.md)
shared with `/proxy/alerts` (`components/alerts/` over this page's `AlertKinds`),
`lib/host-alerts.ts`; backend in
[`../backend/observability-security.md`](../../backend/observability-security.md#host-alerts-told-when-the-machine-itself-goes-wrong)

## `/docker/events`

The identity line names an active restart loop or counts the containers that failed in the
selected window, including those since removed. The socket state sits beside the verdict.
Pressing a single loop selects that container. Pressing a failure count filters by outcome.
A narrow header shortens the verdict to **Restart loop** or a count. The single loop control
keeps the container name in its accessible label. The footer reports the socket state.

The Containers heading holds the window (1h, 6h, 24h or All). Its toolbar counts failures,
restarts, objects created or removed, and external actions. Selecting an outcome narrows both
the table and the feed. Empty outcomes disappear unless selected. The verdict, Failures chip
and each row include failed exits, out-of-memory kills and unhealthy checks. An out-of-memory
kill and its exit count once (`isFailure` and `failureCount` in `lib/docker-events.ts`).
On phones, outcome and event kind chips wrap with 16px between lines so their 44px touch
targets meet without overlapping. Both strips use `bleed={false}` to stay inside the gutter.

The table puts active loops first. Each row shows the current state from Docker, a timeline of
outcomes, failure and restart counts, and who last acted. **Last** shows the age of the latest
event once. State keeps the exit cause and code when known. Select a row to narrow the feed or its
name to open the container. With four or more compact rows the heading offers **Jump to
events**. The feed starts with search and the selected outcome or container, then the event
kind chips. A jump keeps the selection and window. The feed scrolls with the page. Restart loops and bursts open in a
popover with one scroll area so the row keeps its height. With enlarged type the timeline
uses the full line and shows only the clock labels that fit, keeping every event. Each event's
time and cause can take a full line. **All** counts events in the selected window. The heading
adds the number of matching events when a filter narrows the feed. The footer keeps the stream
state, window and retention details. Empty results offer **Clear filters** or, for a quiet window, **Show all time**.

An image pull can name its product by its image reference, including the full actor reference
behind a shortened event name. When only an ID is available, keep the layers glyph. A container
uses its image's product, then the supplied project mark, then Docker. Never infer it from the
container name. Network and volume events keep their own kind's glyph (`event-marks.tsx`).

The page reads the full buffer once and the newest hundred events every fifteen seconds, so
the audit log can identify an actor after a live event arrives. An exit right after a kill is
read as a stop. A failed refresh keeps the last reading visible with **Retry**.

**Implementation:** `components/docker/events-page.tsx`, `event-activity.tsx`,
`event-feed.tsx`, `event-marks.tsx`, `words.ts` (what an exit code and a change read as); `lib/docker-events.ts` (unit-tested)

## `/docker/networks`

Docker's networks, who is on each and what they carry. The engine's identity line, laid out as a
project's header (Docker as its mark and version, how many networks and how many were made here, the
containers on them, said short on a phone, "11 networks · 16 containers", so the one line holds each
whole; from `sm` the host, how many of the address pool's blocks are taken and how many
join two or more) with the verdict beside the
name: the address pool nearly or wholly spent, else — where the container listing failed — that who
is on them is unread, since then no network is called unused or in use; else the unused networks — a
press narrows the table to them — else every network in use. Create network is the line's one
command. The pool fact counts Docker's address pools (`default-address-pools` from `/docker/info`,
else the built-in thirty-one) and its tooltip names the pools, any subnet outside them and the block
the next network would get. A band of three bar readings (Traffic, Addresses, Recent;
`network-band.tsx` (removed)) sat under the line until `BarReading` was retired (#722): each network's
traffic, read off its bridge every two seconds (`useLiveTraffic`), is its row's, and who joined or
left a network is the Events page's and the network's own Overview's. `ListToolbar` sits above
the network table's frame. It holds the owner filters and search by network, subnet, container
or address. It keeps its place while Docker reads the list. The header
holds the total and the footer adds the number shown only while filtered. The table identifies
who made each network (a Compose project, this dashboard, standalone or Docker itself) from the
backend's reading of the labels when available. A deployment's network and a database link name
the deployment. The table shows the subnet and gateway, container and running counts followed by
product marks, and current bridge rates. On small screens a partial count reads **3 of 4 running**
in amber. Show only the attachment count until each endpoint has a known container state.
**Members unread** and **nothing attached** align with the counts. A failed listing raises a notice.
A failed refresh keeps the last reading with a dated warning.
Attach and Remove explain why an action is unavailable (Docker's own networks, networks in use, unread
members, a swarm network without `--attachable` or the dashboard's private network).

A second table lists every container with its networks, addresses, aliases and traffic. Networks
use distinct colours. A container on the default bridge has no aliases, shown in amber. Chips
filter for containers joining multiple networks, using the default bridge or stopped. A network's
chip narrows the table to it. Each chip has a separate 44px touch target.
`NetworkAddress` (`network-address.tsx`) shows both IPv4 and IPv6 on demand in this list and
in Members. Opening the address leaves the filter and the selected row alone.
A network's name is the link to its own page
(`/docker/networks/[name]`, below) and the row is the pointer's larger target for it;
`/docker/networks?network=<id>`, the address of the sheet that page replaced, redirects there on the
server. A row is one height in both tables and in their compact lists: a container on
more than two networks names the first and counts the rest, its names stay on one line with the rest
behind a count, and a network's traffic in the compact list has its place whether or not it carries any. On a
phone **Filters** shows each owner and the unused inventory with counts. **All networks** clears the
filter. One menu beside each network name contains Attach and Remove with the reason for any
refusal. The subnet, member count and live rates share the full width below the name. When the compact list has 32rem for its contents,
they sit between the name and menu. The loading rows reserve the same columns and heights.
Below 16rem of list width, allow extra lines for long names and subnets, put labels below the
name and reserve space for the rates under the member count even before traffic arrives.
The container chips wrap. **Remove unused** appears in the page header's `⋯` menu
for accounts with `destructive` when there are unused networks. Attach a container, Remove
and Remove unused each preview what they would affect (`network-dialogs.tsx`, `network-conflicts.tsx`
and the unit-tested types and ordering in `lib/docker-networks.ts`). Refusals are the server's
too and leave the confirmation off, warnings are confirmed, the attach dialog keeps its container
and extra name when the candidates or the preview cannot be read, and the reviewed prune removes
only the networks nothing names and lists the rest as kept with why; see [guarded
changes](../../backend/docker-files-logs.md#network-ownership-dependencies-and-guarded-changes). Create
network opens on Name even when the reservation picker is present. `NetworkFieldError`
links each refusal to the input for the right address family or metadata field. With
Advanced settings closed, a hidden error points back to that section. Attach shows the
network name above its container and alias. Removal, detachment and pruning start on
Cancel and guard against repeat submission. The creation form (`network-create.tsx`,
with `network-create-reading.ts`, unit-tested) keeps its draft after
Engine refusals or a stale inventory and offers advanced gateway and allocation ranges, dual-stack
pools, attachable, labels and, to an administrator, drivers and options read from the Engine's
catalogue (a missing or refused driver and option keys Docker would ignore are named);
`?ipamReservation=` opens it on a shared address plan's reservation; see [network
creation](../../backend/docker-files-logs.md#network-creation)

**Implementation:** `components/docker/networks-page.tsx`, `network-table.tsx`,
`network-members.tsx`, `network-live.ts`, `network-dialogs.tsx`, `network-conflicts.tsx`,
`network-create.tsx`, `networks.ts` (unit-tested), `lib/docker-networks.ts` (unit-tested); checked
by `tests/browser/docker-networks.spec.ts`, `docker-network-maturity.spec.ts` and
`docker-network-create.spec.ts`

## `/docker/networks/[name]`

One network, as a place of its own; it was a sheet over the Networks table until 0.8.7, then a page
with the networks beside it as a rail. Since 0.9.22 the list of other networks is one press
back. The Alt+↑/↓ shortcuts and step arrows went with that list. The address
names the network, and an id opens it too (the Engine resolves either, and a deployment's removal
plan names one by id): the address is then put right to the name. The page is `Page
fill="workspace"`: the way back with the shortcuts' `?`, then the identity line as a project's
header — Docker's mark for a bridge or an overlay, the kind of device otherwise, the name, where it
stands beside it (**in use**, **N of M running**, **unused** in amber for a network somebody made that
nothing is on, **nothing attached** for Docker's own, **members unread**) with **no internet** and
**IPv6**, then only the facts that are not the expected answer: who made it (a compose project's
name is a link to its stack, with no arrow; Docker's own says nothing, its name does), the driver
where it is not a bridge, and its subnet. How many are on it is the Members view's count; the id is
Copy ID in the menu. **Attach** is its one command, offered where Docker would take one; the menu
holds Open stack, Copy name, Copy ID and Remove, which is drawn disabled with the reason where Docker
would refuse, as is the reason the dashboard's own network or a swarm network without `--attachable`
takes no container. Removing goes back to the list.

The address keeps the selected view in `?tab=`, remembered between networks. Overview has
no parameter. Opening **Docker inspect** in Configuration writes `?tab=inspect` and closing
it restores `?tab=configuration`, so a copied link reopens the same view. Both actions mask
credentials again. Overview, Members and
Configuration share the same panel position. Members and Configuration fill the remaining height.

- **Overview** (`network-overview.tsx`, its words in `network-overview-model.ts`, unit-tested): a
  reading view of sections, read in the order it is asked about, each shown only where it has
  something to say (0.9.22; the wiring picture and the four glyph-marked reading lines went with the
  operator's no-illustrations rule). **Traffic**, only for a network with a bridge on this server: in
  and out on it now, each a reading line led by its key dot and its word (no glyph mark) with its
  peak over the last two minutes. A failed first read offers a retry. Missing samples
  show Unavailable, and a failed refresh or stale sample keeps the readings with Not updating.
  The header shows the connection state
  and the subnet's addresses as a count at the head's far end beside Live (*12 of 253 addresses
  taken*, amber with its mark once four-fifths are), only where the count is worth reading — a /24
  or smaller, or four-fifths taken; a compose default's /16 leaves it to Configuration. It was a
  third line under in and out until 15 Dec 2026, which the waiting Overview could not reserve (the
  subnet is unknown until the network is read), so the page grew by a line as it landed. Then the
  facts that are not the expected answer, one line each: **No names on the default bridge** (amber,
  the reason behind an `Explain`; drawn as itself while the network is read, since the address
  `bridge` names Docker's default bridge alone), and the addresses line for a network with no
  bridge. **Recent**: the network's own Docker events (`/docker/events?network=<id>`, followed on
  its stream), newest first, up to six — Created, *web* joined, *db* left, Removed — the container
  named from the live listing or the inspect (a link to its page with a 44px press area on touch
  while it exists, its short id once
  gone), a container leaving and rejoining twice or more in a run folded to one row (*web left and
  rejoined ×5 in 12 min*), each container's run found past the others' joins so two looping at once
  are a row each, every row where its newest event is so the times read down in order, and **this
  dashboard** where the audit log matches the attach, detach, create or
  removal pressed here; nothing recorded is one note with where the record starts, a failed read is
  an error with Try again, a failed refresh keeps the events with a retry, and a stream
  the dashboard is not following says so rather than
  "nothing has happened". **Where
  it leads**: the way out in one line where it is not a bridge's NAT through this server (no way out
  for an internal network, straight onto the macvlan or ipvlan's card with a link to it on
  Interfaces, the server's own addresses for `host`, no interface for `none`), and **Joined to**, a
  table of the other networks its members are also on, each a link to that network with the first
  three members it goes through and a count of the rest — a container on two networks is the only
  thing that joins them. The Members view carries the count and lists the containers.
- **Members**: a workbench (`network-members-tab.tsx`, `NetworkMembersTab`): a strip with a filter
  (name, address, any name it answers to, its other networks), the count only where it says more than
  the count beside Members ("1 stopped", "1 unread", "2 of 4" while filtered), and
  "n on other nodes" for a swarm overlay's tasks elsewhere (the list behind the words); Attach is the
  head's, so the strip does not repeat it. With no matches, Clear filter restores the list and
  returns focus to the search field. Then the members as a table that
  is the pane (D7, drawn as the Containers list: no frame, the heading held to the top as it scrolls,
  one line a row, 48px in every state — stopped, unread, its names still on their way).
  A phone keeps the two-line layout when turned, keeping the list of names open with its
  return button in place. On larger screens with at least 43.5rem in the pane the
  columns are Container (its product, its name as the link to its page, **This dashboard** / **Shared
  ingress** only where true), Address (open the address for the full IPv6 and IPv4 values), Answers to (Docker 25's
  `dnsNames` without the short id, else the aliases; the first beyond its own name as a tag and a
  `+n` listing them all, nothing where its own name is the only one;
  **unread** where its inspect failed; not drawn on the default bridge, host or none, which resolve no
  names — the Overview says why, so Members draws no line for it), Also on (the first other network as
  a link to its page, a `+n` listing the rest), State, Traffic (↓ ↑ now while running, where the pane
  itself is 64rem wide: the columns follow the pane, not the window) and Detach, quiet until the row is
  hovered or focused. A press on a row opens its container in the same tab. Detach reads what it
  disturbs first; the dashboard's own containers and the shared ingress show a focusable lock with the
  reason where the verb would be (the server refuses both with 409 too). In a narrower pane a row is two
  lines, name and state above address and names, nothing sideways. Its 64px becomes 80px on a
  touch screen to fit the address and alias buttons below the link. Members unread and the
  members' details unread are one warning line each under the strip, the reason behind the mark
  beside it. Nothing attached is an empty state with Attach, with no box round it (the sheet is the
  frame) and no strip over it, which would have nothing to filter or count.
- **Configuration** (`network-configuration.tsx`, `NetworkConfigurationTab`): one read of
  `GET /docker/networks/{id}/raw` laid out directly as a centred D8 settings column with an
  expandable **Docker inspect** section at the foot (`DockerInspectSection` with
  `scheme={NETWORK_INSPECT}`). Contextual **Reveal n** / **Hide** (`maskNetworkInspect`: the
  labels, the driver's options and the address driver's options; a value the server already
  withheld is not counted) and **Edit** (for an administrator on a Compose-owned network, opening
  `/docker/stacks/<project>?tab=compose` in the same tab) sit on the opening section's title line.
  Docker has no network update, so there is no other Edit. Failed refreshes keep the last
  configuration visible with Try again. The structured settings (logic in `network-settings.ts`,
  unit-tested) say only what is not Docker's own answer: a compose network's block from the file's
  top-level `networks:` at the file's line numbers, masked (`networkExcerpt`, found by its compose
  key or by a `name:` inside a block; compose's implicit `default`, not in the file, has none);
  **Addresses**, each pool by family (subnet, gateway, range, reserved addresses, with copy
  controls), the IPAM driver and its options when not Docker's, IPv6 when on without a pool to say
  so, IPv4 when off; **Behaviour**, the driver when not a bridge, no internet, the scope when not
  local, attachable and ingress on a swarm, config-only and config-from; **Driver options** in
  words where known (a device that is not `docker0` or `br-<id>`, an MTU that is not 1500, members
  that cannot reach each other, NAT off, ports published on one address, a gateway mode, no bridge
  address, an interface prefix, a macvlan's or ipvlan's parent and mode), unknown ones as written;
  **Labels**, the operator's own (Compose's and this dashboard's are Docker inspect's). Created
  and the id are Docker inspect's. Expanding **Docker inspect** (or opening `?tab=inspect`, which
  syncs the URL and re-masks credentials on navigation) opens a framed JSON inspector with its
  section list beside the document from `@2xl/inspect` and a section picker on narrower screens,
  opening on the network's own fields, then IPAM, Containers, Options, Labels and Status, with an
  empty nest left in the summary and the whole document last.

On a phone the header and view picker sit above one pane. Inspect has its own section picker.

The list is read every ten seconds, for who is on the network now and where it stands; the inspect
once, and again when the list says its members changed (it inspects every member for its names,
eight at a time). So the page draws from the list before the inspect lands, and when the inspect
fails. An unavailable first inspect gives a retry above the views and marks missing names
unread. A failed refresh keeps the last reading with **Not updating** and **Try again**.
It has its shape while both are on their way (the identity line with the name from the
address, the three views, the Overview's Traffic and Recent waiting, a workbench's strip and rows); a
name that is no network is an empty state with the way back; a network removed while its page is
open goes back to the list.

**Implementation:** `components/docker/network-page.tsx`, `network-overview.tsx`,
`network-overview-model.ts` (unit-tested), `network-members-tab.tsx`, `network-configuration.tsx`,
`network-settings.ts` (unit-tested), `network-live.ts` (the containers socket's listing and rates,
shared with the table), `networks.ts` (the page's address, standing, members, joined networks and way
out, unit-tested); checked by `tests/browser/docker-network-page.spec.ts`,
`docker-network-overview.spec.ts`, `docker-network-members.spec.ts`, `docker-network-config.spec.ts`
and `docker-network-maturity.spec.ts`

## `/packages`

Packages uses the reading register. The distribution, update or reboot status, package count,
installed size and index age share the project identity line. **Reboot required** opens the list of
affected packages and a link to Terminal for accounts that can use it. The list opens beside
the status on a wide screen and fills the screen on a phone. Restarting is manual.
**Refresh index** fetches repository metadata. The **Package actions** menu offers Re-read,
confirmed upgrades and **Operations** for opening past and running jobs, including the actor
that started each one. Selecting a job brings its console into view even from deep in the
inventory. With recent jobs on a phone, **Package actions** and **Operations** each have a
full screen. Back from Operations returns to Package actions. Both the inventory and package
detail load the log reader on first use of **Log**
(`lazy-log-view.tsx`). The installed table's links skip automatic route
prefetch so the browser need not request a detail page for every package in view. The header shows no command or recent-job chips.

The header and view controls stay in place while the inventory scrolls. Installed, Updates, Add
software and Log share the local side list or the **View** picker on a narrower sheet. Installed
and Updates show their counts in both layouts. Switching views starts at the top of the new view.
The page remembers the view, and the installed list keeps its search, scope, software group and
order when returning from a package.

- **Installed** puts Security first when fixes are waiting and brings the selected filter back into
  view on return. It uses a sticky table heading at 1024px and up where the list has at least 46rem,
  with package links, versions, size
  and, where there is room, security and essential labels. On smaller screens those labels take
  the place of size. A security fix or version pair keeps its labels beside the package name.
  A lone installed version shares its line with **Essential** to leave room for long names.
  Both Installed and Updates cards show the current
  and proposed versions together when available (`PackageVersions` in `marks.tsx`).
- **Updates** puts security fixes first, with **Security** beside the name and the archive
  visible from `md`. The section offers confirmed security and full upgrades when permitted.
  A failed inventory or update check keeps the last reading with *Not updating*, withdraws
  both actions and closes any pending upgrade confirmation.
  A first failure offers **Try again**. When the host has no supported manager, **Check again**
  retries both reads.
- **Add software** groups suggestions by purpose. Each suggestion searches, a result opens its
  package, and a separate Install button starts the job. `?q=` hands in a search from another page.
- **Log** fills the remaining height. It starts with per-package changes where available, with
  the manager's transaction history in the source picker. An unreadable inventory still offers
  the log and a retry. A later inventory failure keeps the last rows with *Not updating*.

**Implementation** lives in the packages route and `components/packages/`, including
`installed-view.tsx`, `updates-view.tsx`, `install-panel.tsx`, `log-view.tsx` and
`package-operations.tsx`. Browser checks use `tests/browser/packages-ui.spec.ts` and
`packages-fixture.ts`.

## `/packages/[name]`

A package's own page (`package-page.tsx`; the old `?package=` address that opened its sheet
redirects there, and the name is one encoded path segment, so `g++` and `libc6:amd64` open): a way
back to Packages, then the identity line, two rows in every state: the package as the software it
is, its name and its state (installed or not, an update or a security update waiting, or what the
manager is doing to it), then the version it is at, the one an update lands on with its changed part
in ink and amber for a security fix, its size, **Install** or **Update** as the
one command and Remove and Remove and purge behind the menu and their confirmations (for an account
with both `system.admin` and `destructive`, and never for a protected package). The package console omits the command echo and
opens under the line, a run started elsewhere for the same package is attached rather than offered
again, and the package, its usage and the inventory are read again when the run ends.
On phones an update takes priority over the Installed label. Screen readers still announce
Installed and long version pairs wrap within their line. Detail and usage are independent
reads keyed by package name. Files and Manual wait for usage
when installed and can retry that read separately. The distribution comes from the shell's
`useHost()`. If the inventory read fails, the page keeps the package and its usage visible with a
separate retry for inventory. This also covers
a package manager reporting a failure in the response.
Views in the address (`?tab=`,
`package-views.tsx`): **Overview**, what it needs and what it gives the server
as two lists side by side (`Neighbours`: dependencies as links to their pages, one not installed
said so; its commands, its service or services, its configuration and its manual as ways into the
views or the unit's page; at most four rows each, held to that height for every package and while
loading), any reason it cannot be removed, and **About** (summary and description with a
repeated first line omitted, installed by hand or as a dependency, essential, repository, section,
architecture, licence, maintainer, homepage); **Files**, what its file list put
on the server (a separate copy button for each command, 44px high on touch screens,
services opening the unit with `systemctl start` to copy,
configuration and documentation opening in Files); **Manual**, its man page and its other pages;
**Depends**, everything it needs one line each with the version on the host or "not installed" and
what was asked of it; **Log**, the package manager's logs searched for its name, dpkg's per-package
record first, kept apart from the list's own Log view (`log-view.tsx`'s `about`). No changelog view:
no manager is asked for one. The package and its views use the full width. The page explains when
a package is missing, a library has nothing to run or a read failed. For an unknown name it offers a
link to search for it.

**Implementation:** `app/(dashboard)/packages/[name]/page.tsx`, `components/packages/package-page.tsx`,
`package-views.tsx`; checked by
`tests/browser/package-page.spec.ts`

## `/processes/*`

Four routed pages share the product lookup in `product-logo.tsx` (`processProduct`, `unitProduct`,
`pm2Product`, `programProduct`). A known executable can include a version, as in `python3.12`.
Services and their pages use `serviceMark` in `procs/shared.ts`. Where the product is unknown,
an exact unit name can still identify its job, as with `ssh.service` or `systemd-journald.service`.
An unknown service keeps the server glyph. Related timers, sockets and paths keep the glyph
for their unit kind, even when their names match the product they start. Live opens on the
machine's identity line
(its distribution as its mark, CPU, load,
available memory and uptime as facts gliding to each socket frame, the process count, and the
table's refresh cadence and row cap, Pause and the shortcuts at its right end), then who is using
the machine, over time (`procs/activity-picture.tsx`): one control picks the resource (Automatic,
which names what it chose and why and follows a new pick only once it has been the pick in four
frames of five over thirty seconds of the snapshots' clock, `settleFocus`, because one blocked task
makes it Disk for a single frame. The hold lasts for the tab, and after a gap in the frames or
a clock going back it starts again on the frame's own pick. Then CPU, Memory, Disk, and Network where the inventory's
`netCoverage` is not `unavailable` and never Automatic's pick; `RESOURCES` in
`lib/metrics/workloads.ts`) beside the range (Live, 1h, 24h, 7d,
the Metrics page's `RangePicker`), and under it one stacked chart of the five heaviest workloads —
a supervisor's processes, or the copies of one program started by hand, summed with shared pages
counted once — with everything else as the last, muted layer, against the machine's size where it
has one (cores, memory). Live opens on the fifteen minutes the recorder kept and carries on from the
table's polls; with recording off it is the polls alone and one sentence says history is not kept.
Once a poll has measured the network, an unavailable answer later in the page's life (one socket
read that failed or ran past its deadline) leaves Network offered and chosen rather than turning
the picture and the order to Automatic and back for one poll.
Network chosen, one sentence beside
the control says what the figure covers (open TCP connections
only, so short ones read low; a container measured at its network; `NETWORK_COVERS`), the server's
reason for a missing reading in its title, and until the second socket reading the key says it is
measuring the network's first interval.
On phones **Refresh settings** and Pause share the host line. Settings opens the order, refresh
interval and maximum row count together on one screen. Back leaves those choices as they were.
The chart is shorter and its key scrolls horizontally. Each entry shows a dot and the workload's
mean. Press to narrow the table to that workload (`group=`). Under the key sits D10's
Min / Mean / Max / Now line for the total
("Every workload", `stackTotals`, a `SeriesLegend` whose height is held before the first read,
and absent for a window nothing measured). The same choice ranks the table, so the picture and the order never
disagree, and why Automatic chose is said once, beside the control (the table's footer keeps its
count, and names the order only when it is longest-running first, the table's own order in its
settings menu). The layers are edges over a faint tint (`stackStyle="edge"`), heaviest at the
floor and everything else on top, on Live as on a range. A press on the
chart pins a moment (the crosshair store Metrics uses, `?at=` in the address; a moment arriving in
the address opens on the reader's own window where that holds it and otherwise on the narrowest that
does, `rangeHolding`, without changing the window the reader keeps): the Metrics page's
`MomentInspector` sits under the chart with "Back to now", and the table's place holds
`procs/moment-workloads.tsx`, the workloads recorded nearest that moment under the head
"Workloads" with a quiet "recorded 02:19:16" (the sample's time; the day only when it is not the
pin's, since the strip above says the pin in full), the chosen resource's column at every width (Network only when some workload in that sample was
measured, a null reading a dash titled "Not measured"), a name narrowing the live table and letting the moment go; the live table is
not polled under the pin. On phones **Filters** opens the state, owner and account choices.
Search, the chosen workload and the active filter count stay on the list. The inventory table's head counts running, sleeping, blocked and zombie
as state chips, with owner chips (PM2 and Docker drawn with their marks), the accounts as
chips beside them (the three with the most processes, the rest behind one more chip, the one in
force always drawn) and the chosen workload as a chip under it.

Fixed columns keep the readings and menu in view even with a long command. CPU and Memory
show a figure beside a short bar. Disk I/O and Network show figures when chosen, or alongside
User at `@6xl` of table width. Started appears at `@7xl`. The header, visible rows and deferred
rows share the same column rules.

In lists under 16rem, Processes, Services and PM2 put the name and readings below the mark
and actions (`procs/reading-layout.ts`). On detail pages, the PID and service unit copy buttons
can move below the name. `DetailList` puts each value below its label when the pair needs more
room, including timer details.

Network appears only where the server measures it. The figure adds received and sent bytes
per second and names both directions in its title (`networkFigure`). A dash explains why a
reading is missing. For a process on a container's own network the container carries the
reading. Showing `0 B/s` there would imply an idle connection.

Rows name the owning container and identify kernel threads, zombies and unreadable commands.
New processes rise into place after a poll. Each row opens the process's page and has one menu
for opening, terminating, killing, pausing or resuming, sending HUP, INT, SIGUSR1 or SIGUSR2,
opening the supervisor and copying. For a kernel thread or a zombie the menu opens its parent
and omits signals. **A
process's page** (`/processes/[pid]`, `process-page.tsx`; the old `?pid=` address redirects there):
the process uses the full width. A link back to Processes sits above the identity line (the
process as its product with its state in the corner, the PID to copy, its user, its supervisor with that
supervisor's mark as a link, uptime ticking, its parent, its threads, and its state and wait channel
at the end) with its logs as the one command where its owner keeps any (a zombie's parent before
them) and every signal in its `⋯`, Terminate, Kill and "with its children" last in the destructive
ink, each asking first: no destructive verb takes the command, and a process with no logs draws
only the menu. The [page views](../components/tabs-chips-segments.md#page-views) keep
the selection in `?tab=` — **Overview** (`process-overview.tsx`:
notices for an exit or a reused PID, a zombie, a kernel thread, a paused process, a binary or
library an upgrade replaced, descriptors near their limit, deleted files held open and a waiting
signal. The file warnings offer an explanation, and **Show the files** opens Files for deleted
files still taking up space. It selects **Deleted** and clears any previous search. Returning
from a folder restores the descriptor and filter for that PID and start time. The search stays
in memory because it can contain a private path. Live readings cover CPU, memory, disk and open files. A fifth,
Network, shows received plus sent once the server has measured the process
(`showsNetwork`), one line to a row, each line one height with every
figure whole (the address space is the Memory section's); memory a process holds on a GPU leads the Memory line's detail ("23.9 GB on the GPU",
only where it holds some) rather than a sixth line, which the five chart hues could not key apart,
and Open files ends on a meter against its limit; *Where it runs*, two lists side by side (`Neighbours`): what
supervises it and its parent, then what it started — copies of one program as one row —
its listening sockets and its open files, each row opening what it is; the command;
who it runs as and how it is scheduled; and its memory as one strip and a list that does not grow),
**Threads**, **Files** (descriptors by kind and the libraries it loaded), **Network**,
**Environment** (the container page's rows, `EnvironmentSection`, credentials hidden), **Limits and privileges** (its cgroup's
limits, every rlimit, capabilities, seccomp, and the signals it handles, ignores and holds),
**Control** (`process-views.tsx` shows the supervisor's actions, including explicit Restart and
Stop buttons for a unit or PM2 worker where permitted, every signal with what it will do to *this*
process from its signal masks and a switch to send it to its children too, the priority stepper
and the out-of-memory bias as five presets), and **Logs** (its supervisor's log through the
service logs). The page stops reading and says so when the process exits or its PID is reused.
Confirmations name the signal, process and PID and close if the process goes away. Only the
matching PM2 worker can supply its controls. Below `xl` the page scrolls as one pane. Below
48rem in the inspection table the same cells stack, keeping thread ID and state first, soft
and hard limits labelled and both endpoints and file targets readable without sideways scrolling.

PM2 uses a project's header layout for its identity line (whether it resurrects on
boot as the verdict beside its name, read against the saved list's own names so an application
started since the save turns it amber and offers **Save list**; the account, the Node every
application runs, the boot hook, the last save and separate application and worker counts as facts; **Start
application** as the line's one command and the daemon-wide save/reload/restart/stop in its menu;
several accounts as rows under it; what PM2 takes of the machine is the table's columns and the
memory in its foot — the band of bar readings that said it, `pm2-band.tsx` (removed), went with `BarReading`
in #722; the application filter its press set is the toolbar's Application menu now (`pm2-app-menu.tsx`, every application with its instance count, drawn as the Containers Project menu, Escape lets it go), and who is busiest is the toolbar's Order menu, most processor or most memory by each application's total, a cluster's instances together even on a tie, an application with nothing online last), state chips (online, stopped, errored) in the table's head that count and narrow, and a
table of every instance — crashing applications first, each drawn as its interpreter, its uptime
ticking, CPU and memory as figures in aligned columns (memory over the limit PM2 restarts it at,
where it has one), its restart count with unstable restarts in red, *not saved* where the saved
list lacks it, fixed columns from `xl` with the mode folded into the name line below `2xl`.
The footer shows the process count, total memory and refresh interval. A filter adds the number
of matching processes alongside the total.
Each row offers **Start** or **Reload** directly where permitted. Its menu holds Logs, Scale,
Reset restart counter, Restart, Stop, Flush logs and Delete from PM2 as applicable. Restart and
Stop confirm the worker by name, number and account. The row opens the application's own page.
A server without PM2, one where PM2 is installed and no daemon runs,
and a PM2 that does not answer each say so under PM2's mark with the next step
(`pm2-missing.tsx`, a `MissingThing` with the install line to copy). **An application's page** (`/processes/pm2/[app]`, `pm2-app-page.tsx`; the
name is the address, `?account=` only where two accounts run the same name, and the old `?app=`
address — an exact `account:id` or a bare name — redirects there). The application uses the full width, with a link
back to PM2 above the identity line (the application as its interpreter, its name and state, its script, fork
or cluster of n, restarts and unstable restarts, uptime ticking) with one command — Start where a
worker is down, otherwise Reload — and the rest in a menu. The
[page views](../components/tabs-chips-segments.md#page-views) keep the selection in `?tab=`
alongside the account when present — **Overview** (`pm2-app-overview.tsx`: notices where PM2 gave up, where
some workers are down and where a reboot would not bring it back; *Where it runs*, the process
page's two lists (`Neighbours`): the account's daemon and its boot hook (a missing one in amber),
then each worker as a process, the port they answer on, the log and the working directory; *What it
takes*, four reading lines — CPU and memory summed over its workers from the process table's read of
each PID, memory against the limit PM2 restarts a worker at, disk rates and restarts — that hold
their place while it is not running; the command; how PM2 runs it; and whether it comes back
after a reboot), **Instances** (a cluster only: each worker a one-line card that opens its
process's page, with its own verbs in its menu and Scale on the title line), **Logs** (the service
logs on each worker's `pm2:` source under the record's own facts — restarts, unstable restarts,
uptime — with an Around the last start window only where PM2 stamps its lines, and the server's
reason instead of a socket where the logs are outside the log roots), **Environment** (read from
the running process, credentials masked as on a process's page) and **Control** (every verb as a
row that says what it does, and the startup list). A verb pressed on the page reaches every worker
in turn through the per-process routes (`pm2-app-actions.tsx`); a worker's own verbs reach it
alone. Below `xl` the page is the one pane and scrolls as a whole. Dialogs: a scale dialog
(`pm2-scale-dialog.tsx`) that is a stepper over the workers, those to start outlined and those to
stop struck, with one per core a press away, opened from a row, the Instances view or the menu; and
a start-application dialog whose interpreter and mode are
cards with their marks and which shows the `pm2 start` command it will run, coloured. Services: the machine's identity line (systemd's version, the
active and boot-enabled counts and when it booted as facts, the failed count as the verdict that
narrows the table to them, Reload unit files and the shortcuts at its right end, and how many units
started, stopped, finished or failed in the last day since boot as a fact; the band of bar readings
that drew who was busiest and those changes, `procs/service-band.tsx` (removed), went with `BarReading` in
#722), then the table, whose head counts active, failed, starting and inactive as state chips and whose toolbar
has the startup chips and the Order menu (`busy-order-menu.tsx`: failed first, most processor, most memory, or recently changed, newest first, at every width, a unit with no reading last as the Containers table puts one; the rows hold their order under the pointer or focus, as every live list does); failed units first, each drawn as what it runs with how long it has been in
its state (up for, failed since and why, its restarts) and its CPU and memory as a figure beside a
bar, new units rising while existing units update state in place. The footer names the selected
order, counts units without a file and reports matching or omitted rows when the list is
filtered or capped. A row offers **Start** for an inactive or failed unit when
permitted. The menu opens Journal and holds the other actions, including **Restart** and **Stop**,
which confirm the unit by name. The row opens the unit's own page.

A service offers **Start** only when loaded, unmasked and inactive or failed. During an automatic
restart it names systemd's retry and the restart count. The inventory, Services and PM2 use their
compact rows when the fixed columns would leave too little space for a name, even at a desktop
window size. Starting a PM2 cluster and scaling one share the worker field. Start requires 2–128,
Scale takes 1–128 and opens with the count focused.

**A unit's page** (`/processes/services/[unit]`, `service-page.tsx`, with a redirect from the old
`?unit=` address). The unit uses the full width, with a link back to Services
above the identity line (the unit as what it runs with its state in the corner, its name to
copy, its description, who it runs as, whether it starts on boot, uptime ticking, its main PID as a
link to that process's page and its tasks, and at the end its state and its exposure score in its
tone, opening Limits and security). The header keeps Restart and Stop in its menu. Other actions
include Start, reload, clear failed, freeze or thaw, enable/disable, mask or unmask, reload unit
files when this one changed on disk, open its main process or unit file and copy its name. A side
list or compact picker selects the view stored in `?tab=`. On a phone, **View: Journal** switches
unit views. The separate **View** menu inside Journal holds the log display options, including
**Wrap**.

The unit views are **Overview** (`service-overview.tsx`: a failure, a restart loop, a mask, a unit file changed on
disk with Reload unit files, a frozen cgroup, a skipped condition and memory at its ceiling as
Notices, live CPU and memory use, task and restart counts or **Last run** with the full end
time and counters stacked on a phone, *Where it runs*, the process page's two lists
(`Neighbours`, `components/neighbours.tsx`) of what starts it — a timer or socket, the units it
needs with a down one first and in red, the targets that want it —
then its main process, its other processes by program, what it listens on and where it writes,
every row opening what it is; every command systemd runs for it, from ExecCondition to
ExecStopPost; how it runs — runs as, startup, type, restart policy and start limit, timeouts, how it
is stopped, watchdog, working and root directory, cgroup, unit file and overrides; and what it has
used since it started from its cgroup's counters), **Processes** (every process in its cgroup,
busiest first, the main one marked, each opening its page), **Journal** (the service logs on the
unit's journal with the **Runs** view — `unit-runs.tsx` over `lib/unit-runs.ts`: a week of the
manager's own lines about the unit, grouped by invocation into runs, how each ended, when, how long,
its exit, systemd's result, the restart count, CPU and peak memory, identical runs folded, a crash
loop said as a Notice, a run opening History on its own invocation — and sshd's unit refused to
anyone but an administrator in a Notice rather than a socket), **Dependencies**
(`service-views.tsx`: every unit it names under the question each answers — what starts it, what it
needs, what it starts, start order, what it cannot run with, reloads — each with its state from one
`systemctl show` of them all, a down requirement in red, a service opening its page and a timer its
schedule), **Unit file** (the file and each drop-in as systemd reads them, coloured as a unit file,
each opening in Files, with Reload unit files when they changed on disk. Its count is the number
of files successfully read. An unreadable file keeps its path, reason and retry, without Copy), **Environment** (its
`Environment=` in the container page's rows (`EnvironmentSection`), credentials hidden, then the files it reads, what it passes
through or removes, and a link to its main process's live environment), **Limits and security**
(`systemd-analyze security`'s exposure score and verdict in its tone, said with how many settings
would lower it, how many are in place and who it runs as in two sentences where four tiles stood
until 14 Dec 2026 (#724), then each setting most exposed first, then what its cgroup lets it use against what it uses and each process's limits) and
**Control** (every verb as a row that says what it does — now, and on boot — every signal sent
through `systemctl kill` with what it will do to its main process from that process's signal masks
and a switch for every process in it, and its memory, processor and task limits set through
`systemctl set-property` until the next boot or kept); below `xl` the page is the one pane and
scrolls as a whole. Reload unit files (`daemon-reload`) is also on the table's identity line.
On a touch screen, **Runs** and its refresh button each have a separate 44px target.
In **Environment → Also read**, each file and the main process have their own press target,
even when a path wraps across several lines.
The same controls appear in the journal views on the DNS and VPN pages.

Scheduled: the machine's identity line (its distribution as its mark, the account's jobs and how
many are disabled, timers armed, the system cron lines, and the server's zone when it is not the
browser's — the shared timeline uses the server's clock) shows what fires next across cron and
the timers, with the clock time on hover and a countdown that shows seconds in the final hour.
On phones with less than 16rem of header width, the schedule name wraps below **Next run** and
the countdown. Then **Next 24 hours** (`procs/schedule-band.tsx` over `lib/schedule.ts`): a chart of the next
24 hours an hour to a column, each schedule that runs in an hour one block in its kind's hue,
stacked, the hours named under the columns from Now. On narrow plots the labels closest to Now
can disappear while all 24 columns and their runs stay visible. A fixed line describes the day at
rest and reads out the hour or block pointed at. At large type a long explanation scrolls
within five lines. Schedule columns follow the available table width. Below 32rem a jobs or timers table puts the state and
actions below the name and keeps the column headings available to screen readers. The
scroll area allows at least 12rem before capping its height so the heading leaves room
for the jobs. Under the chart comes **Up next**, the
schedules in the order they run, each with its clock time, mark (inline beside the name on
phones when the program is known), name, schedule in words, kind and
countdown, six until Show all, pointing at a row lighting its blocks across the day; the kinds as
chips that count and narrow, and under the list what the chart cannot draw — work later in the week,
at boot only, switched off, and package cron lines left to systemd. A timer's later runs are read
off its calendar only where it has no random delay.

On a phone **Crontab account** opens a full screen. Choosing an account changes the jobs and
the forecast. Back returns to the same account. The weekday choice stays in the job form.

The account's cron table shows the
job (the program's mark, the note or program as its name, the command under it), the schedule in
words over its expression, and the next run as a countdown over its clock time, per-job
enable/disable/edit/remove and the enabled and disabled counted as chips, an empty crontab saying
what a job is for with Add a job; the timers as a table of the timer (its unit's product, its name
and what its unit says it is for), its schedule in words with any random delay, next and last run,
and its state, saying "off after a reboot" only where it is; the read-only **System cron files** as
one table grouped under a row per file, `/etc/crontab`'s worked example left out, `run-parts` lines
named Hourly, Daily, Weekly and Monthly scripts, and a line guarded on `/run/systemd/system` said to
be "left to systemd" with the timer that does its work; and a **Cron log** (the service logs on the
cron daemon's unit journal, else a cron file, else the journal's `CRON` lines, through the cron lens
with its sessions hidden as a chip and its runs and lost output counted on its chips). Every
schedule opens a page of its own (`procs/schedule-page.tsx`): `/processes/scheduled/cron/[id]`
for a cron line (the id is the account and the line, or "system", the file and the line; an edit
that adds or removes the note above a job moves its line, and the page replaces its address with the
saved job's, `replaceJobAt` in `lib/crontab.ts`), and
`/processes/scheduled/timers/[unit]` for a timer. Each page uses the shared detail frame with a link back to Scheduled.
Overview and Runs use the page view list or the compact View picker, with the choice kept in
`?tab=`. The header names the crontab or links the timer's service and counts down to the next
run. Disabled jobs, jobs left to systemd and stopped timers omit the countdown. **Overview**
(`procs/schedule-sheet.tsx`) gives the schedule in words above its expression, then its figures
and **When it runs**. The header holds the only countdown. The reading gives the exact date
and time, and up to five later runs sit beside a week of marks and daily counts.
A cron job uses its line's `CRON_TZ` for the upcoming runs and week, falling back to the server's
zone and then the browser's. The expression names its time zone. For a timer with random delay,
only the next reported start time is confirmed, even if the delay first appears in the unit's
details. Shading on the week shows the possible delay where
it can be drawn. Command and Details follow. **Runs** shows the cron log narrowed to the line's
command or the timer's service runs. A package line has Copy command as its only verb, and one left to systemd
says so first and links the timer. The sheets' old `?job=` and `?timer=` addresses lead to the
pages. Scheduled's line says the next run as its state and has Add job as its command. The job editor sheet asks what runs, then when — its frequency
a grid of toggles — over a preview of the schedule in words, its week and its next three runs

**Where there is no systemd** (a container, a host started by another init, or the dashboard's own
container without `/run/systemd`), the Services list, a unit's page and Scheduled's Timers draw
one screen (`procs/no-systemd.tsx` over `MissingThing`): the systemd logo, why, **Open Processes**
and the mount to copy. A unit's page is that screen whole, with no rail, whether the list answered
`available: false` or the unit's read answered `systemd_not_running`, and systemctl's own refusal
is behind *What the server said*; on Scheduled it is one block under Timers and the cron jobs
above it are drawn as usual

**Implementation:** processes layout and pages, `components/procs/` (`process-page.tsx`,
`process-overview.tsx`, `process-views.tsx`, `process-detail.tsx`,
`process-facts.ts`, `services.tsx`, `service-page.tsx`,
`service-overview.tsx`, `service-views.tsx`, `service-facts.ts`, `pm2-shared.ts`, `pm2-facts.ts`,
`pm2-app-page.tsx`, `pm2-app-overview.tsx`,
`pm2-app-views.tsx`, `pm2-app-actions.tsx`, `pm2-scale-dialog.tsx`, `pm2-start-dialog.tsx`,
`pm2-missing.tsx`, `unit-runs.tsx`, `units.ts`, `schedule-band.tsx`, `schedule-page.tsx`,
`schedule-data.ts`, `schedule-links.ts`, `schedule-sheet.tsx`,
`cron-job-parts.tsx`, `timer-parts.tsx`), `components/verbs.tsx`, `lib/cron.ts`, `lib/crontab.ts`, `lib/schedule.ts`,
`lib/unit-runs.ts` (`units.ts`, `pm2-shared.ts`, `pm2-facts.ts`, `process-facts.ts`,
`service-facts.ts` and these unit-tested); checked by `tests/browser/processes-ui.spec.ts`,
`tests/browser/pm2-application.spec.ts` and
`tests/browser/services-ui.spec.ts`. The PM2 spec checks horizontal overflow and icon button
names separately for each view at 390px and 1280px.

## `/system-users`

Host accounts, under the host's identity line (how many can sign in as its state, New account as its
command, Groups and Account defaults in its menu) and, only when there is something to change, a list
of findings each with where to change it. The line counts who reaches root — by sudo or by a group
that is root by another name (`docker`, `lxd`, `libvirt`, `disk`) — and its chip narrows the rows
to them (a picture of the ways to root stood here until 14 Dec 2026, issue #721). Under it every
account opens through `AccountCard`, the same `ChoiceRow` used on a group's Overview. The list
shows who can sign in and how (password, keys or the reason sign-in is blocked), how far each
reaches root (read from the sudoers files), and when each
last signed in. From `xl`, with at least 56rem in the list, those readings share a row
with the name. In narrower panes they sit under the account name and its menu.
With enlarged text allow the warnings and access routes to wrap. The account menu, the
shell choice and the Create account command keep their own targets. Root is in the list however the system-accounts chip is set, and
daemons are a shelf of their own drawn as their products. A row's checkbox selects it for lock,
disable, enable, end sessions and delete (one request at a time); its menu goes to that account's
terminal, files, settings and history. The page has its shape while it waits: the line, the findings
and the rows are drawn at the height the last read gave them.
Findings and the link to `/etc/skel` use the onward face of `TextLink`. On touch screens a finding
and its loading row both reserve at least 44px so adjacent links stay separate.
In the Security overview, Protection reserves that space for each layer in the table too.
On a landscape phone, pressing the lower edge of Firewall must still open Firewall.

The whole section is `system.admin`, reads included. An account without the role is shown a closed
door on every page of it (`read-state.tsx`) rather than controls that fail.

**Implementation:** `app/(dashboard)/system-users/page.tsx`, `components/system-users/account-card.tsx`,
`access.ts`, `marks.tsx` and `read-state.tsx`. `tests/browser/system-users.spec.ts` covers the section.

## `/system-users/user/[name]`

One account, on the shape a service's page has: a way back, its identity line (sign-in state beside
the name; a terminal as that account as the command, `/terminal?as=<name>`, which `/terminal` passes
on as `asUser`, or its files where it has no shell; Files, Disable or Enable, End sessions and a
delete that reads what would go first in the menu), and three
[page views](../components/tabs-chips-segments.md#page-views) with the selection in `?tab=`.
**Overview** lists the password controls and every SSH key together (set or generate a password,
require a change, lock, unlock only when there is a password behind the lock, remove; add a key
by paste, GitHub import or generation, with label, restrictions,
last use and a weak-key warning, and give it to other accounts); its routes to root with the file
each rule is in, its own sudo rule, and its groups; what it is running right now, drawn only when it
is running something. **Settings** groups Profile, Password rules and Limits in one centred
column under a floating save bar. Each form writes separately. Only a username change sets
`saveLast` on Profile. The bar saves edited password rules and limits under the current
username first. A refusal keeps the original address, the refused edits and the pending
Profile draft. The next Save retries only outstanding edits before renaming the account
and opening Settings at its new address. The settings fieldset stays disabled throughout
the writes, including the wait before a rename, so later input cannot change the request.

Limits belong to a UID. When both the account number and limits are edited, the Limits
form sets `held` before any write, even if the username is also changing. Restoring the
number or the edited limits releases Save. After a number change, the form waits for the
host to confirm the new number before allowing limit edits to be saved. Typing the old
number again during that wait cannot bypass it. A changed UID triggers a fresh limits
read even when the username and API path stay the same.
A disabled account's expiry is not offered and not sent, since an empty one is how an
account is enabled. **History**: sign-ins, refusals, sudo commands and dashboard changes on one line
of time, narrowed by chips; an account with nothing on record is drawn as itself with one sentence.
The account uses the full width with a link back to System users. A system account is read-only
until `Allow changes` is pressed.

Settings stays mounted across the account's views. The save bar's error button returns to
Settings and focuses the invalid field. Links, Search and the account's Terminal and Files
commands ask about unsaved forms, even from Overview. The same [page guard](../components/forms.md)
protects **Account defaults** and a group's membership, name and number. The group's
views share one draft.

Press an SSH key's name or **No label** to inspect its full fingerprint, source file when known,
weak-key warning and restrictions. The read-only details include source ranges, the forced command,
exact expiry when recorded and extra options, even for a key the page cannot edit. Copy and
permitted changes stay in the key's menu. **Revoke** confirms the fingerprint and account.
**Label and restrictions** opens on the key's label, account and fingerprint, since one key can open
several accounts. Closing it, or **Add key**, with something entered asks first.
**Give to other accounts** identifies the key and its source before the choices, marks root
access, and leaves only refused accounts selected after a partial copy. Each successful
recipient is disabled for the rest of that operation.

The account dialogs pair Cancel with the command and stay open during a write. Giving a key
and deleting an account begin with focus on Cancel. Deleting keeps the home by default.
Archiving and then removing the home remains separate from permanent removal, which
requires the exact account name. A shared account number keeps the home and running processes.

Under **Root access**, press a route's title to read the whole warning or the allowed commands
and sudoers path. The popover is read-only. **Leave group** and **Remove** stay separate.
Changing the password requirement and saving commands both write the entire managed sudo
rule. Each press reads the account and sudo rules again, bypassing remembered answers.
If the login, UID, managed rule IDs, level or command list changed, the operator must review
the new rule before trying again. An old command draft cannot replace the new list. A failed
API request stops the write. The client can only compare what the server reports. A host
read reported as an empty rule set looks like no grant, and the host can still change
between these reads and the separate write.

In the **Groups** editor, Escape clears a filled filter and keeps the unsaved memberships.
Escape on the empty filter closes the editor.

**Implementation:** `components/system-users/account-page.tsx` and the
`account-*.tsx` views

## `/system-users/new`

The **Account type** templates include the operator's own and the built-in ones. They form one
radio group with arrow-key navigation. From `xl`, with at least 55rem available, five
compact cards fit across. Otherwise they share one surface with a check on the chosen row. Built-in templates describe the initial
access, including what membership in the Docker group allows. Saved templates list their
groups or say **No extra groups**. The flow then asks
for the name, sign-in method, root access, groups and shell in one group, ending
in **Create account** with **Save as template** beside it. The column beside the form (`NewAccountSummary`; under it
when the cards stack) says what the answers add up to as a record: the way in, the account, how far it will
reach, so an account that could become root with nothing asked, or one nobody can sign in to, is
seen before **Create account**. An account nobody can sign in to has to be asked for by name. On a narrow phone the sign-in and
root access choices share space by label width and can wrap, so the last choice stays inside
the form and the SSH key field lines up with the username (`tests/browser/system-users.spec.ts`).

**Implementation:** `components/system-users/new-account.tsx`, `new-account-summary.tsx`

## `/system-users/groups`

The host's groups under an identity line that says how many reach root (a press narrows the rows to
those) with New group as its command. Each group is a one-line card: its mark, its name over its
number, what it hands over in its tone, and who is in it. Below `xl` or 57rem of list width,
what it hands over takes the line under the name and the members become a count. Groups that reach root come first and stay visible. **All** counts the groups
included by the system-groups switch against the total while private or system groups are hidden.
A row opens the group's page. `?group=<name>` lands there too. **New group** uses the
standard name prompt, checks the same name rule as account creation and opens Members
on success. A refused name stays in the prompt for correction.

**Implementation:** `app/(dashboard)/system-users/groups/page.tsx`, `components/system-users/groups.ts`,
`group-parts.tsx`

## `/system-users/groups/[name]`

One group, on the same shape as an account: its identity line (what it hands over as its state, its
number, how many are in it, whether a package made it), three views in the address and a
link back to Groups. All three views use the full width. **Overview** explains what group
membership grants through sudo or direct access to root. It lists the sudo rules with file and
line. The **Members** heading counts everyone. The first five account cards link to their pages
and mark those for whom this is the main group. The remaining count opens **Members**, where
accounts with this main group are labelled. Every other account has a switch, including existing
members missing from the account list. **Settings** holds the name, number and deletion action.
Changing the name or number of a package's group requires *Allow changes*. Groups the system
depends on keep those fields locked. The floating bar saves membership, name and number together.

**Implementation:** `components/system-users/group-page.tsx`, `group-parts.tsx` and `account-card.tsx`.

## `/system-users/defaults`

What an account is born under, as one centred column: New accounts (default shell, grace after a
password expires, what `/etc/skel` holds with a link to it) and Passwords (how long one lasts, how
soon it can change, the warning, the shortest allowed and how many kinds of character), each head
naming the file it writes; one floating save bar; and the operator's own templates, one line each.

**Implementation:** `app/(dashboard)/system-users/defaults/page.tsx`, `components/system-users/fields.ts`
and `form-parts.tsx` (the unit beside a field is shared with one account's settings).

## Docker prunes and the confirmation's working bar

Docker's volume and network prunes, the overview cleanup and the Images page's Reclaim (the same
cleanup, scoped to images) keep a named working bar and elapsed time in the footer of the active
confirmation. These routes still
return a final report rather than intermediate category progress. Compose confirmations can receive
the latest streamed output through the runner's optional output callback, shown on one line in that
footer; the page's full transcript remains available after the dialog settles. Nothing reconnects or
replays a Compose command to obtain progress. Reviewed DNS provisioning, apply and removal show the
reading in their confirmation. One-off network diagnostics, blocklist refreshes and the proxy request
tester run on the page and draw no working bar.

## Docker panels

**Docker** (`components/docker/`) is where the product's opinion about newcomers lives.

When a list has less than 16rem to work with, members and services grow to fit their names
with the actions above them. The image's containers and published ports stack their table
cells. On the Volumes identity the filter can shorten to *4 prunable volumes* and keeps
the full accessible label. Check the controls with 200% type in `docker-inventory.spec.ts`.

- `explain.tsx` is the teaching layer — `GLOSSARY` and `Definition` (a dotted term or a `?` on the
  shared `Explain` toggletip, which a tap opens); the note under a field is `FormNote` and the field is
  `Field` (`components/form.tsx`) — written for somebody who has never run a container and phrased around the decision
  rather than the mechanism. The rule it enforces is that **explanation is quiet**: a form that shouts
  every caveat is as unusable as one that explains nothing.
- Docker has no standalone create flow. Containers are deployed from `/deploy/new`, which owns images,
  Compose, templates and the rest of a workload's setup (see
  [`../deployments/implementation.md`](../../deployments/implementation.md)). The template list
  was removed on 2026-09-12 and the create form on 2026-09-15. `lib/docker-run.ts`, the lenient `docker run` parser that form used, is
  kept for its unit tests only and has no caller in a page.
- `use-compose-jobs.tsx` starts a stack or service command by POST once. The confirmation closes
  when the server accepts the job. `JobConsole` follows the job id, resuming after the last line
  on reconnect. The tab remembers only an id and checks it against the administrator's job list
  on return. A running command on that project takes precedence, including one started from the
  list or another tab. Recent reopens saved transcripts. A terminal result refreshes the stack,
  events, preview and history. Only a successful live Down takes the reader back to Stacks.
  The list holds the project's verbs while it runs. `run-console.tsx` still handles image builds,
  whose GET starts a command and must never be retried automatically.
- Docker pages display native state, usage, events and manually editable configuration. The attention
  list, per-container issue badges, advisory Configuration cards and anomaly/failure suggestion panels
  were removed in 0.7.5. `container-configuration.tsx` retains reviewed manual replacement (its Edit
  view); Compose configuration remains owned by its stack. No page polls the deleted advisory endpoints.
- The containers page (`app/(dashboard)/docker/containers/page.tsx`) is the engine's identity line
  and then the list, with no band over it and no frame round it (since 0.9.2; the containers band
  `containers-band.tsx` (removed) and the framed table `containers-table.tsx` (removed) went at the
  operator's request). A valid `?status=` selects the matching state on arrival and takes
  precedence over the remembered state. Changing or clearing it updates that parameter in
  place and keeps unrelated parameters. The session keeps the choice for the detail page's
  Back link. Invalid values fall back to the session. `container-toolbar.tsx` is what narrows it, in `ListToolbar`'s order: the search
  (a container's name, image, compose project or project name), and at the first line's end how
  many are shown while anything narrows them ("3 of 14 shown"; the identity line counts the rest),
  List or By project (only where there is more than one owner) and whether the readings are live,
  the count's room held from 42rem of toolbar width and the toggle drawn unpressable before the list where it had
  more than one owner when it last landed (`docker.containers.owners.many`, the browser's; not
  beside a list that could not be read), so the first line does not wrap under the list as it
  lands or narrows (a browser's first visit guesses, and so does the first after a server gains or
  loses its second owner: between about 800 and 940px the toolbar then moves a line, once);
  under it the state chips (**Filters** on a phone), the project menu (deployments, compose projects, the dashboard and
  containers with none, each with its count; a menu button with the chosen chip's face, not a
  toggle) and Clear (an action, not a pressed chip). Nothing under the list repeats the count, the
  order or the readings' pace. `container-list.tsx` is the list: a grid read as a table
  (`role="table"`, `row`, `columnheader` with `aria-sort` and the table's `SortButton`, `cell`)
  whose heading row holds to the top of the sheet as the page scrolls, every row on one template
  and bled 12px past its words for its wash, its chosen fill and the wash that stays while its `⋯`
  menu is open — the container as its project's mark (`ProjectMark`), the dashboard's, or its
  image's product, its name (the row's keyboard stop, `ROW_NAME`), and who it belongs to, or for a
  container of nobody's its image, as the short id `docker ps` prints where the image is only a
  digest; its state with a ticking uptime, or its latest restart loop in amber; its processor in
  cores ("idle" for nothing), with "of 2 cores" underneath where a limit is set and it is
  busy (the limit said at the figure's precision, "0.33" for one third), amber past 85% of it and
  red at it; its memory over its limit or "no limit"; its network from `2xl`; its first published
  port; and its verbs. A press anywhere in the box's column chooses the row, and a row's controls
  stop below the sticky heading when the keyboard reaches them going up. By project cuts it into its
  owners, each heading its rows with a link to the deployment or stack and how many are running,
  in a row whose one cell spans the columns (`h2` sections in the compact list). With one owner
  or without room for grouping the list stays flat. In the compact list
  the same readings are drawn down as words under the name ("1.9 of 2 cores", "412 MB of 512 MB"),
  omitting network below `sm`, and nothing is chosen. A choice
  made wider is let go of when the window narrows. Before the first list, a socket that errors or
  closes is answered once by `GET /docker/containers/`; where that fails too, `ErrorState` says
  "Could not read the containers" in the list's place with Try again, and no ghost rows or "Reading
  the containers…" wait under it. A Refresh that succeeds clears a standing socket error. Once a
  list has come the feed is read as the overview reads it (`useFeedDropped`): a running row's dot
  breathes only while frames arrive, and the toolbar says *Not updating* in place of Live once the
  socket has been down a moment, or open and silent past the feed's own pace (`lib/feed-pace.ts`).
  `container-bulk.tsx` (`useContainerChoice`) enables choosing in the wide table: a box on every row, one for
  everything shown and one per group, and a `FloatingBar` while any are chosen with Start, Restart,
  Stop and Remove, each saying how many it reaches, the same verbs in the palette's This page group,
  and a note naming the verbs that skip the dashboard's own containers when one is chosen, and which
  they are ("The dashboard's own containers, its ingress and its updater are skipped by Remove";
  past three kinds the rest are counted). A new search, state or project lets go of the choice, so a
  verb never reaches a container the list has stopped drawing; List or By project does not. All but
  Start confirm with the names, and Stop and Remove also name the deployments among them, linked,
  since stopped at Docker's level a deployment reads as down rather than stopped on purpose (its own
  page stops it and says so; a pull request's preview, which that page cannot stop, is closed from
  its pull request). The calls go through `useContainerControl`'s `actMany`, four at a time. Each
  spends the account's destructive budget (`destrLim`: ten at once and one every two seconds after,
  shared with every tab and key), so a 429 is waited out for the `Retry-After` it names, with some
  random on top, and sent again, for up to five minutes a call; from the first refusal the rest go
  one at a time, until three calls in a row go through unrefused (calls slow enough for the refill
  to keep up) and the four lanes open again. A Stop over forty containers takes a minute or two, and
  the bar and the dialog say how many have gone through ("12 of 40 stopped"); the bar's live words
  say only that the run started, and the toast its end. While it runs the bar takes no second press
  and no Clear, the palette has none of its verbs, and the page's Escape, in the search too, lets
  nothing go; a search or a filter changed by hand while it runs is a new list, and lets go of the
  choice, its failures included. One toast says how it went: the failures by name, three and then
  "and N more", with the reason, or "for different reasons" and the first two.
  The run lets go of everything it was started on but what failed, which stays chosen to be tried
  again, including chosen containers its verb did not reach (Start over running and stopped ones),
  so a second verb is chosen for afresh; boxes ticked while it ran stay ticked. When the bar closes,
  or a run ends with it still up, and the keyboard is on nothing (it was on the bar, or on the
  palette or a dialog whose opener has gone), the keyboard goes to the bar's verb again if
  something failed, else to the first chosen container still listed, by its name, or after a Remove
  to the box that chooses everything shown; where the list has gone, then or when the socket's next
  frame empties it, to the empty state's action, the search, or the page's first control.
  `containers.ts` (unit-tested) holds what the rows say: the five buckets the state chips count
  (failing, starting, running, paused, stopped — failing being a restart loop, a dead container, a
  failed health check, a crash exit or an exit the event log says the OOM killer caused, since
  `docker stop` also leaves 137), the exit words, the sort, the network rate from two frames of
  Docker's cumulative counters, and who owns a container (`ownerKey`, `ownerOf`, which the list
  reads through `use-container-owners.ts`). A deployment is read from the
  `io.just-dashboard.environment-id` its release stamps, taken only on
  a container the runtime named for that environment (`jd-e<id>-…`, the compose project `jd-e<id>`,
  `jd-preview-e<id>-…`), because a container inherits its image's labels; production is named from
  the fleet, and staging and previews by their project and which one they are, from
  `/deploy/{id}/environments` (for an id whose containers are no preview's) and
  `/deploy/{id}/previews` (for one whose containers carry `io.just-dashboard.preview`), read for the
  ids the fleet does not name (`use-other-environments.ts`, the walk in `environment-walk.ts`): two
  at a time, twenty and then a three-second pause, each project asked about an id once in the tab
  (an id every project has answered for is asked of nobody until a project the tab has not asked
  joins the fleet), and a read that failed on the way asked again a minute later, then two, four and
  eight, and not again in the tab after five in a row; a read refused because the session ended (a
  401) teaches nothing, and a sign-out ends the walk and forgets what it learnt; a name found is
  drawn with the project's summary as the fleet has it now. A reader Deploy refuses keeps the
  compose name or "Environment N". The dashboard's own (`dashboardProjects`) are the compose project
  `just-dashboard`, the project of any container labelled `io.just-dashboard.role=dashboard` (the
  shipped compose file labels its three services, so a dashboard under another project name, or
  whose image tag has moved on since a pull, is recognised), and the project of a compose service
  `backend` on the image `just-dashboard-backend` at any registry, tag or digest (the backend's
  `findSelf` rule, matched by the repository's name, since the deployment runtime tags every image
  it builds `just-dashboard/deployment-…`), and the project of any container the server says is the
  dashboard's (`own` on the containers list and its feed, since 10 Dec 2026), which knows it by the
  data directory its backend mounts where nothing else listed says so; a deployment's containers are
  never the dashboard's, whatever they carry or run. Its own are also the containers the backend starts with Docker itself,
  of no project (`dashboard-parts.ts`, unit-tested for each kind against the backend's source), told
  by their label or their name, either enough. The siblings that change the dashboard,
  `just-dashboard-updater`, `just-dashboard-reconfigure` and `just-dashboard-uninstall` (labelled
  `com.just-dashboard.role`), are in no bulk verb at all: stopped or removed one leaves an update or
  a change of settings half applied, and one stopped mid-run, started again, runs its job again from
  the start (a finished one, a failed updater kept for its logs, refuses at once). What it runs for
  its features is left out of Stop, Restart and Remove, and Start takes it:
  - the ingress (`just-dashboard-ingress`, `com.just-dashboard.ingress=true`) and the tailnet gate
    (`just-dashboard-tailnet`, `com.just-dashboard.tailnet-gate=true`);
  - the Cloudflare connector (`just-dashboard-cloudflared`, `io.justdashboard.cloudflare-tunnel`);
  - remote desktop's engine and stream (`just-dashboard-remote-desktop` and `-remote-stream`,
    `io.justdashboard.remote-desktop=engine` and `=stream`);
  - a DNS server it provisioned (`jd-dns-…`, `io.justdashboard.dns.owner`);
  - a database's connection pooler, by `io.just-dashboard.database-pooler` alone (its name is the
    database's with `-pgbouncer` after it, which anyone may call a container);
  - the jobs, there while one runs or left by a dashboard that stopped in it: an image scan
    (`jd-image-scan-…`, `io.just-dashboard.image-scan`), a build's planner (`jd-railpack-prepare-…`,
    `io.just-dashboard.railpack`) and networked builder (`buildx_buildkit_jd-build-…`), a seed
    helper (`io.just-dashboard.seed`), a backup's check (`jd-restore-<id>-…`,
    `io.just-dashboard.restore-check`), an archive's helper (`io.just-dashboard.pitr.role=run`) and
    a major upgrade's (`io.just-dashboard.database-upgrade`).

  A database it provisioned, a point-in-time copy and a template's or a media stack's containers are
  the operator's. All of the dashboard's is one owner, "Just Dashboard" (`isDashboards`; one key
  whatever its project is called, the group's link its project's page), and the overview's cards
  draw the dashboard's mark by the same rule. A wrong guess only leaves a container out of the bulk
  verbs and draws it under the dashboard. The identity line's project count leaves them out, and the
  Stacks pages draw its project as the dashboard too (`isDashboardStack`). Else a container is its
  compose project's, or nobody's.
  `containers.ts` also holds the owners in order and the list grouped by them, the restart loops in
  words (`restartLoops`: said on a row only while the loop ended in the last ten minutes, and never
  for a loop of restarts sent through Docker, each exit within thirty seconds of its own `kill`,
  whatever signal the image stops with, the backend's event store's 30 s window; a stop that takes
  longer than that reads as a crash, there too), what a bulk verb reaches
  (`bulkPlan`: Start what is stopped but not dead or being removed, Stop and Restart what runs,
  Remove anything not already being removed, the dashboard's own left out of the last three and its
  siblings out of all four), and the toast's words.
- `tabs.tsx` gives selection, hover and focus three different mechanisms. They had two: the accent
  outline meant both "this filter is on" and "the keyboard is here", so a keyboard user could not tell
  which filters were applied and tabbing looked like the selection moving.
- `exposure.tsx` shows a count for additional published ports. The count opens a popover where
  each binding keeps its link, scope details or tailnet sharing controls. The popover shows a
  linked port's scope and binding inline. Focusing the link opens no second preview, so one
  Escape returns to the count even after a pause.
- `container-cells.tsx` holds the three cells that were saying something other than what they meant:
  memory against an explicit container limit, CPU with its denominator stated (Docker counts one core
  as 100%), and Docker's runtime state. The security finding underneath that state was removed.
- `docker-identity.tsx` is the line the overview, Containers, Stacks, Images, Volumes, Networks and
  Events open on: Docker's mark, "Docker" and its version, the page's verdict beside the name, the
  server among the facts and the page's one command, in `IdentityHeader`'s project layout. Its
  facts are one line at every width (`oneLine`): Docker's version, driver and image count land
  after the list, and at a tablet's width the last of them wrapped the line and moved the page
  down, so what has no room is left off whole from the end, a fact is never wrapped inside itself
  (one wider than the line is cut at its end), and a page writes its facts in the order they
  matter (Containers: Docker's version, what runs, projects, images, health checks, the driver
  last). The server stands after Docker's version from `lg` (first on the overview, which has no
  version fact); below it, with the sidebar a column, a cloud host's name took the room first and
  how many containers run was what went, so there it is drawn last (`order`) and is the first to
  go, and keeps its dot where it is written first (`Fact`'s `dotted`). The item pages (a
  container's, an image's and the rest) open on `IdentityHeader` itself and keep their wrapping
  facts. Images, Volumes and Networks hold nothing in the facts before their list: the line is one
  line whatever it holds, and a fact that held it open drew a stray dot.
- `overview-containers.tsx`, `overview-activity.tsx` and `overview.ts` are the overview's. The
  containers' cards read the containers socket, so each card's memory and processor move with every
  frame; `overview.ts` (unit-tested) holds their order (what is failing, then what is starting, then
  the running by memory, kept across frames until one clearly passes the one above, through
  `settleOrder`), what they hold together, and the line under each card's state word, which does not
  say twice what the word says. Below 16rem of card width, names and status can wrap and the
  processor reading stays on the container page. A container is *failing* as `containers.ts` reads it for the
  Containers page, with the event log telling a kill for memory from a stop, so the overview's verdict,
  its cards and the table the verdict opens count the same containers. `overview.ts` also holds
  Activity's words. Each container has one entry, with a stop's kill, die and stop shown as one stop
  and an OOM kill folded into the exit it caused. Below 16rem the event and time move below the
  container name and image so both can wrap. The overview drew a band of bars
  (`container-band.tsx` (removed)) and the engine as a `WireFlow` (removed) picture
  (`engine-picture.tsx` (removed)) until 0.9.2,
  and a table of every container until 0.8.7; that table is `/docker/containers` only.
- `cleanup.tsx` and `stack-preview.tsx` are the two "before you press it" panels: what each category of
  removable object costs, and what a compose deploy is expected to change — including the sentence about
  volumes, stated whether or not any are affected. The expandable preview on Compose opens on that decision as one sentence (*Deploy will recreate 2 services and create 1*), with
  what it is read against and the volumes on one line under it and what it cannot know behind a `?`,
  and lists the services as a framed table of one row height, most consequential first: the change,
  why (the keys that changed as tags, the server's reason where there are none), the image and the
  tag it moves to, and what the service is doing now; a phone reads them as a list of one item height.
  The bar of the services in the colour of what happens to each is gone (it drew the table's first
  column again). The file's diff is grouped by the service each hunk changes (`stack-diff.tsx`, the
  same view the compose editor's review and the history use), above the volumes, each kept or
  destroyed; a stack started from several files shows each file that changed under its name, the
  count over the panel every file's. Deploy and a fresh read sit on the Deploy preview heading, and Deploy only where deploying would
  change something. A cleanup category is one line — name, size, count, in
  fixed columns — with the cost sentence and the example names behind its `?`. It used to be a block
  whose height depended on how far the cost sentence wrapped and whether that category had examples, so
  the six rows came out at three different heights and the size and count, top-aligned against the
  tallest, never lined up with each other; four of the six were "Nothing in this category" at half
  opacity and were the tallest thing on screen.

Panel headers carry no icon plot. A tinted square in front of every title is chrome repeated once per
panel, and on a page that is eight stacked panels it reads as a column of brand marks rather than as
eight headings. It started here and now holds product-wide — the prop is gone from `PanelHeader`,
`Modal`, `SidePanel` and `Section`, and the title sits at `text-title` instead
(`docs/internal/frontend/design-system.md` §14). The `?` stays: it is the one mark on those headers
that does something.
- The Images page is `app/(dashboard)/docker/images/page.tsx` over `images-page.tsx`, drawn as the
  Containers page is since 0.9.22 (no band, no frame): Docker's identity line (how many images, the
  layers' size, how many are in use and untagged; the registry's verdict narrowing the list to what
  has an update; Pull as its command and Build behind the menu), then the list, which is the page.
  In **Build an image**, the base image and cache switches keep separate touch targets when
  the options wrap onto two lines.
  `image-toolbar.tsx` holds the search, the count shown, when the registries were last asked with
  Check now, and Reclaim. The count and registry time keep their own phone line while Reclaim
  loads. Below are the use chips (**Filters** on a phone) (In use; Not in use and Untagged while there is one)
  and a Registry menu of the answers with their counts (drawn while the list is read, while an
  answer is chosen and while any has a count: a registry is asked only about the tags containers
  use, so with none it has nothing to narrow; until it answers, an image in use reads as Not
  checked or Built here, so the menu stands while the answers are read). `image-list.tsx` is a
  grid read as a table whose heading holds to the top of the sheet and sorts by any column (size,
  largest first, by default; the order is a heading and a direction, and an older stored word is
  read as its heading),
  on hairlines with no frame. A row is a box in the wide table (`image-bulk.tsx`), the image as its product
  with its reference, short id, stamped release and other tags; the containers made from it by name
  over how many run; the registry's answer over where it comes from ("no registry" for one built
  here); its age; its size, with "reclaimable" under it where nothing uses it; and Pull, Remove and
  the menu. In the compact list the same row is drawn down with its verbs in the menu. Reclaim
  (`image-reclaim.tsx`) names what it gives back and opens the overview's cleanup decision scoped to
  this page (`CategoryRow` and `runCleanup` from `cleanup.tsx` over `/docker/cleanup/preview` and
  `POST /docker/cleanup`): unused images, untagged images and the build cache chosen, stopped
  containers offered, volumes and networks left to the overview and the Volumes page, the preview
  read again as it opens. What a choice reaches is `cleanupReach` in `images.ts`, shared with the
  overview's cleanup: the unused images take the untagged with them (one `image prune -a`), drawn
  chosen and held, and stopped containers chosen with them take the images they were made from,
  since `RunCleanup` removes the containers first (the overview's confirm says so in a sentence);
  chosen with the untagged and not the unused, they take any untagged image only they used, which
  the preview cannot count, so that is said under the row's `?` and in the confirm alone.
  `cleanupAside` gives each row those words beside its name and the sentence for its `?`
  (`CategoryRow`'s `aside`). On a phone the review keeps the item count and reclaimable
  size together under each full category name. Reclaim focuses the review body
  before any checkbox or button. A partial result keeps the review open with errors and only
  the failed operations selected. `reclaimFailures` follows the order of `RunCleanup` when
  a report omits its kind. A removed tag can free zero bytes, so the result checks both the
  items removed and the measured space before reporting that nothing was removed.
  **Tag** and **Create volume** use `PromptDialog`, retaining the image's suggested second name
  and the volume naming rules. Both keep refusals by the field. Build checks its result
  name with the same `tagError` as Tag. Pull keeps the reference and the registry’s
  progress together while the request runs. The bar of
  chosen images pulls what a registry gave, one at a time over its own pull socket and with no
  confirmation, and removes what nothing uses, named first and paced through the destructive budget
  (`deleteImage` in `image-actions.tsx`, shared with the row's Remove); it says what each verb
  skips. Bulk Pull waits for the current tags. `useImageRemoval` waits for both the images and
  containers to answer. Either list can exclude an image while the other is still loading.
  A missing image or one taken into use stays out of that confirmation even if it becomes
  available again.
  The pure parts — a reference split as a registry reads it, one registry answer per image,
  the list's filters and order, the bulk plan, Reclaim's kinds and total, a pull's stream folded by
  layer, a history line read as its instruction (under the shell the SHELL steps before it set),
  and an image's address — are in `images.ts` (unit-tested).
  An image's own page is `app/(dashboard)/docker/images/[id]/page.tsx` over `image-page.tsx`
  (the identity line, the tabs, the address, Check), `image-overview.tsx` (Source, Containers,
  Largest layers), `image-layers.tsx` (the steps and the picked one, a workbench) and
  `image-configuration.tsx` (centred settings with an expandable Docker inspect section over
  `GET /docker/images/<id>/raw`), with what they decide apart from how they draw it — the steps'
  shares and order, the filter, the step it opens on, a step's credentials masked (`maskSteps`),
  the source's answer, the labels' split and the settings read from the inspect document — in
  `image-page-model.ts` (unit-tested). The verbs of an
  image and the Pull and Tag dialogs they open are declared once in `image-actions.tsx` for the row
  and the page, and `image-marks.tsx` holds the marks both draw an image with. The address names an
  image by the hex of its id: unique, stable while the image exists, and in need of no escaping; a
  reference escaped into one segment is resolved by the API and replaced. The list, the registry
  answers and the containers are keyed polls (`/docker/images/`, `/docker/images/updates`,
  `/docker/containers/`), so an image's page reads the registry's answers the list last read.
  The status, timestamp and reason use the same registry answer across all the image's names
  (`registryAnswer` in `images.ts`). A failed image refresh leaves the last reading visible
  with a retry strip unless Docker reports that the image is gone.
  The pull socket is enabled only while a pull is in flight: the server closes it when the pull
  ends, and `useSocket` reconnects whatever is still enabled, so a finished pull used to open a new
  one about once a second until the page was left. Tag names the same image again, so the copy a
  container runs can keep a name across the next pull of its tag. Removing an image with more than
  one name sends `force=true`, because Docker refuses an id two names point at; it is forced only
  after the image is read again and nothing uses it, since a forced removal also takes an image a
  stopped container was made from; the server refuses a forced removal itself (409 `in_use`) while
  any container, running or not, was made from the image. A pull from an image's page follows the
  tag to the image it points at afterwards.
- `stacks-tab.tsx` is the Stacks page, drawn as the Containers page is since 0.9.22 (no band, no
  frame): Docker's identity line (stacks running, declared services up, ports published, the
  failing verdict at its end narrowing the list, Create stack as its command), then the list, which
  is the page. **Create stack** checks the same 64-character name limit and allowed characters
  as `validStackName`. It explains the default location of the starter Compose file beside
  the optional directory field. Creation leaves the stack stopped.
  `stack-toolbar.tsx` holds the search (a stack, a service or an image), the count
  shown, Live or Not updating, the state chips (Running, Failing in red, Stopped, Not deployed,
  in **Filters** on a phone) and,
  while there is more than one kind, a Kind menu (Deployments, Compose projects, This dashboard).
  Who owns a stack is known from the containers socket's first frame, so a remembered kind is held,
  the list in its ghosts until that frame, the feed's drop or six seconds (`OWNERS_WAIT_MS`).
  `stack-list.tsx` is a grid read as a table whose heading holds to the top of the sheet, on
  hairlines with no frame. A row is: a box in the wide table (`stack-bulk.tsx`); the stack's marks and
  name, a deployment's stack named by its project from the fleet with "Deployment · jd-e…" under
  it and the dashboard's own as "This dashboard"; its state with what is wrong named (the failing
  service and what it did, the services down, how long it has been up, when it stopped or
  finished, never deployed, and nothing under the state word where Docker gave no time to say);
  its services' strip with how many of the declared are up and the orphans apart; its
  summed cores and memory with its share of the host; from `2xl` its network rates and ports; then
  its verbs (`stack-actions.tsx`) — Deploy, Restart and Stop inline, and a menu of Open, Logs,
  Compose file, Files, Open a shell here, Pull & redeploy and Stop & remove stack, the last with the
  stack's name typed (the compose project's, where a deployment's row says its project's). Deploy
  stands on a row that is not wholly up or has a service failing, as a bulk Deploy reaches it (a
  finished stack, wholly done, keeps it in the menu); while
  a command runs on a stack its compose verbs stay drawn but cannot be pressed, and a bulk run that
  reaches it counts it as failed. A leftover container never makes a stack Failing; its row counts
  it apart. The dashboard's own stack has no compose verbs on its row, and the server refuses
  them on it (`409 own_stack`) for any caller that sends one. In the compact list the rows
  show one mark, the name and owner with a single actions menu beside them, then the state, a
  line of figures (the orphans apart) and the ports, and nothing is chosen. It sorts by name, state,
  CPU and memory (the services' strip is not a sort), and a stack
  with nothing running has no figures and goes last either way; by default failing comes first,
  then running, stopped and never deployed, each by name. Chosen stacks are deployed, restarted or
  stopped together from a bar at the foot, three at a time through the destructive budget (a
  refusal is waited out); the dashboard's own stack and the read-only ones cannot be chosen, and
  there is no bulk Stop & remove, which takes each stack's name typed. A write leaves the kind
  filter, selection and open dialog in place while the list refreshes. Compose commands wait for
  both the stack list and running jobs. On the list and the stack page, the first fact in the
  header explains a slow or failed check after half a second, even on a return to a remembered
  list. The commands themselves wait immediately. The header says this more briefly on a
  phone. A check never moves the rows below it. The buttons and menus carry the full reason.
  Selections and confirmations identify the Compose project
  by its name, working directory and ordered configuration files. A replacement project cannot
  inherit a typed name. Bulk confirmations recheck the original targets, and after a partial
  failure the bar keeps the failed stacks selected. The joins, buckets, owners,
  sort and bulk plan are pure (`stack-readings.ts`, unit-tested).
- On a stack's own page the daily actions for a service sit inline, with the rest behind one
  overflow menu. A confirmation for a stack or service waits for the current jobs, checks that
  the same project still owns the name and stays disabled while another command runs.
  The stack itself keeps Deploy and its menu on the identity line. The Overview
  shows a table from 48rem of content width after navigation, adding a ports column at 64rem.
  Published ports are always in Ports. A declared service without a container reads **Not created**
  with *Compose only* underneath and **Create** when permitted. The button stays visible
  but disabled while a command runs or Docker checks for jobs. Its description explains
  when the check fails, and a successful idle reading enables it again.
  Below 48rem each service's readings sit below its name. `stack-detail.spec.ts` checks the
  list at 820px and the table at 1280, 1366, 1440 and 1680px window widths. The deploy preview
  has a framed table of services and deployment history sits beside the selected record.
- `stack-detail.tsx` is a stack as the application it is. It opens on the stack's identity line — its
  services' products as its mark, or, for a deployment's stack, the project's mark and name with
  *Deployment* (or *Preview*) linking to the project and the compose name after it, as the Stacks
  list names it (`stackOwnerOf`, once the fleet answers); *Read-only*, with the reason on hover, where
  nothing here can act on it (no compose file reachable, a reader below administrator, or the
  dashboard's own stack — by the server's `own` where the listing alone cannot tell, as on the list
  and in the palette — which its updater moves and which stopped from here could not be started
  again from here, so it keeps only *Open a shell here*, as the Stacks list holds it, its Compose view
  reads its file without Save or Restore, and its mark is the dashboard's from the first read); the
  directory and its checkout (uncommitted changes, how far behind, a link to the Git page); the
  compose file only when compose would not find it by itself; *named X in its file* where the
  folder's file gives the project another name than the one it runs as (the hover says compose run
  there without `-p` starts a second copy); and how many of its services run only
  while some do not, a scaled service counted once, against its services even where the server, with
  no file to read, counts containers. The verdict (*1 service failing*, *1 not created*,
  *All 5 running*) counts a scaled service once, giving priority to a failing or starting
  replica. Press a warning to filter to those services and scroll the result into view. Paused
  services have their own verdict. The stack, its routes, networks and recent events each offer a
  retry after a failed read. A failed refresh keeps the last reading with *Not updating*.
  Overview (`stack-overview.tsx`) starts with the services (`stack-services-table.tsx`) fed by the
  containers socket — the service as its image's product, the name the button that opens its
  container, its state read with the event log (out of memory, crashed or stopped by the exit status
  and whether a stop was asked for, a restart loop counted, a job that exited 0 on its own
  *Finished*) and how long it has been in it, its current processor use as a percentage of one core,
  memory against its limit and its published ports (a run of them said once, *8000–8100*, an IPv6
  address in brackets), one row a replica of a scaled service (*web #2*); on a phone a row is one
  height, its state and its figures on one line each running on under its verbs, which stand beside
  the name only, and the figures cut at the row's edge rather than wrapped (each port is the Ports
  table's too), under state chips drawn only while the services are in more than one state, which
  scroll on a phone on a line of their own with the count beside them; each row carries the
  compose verbs for its service (`stack-service-verbs.tsx`: Start, Restart and Stop inline, Recreate
  and Redeploy in its menu with Logs and Shell, each confirmed in one sentence and its command, held
  with a reason while a command runs or the current jobs cannot be confirmed). Then *Resources*,
  two reading lines: the stack's processor
  against the server's cores and its memory as a share of the server, each naming the heaviest
  service, left out while nothing runs and back when something starts. Meters show measured shares
  of the host. Memory can be read while CPU still waits for its
  second sample. A lost socket clears live readings and lets the stack poll supply service states
  until the inventory returns. Two framed tables follow (`stack-reach.tsx`). Ports traces each way
  in through the proxy and the firewall by `GET /docker/stacks/{name}/routes` (a port on every
  interface amber, Trace for an administrator). On phones each port's reach, proxy and firewall
  verdict run under the address. Networks gives each network's driver, *internal* flag and
  services. A service on the server's own network is a warning line under them.
  Last, *Recent* (`stack-recent.tsx`), the last six changes from `/docker/events?stack=` with *All
  events* into the Logs view, each named by the row it happened to (a replica's crash is *web #2*'s
  and opens that replica, `rowChanges`), drawn only when there is one, where its arrival moves
  nothing. The Networks table, the host-network line and Recent are drawn once the containers socket
  and the ports' routes have answered (or five seconds have passed, or the socket closed without a
  frame), since the networks are read off the socket and the routes add the Ports table's firewall
  and proxy lines under it. A stack
  with nothing created is one sentence over its services' products and Deploy; one whose file does
  not parse says so and opens the file. The band (`StackUsageBand`, `BarReading`, since removed) and
  the wiring picture (`StackMap`, no illustrations) are gone. The joins and words are
  `stack-service-readings.ts`, unit-tested. Every other view names a service the
  same way — its lane, its product, its name (`ServiceLabel`):
  - the Compose tab (`stack-compose-tab.tsx`) opens on the filename, its status and actions above
    the editor. Deploy preview and Deployment history expand below it, one at a time. The editor
    stays mounted. `?tab=preview` and `?tab=history` open and scroll to the corresponding section.
  - the deploy preview (`stack-preview.tsx`, above), which reads the file on disk and says so on its
    second line while the editor holds an unsaved edit. Preview reads again on opening and
    when a pending save finishes. With a draft, Deploy from any view asks before running the saved
    file. On narrow screens the service's change opens its explanation on a press.
  - the compose file (`stack-compose.tsx`), editable in place with an outline beside it that can be
    widened to 45% of the tool (a `PaneBar` of File and Outline below 696px of tool width) — each section
    and the names under it a press from their line, each service with its live state — a state that
    says whether the screen is the disk and whether compose took it, a status line that says where the
    cursor is in the stack's terms (*services · api*), Ctrl+S, and a review of an unsaved edit as a diff
    against the file on disk. An edit survives a look at another view (kept in memory, never written
    down because a compose file holds passwords). Reload asks first even in another stack view.
    Discard asks before replacing a draft. Discard and Restore clear the old validation result.
    Validation jumps to the line Compose names in the draft, ignoring line numbers in other
    files. The answer takes priority over *Unsaved changes* and appears above the file on phones.
    A file changed on disk keeps the draft with *Review current file*. Saving says
    *Saved. Not deployed yet.* and puts Deploy beside the filename. A stack with no compose file here
    says so.
  - the stack's directory (`stack-files.tsx`, `StackFilesTab`), a workbench: the Files manager
    itself held inside the directory (`FileManager` with a `scope`, as a container's Storage tab), so
    drag and drop, uploads, rename, the Trash with Undo, the editor and viewer and quick-open all work
    there, with crumbs that start at the directory and a way up that stops at it. The embedded
    [Files manager](workspace.md#files) fits its columns to the space left by the stack page.
    When Reads and the folder fit together but the inspector would crowd the listing,
    **Show the details** opens a drawer that includes the full path.
    Below 680px the bar offers Reads, Folder and Details. The side column lists what compose reads
    (`stack-file-reads.ts` over `stack-file-roles.ts`), starting with the directory, the compose
    file, its `.env`, then each build context and Dockerfile, env file, bind mount, `configs`/`secrets`
    file, `include:` and `extends.file`, one two-line row each with the services that read it in their
    lanes' ink, git's word for a change and *Missing* where it is not on disk (red for what compose
    cannot build, start or read without, amber for a mount Docker creates empty). Details gives
    the path and the consequence on touch and keyboard. The directory and compose file appear
    first. A path check that takes over five seconds reads *Unknown* and retries on the next
    15-second poll. Failed file and directory reads offer a retry. A press on a folder lists it
    and a press on a file selects it in its folder. *Outside the directory* groups external paths,
    each allowed mount a root of its own. *Set at runtime* groups paths containing `${VAR}` or `~`.
    Those and paths outside `JD_FILE_ROOTS` stay closed with the reason in Details. The compose
    file always opens in Compose (`scope.onOpenFile`) to keep its checks and draft handling.
  - the deployment history (`stack-history.tsx`) has a rail of records, resizable up to 45%
    of the tool, and the selected record beside it (a `PaneBar` of Deployments and
    Record below 696px) — who did what from which commit, whether its images are still here, how its
    file differs from the one on disk now, the digests running just before, and *Restore*, which puts
    that file into File as a draft opened on its diff — asking first where it would replace an unsaved
    edit, and held against the file on disk it was made over, as an edit is. The strip of time in each file's colour is gone
    (0.9.22): the rail's hashes say when the file changed. A record made from outside the roots says
    its file is withheld. In a single pane, opening a record moves focus to its back arrow.
    The arrow and a supported phone Back gesture return to the selected deployment.
    `usePhonePaneBack` follows the arrow's visibility as records load and the phone rotates.
    With both panes visible, Back belongs to the browser and focus stays on the rail.
  - its logs as a workbench (`stack-logs.tsx` → `StackLogsTab`, 0.9.22), the container's own
    (`docker-logs-workbench.tsx`, `DockerLogsWorkbench`): **Output** and **Events** on one strip, Events
    counting the hour's disruptions in amber. Output's source picker is **All services**
    (`stack:<name>`: every container merged by time, exited ones included, each line under its service
    in that service's lane colour), then each service that has a container on its own, a scaled
    service once by its compose name
    (`stack:<name>/<service>`: its replicas and the one a redeploy left, read through its own image's
    lens, so History keeps working across a recreate; its lines drop the service column), then the
    Docker daemon. A service that wrote errors in the last hour says how many beside its name in the
    list (`ServiceLogSource.errors`, one search of the stack faceted by service each minute), never in
    the trigger. Events is `ContainerEvents` over the project, each row named by its service and marked
    by its product; an exit's *Output around this* opens History a minute either side, on All services
    when that is open, else on the service that exited. No cards, readings or Insights over the pane;
    on a phone one pane with the two views on a bar at its foot. *Output around this* moves
    focus to Output. Phone History starts with Timeline folded so the lines stay in view.
    Merged messages line up after the service name. On phones output wraps until the reader
    chooses a Wrap setting.

  The browser checks are `stack-page.spec.ts`, `stack-detail.spec.ts`, `stack-logs.spec.ts`,
  `stack-files.spec.ts` and `stack-compose.spec.ts`.

  The outline and the line diff are `stack-views.ts`, unit-tested; the line diff
  (`lib/line-diff.ts`) trims equal head and foot lines and falls back to removed-then-added past
  4M cells, because it runs on every keystroke of a review. What each service reads from the disk
  is `stack-file-roles.ts`, a reader of the compose file's lines into a small tree that is linear
  in the file's length, unit-tested with every form compose writes. The stack's menu opens a shell in its directory. `container-detail.tsx` adds
  the reachability join (published port + the proxy site pointing at it turns "running on 3000" into a
  URL), the writable-layer investigator, and its logs through the lens its
  image names with an Events view beside them (`container-events.tsx`: the health check's probes,
  Docker's events for the container with crash loops folded and an exit's last lines in a popover,
  each row one height at every width, its lines never wrapping: where the pane is narrow a row's
  verbs are their marks, their words on their labels),
  editable limits, raw inspect, every verb `container-actions.tsx` declares (the lifecycle as words
  beside the way back — a container Docker is restarting is offered Restart and Stop, never a Start
  Docker would answer with nothing; Pause, Update, Copy id and Remove behind its menu, and only the
  menu where a reader has no lifecycle verb) and Rename — behind a
  statement of consequence when compose owns the container, because the next deploy silently undoes
  it days later. The page opens on the container's identity line (`container-identity.tsx`: its
  product with its state in the tile's corner, the image without its registry — left out when the
  project built it, since the project says so — the project and service, ticking uptime, the
  restarts when there are any, "never restarted" only when no policy brings it back, and the verdict from `container.ts`, which reads a crash loop and a failing health
  check as failing where Docker says "restarting" and "running"), and its Overview on four live
  reading lines off its stats socket (`container-readings.tsx`, four `StatTile`s until 14 Dec 2026,
  #724). When the container is no longer running the page reads the peak of each measured resource
  over the last hour. Recent events follow, with loops folded and each event named once
  ("Started" in `container-recent.tsx`). Two tables show how the container is reached — its
  published ports with the proxy
  site (a "+N" lists the others), the firewall's verdict and **Trace**, and its networks. The
  tables share a row from 72rem of available width. A lone table uses the full width. Inside Ports,
  the host binding and container port share one line below 36rem, and the firewall follows access
  below 48rem. Open the binding for the full address and route reasoning. A possible external
  route is an inference from local rules. Networks links each name to its page, keeps both IP
  families available and omits empty columns. Below 36rem a gateway sits under its address.
  Long or multiple addresses and aliases open in place. Next come the containers of its compose
  project, or of its own networks, as a live table (`container-company.tsx`). **Containers beside
  it** measures the Overview's own width. It keeps memory use and limit together and adds Ports
  when one mapping and the count of extra ports fit. Opening a port leaves the container selection
  alone. `container-overview.tsx` leaves runtime settings to Configuration.
  All five Docker detail pages share `DetailFrame` and `DetailHead` with the GitHub repository
  page and [VM details](vms.md). A short touch screen puts the back arrow beside the identity and leaves the active
  view mounted across rotation.
  Container, image, network and volume details use `DetailWorkspace`. Each keyed view
  registers its own refresh through `useDetailRefresh`. Stacks keep their own workspace
  controls. `docker/shared.tsx` supplies `ProjectDot` for ownership and `BulkNames` for the
  confirmation list. `docker/shared.test.js` checks the mark and the eight-name limit.
  Overview, Usage and Environment are reading views. Their scroll area includes the gutter
  used by row highlights and the edges of phone tables. The reading column stays aligned with
  the tool views. Overview reserves six rows for Recent. A failed refresh marks the affected
  reading as **Not updating** and leaves the last successful result in view. Recent, Usage and
  the Events pane check Docker’s listening flag before reporting an empty history. Recent and
  Events also check the browser connection. Live resource readings use their own connection.
  Logs, Storage, Configuration and Shell
  fill the active panel and expand across the sheet in Focus. The tables are in
  `container-tables.tsx` (ports and networks).
  **Trace** opens `published-path.tsx` for an administrator when the host port, protocol and family
  identify one binding. The page reads the mapping and evidence together. A failed refresh keeps
  the last complete pair with a stale notice. `published-evidence.tsx` puts the mapping and scope
  beside the layers, or the mapping first and scope last on a phone. Each layer opens its full
  findings, limitations, time and link to its owner. `published-readings.ts` supplies the short
  findings. An observed destination NAT rule pairs the investigated host port with the translated
  address and port. With only a summary, the short form requires an exact match for that port.
  Other bindings and qualified findings keep the original wording. The evidence key and marks
  come from `network/path-report.tsx`. **Environment**
  (`container-env-tab.tsx`, its arithmetic in `container-env.ts`) is the variables the container
  was given, then a disclosure with the count of the image's defaults (the inspect's `imageEnv`).
  Each value sits beside its name, or below it on a phone, with space for the same actions in
  both groups. Filtering counts both groups and opens matching defaults. Clearing the filter
  restores the previous disclosure state. A credential — by its name, or a URL with a password in
  its value — is masked with a reveal in place and a copy action. A value the server withheld below
  `system.admin` says "hidden" with neither action. The filter never searches a masked value.
  Copy as a `.env` keeps the masks and quotes what a shell would split. Edit (administrators only)
  opens the stack's compose file or the Configuration tab. No variable at all keeps the section's head and
  Edit over one line. The section is `EnvironmentSection`, which a process's, a service's and a PM2
  application's Environment tab draw too, with their own table label and empty line (a PM2 cluster's
  says whose beside the title, "of worker #0", the reasoning on hover). The Environment view
  counts what it was given. Each other
  view is the overhauled page it stands in
  for. **Usage** (`container-usage-tab.tsx`, its words in `container-usage-model.ts`) is a project
  Runtime's `deploy/runtime-usage.tsx` — a Live range off the stats socket beside the recorded ones,
  the chart panels, the processes chart and the data it has moved since it started — with the
  container's own exits, OOM kills and folded restart loops as the charts' markers
  (`usage-markers.ts`) and, in place of the Runtime's tiles, four reading lines: memory and processor
  against their limits in words, kills and crashes, processes. Limits is the head's verb, a dialog
  (`container-limits.tsx`, `container-limits-model.ts`) that shows the container name above
  its fields. Each field opens holding its limit, an
  emptied one lifts it, and what Docker would refuse (not a whole number of MiB, under 6 MiB, under
  a hundredth of a core, more cores than the server has once a reading has said how many) is said
  on the field's line with Apply off; on a compose container it says
  the next deploy resets it, with the way to the compose file for an administrator. A missing memory
  limit earns one warning line under the memory reading, its reason on hover, only where it cost or
  threatens something; its fix is the compose file for an administrator and the limit in place for
  anyone else who may change limits. Sizes keep three figures ("690 MB of 2.0 GB allowed", "0.98
  GB" rather than "1000 MB") and a processor quota is said at two places ("0.30 of 1.5 cores
  allowed"); the interfaces (`container-interfaces.tsx`) are a table only with two or more.
  Overview and Usage share `processorReading`. It reports cores used against the quota and
  gives throttling priority over the quota percentage. The raw chart percentage uses one core
  as its baseline. For a stopped container `RuntimeUsage` takes `running={false}`, opens no
  socket and dates the last recorded process count. Pause and Export
  CSV are the Metrics page's, and a pinned moment holds its inspector over the charts. **Storage**
  (`container-storage-tab.tsx`) is the Files manager itself, held inside the mounts: `FileManager`
  (`components/files/file-manager.tsx`, the component `/files` renders) with a `scope`. Its sidebar is
  the mounts (`storage-mounts.tsx`; `containerMounts`: Docker's list and the `--tmpfs` ones, which
  the detail carries apart as `tmpfs`, so Storage counts both): each a fixed two-line
  row, the path *inside* the container as the name and the volume's name or the host path as the
  quiet second line (with *read-only* where the container cannot write), its glyph its kind
  (volume, folder, file, memory, socket). The row's source is asked of `/files/stat`, so a tmpfs, a
  source missing on disk, one outside `JD_FILE_ROOTS`, Docker's socket and a device, pipe or socket
  bound in (`/dev/urandom` as `/dev/random`: read as a file it never ends) are listed but not opened,
  the reason on hover (`storage.ts` `whyClosed`); a source that is a link on the host is opened by
  what it leads to (`sourceState`, with a stat of the link's end). A folder mount opens as a full Files listing —
  drag and drop, uploads, rename, the Trash with Undo, the editor and viewer, quick-open — held to the
  mount: the crumbs start at the mount's path, Back is the tab's own trail in memory
  (`use-scoped-navigation.ts`, `scope.ts`), the parent row and Alt+↑ stop at the mount, the path
  cannot be typed, there is no Star, and no `/files` session key or `?tab=` is written; its layout
  keys are `docker.storage.*`. A linked source is learned once from the first listing (the server
  answers with the real path), so the crumbs keep the mount's path. A link *inside* the mount that
  leads out of it is not followed, since it is resolved on this server's disk, not the container's.
  Where it leads is the server's `linkEnd` (every link on the way followed, so a link to a link that
  leads out is caught), else its target read as the server would. Opening, editing, viewing, a
  search's hit and a drop onto it say "… leads out of …" with where it leads (`scope-guard.ts`); its
  thumbnail, the inspector's head and picture, its download, extract, shell and Git verbs are not
  offered (`HeldPlaceContext`), and what acts on the link itself — rename, copy, cut, delete — is; a
  rendered file's picture out of the mount is named and not fetched, and its link out says so —
  out by its words, or by the server's stat of it (`staysIn`: the path with every folder on the way
  followed), so a picture through a folder link that leads out is caught too; a picture is drawn
  once the stat says it stays, blank and unnamed until then. A
  folder the server lists outside anyway is stepped back from with the same words
  (`leaveScoped`), so no New, Upload, paste or drop is left standing in it. "Open in Files" goes
  to `/files?path=` and follows links there. A file bind opens in the editor or the viewer. A
  read-only mount is still written as Files writes, and one quiet line with a lock says *Read-only
  inside the container* over the listing. The tab opens on the first folder mount, else on Not kept
  once the diff is read, else on one sentence (*Pick a mount to open it.* where a file bind can be
  picked), and never flips between them while loading (`shownPlace`). Below the mounts, when
  `docker diff` has paths, is *Not kept* (`storage-not-kept.tsx`): what the container wrote to its
  own layer (`notKeptPaths`: the topmost added folders and the changed files, never a changed parent
  like `/home`, nothing at or under a mount — `docker diff` lists every mount point as added — and
  no folder Docker made only to hold mount points, `/data` for a volume at `/data/anon`), Measure
  for the sizes of exactly those paths (`writable-layer?path=`, `du` inside the container, sent in
  groups that fit an address: `measureGroups`), and Plan for the steps and commands that move a
  path onto a volume (a file is refused, with the reason). A running database's files are named in
  one quiet line over the listing. With nothing mounted the tab says
  so in one sentence, with Not kept under it. Only a successful empty check rules out unkept
  paths. A failed check keeps **Not kept** available with an unknown count and a retry, even
  when the container has no mounts. A failed folder read can retry inside the same mount.
  The embedded [Files manager](workspace.md#files)
  measures its own row. Below 680px the bar offers Mounts, Folder and Details. When *Not kept*
  replaces the folder, the bar offers just Mounts and Not kept.
  **Logs** (`container-logs-tab.tsx` over `docker-logs-workbench.tsx`, which the stack's page draws too, 0.9.22) is a workbench drawn as a deployment's Logs page: one
  strip of two views, **Output** and **Events** (Events counting the hour's failed exits, OOM kills
  and restarts in amber, `disruptionsSince`; an exit somebody asked for, a stop's 143, is read as the
  stop it was by `settleAskedExits` there, on the rows and on the Overview's Recent, as on the Events
  page: a kill moments before it that ends a process — TERM, KILL, INT, QUIT, not a reload's HUP — or
  Docker's `stop` beside it, just before or just after, with no start or other exit between, so a
  restart that crashes on boot stays a crash; a deployment's pages get the same from the server), then Output's own row (the source — this container,
  "All services" of its stack where it has one, the Docker daemon's journal — Live or History, the
  filter and the lens's chips) and the lines; no readings over the pane and no Insights. One
  container's events are said in their own words ("Exited with status 1", `ownWords`), its name being
  the pane's; a stack's keep each container's name. In Events, *Last lines* stays on the exit it
  opened on and shows its time once the container exits again. The earliest loop uses the container
  as its key so dropping old events does not recreate the row. Each later loop uses its first event
  so a new loop leaves older rows alone. The open popover, its request and the returned lines stay
  above the hour groups. A loop that moves into the next hour keeps its output without another read.
  *Output around this* opens History on the minute either side of the exit on this container until
  another source is picked. Its label includes the date for earlier days. An empty record says where it starts rather than
  "nothing happened" when the stream is not followed; a phone has one pane with the two views on a `PaneBar`. **Configuration**
  (`container-configuration.tsx`, since 0.9.22 also what was the Inspect tab; `?tab=inspect` opens
  Configuration with **Docker inspect** expanded) opens directly on the centred settings column
  (`container-config-settings.tsx`, readings in `container-settings.ts`), with contextual
  **Reveal n** / **Hide** and **Edit** on the opening section's title line — the stack's Compose
  tab for a compose container, or the replacement specification workbench (`SpecEditor`, with a
  **Configuration** back control beside Preview and Replace) for a standalone one (administrators
  only). A compose container's service block (`ComposeExcerptSection` in `docker-configuration.tsx`)
  keeps the line numbers of the file on disk, with credentials masked — by a variable's or label's name, a URL's password, a secret flag's argument (not a
  `--password-file` path), a named client's password (`redis-cli -a`, `mysql -px`), a credential
  header (`Authorization: Bearer` keeps its scheme), a JSON or YAML field named for one, a block
  scalar under a secret key, never a `${VAR}` reference; a value the server already withheld
  below `system.admin` is printed as sent and not counted for Reveal; then Runs (the command as `ShellWords`, working dir, user,
  restart, restarts, last exit, created), Health check, Limits, Network, Security and Logging, each only
  where it is not Docker's own answer, and the labels other than compose's behind a Show popover.
  Container and image configuration share `LabelsButton` in `docker-configuration.tsx`.
  Its visible label is **Show**. Its accessible name includes the count.
  **Docker inspect** (`DockerInspectSection` in `container-inspect-tab.tsx`, logic in `inspect.ts`)
  sits at the foot of the column and expands into a framed inspector with its own section rail
  beside the document from `@2xl/inspect` and a section picker on narrower screens. The selected
  section shows colour-coded JSON that the reader can fold and filter. Copy takes what is shown
  and is disabled when the filter has no matches. A matching JSON null is still a value. Settings
  and Docker inspect keep independent Reveal toggles, and closing Docker inspect resets its Reveal.
  The Compose excerpt reserves space while it loads and offers its own retry alongside the other
  settings.
  Masked credentials never match the filter (`maskInspect`: the environment, by a
  variable's name or by its value read as a command line (`isSecretEnv`), the program with its
  arguments and the entrypoint with its command each read as one argv (`maskParts`), the health
  check, an image's ONBUILD triggers each as the Dockerfile line it is (`maskBuildTrigger`), the labels, the annotations, the log
  options, a start's error and an inline mount's options; the Reveal counts what the view on
  screen hides; a network's Configuration draws the same view over its own document,
  `scheme={NETWORK_INSPECT}`). The lists are the server's, held
  together by `backend/internal/dockerx/testdata/credentials.json`. *Edit* (`container-spec-editor.tsx`) is the
  specification as JSON in the code editor, its edited fields as tags at its head and one line of
  refusal while it is not a specification the server takes (name kept, image and limits required),
  beside the compose equivalent once previewed (`POST /docker/containers/preview?replacing=<id>`, so
  it is previewed as this container's replacement), with one *Not carried* line naming what the
  preview's `dropped` says the replacement will not have; Preview and Replace are the strip's verbs,
  Replace is confirmed in a dialog that says what changes, what is lost and what is not carried, and
  refused for an auto-remove container or without `destructive`; the page then moves to the
  replacement's id (the server removes the old container just before it answers, so while a
  replacement is made the page does not take the old id's 404 for the container going away,
  `onReplacing`). Unsaved specification text, including invalid JSON, stays in the browser
  tab’s memory by container ID through `createEditorDraftStore`. **Resume edit** restores it.
  Reloading warns of unsaved work. Confirming Discard, completing a replacement or clearing
  the account’s working state clears the draft. Below 696px of tool width, a `PaneBar` switches between Specification
  and Review. **Shell** (`container-shell-tab.tsx`) fills the active panel, its
  40px strip (one height with the Logs strip) saying `account@container` (root in amber) and the
  working directory, the run-as switch where the image declares a user, and one strip at the foot —
  the control keys, then read-only first commands (`id`, `ls -la`, `ps aux`, `df -h`, the OS release,
  `XtermPane`'s `keysAside`), scrolling sideways with no scrollbar and its edge shaded where it runs
  on (`useEdgeFade`), that type themselves into the session — no `env`, which would print every credential the
  Environment tab hides. After a disconnect **Open new shell** starts another Docker exec.
  Only a persistent terminal can offer to reconnect to the running session. Scrollback search
  clears its previous result and highlighting when the query changes.
  `build-dialog.tsx` is where the
  git panel and Docker stop being two products: a repository we already pull is a build context.

Six deep links are worth preserving: `/files?path=`, `/git?repo=`, `/terminal?cwd=`, `/terminal?as=` (a shell as that account, from its System users page),
`/terminal?session=`, `/audit?action=`. Files and Git selections follow the address bar, while the
terminal opens a session exactly once per mount because a shell is a process; `?session=` opens on an
existing session instead (the Overview's shells link with it), remembered as if picked in the rail,
and leaves the address once read. Audit's settled filters are history entries; Back restores the
previous question. The audit link is how the Docker event feed hands off a correlated event.

A package is its own page (`/packages/[name]`; `?package=`, which opened its sheet, redirects), and backup job pages use `?run=` for their selected run.
These, the Docker container inventory, Git and the Audit/Security lists participate in the shared
keyboard/place controller; [`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md) describes their
shortcuts, held arrivals and focus restoration.

A container and a stack are their own destinations — `/docker/containers/<id>` and
`/docker/stacks/<name>` — since 2026-09-21: each holds its logs, and the container a shell and
the stack a compose editor, which is the test for a page rather than a sheet (`shell.md`). Both
accept `?tab=` so a link can open a specific view such as Logs. The
`?container=` and `?stack=` addresses those pages replaced still resolve, by redirect. Deployment
runtime rows use these handoffs, including when a container disappears between the observation and
the click: the page reports it, and a container removed from its own page returns to the list.

`useQuerySelection` still keeps the remaining sheets' selections in browser history so reload and
back/forward restore them; closing clears only that selection parameter.

## Packages panels

**Packages.** `install-panel.tsx` updates as you type, which is not decoration: the reason people open a
terminal instead of a package page is that they do not know the name (`postgresql-client`, not `psql`;
`build-essential`, not `gcc`), and a form where you type a guess and press a button to find out you were
wrong is a form you use once. Install is one press on the row — there was a tray, and it cost a click and
a concept on every single-package install while protecting against an interruption a job survives anyway.
The empty search offers eight software choices with product marks, grouped into Server software
and Development tools. Results are `ChoiceRow`s with their install action, so opening a result and starting
an install remain separate gestures. A pending query hides the previous query's results and says it is
searching; failed reads say so. An active install has a job-backed `Status`; failed or canceled
attempts offer retry, and completed attempts refresh native package readings.
The page is drawn per design-system §15 in the reading register, without summary tiles. Installed and
by-hand/dependency counts live in the identity, view controls and scope chips, and the installed size is
the identity's fact (none when the manager reports no sizes, rather than 0 B). The Software menu in
Installed's toolbar (`software-menu.tsx`) lists every software group largest first, with its bytes
and package count. Products are grouped by `packageProduct`; unnamed packages use the archive's
section. These sums cover the whole inventory, not the 400-row rendered table. Choosing a group
clears the search and selects Everything so dependencies appear too; Escape or the menu's All
software lets it go. What is waiting is the identity's verdict and the Updates view, and the
confirmed security and all-upgrade actions are in Updates and the line's menu. The On disk and Updates waiting
band (`software-band.tsx` (removed)) went with `BarReading` in #722. Missing advisory data is stated; a failed
update read is an error in the Updates view, never an empty all-clear.
A package's detail is its own page, `/packages/[name]` (`package-page.tsx`), on the shape a service's
page has: the identity line with its state, one command (Install or Update) and Remove and Remove and
purge behind the menu and their ordinary confirmations, then views in the address. Overview is what
it needs and what it gives as two lists (`Neighbours`) over About; Files holds the copyable commands
coloured as shell words, registered services with links to their systemd page, and configuration and
documentation links into Files; Manual the man page in a well; Depends every dependency one line each,
opening that package on the same view; Log the manager's logs searched for the package's name. A usage
read that fails reports its reason with Try again, instead of leaving a loader. The page keeps package
protection and the resumable job: its console opens under the identity line, and the package is read
again when the run ends. The Packages link returns to the filtered list.
The installed table is one line a row from 1024 pixels, with the size as a figure in its
column, and a card a package below; a 400-row cap has the count said plainly underneath. The fourth view, **Log**
(`components/packages/log-view.tsx`), opens History on everything on disk. The per-package
logs from dpkg and dnf come first, followed by transaction and unattended upgrade logs.
Insights groups the changes by package. Neither view tails these infrequently written files.
`package-operations.tsx` keeps the job's progress, output, exit status and cancellation controls
in the shared console. It omits the invocation echoed by the runner on both live and reopened
jobs, leaving the backend record and the original host log files intact. The console reports
the outcome of an upgrade or removal once the job ends. If the stream misses the final status,
the jobs poll prompts a read of the job and its transcript. Both the list and the package page
refresh their readings when a watched job ends, including after a partial failure.
