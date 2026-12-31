# Decisions: Host: Overview, Docker, Metrics, Processes, Packages, System users, Backups

Why these pages look as they do. The stories were told in `design-system.md` §14 and §15 until 0.9.0
and are moved here verbatim, under a heading per page. They are history: a rule they state is in
[`../standard.md`](../standard.md) or the page it links to, and where a story and the standard
disagree, the standard wins.

## Live readings and peaks (0.10.4)

The small line charts and figure tiles in the earlier passes below have gone. The host
Overview now gives the live readings and capacity bars. Open Metrics to compare times on a
shared axis. A container or stack row needs the current usage and any limits. Neither list
asks for bulk history to draw it. A stopped container still needs its last hour for peaks,
and the Usage tab keeps the full charts.

## Backups (§15 pass 2)

Backups took it too: its four readings (jobs, last backup, next backup, stored) each said what
one job's card says, so the counts went to the Jobs header and the rest to the cards, ordered
worst first under an attention list of the jobs that failed or went quiet.

It took a second pass in 0.7.1, because the operator found it dead: three grey cards over a
long list of grey rows, nothing on it a reader could find without reading. It opens now on a
picture of where the data goes (`components/backups/protection-map.tsx` (removed)), the Notifications
picture's shape: what the server has, one node per kind drawn as the products it holds, wired
into this server and out to each directory and bucket a job writes to, drawn as its service.
The wires are the readings the tiles were: a kind's is green when an enabled job covers all of
it, amber when part of it, dashed when nothing does; a destination's is green, red, amber or
still by how its jobs last ran; both pulse while a backup is being taken, which is also when the
card carries its beam and the picture's middle names the job. The job count, the total stored
and the next backup are the middle's words. A server whose every archive is on its own disk gets
a dashed ring where an off-site copy would go. Pressing a kind narrows the coverage below to it,
and the coverage became lit cards, two to a row, because every one of them is taken (§16). A
job's page took the same line: the products it covers as its identity line's mark, its own
picture (each path as the thing it is, each dump as its engine), four readings with the archive
size over the runs as the Holding figure's trend, and its runs as a rail beside an inspector —
the newest until one is picked, its failing log line washed red, what the archive holds by its
manifest — where a table of runs had the chosen one's log two screens below it. Both pictures are
gone: the page's in 0.9.22, and the job's (`JobMap` (removed), the last thing in `protection-map.tsx` (removed)) on
14 Dec 2026 (issue #721), when what a job takes became one line each (`backups/job-takes.tsx`).

**The picture left the list page on 11 Dec 2026**, at the operator's request ("remove the
visualization on top of the page"). It took the top half of the page to say what the jobs and the
coverage under it say in words, and the jobs, which are what the page is for, started below the
fold. The page is now the identity line, the jobs, the coverage, the key and the kept servers, in
the order a person asks about them: coverage was last, under two blocks most installs never touch,
and it is the page's list of things to do. The one thing only the picture said, that no copy
leaves this server, is a fact on the identity line, said only when true. No card ends in an arrow
(the operator again: "they have the arrow at the end of the card, remove that"): a job's card is
its own link, and a thing nothing covers carries the face of a button, Back up. A job's own page
kept its picture until 14 Dec 2026 (issue #721).

The job list and its retry appear as soon as the jobs answer. Coverage has its own loading and
failure states, and a job's product marks can fill their existing slots once Docker answers.

**New backup became a flow page and Edit a settings page the same day.** The dialog both opened
held five sections and some thirty controls at once (two boxes of paths and globs, a select of
destinations over a dozen fields, a schedule, SQLite files, every saved connection and every
container as checkboxes, a recovery check), and the operator's words for it were "intimidating"
and "confusing, might make a user not want to use it". A person has to answer three things, so
`/backups/new` asks those three, one screen each, with a default that works on every one: pick a
thing the server has, keep the folder on this server, run every night and keep seven. What was
rare went behind a fold on the step it belongs to, and the destination's Test moved before the
save, where a wrong key is cheap. Editing is the same three groups on `/backups/[job]/edit` under
the save bar (D8), not the flow: a job that exists is a reading of its settings.

**Import and job detail (17 Dec 2026).** The old import dialog put the copy option below a
catalogue that could run for several screens. A single archive could be imported before the
operator saw that choice. `/backups/import` gives the destination, archive selection and review a
step each. Import is available only on Review, after the choice of where a restore reads from.
A job opened at full width with Backups linking to the job list. The run list sat beside the
selected run because changing runs is part of inspecting that job.

**Backup runs (19 Dec 2026).** The fixed job header left the history and log in a second scrolling
area. Long output could also push the log sideways. The dashboard now scrolls the entire job,
with a full-width transcript under a row of recent runs. Each segment represents a recorded
attempt. The page measures elapsed time from the start timestamp. The service publishes the
log on completion and supplies no intermediate steps or percentage. On a phone, the selected
run replaces the list until the reader goes back.

0.8.7 gave the Backups page the opening every page takes now: an identity line (`HostIdentity`
in a project's layout) with how the jobs stand as its state, the jobs, what they hold and the
next backup as its facts, New backup as its one command and Import behind its `⋯`; both sat on
the Jobs title line, under the picture. The picture's middle said the same three facts, so it
says only what is moving through it now, the job being taken, and nothing while nothing is. A
job's four readings became one `ReadingLine`, what it holds over how much is kept with the
trend at its end, because the other three tiles were a bare figure said elsewhere on the page:
how the last run went is the identity line's end and the rail's first row, and when it runs
next is its picture's middle, which says that for every job now (the containers a job pauses
stood there instead, and are named on the identity line). A run in the rail lost the bar of its
archive's size against the largest, the growing bar the standard retired, for the size as a
figure in a column of its own, so a run is one line under its date.

## Processes (§15 pass 2)

The live Processes page took the exit in 0.7.1, because the operator found it still: four grey
figures over a table, and nothing on it that answered *who* was using the machine. Each figure
went where it was already said or said better. The process count is a fact in the identity line
and beside the table's title; running, sleeping, blocked and zombie are counted chips in the
table's head — the two that mean trouble in their tone, drawn only while there is one — which
narrow the table as well as count; unmanaged was already an owner chip, and the supervised
breakdown the owner chips' counts. What took their place is the question they never answered:
`components/procs/workloads.tsx` (removed), the five heaviest workloads by processor and by memory as
spans of one bar the size of the machine, each rank a step of its measurement's hue (§10), the
rest of what the host reports in use one muted span, every span easing to the next poll and
every figure gliding to it. A workload is a supervisor's processes or the copies of one program
started by hand, summed by the backend over the whole snapshot with shared pages counted once,
so forty Chrome renderers are one span rather than forty rows; a press narrows the table to it.
The five were rows under the bar (`ShareBar`) until 0.8.5, and are a bar reading now (§10): one on
the line, the marks of all five under it. The
line of two buttons that stood above the identity line went into it, as Metrics' shortcuts did.
The table took fixed columns — sized to their content, a long command line had pushed Memory
and every row's menu past the panel's edge at 1280 — and draws CPU and memory as a figure beside
a short bar; a process new since the last poll rises (`useArrivals`). The process sheet lost its
two tabs for one scroll that opens on four live readings over the process's recent windows,
which the sampler keeps for every process it measures, so a sheet opened from a table that has
been open for minutes opens on those minutes.

The band went in 0.9.2 with `BarReading`, and `workloads.tsx` with it: it said who was heavy
now, and nobody could ask it about 03:00. The backend records the heaviest workloads every minute
(`metric_workload_samples`), and the page draws them as one stacked chart over a range
(`activity-picture.tsx`) — five layers because the chart has five hues, everything else the sixth
in the faint ink, never a colour bar. The five ranking chips and the band's two measurements became
one resource control that decides both the picture and the table's order, so the two cannot
disagree; Automatic keeps its reason, said beside the control. Uptime is not a resource, so it moved
to the table's settings as an order. A pinned moment replaces the table rather than standing under
it: the past and the present in one view read as one table that is wrong half the time.

Network joined the control in 0.9.2 once the backend could measure it per process and per workload
(TCP connections from `ss`, a container at its interfaces). It is offered only where the server
reads it, because a fourth choice that only ever says "not measured" is noise (and so is a Network
column of dashes: where the server cannot read it, the table draws none), though once a page has
seen it measured one failed read does not take it away, and Automatic never
picks it: host pressure says which resource is short, and nothing in it says the network is. What
the figure covers is one quiet sentence beside the control rather than a banner or a note per row,
and a row the readings cannot reach is the dash every other unmeasured figure uses, never a zero.

The sheet became a page in 0.8.6, at the operator's request: "when I open a process it opens in
a side panel … the information just gets cluttered", with everything the kernel keeps about a
process — threads, descriptors, limits, environment, the signals it handles — left nowhere to go.
A process is a destination now, the way a container is: `/processes/[pid]`, its identity line and
its views as the underlined strip (`procs/process-page.tsx`). The table beside the process went on
17 Dec 2026. A process now has the full width and a link back to Processes.
The Overview keeps the sheet's four readings
and replaces its lineage path and child rows with the container page's wiring picture: what
supervises it and its parent on the left, the process as its product in the middle, what it started
(copies of one program as one node), its sockets and its open files on the right. Since 14 Dec
2026 (issue #721) that is two lists side by side (`Neighbours`), saying the same in rows. Control says what
each signal will do to *this* process, read from the masks of the signals it handles, so a hang-up
that reloads nginx and a hang-up that ends a script stop looking like the same button.

## PM2 (§15 pass 2)

PM2 took the same exit in the same pass, at the operator's request, and for the same reason: four
grey figures over a table, and nothing that moved. Online and Not running went to state chips in
the table's head, Errored in its tone and drawn only while there is one; Restarts summed every
application's counter since PM2 last reset it, so the one worker crash-looping hid inside a
number — it is the table's first row now, its unstable restarts in red under the count, which
rises when it moves; and Memory, one figure for all of them, was the band's
(`components/procs/pm2-band.tsx` (removed), taken out with `BarReading` in #722: the table's columns and its
foot say it, the toolbar's Order menu ranks by each application's total, and its Application menu narrows to one application's instances, where the press did): the Processes band drawn for PM2 alone, each application —
a cluster summed into one — a span of one bar the size of the host beside everything else in
use, a press narrowing the table to it. Each row's uptime ticks between polls, from a start held
across them so it never steps back; memory is drawn against the limit PM2 restarts the
application at where it has one, because that is its ceiling. The verdict reads the saved list's
names, so a list saved before the last start is amber with **Save list** beside it, and each
application the list lacks says *not saved*. The sheet kept its Logs tab — the log is a `Pane`
that wants the sheet's height — and its overview became the process sheet's one scroll: what is
wrong as a `Notice` with the way to the log, four readings from the process table's read of the
application's PID over the sampler's windows, a cluster's instances as rows, what it listens on,
the command coloured. Its scale dialog is a stepper over the workers themselves, and the start
dialog picks the interpreter and the mode as cards with their marks (§16), not two selects.

## Services (§15 pass 2)

Services took the same exit the day after, at the operator's request, because beside Live it
was the still page of the two: four grey tiles over a table of names and state words, with no
figure on it that moved. Active, failed and inactive are counted state chips in the table's
head — failed in its tone, and a Starting chip in amber only while a unit is on its way
somewhere — which narrow as well as count; "enabled on boot" is a fact in the identity line and
the Enabled startup chip, where the disabled and static its hint named are chips of their own.
The line opens on the machine as Live's does, with systemd's version, how many services are
active and start on boot, and when it booted as facts, and at its right end the verdict — the
failed count, a press of which narrows the table to them — beside Reload unit files and the
shortcuts, where a button stood alone over the table. Under it `components/procs/
service-band.tsx` answers what the tiles never did: the five services using the most processor
and the most memory on Live's bar the size of the machine, and a third block of what happened —
the last units to start, stop, finish or fail since the boot settled, each a tick on the last day,
with its time, a failure saying why on the line and a restart in progress shimmering. Each is a
bar reading (§10), where they were rows under a `ShareBar` until 0.8.5. A press opens the unit.
The band went with `BarReading` in #722 (14 Dec 2026): who is busiest is the table's columns and the
toolbar's Order menu (`busy-order-menu.tsx`, most processor or most memory, at every width), and
what changed is the line's *N changed in the last day*, the same menu's *Recently changed* and each row's state and how long it has
been in it.
The figures are systemd's own, read from each unit's cgroup by the list
route, so a service's share is every process it started. The table took Live's fixed columns
and its figure-beside-a-bar readings, and its state column says how long a unit has been in its
state — up for, failed since and why, the restarts it has taken. Only a newly listed unit rises
(`useArrivals` keyed on its name); starting or stopping an existing unit updates it in place.
The unit sheet became a page in 0.8.6, as the process sheet did and at the operator's request
("can we do the same for the /services page"): `/processes/services/[unit]`
(`procs/service-page.tsx`). The unit has the full width with a link back to Services.
Its Overview keeps the sheet's readout — four live tiles
(CPU over the unit's recent windows, memory against its limit or over its windows, tasks against
theirs, automatic restarts with the policy), or the last run's counters when it is not running;
a failure or a restart loop said first as a Notice with the way to its journal — and draws where
the unit sits with the process page's wiring picture (`procs/wiring-picture.tsx` (removed), one component
for both, until 14 Dec 2026, issue #721; two lists since, `Neighbours`): what starts it and what it needs on the left, a down requirement in the danger hue
because that is usually why a unit will not start, and its main process, its other processes by
program, its sockets and where it writes on the right. What a drawer had no room for became views:
its dependencies by the question each answers with every named unit's state, the unit file and
its drop-ins coloured as one, its `Environment=`, `systemd-analyze security`'s exposure with each
setting most exposed first, and Control, where every verb is a row that says what it does and
each signal says what it will do to the main process, read from that process's signal masks.
The PM2 sheet became a page in 0.8.7 on the same shape: `/processes/pm2/[app]`
(`procs/pm2-app-page.tsx`), now at full width with a link back to PM2. It is the
application's page rather than one worker's, which the sheet was: a cluster is one page whose
readings are its workers summed and whose verbs reach every worker in turn, with each worker a
one-line card under Instances that opens its process's page and keeps its own verbs. Its
identity line is laid out as a project's header (`HostIdentity` with a state and a command) —
one command, Start or Reload, and the rest in the menu — and its four readings are
`ReadingLine`s where the sheet opened on a dense `StatGrid`; its picture was the same
`wiring-picture.tsx` (removed) until 14 Dec 2026 (two lists since, `Neighbours`), the account's daemon and its boot hook on the left and the workers, the
port, the log and the working directory on the right.

## Docker containers (§15 pass 2)

Docker's Containers took the same exit in 0.7.1, at the operator's request, because it had no
life: a runtime health bar and a list of findings over a column of grey cards, nothing on it that
moved but a dot. Its figures went where they are read. Running, failing, starting, paused and
stopped are counted chips in the table's head — failing in its tone and starting in amber, each
drawn only while there is one — beside Needs attention; the health-check counts the bar drew are a
fact in the identity line (how many running containers a passing check vouches for) and each row's
second line, where "no health check" is still said out loud. The line opens on the engine as
Services' opens on the host: Docker as its mark and version, the host with its distribution, the
storage driver, the running count, the stacks and images, and at its right end the verdict — the
failing count, a press of which narrows the table. Under it `containers-band.tsx` (removed)
answered what the bar never did, in bar readings (§10) that were rows under a `ShareBar` until 0.8.5:
the five containers using the most processor and memory on Live's bar the size of the machine,
its cap breathing and its figures gliding to each two-second frame of the container socket, and
**Recent**, Docker's event log followed live as ticks on the last day — a restart loop one tick
("×14 in 9 min · exit 1" on the line), an OOM kill said on the exit it caused, a failing health
check in red. Failing
is read from the state, the health check, the exit status and that log together
(`components/docker/containers.ts`): a 137 is `docker stop`'s as often as the OOM killer's, so only
the event log turns it red. The table took Live's fixed columns and figure-beside-a-bar readings —
memory against its limit where there is one, amber past 85% — with a ticking uptime under each
state, sortable headings that hold still under the pointer (`useInspectionOrder`), the processor's
hour and the network rate in the network section's colours from `2xl`, and each compose project in
its `LANES` hue as a chip and a press on any of its rows. A container new since the last frame
rises. The findings list went under the table: each row's issue count says which containers it is
about.

**The band and the frame went on 30 Nov 2026** (0.9.2), at the operator's request, the same day the
overview lost its band and picture: the bar readings over the list were to go (the band's component
is leaving the product), and the table framed inside the sheet was a frame in a frame. The page is
now the identity line and the list, which is the page: a toolbar on the page's ground, then a grid
read as a table (`container-list.tsx`) whose heading row holds to the top of the sheet, every row on
one column template edge to edge of the column, on hairlines, with no frame and no scroll region of
its own (the Workspace keeps the place in the sheet's scroll). What the band said went where it is
read: a restart loop is said on that container's row, in amber, where its state alone read as up
and fine; the busiest containers are a sort by CPU or memory away; the day's events are the Events
page's. Four things were added because the page was missing them. **Who a container belongs to**:
a deployment's containers are named `jd-e<environment>-r<release>` on a digest, so a server with
twenty deployments was twenty rows of `sha256:`; the row now names the project (from the fleet, by
the environment its release labels the container with) with its mark and release, and the list can
be narrowed to one project from a menu (twenty deployments were twenty chips) or **cut into its
projects**, each heading its rows. **Choosing several**: from `xl` each row has a box, and a bar at
the foot acts on what is chosen; the dashboard's own containers are left out of Stop, Restart and
Remove there, because choosing everything and pressing Stop would stop the page doing it. **The
processor in cores**, "idle" for nothing, as the overview says it, where thirty rows of "0.0%" were
noise; against a limit somebody set the limit is said under it ("of 2 cores", as memory says
"of 512 MB"), and only then does the figure take a tone. The per-row bars beside each figure went
(the operator's rule on bars that grow row to row); memory says its limit or "no limit" under it.

**The bulk verbs were held to a real server before 0.9.2 shipped** (30 Nov 2026, from the review of
the Containers page). Each container is its own call through the account's destructive budget, ten
at once and one every two seconds after, so a select-all Stop stopped ten and reported the rest as
failed; the calls now wait out each refusal and go one at a time from the first, until the budget is
seen to keep up, and the bar and the dialog count them through. One toast, not the dialog's
"completed" beside it. The dashboard's own containers were the project called `just-dashboard`
alone, which a `-p` or a second dashboard on the host is not: they are also the project of a
container the shipped compose file labels `io.just-dashboard.role=dashboard`, and of a `backend`
service on the `just-dashboard-backend` image, the rule the backend falls back on to find itself,
because a miss there stops the page doing the stopping; never a deployment's, whose images the
runtime tags `just-dashboard/deployment-…`. The siblings the backend starts beside the dashboard to
change it, `just-dashboard-updater` and `just-dashboard-reconfigure` (and the uninstall's), are left
out of every bulk verb, Start too: one stopped mid-run, started again, runs its job again from the
start. What it runs for its features (the ingress every deployment is reached through, the tailnet
gate, the Cloudflare connector, remote desktop, a DNS server, a pooler, its jobs) stood under
Standalone, where an operator clearing out what they had started by hand stopped it too: it is the
dashboard's now, under "Just Dashboard" and left out of Stop, Restart and Remove, with its own row's
verbs as they were (`dashboard-parts.ts`). Deployments' containers are not left out, since the
operator may mean it, but Stop and Remove name them and point to the deployment's own page, which
keeps the record of a stop (a preview's to its pull request, which closes it). A run lets go of
everything it was started on but its failures, the containers its verb did not reach included, so a
second verb is chosen for afresh (kept at the review of 30 Nov 2026; chaining Start then Stop on one
choice is the operator's call). The choice is let go of when the search, state or project changes,
and below `xl`, so a verb never reaches rows the list no longer draws as chosen; a filter changed by
hand while a run goes is a new list too, and lets go of the run's failures with the rest (Escape
alone holds them). A restart loop is said on its row only while it is recent and only when its
restarts were not sent through Docker (each exit within thirty seconds of its own `kill`, whatever
signal it sent, the backend's event store's 30 s window): the event log reaches back days on a quiet
server, and two Restarts pressed in ten minutes fold into a loop as readily as two crashes. Docker
does not say who asked, so a watchdog's restarts read as asked for too, and a stop that takes longer
than thirty seconds (a database given a long grace) reads as a crash, as it does in the backend's
record.

## Packages (§15 pass 2)

The operator asked to remove the running command from the header and the large reboot notice.
Packages uses a project's identity line and the shared view list or picker. The distribution stands beside the
verdict. **Reboot required** opens the complete package list on demand, so even several kernel
updates leave the views in place. The menu's **Operations** lists jobs by purpose and actor
instead of the executable. Reopening a job uses the same console as starting one.

Installed size and index age belong to the header, package counts to the views and filters.
Installed is read down its columns, so the table uses the page as its frame, with a sticky heading
and one line per row. Below 1024px it switches to cards. The Software menu ranks groups by size
and includes their dependencies. Updates are destinations, with the version change and origin
on each card, security first. Add software uses the project Overview's paired sections for server
software and development tools. The Log pane takes the rest of the window.

A package has its own page (`/packages/[name]`, `components/packages/package-page.tsx`) with a
way back and views in the address. Its Overview pairs what it needs with what it gives
(`Neighbours`). Catalogue suggestions and results, services, files and dependencies use the
shared choice rows (pass 3). The description and dependencies can be read while the package manager
finds its files and manual. Files holds room for its count until the list arrives.

## The Docker overview and the section's pages (§15 pass 2)

On entry to the overview the inventory and engine diagnostic start together. A slow ping lets
the reader use an inventory that already answered. A failed ping still opens the diagnostic
state for the section. Direct entries to the other pages keep the reachability check first.

The Docker overview took the same exit on 2026-10-08, at the operator's request, because it was
the still page of its section: four grey tiles — running, runtime health, attention, compose
stacks — over a list of what was not running and a list of projects, and no figure on it that
moved. Each went where it is said better. Running is a fact in the identity line and the
containers table's state chips — Failing in its tone and Starting in amber, drawn only while
there is one — which count and narrow, and the separate list of what was not running became the
table's order, failing first. Runtime health is the verdict at the line's end (*N containers
failing*, a press narrowing the table to them) and each container's State cell: up for how long
and whether a check passes, fails or does not exist, or how it stopped and when — *killed for
memory* where the runtime finding says so rather than a bare 137, and a container stopped
cleanly quiet. Attention is the second verdict, which goes to the Attention list, unchanged and
still never called health, and a container's issues are counted beside its name. Compose stacks
is the line's *3 of 4 projects up* and the projects' head, where each project's card now draws its
services as one strip of their states. The line opens on Docker drawn as itself, its version,
the host, the storage driver and cgroup version, and the images with what their layers hold
(`GET /docker/info` and the disk read). Under it `components/docker/container-band.tsx` (removed) answered
what the tiles never did, in Services' shape, as bar readings (§10): the five containers using the
most processor and memory on Live's bar the size of the machine, fed by the containers socket so
every span eases and every figure glides with each frame, and a Recent block of the last thing that
happened to each container, a tick on the last day, live off the daemon's events (`components/docker/overview.ts`: an
OOM kill and its exit read as one line, a stop's kill, die and stop as one, and a container that
came back after crashing says how many times it did in the hour). Then every container as a
framed table rather than `/docker/containers`' cards (§16 says why): fixed columns from `xl`, each
row the container as its product, its compose project in the project's lane hue (`hueFor(name,
LANES)`, the same hue on the project chips and the project cards), its state, its last hour of
processor as a sparkline beside the live figure, memory against its limit or the heaviest, its
published ports and its verbs. Below `xl` the same row is drawn down. Project chips narrow it;
a container that appears rises (`useArrivals`), and one that changes state changes in place.

The Docker section's first pages took the deploy pages' shape in 0.8.7, and three things in the
paragraphs here changed with it. **One line opens every Docker section page**
(`docker/docker-identity.tsx`): Docker's mark, "Docker" with its version after it in a fact's
weight, the page's verdict beside the name, the server among the facts, the page's one command
at the far end. The overview said "Docker 29.2.0", Containers and Events "Docker Engine 29.2.0"
and Stacks the server's hostname, so one daemon had three names. Its facts are one line at every
width since 0.9.2 (the review of 30 Nov 2026): the version, driver and image count land after the
list, and at a tablet's width the wrap they brought moved the page under the reader, so what has no
room is left off from the end, and the server, after the version from `lg` (first on the overview),
is drawn last below it: a cloud host's long name took the room first. **The overview's table of
every container went**: it was the table `/docker/containers` draws, and under the band it answered
the band's question a second time. In its place the engine was a picture (`engine-picture.tsx` (removed),
on `WireFlow`): compose projects and the containers started by hand, Docker, the networks and
volumes it keeps, with the line as the state (red where a project has a failing container, amber
where one is partly up or a volume has nothing mounting it, dashed where a thing is stopped or
never deployed, moving only where the thing runs). The section's title still counts the
containers and links to their table, and the verdict opens that table narrowed to what is
failing. A picture cannot know its height before its data, so it remembered the rows each side
had (`docker.overview.picture.rows`) and waited at that size; the line, the band and the
projects' cards were drawn waiting too, where the page used to be a loading panel until its
first list. **The stacks are one-line cards** (`stack-row.tsx`): a stack's services no longer
unfold under its row, because a list whose rows grow by the number of services each has is not
read down its columns. The card keeps a strip of the services' states, the state and how much
of it is up, the two sums and the ports in fixed columns, Deploy in a box of one width so a
row with it and a row without end on one edge, then the arrow and the menu. On a phone the state
and the sums are the card's second line.

**The band and the picture went on 30 Nov 2026** (0.9.2), at the operator's request: the two blocks
between the line and the compose projects "look too much", and the band's component, `BarReading`,
is to leave the product altogether, so nothing new is built on it. The compose projects and the
cleanup under them were kept as they were, but for the project cards' arrows (*No arrow on a
card* in the standard). In their place are two lists in the same voice, side by side as the two
under them are, so the page reads as things you open on the left and what happened to them on the
right. D2 asked a reading page to open on a picture then; the operator's decision was the exception for
this page, recorded in the standard's decisions, and since 13 Dec 2026 (issue #721) D2 asks every
page to open on its identity and facts. The pairs stand side by side from `xl` rather
than `lg`: in the half of a 1024px screen a card kept one letter of its name.

**Containers** (`overview-containers.tsx`) names five as cards in the compose projects' shape: what
is failing first, in its tone and with the word for how it fell over (*Out of memory*,
*Unhealthy*, *Crashed*), then the running by the memory they hold, each with its state, how long
it has been up, and its memory over its processor this second. Memory orders them, not the
processor, whose reading jumps between frames, and the order holds until one clearly passes the one
above (`settleOrder`, which moved to `lib/settle-order.ts` so the cards do not depend on the band's
model). The order drawn while the
readings are on their way is not held: the first frame sorts the cards, so the five are the busiest
from the start (`heldOrder`). A card near its memory limit (85%) says how near in words, in amber,
where the colour and a title alone said nothing on a phone. A stopped card says its exit in
Activity's words where the event log has it and nothing started after it, so the same exit is not
"12 minutes ago" beside "12m ago"; otherwise, as after a daemon restart the log missed, it keeps
Docker's own words. What the band's two heads said — what the containers hold together against the
machine — is the section's count, "0.93 of 8 cores · 2.6 GB of 16 GB", against the engine's own
size (`docker info`) before the dashboard's host's, beside the way to every container. The count
keeps one line: it drops the machine's halves in a column under 28rem and the processor under 24rem
(a phone), where wrapped it moved every card down when the readings landed, and it holds its place
as a bone until they do. A screen reader hears the whole figure once, in a sentence, at any width.
The processor is said once a container has measured an interval, so a fresh feed is not "0.00
cores". Once the containers' socket has been down for three seconds, its first attempt included,
the count reads *Not updating* until a frame arrives, not until the socket opens: an endpoint that
accepts and closes flickered back to the stale figures on every retry. The feed sends a frame every
two seconds on a small host (its sample never waits for the disk-usage walk, which every start, stop
and prune makes cold), and its pace is the host's: hundreds of running containers take seconds a
half-cycle. So an open socket that has gone quiet by the feed's own pace reads the same, at once: a
Docker daemon that hangs blocks the listing behind it while the socket and its pings stay up, and
the dots breathed over figures from an hour before. The rule for "gone quiet" is one on both sides of
the socket, stated with the feed ([`docker-files-logs.md`](../../backend/docker-files-logs.md)): once
it has been quiet that long, the feed hands a page that reconnects nothing. The page keeps the pace
across a reconnect, as it is the host's. The dots breathe only while frames arrive: they stop at a
close or at that silence, and an open that brings no frame does not start them again. The Containers
page read the feed by that rule (`useFeedDropped`): the list's dots stand still and its toolbar says
*Not updating* in place of Live (the rail beside a container said *not updating* too, until the
rail went in 0.9.22).

**Activity** (`overview-activity.tsx`) is the band's Recent as the host Overview's Recent activity
reads: one row a container, its product, its name over its image, what it did as a dot and a word
over how long ago, and a press that opens it where it is still there. Its head counts containers
("4 containers changed in the last day"), and says *lately* where the read did not cover the day:
the read of the newest 200 events came back full and reaches back less than a day, or the backend's
log is younger than a day, because the dashboard restarted (a self-update overnight is one). Where
the read reaches back to the log's start, the head's title and a quiet day's sentence say since
when: "Nothing has started, stopped or failed since the dashboard began listening, 12m ago" ("a
moment ago" in its first seconds), as a container's page says it; a full read whose oldest event
came after it says only *lately*. On a phone the count drops its window so the head keeps one line.
A 137 is a crash only with an OOM kill beside it, as the Containers page reads one, and the kill
is "killed for memory", `words.ts`' word, which the strip and the stack pages say too. The card says
*Out of memory*: that is the container's state, the word the Containers table and a stack's services
give it, and "killed for memory" is the event that put it there. The two stand side by side on
purpose (30 Nov 2026), one a state and one an event. Compose's temporary `<id>_<name>` create is dropped
once its rename follows. A read that failed says so in Activity's place with Try again, not that
nothing happened, and *Not updating* does not stand over it. Once the events socket has been down
for three seconds its count reads *Not updating* until a frame arrives: the backend opens every
events stream with its buffered past, `[]` on a quiet host, so the page needs no open to know the
feed is back. The compose cards' strip of services reads an exit by the same rule: a 137 stop is
grey, a failure or the kernel's kill for memory red, on the Stacks page too, which reads the
containers' events alone (`kinds=container`) as the overview does. A kill for memory is known two
ways (`oomKilledIds`): the event log, where it sits beside its exit, and Docker's own flag on the
listing (`oomKilled`). The log forgets (a restart of the dashboard or the daemon, the ring's
eviction); Docker keeps `State.OOMKilled` until the container starts again. So the listing asks it of
each stopped container whose status says 137, the one status `docker stop` and the OOM killer
share, once per exit (`dockerx/oom_verdict.go`: kept by id until the status says a later exit, the
container is seen in another state or five to ten minutes pass), and sends it only when true; no other
stopped container is asked. Docker sets the flag for any process the kernel killed in the run, a
child's too, so a `docker stop` after a worker's kill is a 137 it marks: where the log holds the exit
its word wins, and the flag answers only for an exit the log has lost or not seen yet (its latest
word a start, as the Stacks page's log, polled every fifteen seconds, can be beside the listing's
two). A kill for memory therefore reads red after a restart of the dashboard too, on the overview,
the Containers page, a container's own line (from its own event log since its rail went in
0.9.22), the Stacks page's strip and a stack's own page alike. A deployment's runtime, which inspects its own stopped containers, reads the same flag.

**Disk.** The picture's other half, the networks and the volumes, is a press away in the rail; the
page no longer reads either list. A volume nothing mounts is named for every reader: the cleanup's
last line where the cleanup is drawn (an account with `destructive`, and more than a gigabyte of
images and build cache to reclaim), and otherwise a line under the disk's bar with its count and
size, with no control. The sentence over it says what it counts ("Only 600.0 MB of images and build
cache could be reclaimed"), keeps "not worth a sweep yet" only while the unused volumes hold less
than a gigabyte, and tells a reader without `destructive` that an administrator could reclaim it.
On a phone the cleanup's "destroys data" stands in the item count's column, where beside the name it
left the label one letter.

**Every list waits as many rows as it drew last time** (`docker.overview.containers.rows`,
`.activity.rows`, `.projects.rows`, as the engine picture remembered its rows), and an empty list's
note stands in one card's or row's box (at least: a sentence a narrow screen wraps grows it rather
than running out of it), which is what it waits as next time. So a host with two containers and a
quiet day does not wait as five and five and then jump. On a browser's first visit the containers
and Activity wait as five and the projects as three, and move once.

**A rail beside a page that was laid out without one** (`docker/beside-rail.ts` (removed in 0.9.22)).
A stack's page kept its list beside it from `xl` until 0.9.22, and so did a container's, and both
were laid out for the page's whole width, so their side-by-side blocks waited for 1600px and
1856px where a page without a rail went at 1280px and 1536px. Both pages are the item alone now
(*0.9.22: the container alone*, below, and the stack's whole page under *A stack's own page*), and
their blocks answer to their own column (`useColumnWidth`) or the window. Processes and services
now give their views the same full width.

## Scheduled (§15 pass 2)

Scheduled took the same exit in 0.7.1 and for the same reason: five grey figures over three
tables, and nothing on the page that showed *when* anything ran without reading row by row.
Each figure went where it is said better. Next run is the countdown at the end of the
machine's identity line, to the second, and the one dot on the band that breathes; the account's
jobs and how many are disabled are the counted chips in the Cron jobs head and a fact in the
identity line; the runs cron started in the last day, and those whose output went nowhere, are
the cron log's chips (`ServiceLogs readings="chips"`), the database workbench's answer, which
narrow the log to what they count; timers armed is the timers' head, armed, running now and
stopped as chips with how many start on boot beside them; the package files' lines are a fact
and their section's count. What took the tiles' place is the question they answered one figure
at a time: `components/procs/schedule-band.tsx`, the next 24 hours of all three, said two
ways that agree.

The first shape of it was a lane per schedule on one axis that started now, the next run a dot,
the runs after it ticks, a schedule too frequent to draw a band. In 0.8.6 the operator could not
read it — "is it a calendar? a timeline? what does it show" — and they were right on every
count: nothing said what a dot, a tick or a band was; most lanes were one dot by the left edge of
an empty track, because systemd reports only a timer's next run; the hours were an axis three
lanes up; the times were the browser's while the schedules said the server's, so "every day at
03:30" forecast 22:30; and `/etc/crontab`'s braced daily line named a lane "}". It is now a
chart of the next 24 hours an hour to a column — each schedule that runs in an hour one block in
its kind's `--tag-*` hue (blue for the account's crontab, violet for the timers, cyan for the
package files, none red or amber so no block reads as a failure), stacked with the hourly ones at
the foot so the day's floor is level, the hours named under the columns from *Now* — and one
fixed line under it that says the day in a sentence at rest and reads out the hour or the block
pointed at (§10's readout, one height in every state). Under the chart, **Up next** lists the
schedules in the order they run: each row the clock time, the mark, the name, the schedule in
words, the kind and a countdown, one height; pointing at a row lights its blocks across the day
and dims the rest, so the list and the picture are read together. The kinds are chips that
count and narrow; what the chart cannot draw — work later in the week, what runs only at boot,
what is switched off, and the package cron lines left to systemd — is a line under the list.
The band renders during load in the same shape, so the tables under it do not move when it
lands. Every time on the page is on the server's clock, and the identity line names the zone
when it is not the reader's. A cron line's runs are its expression's (`lib/schedule.ts`); a
timer's are read off its calendar only where it adds no random delay (`timerRuns`), since a
package timer that adds twelve hours fires at none of its calendar's times, and are otherwise
the one run systemd reports. A package's cron line guarded on `/run/systemd/system` does nothing
on a host running systemd — Debian ships it beside a timer for the same work — so it draws no
run, and its row and its page say which timer does the work (`deferredToSystemd`).

The tables under the band took the same pass. A job is named the way the band names it — the
note above the line, `run-parts`' Hourly or Daily scripts, or the program — with the command
that does the work under the name, the schedule in words over its expression in its own column,
and the next run as a countdown over its clock time ("in 2h 23m" over "Tue 00:59") where the
column printed the date to the second. A state that is the expected answer is not drawn: the
cron jobs lost their *enabled* column, the timers their *Startup* tag, and a timer that will not
come back after a reboot says so under its state. The timers say when each fires in words with
the delay its package adds — the backend reads every timer's calendar, intervals and delay with
one `systemctl show` — and what its unit says it is for. The system cron files are one table
grouped under a row per file, where they were a table per file each repeating its header, with
`/etc/crontab`'s worked example (a commented `* * * * * user-name command to be executed` under
a ruler of pipes, which parsed as a switched-off job) left out.

Each cron job and timer opens a full-width page with a link back to Scheduled. The pages share
the same parts (`components/procs/schedule-sheet.tsx`). The three old sheets were tiles, a strip, a command and a log stacked at 20px with nothing
louder than another, and the schedule — what a schedule is opened for — was a line of mono under
the title. Each opens on the schedule as a sentence over the expression it was written as, then
its figures as tiles, then **When it runs**: the next five runs as a list beside the week drawn
as seven days of a mark per run and a count per day, a timer's random delay a wash after each
mark (why certbot ran at 06:41 when its calendar says midnight is the wash, not a sentence);
then Command, Details and Runs, each a title and a hairline on one 24px gutter. A job's figures
are its next run and its runs this week, and its Runs the cron log narrowed to its command; a
switched-off job, a stopped timer and a line left to systemd say which they are first, the last
linking the timer. A timer's figures are its next and last run and how long that took, and its
Runs the service's Runs view. The job editor asks what runs, then when — its frequency a grid
of toggles — over a preview card of the schedule in words, its week and its next three runs,
drawn as the fields change.

## Docker networks (§15 pass 2)

Docker networks took the same exit on 2026-10-08, at the operator's request, because it was the
still page of the section: a column of grey cards, each a name, a subnet and a count, with the
members one press away and nothing on it that moved. The page had no tiles to give up; its three
chips (all, user-created, Docker system) became owner chips that count and narrow by who made a
network — a compose project, this dashboard, standalone or Docker — with Unused in amber beside
them. It opens on Docker's identity line, the overview's, whose verdict is the address pool nearly
or wholly spent, else the unused networks (a press narrows the table to them), else every network
in use. Under it `components/docker/network-band.tsx` (removed) answered what the cards never did, in three bar
readings (§10): which networks carry the traffic, read off their bridges every two seconds and
drawn as spans of one bar in each network's colour; how much of the address pool Docker carves
networks from is taken, one span per network sized by the blocks it holds and the first free block
at the strip's end — the pool every `compose up` takes a subnet from runs out at thirty-one with
the built-in pools; and who joined or left which network, from Docker's events, as ticks on the
last day. A network's colour is a lane hue (`networkHue`, slate for Docker's own) and is the
same on its row's edge, its spans, its ticks and its chips in the containers table, which lists
every container with each network it is on, its address there and the names it answers to, so
"can the API reach the database" is whether two rows share a colour. The band went in December 2026, when
`BarReading` was retired (#722): a network's traffic is its row's, the pool is a fact on the
identity line (*9 of 31 address blocks taken*, the pools and the next free block in its tooltip),
and who joined or left is the Events page's and each network's own Overview's. A network's colour is
now drawn in one place only, its name in the containers table, since the edge (0.9.1), the spans
and the ticks are gone. The sheet became a live
readout: four readings over the bridge's two minutes, the bridge wired to each member in the
wiring vocabulary with a pulse while that member moves bytes, the members as a table, the settings.
In 0.8.7 the sheet became a page (`components/docker/network-page.tsx`), on the process page's
shape: the identity line as a project's header, the views in the address, the networks as a rail
from `xl` (until 0.9.22, *0.9.22: the network alone*, below). Its four tiles went the way every tile row has: members to the identity line, and
received, sent and addresses taken to reading lines (`components/reading-line.tsx`) under the
picture, with a fourth that says whether members answer by name. The picture grew a left side,
where the network leads: out through this server, onto a card, nowhere, and to each other
network a member is also on, which is what the members table's "also on" line was saying one
member at a time. The members are one-line cards that open the container.
Docker's Stacks page took the same exit in 0.7.1 at the operator's request, because it was the
still page of the section: a title over six cards, each a stack's name with its services as a line
of 6px dots under it, so "is the database up" was a dot, an Alertmanager killed for memory read as
grey as a mail server stopped by hand, and "which application is using the server" had no answer
on the page at all. It had no tiles to take apart; what it lacked was readings. It opens now on
the server's identity line — the Compose mark, Docker's version, stacks deployed, services running,
ports published — with the attention verdict at its right end, red where a service fails its check
or exited on an error and amber for the rest, a press of which narrows the table as the chip does.
Under it `components/docker/stack-band.tsx` (removed in 0.9.22) was Services' band for applications, in bar readings (§10)
that were rows under a `ShareBar` until 0.8.5: the five stacks using the most processor and memory
on Live's bar the size of the machine, each a sum over the stack's containers from the containers
socket, a press narrowing the table to that stack; and Recent, the daemon's last starts, exits with
their codes, out-of-memory kills folded into the exit they caused and failed checks, each a tick on
the last day with its time and its stack's name in that stack's lane hue on the line, opening the
stack. The stacks themselves were one framed table of their containers
(`stack-table.tsx` (removed)) until 0.8.7 — a stack was a group row with its containers as rows of readings
under it, which grew by however many services it had; they are one-line cards now (`stack-row.tsx`,
the paragraph on the Docker section in 0.8.7 below), and the containers are the stack's page. What
follows describes that table as it was.
A stack's row is where they add up. A stack's row carries its products, state, how many declared
services are up (a service its file dropped is counted as an orphan, not as a fourth of three), the
summed CPU and memory as plain figures (a counting figure waits to be scrolled into view, and most
rows of a capped table are not), and Deploy when it is down, brand-faced only for a stack never
deployed; a lane in its name's hue (`hueFor(name, LANES)`, a compose project being a namespace) runs
down its containers. Each container is the containers page's readings in Services' columns: the
state with how long — up for, failing its check, killed with exit 137 — CPU as its last hour beside
this second's figure, memory beside a short bar against its limit where it has one, the published
ports, and its verbs. The chips count and narrow (Running, Needs attention in its tone, Stopped, Not
deployed, the last three only while there is one); a stack folds its containers away for the session;
a container's state moves the moment Docker's does and the list is read again when one does, so the
stack's own state follows within the second. Below 1280px the same rows are drawn down rather than
across, chosen once by a media query.

**The Stacks page lost its band and its cards on 9 Dec 2026** (0.9.22), at the operator's request
that it be drawn as the Containers page had been in 0.9.2, alike but for stacks. The bar readings
(`stack-band.tsx` (removed): the five busiest stacks and Recent) went, as the band is leaving the
product; the busiest stacks are a sort by CPU or memory away, and a stack's events are on its own
page and the Events page. The one-line cards became the rows of a grid read as a table
(`stack-list.tsx`), on hairlines with no frame and a heading that holds to the top of the sheet, so
the state, services, cores and memory are read down their columns and sorted by a press on their
heading. What differs from Containers is what a stack is. **What is wrong is said on the row**: the
failing service and what it did ("alertmanager killed for memory", "n8n failing its check"), the
services down in a stack that is up, how long it has been up, when it stopped; a stack with a
failing service is Failing, a chip and the verdict, where it read as Running. Orphans are counted
apart in amber and are not failing. **Who it belongs to**: a deployment's stack is `jd-e<id>`, so
it is named by its project from the fleet, as Containers names a deployment's containers, with the
compose name under it; the dashboard's own stack says so. There is no List / By project cut — every
stack already is a project — so the menu beside the chips narrows by kind (Deployments, Compose
projects, This dashboard). Show it when there are at least two kinds or a selection to
clear. **Choosing several** works as on
Containers, with the stack's verbs: Deploy, Restart and Stop, each stack one call through the
destructive budget, three at once; Stop & remove is never a bulk verb, because it asks for each
stack's name typed. The dashboard's own stack cannot be chosen and has no compose verbs on its row,
for the same reason its containers are left out of a bulk Stop, and since 10 Dec 2026 the
list takes the server's word for which it is (`own` on the stack reads), which knows a dashboard by
the data directory it mounts where its labels and images do not say so; a read-only stack (one the
dashboard did not find a compose file for) cannot be chosen either. Memory's second line is its
share of the host, since a stack has no limit of its own to be read against.
Docker's Images page took the same shape on 2026-10-08, at the operator's request, because it
had no life: four grey lines of disk figures, a notice and a column of grey cards, nothing on it
told apart by anything but its words. It opens on Docker's identity line (the engine's version,
how many images, the layers' size, how many are in use and untagged as facts; the registry's
verdict at its right end, a press of which narrows the table to what is behind, beside Pull and
Build). Under it `components/docker/image-band.tsx` (removed in 0.9.22) asked Packages' two questions of Docker, as two
bar readings (§10). On disk is one bar of what Docker holds — images, build cache, containers,
volumes, each in the colour the Docker overview's `DiskSummary` gives that kind — with the part a
prune would give back hatched inside each span, so the reclaimable share is seen before a figure is
read; each kind keeps its own Reclaim, on the line while that kind is there and on its mark in the
strip, which now calls that kind's own route rather than the sweep (the sweep, Reclaim in the
block's head, also removes stopped containers and networks, which the Images and Build cache lines'
confirmations never said). Registry is one bar of every image by what its registry says —
update available in amber, current in green, pinned and built here in `--tag-cyan` and
`--tag-violet` because they are choices rather than states, unanswered and unused muted — with a
part per answer whose line draws the products in it, each narrowing the table; a check the reader
asked for sweeps the bar. The images are a framed table again (§12): the image as its product, its
registry and tag a step back from the repository; the containers running it by name with their
state's dot, each a link to its page; the registry's answer in the band's colours; its age; and
its size as a figure at the column's edge (a bar under each one went on 2026-11-14: a bar per row
is a chart of rows, and the order already says which is largest). Below `xl` the containers
and the answer join the name's second line as a dot, a count and the word. A pulled image rises
into the table (`useArrivals`), and its row says *Pulling…* while its pull runs. The pull dialog
draws a row per layer from Docker's stream, received bytes in `--chart-2` and written ones in
`--chart-4` (§10), with the raw transcript folded. Each answer's mark in the Registry strip is its
dot in the span's colour and its count; a count alone did not say which answer it was.
An image's detail was a sheet (`?image=`) until 2026-11-14 and is a page, `/docker/images/<id>`
(`docker/image-page.tsx`), on a container's and a process's shape. Until 0.9.22 it had the table's
list beside it from `xl` as a rail, a picture on `wire-flow` of where it comes from and who runs
it, and four views (Layers, Containers, History, Configuration).

**0.9.22: the image alone.** On 10 Dec 2026 the operator asked for the image's page to be
overhauled as the container's was (*0.9.22: the container alone*, below). The page is
`Page fill="workspace"`: the back line, the identity line, three views under a hairline, and the
open view the full width. The rail went with its Alt+↑/↓ walk and `image-rail.tsx` (removed in
0.9.22); the picture went with `image-picture.tsx` (removed in 0.9.22), each fact it drew now said
where it is read. The identity line is
the image as its product, its name, the registry's answer as its state, and its size, age and
users as facts (the id is in Configuration and the menu copies it); the one command is Pull, Tag
where no registry can serve it again, and the rest are in the menu with Remove last. Layers'
count is read with the image, after the strip is drawn, so its tab holds two figures' room from
the first paint (`countRoom`): Configuration stood about 20px further right once the count
landed.

- **Overview** is read in the page's gutter, in the order it is asked about. *Source*: the
  registry as its mark and name with the repository, or why there is none (built on this
  server, or a rebuild took its name); the registry's last answer coloured, with when; a tag
  that moves; the version its publisher stamped. Its **Check** asks the registry about the
  image's names again (`/docker/images/updates?refs=…&refresh=true`), which is how an image
  nothing runs gets an answer at all. *Containers* is a framed table (§12) of the containers
  made from it, each a way to its page with its project and service and its state; an image
  nothing uses says so in one line, with what removing it frees and Remove beside it.
  Source and Containers sit side by side from 56rem of reading space. A phone keeps the project
  link alongside the container name and state. *Largest layers* ranks the three largest steps
  by size, with their build numbers. Each opens that step in Layers.
- **Layers** is what were Layers and History, the same steps twice. It is a workbench: a table
  of the steps (the layers that hold bytes, or every step, a filter) with the picked one read
  whole beside it (its instruction with a RUN's command coloured by `ShellWords`, its build
  arguments, what it adds and its share, when it was built, the name it finishes), opening on
  the largest. Filtering keeps a selected step only while it matches, otherwise showing the
  largest match or the last metadata step. No matches clears the detail. On a phone the step
  opens on its own with the way back, and changing the filter returns to the list. A step's
  credentials (a build argument by its name, an ENV, ARG or LABEL value whole, a password in
  its command) are masked until the Reveal beside the count, as Configuration's are, and the
  Overview's Largest layers never shows them. A RUN under a SHELL step is read under that
  shell; an exec-form RUN's last build argument is one word, since history cannot tell its
  spaces from the command's. A history Docker could not read says so with Docker's words and a retry
  (`historyError`), where it said the image had none.
- **Configuration** (`image-configuration.tsx`) puts **Reveal** beside **Runs** and
  **Docker inspect** below the settings. Both read the image's inspect document
  (`GET /docker/images/<id>/raw`, masked by `maskInspect` and withheld below `system.admin` as
  a container's is). The settings show how it runs, its health check, its
  names with each kind of reference a word with its meaning on hover, the publisher's labels
  with the rest behind their count, and its environment as every environment is drawn.
  The ID, tags and digests each have a copy action. Settings and the inspector have
  separate Reveal controls. Closing the inspector masks its values again.

`?tab=history` opens Layers with every step listed, and `?tab=containers` the Overview, so an
old link lands on the view that holds what it named. The rows of Layers and of the containers
are one line in every state (*List rows never grow*); nothing opens over the list.

**The Images page lost its band and its frame on 10 Dec 2026** (0.9.22), at the operator's request
that it be drawn as the Containers page had been in 0.9.2, alike but for images, keeping Reclaim
("I like the reclaim feature … integrate it better"). The two bar readings went, as the band is
leaving the product, and the framed table, `image-table.tsx` (removed), became the rows of a grid
read as a table (`image-list.tsx`), on hairlines with no frame and a heading that holds to the top of
the sheet and sorts by every column. **What the band said moved into the list.** The registry's
answer is a column (the answer over where the image comes from) and a menu beside the chips, with
when the registries were last asked and Check now at the toolbar's end, where the Containers page
says its feed is live. **Reclaim is the list's own verb**: an outline button on the toolbar naming
what it gives back, opening the overview's cleanup decision scoped to images (every unused image,
the untagged and the build cache chosen, stopped containers offered), so each kind is still chosen
or left as the band's per-kind Reclaim allowed. Each row says beside its name what a choice takes
with it: the unused images' prune takes the untagged too, so those are chosen with them and cannot
be left out alone ("with the unused"), and stopped containers chosen with them take the
images they were made from ("and their images"). Chosen with the untagged and not the unused, they
take any untagged image only they used, which the preview cannot count: the row's `?` and the
overview's confirm say it as a possibility, and nothing is said beside the name. The words sit in
the row, never in a note under the list, so ticking a box does not move the centred dialog's boxes;
a phone gives them to a reader and the row's `?` says the whole sentence. On a phone the dialog
leaves the item count to a reader, so the kinds' names are read whole. The preview is read again as
the dialog opens, and the figure is Docker's own, which leaves out a layer another image shares.
The rows it would give back say "reclaimable" under their size. What the band also showed — the
containers' writes and the volumes' size — is the overview's disk reading; a volume is the data and
is removed from its own page. **Choosing several** works as on Containers, with an image's verbs:
Pull, one image after another and unconfirmed as a row's Pull is, which brings every image with an
update up to date in two presses; and Remove, named first and paced through the destructive budget,
leaving out the images in use (Docker refuses them) and saying so. The use chips became toggles kept
for the tab, as every Docker list's are; they had been the page's arrangement, kept for good.

## Docker volumes (§15 pass 2)

Docker's Volumes page took the Images page's shape on 2026-10-08, at the operator's request,
because it had no life: three chips over a column of grey cards, each a name over "1 container".
It opens on Docker's identity line (the engine's version; how many volumes, the bytes they hold,
how many are mounted and how many a backup job covers as facts), laid out since 0.8.7 as a
project's header: the verdict beside the name — how many volumes a prune would delete, a press of
which narrows the table to them — and Create volume as the one command at the far end.
Under it `components/docker/volume-band.tsx` (removed in 0.9.22) asked two questions the cards left
to be added up, as two bar readings (§10). Held by was the Processes band asked of storage: the
stacks and lone containers holding the most, as spans of one bar the size of every volume, a stack
taken down saying so in amber. Mounts was every volume by where it stands — in use in green, held
by stopped containers in `--tag-cyan`, left by a stack in amber, not mounted in `--tag-violet`,
anonymous muted — with the part a prune would take hatched inside each span and the Prune command
in the block's head naming the bytes. A press in either narrowed the framed table under it
(`volume-table.tsx` (removed)), whose rows were `h-16`.

**The band and the frame went on 10 Dec 2026** (0.9.22), at the operator's request that the page be
drawn as the Containers page had been in 0.9.2, alike but for volumes, and that the reclaim be kept
and fit in better. The page is the identity line and the list, which is the page: a toolbar on the
page's ground, then a grid read as a table (`volume-list.tsx`) whose heading row holds to the top
of the sheet, on hairlines, with no frame and no scroll region of its own. Its columns are the
volume (the product whose data it holds, its name with a compose prefix a step back, and whose it
is under it), the containers that mount it by name with their state's dot and the path they see it
at (`ro` where they cannot write; past two, the first and a count of the rest), where it stands over
whether a backup covers it, its age from `2xl`, and its size as a figure; the headings sort and hold
still under the pointer. At the default text size every volume row matches its loading row.
With a mouse the rows are 57px tall from `xl` and 107px below it. With a coarse pointer
the name and holder each take a 44px line, bringing those heights to 89px and 141px.
When the list has less than 16rem, the name and owner can wrap below the mark and menu.
The status, backup and size stack, so the row can grow to fit its contents.
**Who holds what** is the holder menu beside the chips, each holder with its bytes and count,
and the list **cut by holder** (List / By holder, from `md` and
only while there are two), each group's head its name, a link to its page, its count and bytes,
and "nothing of it runs" in amber for a stack or deployment none of whose volumes is mounted; the
volumes nothing mounts come last. **Where each stands** is the chips: In use, Stopped, Not mounted,
Reclaimable and No current backup. Each shows its count after the dot. Keep In use on a
populated list and show other filters if they have matches. A selection stays available to
clear even after an empty or failed refresh. Loading chips and the holder menu reserve
space before the counts arrive. A server with no volumes shows the empty state. **Whose a volume is** follows the containers' ownership
(`volumeOwner`, `use-volume-owners.ts`): a deployment's volume, whose compose project is
`jd-e<environment>`, is named by its project from the fleet, as Containers names a deployment's
containers (a staging environment's as "shop · Staging", its leftover volumes too), though a
`jd-e5` its own containers do not call a deployment stays a compose project; the dashboard's own
volumes say Just Dashboard; then the compose project, then the lone container. Only the
containers socket says that the dashboard run under another compose project's name is the
dashboard, or that a lone container is a deployment's, so a remembered holder holds the list in its
ghosts until the socket's first frame, its close or six seconds (`useOwnersWait`,
`VOLUME_OWNERS_WAIT_MS`), as the Stacks list holds a remembered kind; dropped at once, it showed
every volume and narrowed a moment later. A holder that has gone since it was chosen is no filter
(`holderInForce`). **The reclaim is the list's own
verb** (`useVolumeReclaim`): Reclaim at the toolbar's far end, with what it frees on its face
("Reclaim 2.9 GB"), where Containers keeps Live; while a mouse rests on it or the keyboard is on
it, the rows it would take are washed in amber, so what goes is seen before the dialog names it (a
finger has no hover, and its tap's focus marks nothing, or the wash stayed after the dialog
closed; a button taken away under the pointer takes its marks too). The verdict and the
Reclaimable chip narrow to them, and the palette has it. Its confirmation reads the list again
first, as the band's did. **Choosing several** works as on Containers (`volume-bulk.tsx`): from
`xl`, for an account that may destroy, each row nothing mounts has a box (a mounted one's is
disabled and says why, since Docker deletes only a volume nothing mounts), and a bar at the foot
deletes what is chosen, one call at a time through the destructive budget, naming a deployment's
volumes and pointing to its page; what fails stays chosen. A volume that mounts a folder or a share
(`mountType`) can be chosen too, and its delete, like its row's Remove, says that Docker forgets
it and what it mounts keeps its files (`deleteKeepsFiles`): Docker's delete unmounts it and removes
only the empty mount point. It is the reclaim done by hand, for the reader who wants to keep some
of what a prune would take. On a phone each row is the name and owner over its standing, backup and size,
and nothing on it is cut.

A volume is a page of its own since 0.8.7 (`/docker/volumes/[name]`, `components/docker/
volume-page.tsx`). It was a sheet over the table (`?volume=`, which now redirects to the page),
then a page with the table as a rail from `xl`, an Alt+↑/↓ walk, a wiring picture of who mounts
it and where it is backed up (`WireFlow`), and four views. On 10 Dec 2026 it was given the
container page's shape (PR #696, *A container is the whole page* in the standard): no rail and no
walk, no picture (*No illustrations*), the volume and its views the whole width of the sheet
(`Page fill="workspace"`). The page opens on the volume's identity line (`volume-identity.tsx`):
the product whose data it holds, its name, where it stands beside it ("mounts not read" when the
container listing failed — the server says so as `usersUnread` — rather than a prune it cannot be
sure of), and only the facts that are not the expected answer: its size, where it is kept when
that is not this server's disk, the stack that holds it, and whether a backup covers it. Back up…
is the one command where no running job covers it and the reader may write one, and it hands the
form the folder the files are always in: a bind volume's mountpoint is an empty folder while no
container runs, so a job of it archived nothing. A share's, a tmpfs's, another mount's or another
driver's volume has no folder here a job could archive, so it has no Back up… anywhere (line, row
menu, palette, the coverage card): its backup fact says "not backed up here" (a tmpfs's "nothing to
back up") with the reason on hover, and the list's "N of M backups current" and
the Coverage head's "N of M current" both leave it out. It stays out of No current backup and Needs
attention too.
A job that takes only the empty mountpoint (`emptyBy`, made by Back up… before it read the folder)
is named on the backup word's hover, so a volume that reads not backed up beside a job made for it
says why rather than dropping the job without a word.
The menu holds Remove and Copy name. Open in Files needs a data path or mountpoint, and Copy path
needs a mountpoint. Configuration shows the creation time and path. The page view list becomes a
picker on narrow screens. Links use `?tab=`, with `?tabs=` accepted and normalised on arrival.
The old `?tab=mounts` and `?tab=backups` open Overview.

**Overview** (`volume-overview.tsx`) explains what a prune would do when nothing mounts the volume.
Mounted by and Backups use linked rows (`ChoiceRow`). Each container's path and read-only flag sit
under its name, with its state in words even on a phone. A job shows its destination and last result,
plus the schedule where space permits. Contents measures the local folder with `/files/usage` and
lists the largest entries. Choosing one selects it in Files if it still exists in the root listing.
An empty folder says so. Failed reads offer another attempt and a failed refresh marks the previous
volume or coverage reading as stale. Backup warnings come first on the identity line.

**Files** and **Configuration** are workbenches held to the window. Files (`volume-files-tab.tsx`)
uses the Files manager scoped to the volume's data (`volumeFilesRoot`). The volume button returns
to the root, and each mounting container links to its Storage. A share is available only while a
container uses it. A volume whose files are never on this server has no Files view.

The pass corrected what the page said about prunes. The cards called a volume whose only
container was stopped one "prune would delete", and the prune dialog said a stopped stack's data
would go. The daemon takes a reference for every container that mounts a volume, running or not,
and its prune removes only the local volumes without driver options that nothing references
(`volume/service.Prune`, `ByReferenced(false)`). What it does take is a volume whose containers
were *removed* — the stack taken down with `docker compose down` is the common case, and its
Compose labels still name it, so the page says which stack left it. The warning names the
**Reclaim** action and the amount of data it will delete when the size is known. When mounts
could not be read, the warning says so and makes no claim about deletion. A volume's standing is read
from the container listing rather than Docker's reference count, which comes from a disk-usage
walk the server caches for minutes and still says *held* after a `docker compose down` in a
shell. The list route says what a volume's driver options mount (`mountType`) without carrying
them, since a CIFS `o=` holds the share's password; the volume's page reads them from inspect
with such values masked. The prune confirmation reads the list again before it opens, and afterwards says
any volume Docker deleted that it did not name, or kept that it did.

A volume's Configuration (`volume-configuration.tsx`) puts **Reveal** and **Edit** on the
first section where available. Only administrators can reveal values. The server already
withholds credentials from other roles. The settings (`volume-config-settings.tsx`) share one
centred column with the inspector. They include the volume's entry from its compose file at the file's line numbers, masked as a
service's block is, with `external` beside its place when the file declares it so (a volume compose
did not make is found in the file of a stack whose containers mount it); Storage, where its data
lives said as words (`mountWords`: "NFS share 192.0.2.10:/exports/media", "bind of /srv/data",
"tmpfs, 64 MB") with the raw options under them, the driver only when it is not `local`, the scope
only when it is `global`, the whole name only for an anonymous volume the identity line shortens;
and its own labels, with Docker's and Compose's bookkeeping (`com.docker.compose.*`, the anonymous
marker) folded into one line under them. Opening **Docker inspect** fetches the raw document.
`DockerInspectSection` uses `VOLUME_INSPECT` to show the volume's own fields first, then Options
and Labels. The filter searches only visible values (`maskVolumeInspect`).
Edit opens the stack's compose file and is offered only where a file declares the volume: Docker
cannot change a volume's driver, options or labels once it is made. Options and labels are masked by
the server's rules on screen too (`maskPairs`, `redactOption`: `maskLabelValue`), so a CIFS `o`
shows its address and user and hides only the password. A failed Compose read offers a retry
alongside Storage and Labels.

For containers, images, volumes and networks, `?tab=inspect` opens **Docker inspect** below
the centred D8 settings column. Following a link or going back between Configuration and
Inspect resets both reveals. Closing the inspector always resets its own reveal.

## System users (§15 pass 2)

An account and a group each have the full page (17 Dec 2026). Their views stay in the address,
the link above them returns to System users or Groups, and the save bar stays with the edit.
The list owns its search and filters. Removing its duplicate also removed the arrow buttons and
Alt+↑/↓ shortcuts for switching accounts or groups while editing.

System users kept its four and changed one: the Locked count became a filter chip over the
cards beside who can sign in and who administers the host, where it also narrows the list, and
its tile went to the administrators — the members of `sudo`, `wheel` or `admin`, amber while one
of them needs no password. It took the exit in 0.7.1, at the operator's request, because four
counts with no name in them stood over a column of cards and nothing on the page moved. Accounts
is the identity line's *6 people* and the chips' All count; Can sign in the line's fact and a
chip; Administrators a chip and the Can become root block; Last sign-in the line's last fact
(who, how long ago, from where) and the first block of the band. The line is the Overview's
(`HostIdentity`: the people as their faces, the host's name, the people, who can sign in, the
keys authorised, who signed in last) with the verdict at its right end — how many accounts need
no password and how many of those are administrators, a press of which narrows the cards to
exactly the accounts counted, beside a *No password* chip drawn only while there is one. Under
it a band, since removed in the third pass below, answered what the tiles never did, three blocks over
the accounts the page held: **Last sign-ins**, one lane per account on an axis of 24h, 7d or 30d
that ended at that second, each a dot in the account's initials hue that moved toward now as the
clock ran, with a halo while the sign-in is under two minutes old and the places it came from
drawn as the network they are on; **Can become root**, every account with `sudo`, `wheel`,
`admin`, `docker` (root by another name) or uid 0, those needing no password first and locked
ones last; and **SSH keys**, one bar of every authorised key shared out by account, in the hue
each account had on the cards. A press on any row opened that account's keys sheet. The cards led
with the account that needed no password and a new account rose into the list (`useArrivals`).

It took a third pass in 0.8.2, at the operator's request, because the band said nothing on the
servers it is mostly used on: "Nobody signed in", "2 never signed in" and "No account has an
authorised key" filled the top half of the page, and every figure in them is a column of the
table that replaced the cards. So the band went, and what it was for became the findings under
the line (`accountFindings`): each a thing to change with where to change it, and none at all on
a host with nothing to say, so there is no green line to learn to skip. The line's verdict went
for a harder reason. It read "No account signs in without a password" over a host where root
signs in with one, because root is a system account by its number and the page left system
accounts out by default. Root is in the list now whatever the switch says.

## The host Overview (§15)

**What the Overview looks like after these passes**, as a checklist for the page you are on: the
machine's identity line first (`HostIdentity` in a project's layout — its distribution drawn as
itself, *Online* as its state, the processor and hypervisor as bare marks among its facts, *Open
terminal* as its command and the rest behind `⋯`); Shortcuts, a run of four `ShortcutCard`s; a
Resources `Section` whose head carries the way on to Metrics, holding the readings that move as
`ReadingLine`s — each a glyph on its measurement's hue, the reading as words and its figure
gliding to every frame — and then a capacity bar per filesystem. Next come the
Deployments section; three pairs of plain blocks — the shells beside the drawings and boards, the
databases beside the backup jobs, the top processes (a `RankList`) beside the activity list; and a
`Section` holding eight `ChoiceRow`s, one per module, each one sentence, a state and the products it
counts. No frame anywhere on the page — the shortcuts, project cards, shells, drawings, databases,
jobs and modules carry the lit edge of a thing you take, which is not one. Everything that arrived,
rose.

**Its figures became sentences in 0.8.7.** Until then the readings were a four-tile `StatGrid` with
a fifth tile in a Storage band, and the modules a `StatGrid` of eight `StatLink` tiles: thirteen
metric cards on the page the operator, having had them taken off a project's Overview (§16), wanted
none on. A tile said "9 / running / 11 containers · 2 stopped" and left the reader to join it; the
row says *9 containers running, 2 stopped*. The page is still this section's reference for
everything but pass 2's tile: on a page being brought to the deploy pages' shape a figure is a
`ReadingLine` or a row's sentence, and the tile stays where a run of figures is read as a table
(Metrics' five, the Docker overview's). Its waiting state changed with it: the machine's line and
its readings are bones at their heights (`components/bone.tsx` holds a line of words open) and every
block under them has its place before the socket's first frame, where the whole page had been
four grey boxes. The expensive inventories below the fold join their polls as those blocks approach
the viewport. Health, version and update notices keep reading from the start.

**It took a third pass in 0.8**, at the operator's request, because it did not include what the
product does: Terminal, Excalidraw, Files and Remote Desktop were nowhere on it, Databases
and Backups were one figure each, and the only thing it offered to *start* was a project. Nothing
above was taken back; what the page gained is the answer to "what was I doing, and how do I start the
next thing". **Shortcuts** opens the page under the identity line: a card per thing a visit
starts, each counting what it adds to (*6 projects*, *3 open · operator*) so it is data rather than a
caption (pass 8), and gated
on the section and on the capability its destination checks — a shortcut that opens a refusal is a
dead button. New drawing makes the drawing where it is pressed, as the list's own New does, and
opens it.

The run grew to eight and in 0.8.5 was cut, at the operator's request, to the four that are started
from here rather than from their own pages: New project, New terminal, New drawing and Browse files.
Add a site, Add a database, Add a computer and Back up each have a section one press away that opens
on the same verb; the list of sites, read only to count on its card, went with it. Four took a card
of their own, `ShortcutCard` in `overview/shortcuts.tsx`, rather than `ProductCard`: that is a button
you pick one of in a form, and these go somewhere, so each is a link across its whole face that opens
in a new tab like any other. The run is laid out against the content's width by a container query, two
by two until 42rem and four across after it. The sidebar makes the window's width no guide to
what a card has. Below 20rem the side padding tightens to keep both labels. Below 16rem, as on
a phone with enlarged text, each link takes a row with its count below the name and mark. A card stays about 56px tall on a phone and 60px beside a wide run. The three
creation shortcuts show a `Plus` where the label leaves room. Browse files opens without a trailing
arrow, like every other destination card.

Under Deployments, three
**pairs**: the shells open on the server (`workspace.tsx`
— working first, each drawn as the program in it, a row opening `/terminal?session=` on that session)
beside the drawings edited last, each its own preview; the databases (the
control center's fleet read, its order, a row opening the database's home) beside every backup job
(`data.tsx`); then the processes beside the activity, as before. A pair holding one block lets it take
the row. Every row in the first two pairs is taken, so it is a `ChoiceRow` or a lit card (pass 3).

Databases and Backups left the tiles for their blocks, and the System services tile (systemd's
running services, or its failed units as the figure in red) and Remote Desktop took their places.
The Backups tile had said *Last run OK* off the newest run on the server, so a nightly job that failed
was hidden by an hourly one that succeeded after it; the block counts and orders every job by its own
last run (`order.ts`, unit-tested). Every tile's figure is now a count with its word as the tile's
`trailing`, as the readings write *6.5 GB free*, because the tiles went two to a row on a phone
(`StatGrid dense`, the readings too) and *3 certificates* at 24px did not fit half of one; the
products in a tile's hint are left out below `sm` for the same reason. On a phone the fleet keeps its
worst three, so at 375 px the page holds its four new blocks and the shortcuts in about the height
the old one spent on eight full-width tiles and six stacked projects.

The 0.7.1 pass asked of each block whether it answered the question a reader opens the page with,
and two did not. The Health panel that stood between the readings and the projects — the
recorder's findings with every module's beside them, and a sheet of fixes behind each — was removed
on 2026-10-08 at the operator's request, with `GET /system/health` and the advisor routes behind it;
the machine is read from its readings and each module from its own tile and page. The
projects, which are why most visits happen, were one figure on one tile; they are the fleet's own
cards now, worst first and two rows at most, and the tile went to Git. And nothing on the page said
*who* was spending the CPU the first tile reported, so the Metrics page's top processes sit beside
the activity list, which reads the last day rather than the last hour: an hour was "Nothing in the
last hour" on most visits. The two headers there share a height so their hairlines meet across the
gap (§15 pass 9). Each activity row shares the audit trail's product mark, with a
source name in its stable lane hue. Common actions read as verbs with the target stepped back in
monospace; the original action and complete target remain on the title. A status word and dot name
the outcome: an audited request is Accepted, while a deploy or backup is Succeeded only when its
recorded run detail says so. Failures and warnings keep their state hues, and pending or running
work is never labelled successful. The exact time sits below the outcome, the elapsed time and
recorded detail below the action. The header offers the full Audit log to administrators, matching
the trail's `system.admin` capability, without making these readings into destination cards.

## The Overview's top (§15)

The top was taken apart once more in 0.7.1, at the operator's request, because it read as a still
row of five numbers under a line with a button stuck to its end. The Metrics button had been the one
control on a line that otherwise only describes, beside the verdict, wearing the rising-trend glyph
where the sidebar draws Metrics as a chart: it is now the readings' own `Section` head, worded and
drawn as Deployments' "All projects" is, beside a `Status live` that is the truth about the socket
(*Live* while it is open, *Reconnecting…* while it is not, because the figures are then the last
frame). The fifth tile — the fullest filesystem's free space over a thin meter — was the one figure
in the row that fills rather than moves, and the one that could name only one disk, so storage is a
band under the four (`components/overview/storage.tsx`): every real filesystem, up to four
and two to a row from `lg`, as its name and free space over a wide bar over its size, device
and read and write, the free space in the bar's tone — beside a Disk I/O reading under Network, live
and with its hour like the four, so the band keeps the tiles' columns. The hours now draw through
`TileTrend`, which leaves out a line that never moves on a scale of its own; the page's own copy of
it had drawn a steady network as a band filled to the top. Which four was the fullest until 0.9.2,
when shares came in and a boot partition stood where a nearly empty 5 TB storage box did not: now one
past its line comes first, then the root, then the largest (`pickFilesystems` in
`overview/filesystems.ts`). A share's row says its size and where it is from and no read and write,
which it has no device here to count, and on Metrics it has no scan, which would read the whole of it
over the network.
What made the four "alive" is the sanctioned motion and nothing new: each figure is a `NumberTicker`
(`LiveFigure` in `components/live-figure.tsx`) that counts up once on arrival and then glides
to each two-second frame, its unit held outside the count so 980 KB/s becoming 1.0 MB/s swaps
rather than counting down; the CPU figure carries a bar per core from the same frame (the busiest of
neighbours when there are more than 32), which says whether 90% is every core or one pinned; and
each tile's name is keyed by its sparkline's series colour (a 2×10 bar until 0.9.1, a round dot
since, when the operator took every colour bar out).

The 0.7.0 pass took two things off it that had been saying the same figure twice: a strip of metrics
of uptime, processes and cores in the header's corner (facts about the machine, now in its identity
line; the cores were on the CPU tile as well) and a "Last hour" panel of four sparklines whose every
value repeated the tile above it (the sparklines are in the tiles now). The Metrics page opens on the
same identity line with the processor as its mark.

## Metrics (§15)

**Metrics took the Overview's readings in 0.7.1**, at the operator's request, because beside the
Overview it read as the dead page of the two: ten grey tiles over still meters, and every chart a
pale line in the same few hues whatever it measured. Its readings are now the Overview's — a
`Resources` section headed by the range control. A caption spells out the live or zoomed span.
The selected preset already says how far a recorded window reaches. The live connection state sits
beside the machine name. Range and pause control the section's five readings (CPU with a bar per core, memory, load, network, disk I/O), each figure a `LiveFigure`
gliding to every frame, keyed by its line's colour and carrying the window on screen as its
`TileTrend`, so picking 24h redraws five shapes before a chart is read. A tile with no line yet
(load on the live feed, anything while the record is off) keeps a meter against its ceiling. The
other five tiles each said what a block below says better and went to it, as the Runtime page's
did (pass 2): storage to the filesystems, pressure to the head of its chart, the processes to
Load's, sockets and open file handles to Sockets', the hottest sensor to Temperatures. Below them
the page is one `Section` per resource rather than two long runs of charts with the hardware as a
third: **Processor** (the utilisation chart beside the cores, each a column filled to its share in
the processor's colour, and the temperatures under them), **Memory** (where the memory is — what
programs hold, the cache, what is free, as one bar with the span the kernel calls available drawn
over it, and swap — beside its chart), **Network** (throughput beside sockets, and the interfaces,
each as its owner's mark and a bar of its in and out against the busiest), **Storage**
(the Overview's filesystem rows with their scan, beside capacity; throughput, operations, latency
and inodes), and **Saturation** (pressure beside load). Every series takes its measurement's hue
(§10). Neighbouring heads share a height so their hairlines meet (pass 9). The "Click a chart to
pin a moment" caption and the shortcuts button that stood as two lines above the identity line are
gone: the shortcuts are its last control, and the pinned moment's strip appears only while a
moment is pinned, held at the top of the scroll because the chart it was pinned from is usually a
screen down.

## Docker events (§15)

**Docker's Events page took the overhaul on 2026-10-08**, at the operator's request, because it
was the greyest page in the section: one plain column of 13px sentences with a grey dot each, no
figure anywhere, and a database in a restart loop as sixteen identical rows that pushed everything
else off the screen. It is `components/docker/events-page.tsx` over three files beside it. It opens
on the Docker section's identity line (Docker as its mark and version, the host, how long the
dashboard has been listening and how much it has kept) with the verdict beside its name — a loop
still going is named, then the containers that failed, then *Nothing failed* — beside the socket's
`Status live`, and at its end a 1h / 6h / 24h / All window that every block below reads over. Pass 2 was kept
the Logs page's way until 0.9.0: four `StatButton` tiles (failures, restarts, created or removed, external),
each counting up as it lands with its shape across the window as its `TileTrend`, keyed by its
line's colour, and each narrowing the table and the feed to what it counts. Since 0.9.0 they are
the band every Docker page opens on (`event-band.tsx` (removed)): what happened as one bar of four kinds,
each a press that narrows the page, and Recent, the newest of those on the window's axis, with the
window on the band's line. Since December 2026, when `BarReading` was retired (#722), the four kinds are
counted chips in the toolbar below the containers heading. The window stays beside the heading
so it does not move when chips appear. The feed starts with the newest events. The containers the
record names are a framed table, one row each and worst first (`event-activity.tsx`): the
container as its product with its last outcome in the corner, its state now from Docker's own
listing (a loop shimmering, *out of memory · 25m ago*, *Removed*), its window as a lane of marks —
each outcome in its hue, a failure a dot, a loop a red band, dashed where the dashboard was not yet
listening, the newest mark breathing for two minutes — its failures, its comebacks and who last
acted on it. A row narrows the feed; its name opens the container. The feed (`event-feed.tsx`)
folds a restart loop into one row, whose events open in a popover off its button so the row keeps
one height, and a container's run of events moments apart (a restart's kill,
exit, stop, start and restart) into another (`foldBursts`), each row its product mark, its subject
with its project and who did it with the audit log's account of how that is known; a row new
since the page opened rises. The feed is a plain section since 0.8.7 — a title, a hairline, a
hairline between rows, scrolling with the page — where it was a framed panel with a scroll of its
own: it is sentences, and the frame is the table's above it. An exit moments after a `kill` of the same container that ends a
process (TERM, KILL, INT, QUIT — a reload's HUP does not), or within moments of Docker's `stop` for
it (Docker 29 writes the stop first), with no start or other exit between, was asked for, and is
read as the stop it was (`settleAskedExits`): a restart pressed here used to
count as a crash because most programs answer SIGTERM with 143. The colours are the sanctioned ones: state hues on
outcomes, `--tag-*` for kinds (created or removed in cyan, external in violet). A project's name is text in
its line's own ink on every Docker page; only the dot before it in a list carries its lane hue.

## A container's page and a stack's page (§15)

**A container's page took the Overview's line in 0.7.1** (2026-10-08), at the operator's request,
because it was the page with no life: a strip of four grey label-and-value pairs (container, image,
id, compose stack) over a filled tab list, and an Overview of three columns of grey fields, a run
of port tags and a second list of the same ports, with nothing on it that moved. Each of the four
went into the identity line (`docker/container-identity.tsx`, through `HostIdentity`): the
container is its product's mark with its state in the tile's corner and its name as the title; the
image is a fact with its tag in ink, the project a link in the line's own ink (a volume's page says
its project the same way), the uptime ticks, the restart policy is said as what it does ("restarted
unless stopped"), and the id copies. The verdict at the line's end (`docker/container.ts`) is the
one Docker's state cannot give: a container failing its health check is not "Running", and a crash
loop is not "Restarting", the word a deliberate restart gets — the failure diagnosis tells the two
apart. The views are the underlined strip (`ViewTabs`) with Environment and Storage counting
what they hold. The Overview reads in the order a reader asks: why it is not working (the failure
notice, its evidence a column of facts, and nothing at all for a healthy container — the line
already says it); what it is using (`container-readings.tsx`: the Overview's four readings, each a
`LiveFigure` gliding to Docker's frame every second with its last hour as a `TileTrend` keyed by its
series colour, memory as a `Meter` against a limit where it has one); what is wrong with it; a
picture of how it is reached and what it keeps (`container-picture.tsx` (removed), the runtime map's three
lanes, the runtime map itself removed on 14 Dec 2026: each published port as where it is reached from and each network as the
name it is reached by, the container as its product, each volume, folder and tmpfs it mounts — the
line amber where a port answers around the firewall, red where Docker's socket is mounted, dashed
where a thing does not outlive it, pulsing while it moves traffic); the containers it runs beside
as a live framed table (`container-company.tsx`, its project or failing that its own networks, off
the containers socket, this container the selected row); then what just happened to it
(`container-recent.tsx`, Docker's events with a loop folded to one row) beside how it runs (the
command coloured by `ShellWords`), and its ports and networks as framed tables. The Environment tab
is the variables the container was given over its image's defaults, with a filter that does not search
a hidden value (8 Dec 2026, below). The page draws every verb the
container has — it used to draw only the inline three, so pausing or removing it meant the list.

Each of its other views then took the pass of the page it stands in for, so a reader who has learned
that page has learned the tab. Usage is a project Runtime's charts (`deploy/runtime-usage.tsx`),
with the container's own crashes and folded restart loops as its markers, under four reading lines
in place of the Runtime's tiles (8 Dec 2026, below). Storage is the Files manager held inside the
mounts (0.9.22): the same `FileManager` as `/files`, scoped to the picked mount, so a volume is
worked on with every Files verb rather than a smaller browser; the mounts are its sidebar and what
the container keeps only in its own layer is a place there, *Not kept*. Logs is a deployment's Logs page (0.9.22): a
workbench of Output and Events with no readings over it. Configuration and
Inspect became one tab on 8 Dec 2026 (0.9.22), the operator finding they "kind of do the same thing":
Settings reads the inspect document as a settings page (the Overview's How it runs moved there),
Inspect is the run page's Details shape, a rail of the document's sections beside the picked one in
the `CODE` hues, and Edit is the specification in the code editor with its edited fields in
`--git-modified`, previewed as compose before a confirmed replacement. Shell is a workbench, its
strip saying the account and the directory and its first commands on the keys' strip. The
Environment tab colours each value in its kind's code hue.

**Usage and Environment read for what they are opened for (8 Dec 2026).** The operator asked for
every tab of a container's page to show what matters and hide what is useless. Usage opened on the
Metrics page's five tiles over the charts and closed on a Breakdown of four more panels (an
allocation bar, a quota grid of tiles, a limits block with its own form, an interface table), each
with a paragraph, so the one figure a reader came for — is it near what it is allowed — was said
three times a screen apart. Now `RuntimeUsage` takes the container's own `readings` in place of the
tiles: four `ReadingLine`s, memory and processor *against their limits in words* ("684 MB of 2.0 GB
allowed", "0.42 of 2 cores allowed", throttling as the processor's detail when the quota bites),
how often it was killed for memory or crashed (`exitCounts`), and its processes. Limits is the
head's one verb, a small dialog rather than a form that grew the block. A missing memory limit is
said only where it cost something or is about to (killed for memory, or a quarter of the server),
with the fix where the limit lives: the stack's compose file, or the dialog. The definitions are
behind `?`s; the paragraphs are gone; the interface table stands only with two interfaces or more,
since one is the Network chart said again. A stopped container keeps the shape: each line is the
newest recorded row's figure with its minute, and "Not running" is the head's, once.

Environment was a framed table of every variable, kind chips over it and a sentence about
credentials, with an image's twenty defaults mixed among the three the container was given. The
inspect handler now names the variables the image already set to the same value (`imageEnv`), and
the tab shows what the container was given first, the image's defaults folded into one quiet line
under them. The closed row gives the count alone. Filtering opens matching defaults and clearing
the filter restores the previous choice. A value takes one line beside its name on a wide screen,
below it on a phone. Reveal puts the value in the mask's place.
Copy hands over a `.env` with unrevealed credentials still masked, and Edit goes where the
variables are set, the stack's compose file or the container's Configuration.

**0.9.22: the container alone.** On 8 Dec 2026 the operator asked for the page again: no rail of
the other containers ("no need for it"), no illustrations ("remove this … don't use them
anywhere", pointing at the picture of how it is reached and what it keeps), every view with a
clearer order and fewer words. The page is `Page fill="workspace"`: the back line, the identity
line, the views under a hairline, and the open view the full width. The rail went with its
Alt+↑/↓ walk, `container-rail.tsx` (removed) and the rail's columns; `container-picture.tsx` (removed) went too, and
"how it runs" (the command, the entrypoint, the restart policy) moved to Configuration, which is
where they are changed. The identity line lost what it said that the reader did not need: the
registry in front of an image, the image itself when the project built it (the project already
says so), the id (it is in Configuration and the menu copies it), and the restart policy, which
it now names only when nothing brings the container back; a container that keeps restarting
counts its restarts, amber from five. The Overview is the readings, what just happened — each
event in its own words, "Started" rather than the container's name before every line — how it is
reached as two tables (its published ports with the proxy site, the firewall's word and
**Trace**; its networks), and the containers beside it. Ports keeps the host binding and the
container port together. Open the binding for the route reasoning, including on touch screens.
A possible firewall bypass has a warning line. Networks links to each network and keeps both
address families and the gateway available when the tables stack. The
reading views (Overview, Usage, Environment) keep the page's gutter; the workbench views (Logs,
Storage, Configuration, Shell) run to the sheet's edges and take the window under the views, as
Files and a project's logs do. Inspect is not a tab of its own any more: it said what
Configuration says, so it is a view inside it, and `?tab=inspect` opens it there.

**0.9.22: the network alone.** On 10 Dec 2026 the operator asked for the container page's overhaul
on a network's page. The rail, its Alt+↑/↓ walk and the wiring picture went
(`network-rail.tsx` (removed), `network-picture.tsx` (removed), and `network-views.tsx` (removed)
with its reading lines and one-line cards); the page
is `Page fill="workspace"` with three views, Overview, Members and Configuration, and `?tab=inspect`
opens Inspect inside Configuration. The identity line names who made the network (the compose
project as a link), the driver only when it is not a bridge, and the first subnet; Docker's own
networks, the gateway and the id are Configuration's. The Overview reads its bridge's traffic as two
tiles (a third for addresses only on a /24 or smaller, or one nearly full), the default bridge's
missing names as one line, what just happened to it from Docker's events — joins and leaves among
them, kept in a ring of their own since this change, a restart loop's folded to one row — and where
it leads as a line and a *Joined to* table. Members and Configuration are workbenches to the sheet's
edges: the members as one table with a filter and Attach in its strip and a quiet Detach per row;
the configuration as settings that leave out Docker's defaults, the compose project's own block of
the file, and the Engine's whole document from `GET /docker/networks/{id}/raw`.

**A stack's own page took the Services page's shape on 2026-10-08**, at the operator's request,
because it had no life: a strip of metrics of three facts over a filled tab list and a column of grey
cards that each said a state word, so a worker in a restart loop read "restarting" beside a
database a step from its memory limit reading "running", and nothing on the page moved. Where the
strip's figures went, and what took their place (`docker/stack-detail.tsx`):

- **The identity line.** `IdentityHeader` names the stack beside its services' overlapping
  products. The checkout shows uncommitted changes and how far behind it is before the branch,
  so a long branch still leaves those warnings visible. The verdict (`stackVerdict` in
  `docker/stack-service-readings.ts`, unit-tested) leads with the worst state, counted in services.
  Pressing it brings the matching rows into view. Paused and stopped have distinct filters.
  Deploy and the menu stay on this line. The shared page views give the stack a view list or a
  picker according to the available width.
- **The services as a table of live readings** (§12), from the containers socket the containers
  page reads rather than the ten-second stack poll, so a state changes when Docker's does. A state
  is read with the event log beside it: an exit the OOM killer caused is *Out of memory*, a
  non-signal exit *Crashed*, a deliberate 0/130/137/143 *Stopped*, and a restart loop says how
  many times in how long. State chips count and narrow, the toned ones drawn only while something
  is in them. Each service keeps its lane (`hueFor(name, LANES)`, the hue its lines take in the
  stack's log) as a stripe down its row (removed in 0.9.1 with every colour bar; the lane still
  colours its log lines and its sparklines), and its compose verbs are declared once per service —
  Restart and Stop inline, Recreate service and Pull & redeploy in its menu with Logs and Open a
  shell, each confirmation carrying the command as compose runs it.
- **The band**, `docker/stack-usage-band.tsx` (removed in 0.9.22), bar readings (§10) like the Services page's:
  Processor and Memory, the stack's five heaviest services as spans of one bar the size of the
  server beside everything else in use, figures gliding to each frame and the rest counted at the
  strip's end; and Recent, the stack's events as ticks on the last day, a restart loop one tick, an
  OOM kill on the exit it caused and a passing health check only after a failing one, each service
  named in its lane.
- **A picture of how it is reached**, `docker/stack-map.tsx` (removed in 0.9.22), the deployment Runtime map's shape (that map removed on 14 Dec 2026)
  under a plain head: the ports it publishes on this server, its services as their products with
  their state in the tile's corner, and the Docker networks they are on. A wire pulsed with
  traffic and warned about stopped services or a database answering on every interface.
- **The Overview (0.9.22).** With the container page's overhaul (#696) the stack's Services view
  became its Overview (`docker/stack-overview.tsx`) and the two blocks above went, `StackUsageBand`
  (removed) and `StackMap` (removed): the band's
  Processor and Memory are two `ReadingLine`s under *Resources* (the stack's share of the server's
  cores and memory, each naming its heaviest service and summing the services' last hour).
  Recent is a list at the view's foot (`docker/stack-recent.tsx`, one line per change, an
  intentional stop marked as such). Reachability lives in the Ports and Networks tables
  (`docker/stack-reach.tsx`) the container page reads them in, each port traced through the proxy and
  the firewall by the stack's own `GET /docker/stacks/{name}/routes`. The services come first, as the
  reason the page is opened; the table lost its footer and shows its chips only while the services
  are in more than one state. The verbs moved out of the page (`docker/stack-service-verbs.tsx`) and
  each is one word.
- **The order and the rail (0.8.7), and the whole page (0.9.22).** In 0.8.7 the Services view read
  as a container's Overview did (the band, the picture, then the table), and the Stacks list stood
  beside the page from `xl` with an Alt+↑/↓ walk. On 10 Dec 2026 the operator asked for what the
  container page had been given two days before, and the rail, the walk and its arrows went
  (`stack-rail.tsx` (removed)): the page is `Page fill="workspace"`, the way back, the stack's line,
  the views under a hairline, then the open view the sheet's width. The Overview is read in the
  page's gutter; Logs and Files are workbenches held to the window. Compose follows Docker Configuration. The two paragraph
  notices (no compose file reachable; administrator needed) became one *Read-only* fact on the line
  with the reason on hover, and the line names the compose file only when it is not one compose
  finds by itself and counts what runs only while something does not (services, not replica rows:
  two replicas of web are one service running, against the services it has, not the containers the
  server counts when it has no file to read); the ports are the Overview's table.
  `?tab=services`, `?tab=preview` and `?tab=history` land on the Overview and on Compose's Preview
  and History. The dashboard's own stack is *Read-only* here as it is on the Stacks list, keeping
  only *Open a shell here*: its updater moves it, and a Stop pressed here would take down the page
  that could start it again; the server refuses its verbs and a save of its file as well
  (`409 own_stack`), so the page withholds what would only be refused, by the server's word (`own`)
  where nothing the page lists says so; a run it refuses says why in the run's output and in its
  toast. With a Compose draft, Deploy asks before deploying the saved file and keeps the draft.
  A verb run without a confirmation (Deploy with no draft, a service's Start and Create) names itself in
  its toast's title with the reason under it, as a confirmed one does. Its Compose view reads its
  file without Save or Restore, by a link
  straight to it too; its mark is the dashboard's from the first read where its images say so. A
  deployment's stack is named on its line as the Stacks list names it: the project's mark and name,
  then *Deployment* (or *Preview*) linking to the project and the compose name it runs as.
  Resources is left out while nothing runs rather than saying *Nothing running* twice, and comes
  back when something starts. The Networks table, the host-network line and Recent wait for the
  containers socket and the ports' routes (five seconds at most, and no longer than a socket that
  closes without a frame), since the networks are read off the socket and the routes add the Ports
  table's firewall and proxy lines under it: each landing pushed what was below it down (D11).
- **The other views took the same vocabulary**, borrowed from the pages that did each job first:
  every service anywhere on the page is its lane, its product and its name (`ServiceLabel` in
  `docker/stack-diff.tsx`), and every diff of the compose file is one view grouped by the service
  each hunk changes, `+N −M` in the colours its lines are drawn in.
  - *Compose* (`docker/stack-compose-tab.tsx`) is the stack's configuration. Its centred column
    starts with the file and its actions. Preview and History open below it on demand so the
    editor keeps its cursor and draft. Restore returns to the file with the differences open.
  - *Preview* (`docker/stack-preview.tsx`) opens on Deploy's decision as one sentence, then a framed
    table of the services with why, the tag the image moves to and what the service is doing now,
    then the diff followed by the volumes. Compact rows open their reasons on a press. The bar
    removed in 0.9.22 repeated the table's Change column as a picture.
  - *File* (`docker/stack-compose.tsx`) is the Files editor's shape: the filename and the file's state
    (*Saved*, *Unsaved changes*, *Valid · 6 services*, *Compose rejects this*) on the section heading, an
    outline beside the editor where each service carries its live state, and a status line naming
    where the cursor is in the stack's terms. Feedback has a reserved line. A validation result
    belongs to the draft checked and clears when that draft is discarded or replaced.
  - *Files* (`docker/stack-files.tsx`) is the Files manager held inside the stack's directory, as a
    container's Storage tab holds it inside the mounts (10 Dec 2026: "must feel exactly like using
    the /files page"). The "what compose reads" table over a small browser became the manager's side
    column, one row per path with the services that read it, *Missing* and git's word; the sizes,
    dates and per-service sentences went, since the listing says the first two and a row's title the
    last. Details gives the same explanation on touch and keyboard. Runtime paths and paths
    outside the directory have their own groups. An allowed bind mount is a place of its own, because
    it is where a service keeps what it writes; the compose file goes to the Compose view, whose
    checks and draft the plain editor would skip.
  - *History* (`docker/stack-history.tsx`) shows a rail of records beside the selected record.
    Like Outline, the rail takes at most 45% of the tool and becomes a pane below 696px.
    The strip of time in each file's colour was cut in 0.9.22 — it read as decoration, not fact,
    beside a rail that already says when and which file.
  - *Logs* (`docker/stack-logs.tsx`, 0.9.22) is the container's Logs workbench
    (`docker/docker-logs-workbench.tsx`, which both pages draw): Output and Events on one strip, the
    source picker naming the stack, each service on its own and the Docker daemon. The grid of service
    cards it had over the log (lines, errors and a sparkline each) went: it was the metric-card row the
    operator took off the container's Logs. A service's errors in the last hour are a count beside its
    name in the picker's list, in the danger ink; lines are told apart by the service's name in its
    lane colour. The messages line up in a column. On phones Timeline starts folded in History
    so the lines are visible above the pane bar, and Output wraps until the reader sets Wrap.
