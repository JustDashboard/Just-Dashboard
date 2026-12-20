# Why some dashboard pages take seconds to open

20 December 2026 · [Source at ccf33d7e4](https://github.com/JustDashboard/Just-Dashboard/tree/ccf33d7e49f5b7f5241f0aa9fdea3d95298b2b69) · `patch/0.10.2`

**Show the main result as soon as it is ready.** Backups already
has the jobs while it waits for Docker to identify their icons. Security can have the firewall
answer while it waits for failed logins. Both keep the useful part of the page behind a
placeholder. A faster server would shorten some of these waits. Removing those dependencies
eliminates the wait even when the server is busy.

Three other costs have different remedies.

- **Cold loads** pay for code from inactive tabs and other pages. A trial build reduced initial
  JavaScript on container details by about 44%. Keep the tabs and load their code when needed.
- **Large lists** can freeze the browser after the API has answered. At 400 services the desktop
  page also mounted 400 phone rows. One layout helped, but a single task still took nearly a
  second.
- **Server work** grows with the number of containers, log files, repositories, databases and
  open tabs. Ask for the fields on screen, share identical reads and stop abandoned work.

This is a diagnostic record. The experiments ran in disposable builds and fixtures. No product,
configuration, dependency or deployment change accompanies the report. Timings below describe
controlled runs on a shared development machine. They cannot identify the slowest request in
any particular authenticated production session.

[Recommended order and acceptance tests](#recommended-order-and-acceptance-tests) ·
[Browser costs](#where-the-browser-spends-time) · [Server costs](#where-server-time-goes) ·
[Live diagnosis](#confirming-the-cause-on-a-real-installation) · [Method](#measurement-notes)

## What the operator waits for

### Cold entry, reload and moving between pages

Using the same 14-package fixture, the same browser and a real standalone production build,
we timed the first frame with the Redis package link laid out. The last row measures a different
operation, opening the package from that list until its description appears.

| Action | Loopback | 80 ms latency, 10 Mbit/s down | JavaScript transferred on the slower link |
| --- | ---: | ---: | ---: |
| Open Packages in a fresh browser context | 437 ms | 1,274 ms | 556 KiB |
| Reload with the browser cache populated | 349 ms | 470 ms | 0 KiB |
| Open Redis from the loaded list | 167 ms | 385 ms | 40 KiB |

The cold page on the slower connection first painted at **400 ms**. Its inventory fetch
started at **1,123 ms**, and the package link appeared at **1,274 ms**. Measuring first paint
alone misses most of the wait. On reload all 39 JavaScript resources came from the browser
cache, but 11 API fetches still started. Opening Redis made six more calls, including another
full package inventory and folder preferences.

[The root layout](../../../frontend/src/app/layout.tsx) starts the session probe during the
download. [The shell](../../../frontend/src/app/(dashboard)/layout.tsx) waits for a usable
identity before mounting page readers. Keep that overlap and the account boundary. Reducing
what has to load before those readers run helps every page. A reload also shows why improving
static caching alone cannot fix navigation.

### What happens when just one request is slow

We held one fixture response for an extra 1,500 ms with everything else free to finish.
Times are medians from the first frame with a main heading to the first frame with the
named content laid out. This isolates the wait after the page starts to appear. The
[42 individual trials](timings.csv) also record time from navigation.

| Page and content | Response held | Normal fixture | With delay |
| --- | --- | ---: | ---: |
| Backups · first job name | Container list for icons | 168 ms | 1,581 ms |
| Security · firewall verdict | Failed login summary | 97 ms | 1,547 ms |
| Proxy & TLS · site card state | Upstream health check | 391 ms | 1,722 ms |
| Package · Redis description | Package usage | 90 ms | 1,547 ms |
| Docker · container link | Engine ping | 175 ms | 1,630 ms |
| Databases · saved database link | Fleet health and details | 147 ms | 1,654 ms |
| Overview · CPU model | Git inventory | 130 ms | 95 ms |

The last row is a control. The CPU model appeared before Git answered in all three delayed
runs. The small difference between its medians is noise. The first six rows show which
dependencies affect visibility. Actual server response times vary.

**Fix the first four without changing the design.**

1. [Backups](../../../frontend/src/app/(dashboard)/backups/page.tsx#L114) uses one
   [hold](../../../frontend/src/app/(dashboard)/backups/page.tsx#L229) for jobs, coverage and
   container identities. [The shared component](../../../frontend/src/components/loading.tsx#L142)
   hides following blocks for up to four seconds. Reveal jobs and their errors independently.
   Use the existing fallback glyph in a fixed slot. Let coverage report its own failures.
2. [Security](../../../frontend/src/app/(dashboard)/security/page.tsx#L113) waits for up to
   ten checks together. Its [five-second limit](../../../frontend/src/components/security/overview-model.ts#L123)
   protects against a hung check. Reserve space for findings and render completed rows
   independently. Keep the overall verdict pending or explicitly incomplete until the relevant
   evidence arrives. Preserve access restrictions, retry and last-good timestamps.
3. [Proxy](../../../frontend/src/app/(dashboard)/proxy/page.tsx#L151) can wait up to five
   seconds from mount when the first upstream result could change site order. The intent is
   sound. Moving a target while someone clicks it is dangerous. Show known sites with pending
   health, highlight failures in place and apply the new order on refresh or a deliberate sort.
   Preserve the failure count and a direct way to find failures outside the visible subset.
4. [Package detail](../../../frontend/src/components/packages/package-page.tsx#L89) starts both
   reads together, then `Promise.allSettled` holds both results for the slower one. Give detail
   and usage independent loading and error states keyed by package name. Revalidate them after
   a job. Keep unknown usage distinct from zero.

For **Docker**, the [layout](../../../frontend/src/app/(dashboard)/docker/layout.tsx#L18)
checks reachability before the [page](../../../frontend/src/app/(dashboard)/docker/page.tsx#L117)
can start five reads and two feature sockets. This affects first entry to the section. Consider
using a successful inventory response as proof of reachability and reserving detailed diagnostics
for failure. Keep distinct states for unavailable Docker, an unanswered request and an empty list.

For **Databases**, [the section](../../../frontend/src/components/database/shell/databases-context.tsx#L56)
already requests saved connections, while the [control center](../../../frontend/src/components/database/fleet/control-center.tsx#L254)
waits for a first fleet reading. Show saved identities first, with health pending. Keep the
[existing short-lived seed](../../../frontend/src/components/database/fleet/read.ts#L29) for
return visits. A [detail page](../../../frontend/src/components/database/shell/database-context.tsx#L162)
also waits for the list before starting its summary. Overlap a permitted, exact-ID summary
with the list where safe. Verify the ID, engine, capabilities and protection status before
mounting engine-specific controls.

## Where the browser spends time

### One list is built twice

[Services](../../../frontend/src/components/procs/services.tsx#L504) builds a table and a phone
list, then hides one with CSS. It subscribes to every two-second metrics frame for the host
identity. [Processes](../../../frontend/src/components/procs/process-table.tsx#L724) also builds
both layouts. We tested Services at 1,440 × 900 with distinct units based on the same nginx
fixture. The trial used the existing `useBreakpoint("xl")` and `useHost()` hooks and the import
changes below.

| Services | DOM elements, current → trial | API response end to first row, current → trial | Longest browser task, current → trial |
| ---: | ---: | ---: | ---: |
| 25 | 1,949 → 1,242 | 204 → 174 ms | 179 → 137 ms |
| 100 | 7,049 → 4,242 | 445 → 305 ms | 418 → 282 ms |
| 400 | 27,449 → 16,242 | 1,639 → 1,016 ms | 1,617 → 986 ms |

The trial kept all 400 desktop rows. **A one-second task still freezes input.** Next, mount
menus on demand and measure again. If necessary, render a bounded number of rows around the
viewport, keeping keyboard navigation, focused rows, selected IDs, search across the full list,
scroll restoration and accessibility intact. Test resizing through 1,280 px while a menu is
open. Follow the [existing single-layout example](../../../frontend/src/components/packages/installed-view.tsx#L43)
and the [list and metrics guidance](../../internal/frontend/patterns/data-flow.md).

### Initial JavaScript

Across **182 dashboard routes**, a cold document named a median **39 scripts** totalling
**496 KiB gzip** or **1,562 KiB decoded**. The 90th percentile was **615 KiB gzip**.
Thirty scripts totalling **423 KiB gzip** appeared on every dashboard route. Shared cost
includes React, Next and the application shell. Adding route totals together would count
those scripts again. Typical initial CSS was 47 KiB gzip and the upright font about 167 KiB.

The [route inventory](routes.csv) includes both builds, with counts and bytes per document.
The percentage measures bytes saved. A returning browser can already have the shared scripts.
Reducing them helps a new visitor, while cutting a route-specific import can also help
the first visit from another part of the dashboard.

| Entry point | Current, KiB gzip | Trial, KiB gzip | Reduction |
| --- | ---: | ---: | ---: |
| Container detail | 851.4 | 473.1 | 44.4% |
| Stack detail | 843.0 | 497.7 | 41.0% |
| Services | 584.6 | 427.1 | 26.9% |
| Packages | 542.3 | 439.0 | 19.1% |
| Databases | 618.5 | 510.1 | 17.5% |
| Overview | 521.6 | 505.4 | 3.1% |
| Proxy & TLS | 727.2 | 716.7 | 1.4% |

We changed four import paths or groups of imports in one disposable copy.

- Keep the default view eager. Use client-only dynamic imports for the six secondary
  [container panels](../../../frontend/src/components/docker/container-detail.tsx#L13)
  (usage, storage, shell, logs, environment and configuration), the three
  [stack panels](../../../frontend/src/components/docker/stack-detail.tsx#L42) (Compose,
  files and logs) and the [package job log](../../../frontend/src/app/(dashboard)/packages/page.tsx#L32).
- Move [MiniBar](../../../frontend/src/components/procs/process-table.tsx#L1059) into a file
  that imports just the meter. Services and [stack services](../../../frontend/src/components/docker/stack-services-table.tsx#L31)
  can then use a small meter without importing a whole process table and its chart dependencies.
- Import the database list and map directly from their own files. The
  [shared export](../../../frontend/src/components/database/fleet/index.tsx) connects the
  ordinary list to the map and its graph library.
- Keep shortcuts, history, focus handling and the modal in the
  [shell](../../../frontend/src/components/shell/command-palette.tsx#L113). Load the palette
  contents when opened.

Together with the Services change above, the trial brought the common scripts to **394 KiB**,
the median to **474 KiB** and the 90th percentile to **578 KiB**. Pages above 600 KiB fell
from 21 to 12. Changes to chunk grouping affect other routes too. Login grew by 1.1 KiB.
These figures give the combined effect and do not assign savings to individual edits.
The largest remaining entries include site detail (782 KiB), SQL query (779 KiB), Proxy
(717 KiB) and deployment logs (709 KiB). Check which editors, charts and log viewers those
pages actually use on entry before splitting further.

Deferring code moves some cost to first use. Check direct tab URLs, keyboard shortcuts, focus
on first open, draft preservation and uninterrupted shell and log sessions. Measure first
activation on a slow connection. Where helpful, start loading on focus or clear pointer
intent. Keep the current visual hierarchy, space for the panel and a retry path on failure.

### How much work starts on entry

Single cold observations with fixture responses, through 1.8 seconds after DOM content loaded.
The API column counts fetches, including the session check and any usage ping. Socket
counts are connection attempts. The last two columns cover completed Next.js server component
requests identified by `_rsc`. A lot of this traffic is link prefetching. Those small responses
do not each represent a Go request or a delay to the first row.

| Page | API fetches | Sockets | Next requests | Next bodies, KiB encoded |
| --- | ---: | ---: | ---: | ---: |
| Overview | 25 | 1 | 39 | 23 |
| Proxy & TLS | 25 | 1 | 39 | 24 |
| Database detail | 19 | 1 | 36 | 21 |
| Security | 17 | 1 | 17 | 10 |
| Databases | 16 | 1 | 28 | 19 |
| Metrics | 16 | 1 | 20 | 13 |
| Backups | 15 | 1 | 50 | 31 |
| Files | 14 | 3 | 32 | 18 |
| Docker | 13 | 3 | 34 | 21 |
| Network | 11 | 1 | 45 | 26 |
| Packages | 11 | 1 | 19 | 13 |
| Server map | 9 | 1 | 30 | 17 |
| Services | 8 | 1 | 8 | 4 |

**Remove proven duplicates first.** Packages requested `/system/host` twice.
[Its keyed read](../../../frontend/src/app/(dashboard)/packages/page.tsx#L152) and
[the metrics bootstrap](../../../frontend/src/hooks/use-metrics.ts#L118) do not share a
request. Use the host selector where the bootstrap already provides it. Files requested
`/files/places` twice. [The shell](../../../frontend/src/components/files/folder-colour.tsx#L110)
refreshes on every navigation so that edits follow the user, while the
[file manager](../../../frontend/src/components/files/file-manager.tsx#L175) reads separately.
Share the in-flight read, update it after edits and clear it on account or server changes.
Keep the existing behaviour when a user lacks access.

**Reduce work the reader never sees.** [Overview](../../../frontend/src/app/(dashboard)/page.tsx#L347)
can start 13 module readers alongside processes, history and events. Preserve independent
cards and the immediate health and warning signals. Start expensive lower-page detail as
it nears the viewport. Reuse [shared polling](../../../frontend/src/hooks/use-poll.ts) and
its visibility and retry behaviour. As a separate experiment, limit prefetch on repeated
[package links](../../../frontend/src/components/packages/installed-view.tsx#L167).
Compare entry traffic with time to open a row. Keep prefetch where navigation benefits.

## Where server time goes

The next measurements isolate work inside Go functions. They exclude authentication,
real daemon latency, network transfer and browser rendering. The accompanying source review
identifies where those costs could appear in a page.

### Docker and process names

[Listing containers with details](../../../backend/internal/dockerx/containers.go#L134)
performs an additional inspection for each running container, serially. With an artificial
2 ms delay per inspection, the difference from the existing
[summary reader](../../../backend/internal/dockerx/running.go#L14) was substantial.

| Running containers | Detailed calls | Detailed time | Summary calls | Summary time |
| ---: | ---: | ---: | ---: | ---: |
| 5 | 6 | 26.48 ms | 1 | 0.16 ms |
| 20 | 21 | 74.52 ms | 1 | 0.34 ms |
| 50 | 51 | 170.20 ms | 1 | 0.45 ms |

- [Process labels](../../../backend/internal/api/handlers_procs.go#L711) need only IDs and
  names. Today they hold a lock during the detailed read, with a two-second timeout and
  a ten-second cache. Use `ListRunning` here and retain last-good labels on error.
- Check the [containers endpoint](../../../backend/internal/api/handlers_docker.go#L347),
  [stack discovery](../../../backend/internal/dockerx/compose.go#L131) and the
  [first live sample](../../../backend/internal/dockerx/feed.go#L170) together. If all three
  start independently on a host with 50 running containers, they can generate about 150
  inspections. This estimate comes from the three code paths. The
  [read snapshot](../../../backend/internal/dockerx/read_snapshot.go#L45) is request scoped.
  Share identical overlapping inventory work across readers, then apply the right projection
  and permission checks for each. Keep fresh reads for mutations.
- The live feed already shares work across viewers. Preserve it, the size cache and the
  distinction between unknown and zero. Measure the separate
  [stats collection](../../../backend/internal/dockerx/stats.go#L269) before increasing
  concurrency on a small host.

### Logs, Git and Files

[Log discovery](../../../backend/internal/logsx/sources.go#L135) calls
[archive lookup](../../../backend/internal/logsx/search.go#L624) per live file. Each lookup
reads and sorts the directory again. Every test log had four empty numbered archives.

| Live logs | Directory entries across the test set | One directory | Evenly spread across ten directories |
| ---: | ---: | ---: | ---: |
| 25 | 125 | 5.18 ms | 2.31 ms |
| 100 | 500 | 74.27 ms | 12.32 ms |
| 400 | 2,000 | 1,289.20 ms | 140.12 ms |

Build one index of archive counts per directory during discovery. Leave the detailed
chronological ordering for an actual search. Preserve suffix and compression rules, paths,
symlink boundaries and role filtering. The [source endpoint](../../../backend/internal/api/handlers_logs.go#L68)
can then still spend time on Docker, PM2 and systemd in sequence. The
[viewer](../../../frontend/src/app/(dashboard)/logs/page.tsx#L140) refreshes it once a minute.
Measure these stages independently and use summary reads where possible.

Both that walk and [Git discovery](../../../backend/internal/gitx/gitx.go#L292) return
`nil` in the walk callback when cancelled. That allows traversal to continue and bypasses
normal depth and directory pruning. Stop the walk and outer root loop promptly, propagate
cancellation and avoid publishing partial results as complete. Git also runs several
[commands per checkout](../../../backend/internal/gitx/gitx.go#L390) with bounded concurrency.
Use paths and names alone for consumers that never display working tree status.

For [Files](../../../backend/internal/files/files.go#L237), listing and JSON encoding 100,
1,000 and 5,000 empty visible files took **1.09, 8.43 and 56.24 ms** respectively. The last
response was about **1.48 MiB before compression** with the test paths. Measure DOM work,
sorting and transfer next. A slow filesystem or a remote mount can change that priority.

### Other expensive paths found in the source

These are candidates to measure on the affected host. Timeouts describe the limits on work.
Requests issued together can overlap.

- **Packages.** [Inventory and pending updates](../../../frontend/src/app/(dashboard)/packages/page.tsx#L122)
  start together. Both [inventory](../../../backend/internal/updates/catalogue.go#L215) and
  [update check](../../../backend/internal/updates/updates.go#L59) ask the package manager
  about pending upgrades. On apt that means two upgrade simulations. Share an in-progress
  display read, invalidate after a refresh or package job and retain a fresh check for actions.
  A failed update check must leave the installed list usable.
- **Backups.** [Coverage](../../../backend/internal/api/handlers_backups.go#L264) gets a
  20-second context. [Discovery](../../../backend/internal/api/backup_resources.go#L366)
  reads volumes and their users, the dashboard's own containers, stacks, deployments and
  Git repositories. The volume path can also fetch [disk usage](../../../backend/internal/dockerx/images.go#L257).
  Omit size and detailed Git work where only identities, paths and users matter. Keep checks
  that protect the dashboard's own containers and validate pause targets at action time.
  Each [job card](../../../frontend/src/components/backups/job-card.tsx#L73) also asks for
  14 recent runs every minute while active. Three cards made three requests. Return the
  strips together, keyed by permitted job ID, while leaving full history on demand.
- **Databases.** [Fleet health](../../../backend/internal/api/handlers_db_fleet.go#L119)
  runs six probes at once and waits for the group. The 10-second cache helps repeated
  reads. A miss can involve [table counts, sizes and sessions](../../../backend/internal/api/handlers_db_fleet.go#L367),
  with 12-second per-entry and 45-second overall contexts. Separate identity and reachability
  from detail. [Topology](../../../frontend/src/components/database/fleet/use-fleet.ts#L71)
  also refreshes every 45 seconds and looks up [live clients](../../../backend/internal/api/handlers_db_fleet.go#L919)
  in a loop. Measure with a slow or offline database among healthy ones.
- **Network.** [The overview](../../../backend/internal/api/handlers_network_overview.go#L163)
  waits for parallel host, link, firewall, route, DNS and connection reads, then computes
  flows. The page also requested `/firewall/` in the fixture. Measure each stage and reuse matching status
  work when safe. Keep client-specific paths, pending change confirmation and rollback
  independent of a slow topology reading.

### Background work and contention

The [deployment store tests](../../../backend/internal/deploy/performance_test.go#L29) passed.
With 100 deployments, fleet reads took **19.73 ms at p95** over 20 warm samples and workspace
reads **2.51 ms at p95** over 40. Each used ten statements per read. These numbers cover
the store only. Prioritise the following before rewriting that query layer.

- [Traffic summaries](../../../backend/internal/api/handlers_deploy_requests.go#L292) read
  the fleet again and loop over deployments even though per-route results are cached for a
  minute. Use a smaller ID and environment lookup, or limit the work to the requested
  project where applicable. The [Git watcher](../../../backend/internal/deploy/git_watch.go#L357)
  uses a five-second interval with four workers for eligible targets after first deployment.
  Count remote lookups. Combine identical remote, ref and credential lookups within a pass
  while evaluating policies and webhook decisions separately for every environment.
- [Each metrics socket](../../../backend/internal/api/handlers_system.go#L329) reads host
  identity, primes counters and samples on its own interval. Five active sockets at two
  seconds imply about 150 samples per minute before priming and background recording.
  Test one and five visible clients, then hide and restore them. If sampling dominates,
  share work at identical intervals while keeping rate baselines, missed samples, per-client
  authorisation and disconnects correct. Avoid interrupting terminals or long jobs.
- [SQLite](../../../backend/internal/store/store.go#L2357) has four primary connections
  and a separate reader pool. Some [metric history](../../../backend/internal/api/database_metrics.go#L277)
  and [statement history](../../../backend/internal/api/database_statements.go#L508) queries
  use the primary pool. Look for connection waits alongside session checks. Move proven
  long, independent reads to `Reader()` without splitting transactions. No contention was
  established here.

[Caddy](../../../deploy/Caddyfile#L79) already negotiates compression. Keep immutable caching
for fingerprinted assets, the per-document security policy, private API responses and
streaming. Do not cache authenticated documents or responses at a shared proxy to mask a
slow endpoint. The measurements give stronger reasons to remove repeated work than to
change reverse proxies, increase memory limits or add another service.

## Recommended order and acceptance tests

These are proposed targets for the same lab setup. They are not release guarantees.
Run each change separately and compare with the same fixtures on the same machine.

| Order | Work | What would count as success |
| --- | --- | --- |
| 1 | Separate the first useful content from secondary reads on Backups, Security, package detail and Proxy. Follow with saved database identities and Docker entry. | Delay a secondary response by 1.5 seconds or fail it. Aim to show ready primary content within 250 ms of its own response, without moving a click target or declaring an unchecked system healthy. |
| 2 | Reduce the work to render Services and Processes. | One layout at a time, all items searchable and reachable. Aim for the first row within 200 ms of a 400-unit response and no single task above 100 ms. Check filtering and live updates too. |
| 3 | Split inactive Docker tabs, the meter, database map, package log and palette. | Aim for under 520 KiB initial gzip on each Docker detail page and under 450 KiB for Services and Packages. Measure first activation of each deferred feature and repeat visits. |
| 4 | Remove redundant reads and repeated directory scans. | One host and one places fetch at most per entry, one pending package calculation for concurrent readers, one list call for process labels, one archive index per directory. Verify cancellation and invalidation. |
| 5 | Profile remaining slow requests and idle cost before changing polling, prefetch, SQLite or service limits. | Compare cold, warm and in-app navigation, then CPU, memory, request rates and queue waits with one and five clients. Confirm no growth after closing tabs. |

Move a confirmed host bottleneck up the order. A machine with hundreds of logs in one directory
has a particularly good reason to do the archive fix immediately.

For all UI work, apply [D11](../../internal/frontend/standard.md) with layout shift under
0.02. Check a phone, tablet and desktop, keyboard-only navigation, reduced motion, focus,
empty and error states, retry, reconnect, slower CPUs and one unavailable dependency.
Verify limited accounts and account changes. Keep server-side authorisation, audit trails,
fresh destructive checks and file boundaries. Use the repository's targeted checks for
each change and add focused slow-response and request-count regressions.

### Confirming the cause on a real installation

1. In an authenticated session, time navigation to **the first useful item** and the first
   successful interaction. Record the request start, response end, next layout and main-thread
   tasks separately. For a slow first request start, inspect downloads, hydration and the
   session check. For a late response, time the handler and its dependencies. For a quick
   response followed by a long gap, inspect the reveal condition and main-thread trace.
2. Compare a cold open, a reload and an in-app visit over the same connection. Repeat at
   normal and peak load. Record counts of containers, jobs, files, repositories and saved
   connections. Use enough observations for a distribution before claiming a production p95.
3. Correlate with the existing administrator-only [self diagnostics and short profiles](../../guides/administration.md#when-the-dashboard-itself-is-slow-or-large).
   [Request duration and bytes](../../../backend/internal/httpx/middleware.go#L90) are logged
   at debug level. Ordinary info logs cannot supply endpoint percentiles. For longer observation
   prefer aggregated route templates, status classes, timings and sizes. Keep raw paths, client
   addresses, captures, profiles, identifiers, tokens and request bodies private.

## Measurement notes

- **Build.** Linux, Bun 1.3.11, Node 22.23.4, Next.js 16.4.6 and Go 1.26.11. Install with
  `bun install --frozen-lockfile` in `frontend/`. Use `JD_IMAGE_BUILD=1 bun run build` with
  a loopback fixture API and `bun run start --hostname 127.0.0.1 --port 43117` or an unused
  port. The production image build skips separate type checking. The trial used a separate
  copy with the same build settings. It was a diagnostic experiment, without release validation.
- **Inventory.** Use the app route manifest, replace dynamic segments with `1`, and skip
  catch-all fallbacks and internal routes. Fetch each document. Count unique external
  scripts excluding `nomodule`, and unique linked stylesheets. Compress each local resource
  separately with gzip level 6. A KiB is 1,024 bytes. [The CSV](routes.csv) stores bytes
  and includes Login and Welcome beyond the 182 dashboard routes. Compute the common set
  by intersecting the dashboard script sets, and p90 by nearest rank. The totals assume a cold cache and
  exclude later imports, inline code, page data and headers. Spot checks of both builds
  in Chromium opened container and stack detail, Databases, Packages, Overview and Services
  with no recorded page exceptions or failing HTTP responses.
- **Browser.** Playwright, headless Chromium 151.0.7922.34, 1,440 × 900, en-US, UTC. Use
  fresh contexts and the [browser fixtures](../../../frontend/tests/browser/) with mocked
  API reads and sockets. On animation frames, check for a heading in `main`, then the
  named text in rendered content or a matching element with a layout rectangle. This proxy
  for visibility does not measure completed paint or interaction. Two extra deployment
  page probes had incomplete optional fixtures and are excluded from the request table.
- **Delayed responses.** Run three pairs per route, reversing order in the middle pair.
  Hold the path in [timings.csv](timings.csv) before the fixture responds. All time fields
  are milliseconds. Heading, fetch start, response end and content use the navigation time
  origin. Subtract the heading time within each run before taking the median. Use the
  workbench job name, firewall state, site state element, Redis description, container
  link, database link and CPU model as the seven markers.
- **Cache and scale.** HTTP interception disables the normal browser cache. The separate
  Packages test used a loopback fixture through the standalone rewrite with only sockets
  intercepted. Run three fresh, reload and link sequences per network setting, waiting
  2.5 seconds after the list appears before continuing. Use Chromium network emulation
  at 80 ms, 10 Mbit/s down and 5 Mbit/s up. Transfer sizes include headers. The Services
  test used three pairs at each size, copying the [nginx unit](../../../frontend/tests/browser/services-fixture.ts)
  with distinct names and descriptions. Record the first laid-out table row, the whole
  document's element count and the longest observed main-thread task per run. Tables give
  medians. Small differences can reflect scheduling on a shared host.
- **Go probes.** Temporary test overlays with two Go processors, one warm-up and five
  measured calls per case. Compare `ListContainers(ctx, false)` and `ListRunning(ctx)` against
  a loopback Docker API 1.47 fixture with named running images and a 2 ms sleep on each
  inspect. Run `Discover` on temporary logs with suffixes `.1` through `.4` distributed
  by index modulo the directory count. Run `List(root, false)` and JSON marshal on empty
  numbered files. Verify result counts. For the separate, checked-in deployment budgets,
  run from `backend/` with the repository's Go toolchain.

  ```sh
  go test -p 1 ./internal/deploy -count=1 -v \
    -run '^(Test(Fleet|Workspace)ReadStaysWithinItsBudgetAtReferenceScale|TestFleetCostDoesNotGrowWithTheFleet)$'
  ```

These samples identify repeatable dependencies and scaling behaviour. No authenticated
production timings, customer data, profiles or live database contents went into this report.
