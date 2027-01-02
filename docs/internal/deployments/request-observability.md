# What a deployment served: requests, output and lifecycle

## The problem

`Deploy › Project › Logs` showed one thing: the live container's standard output, through the same
`LogWorkspace` the host-wide Logs page uses, with the source pinned to `docker:<containerId>`.

For a modern framework that is a startup banner and then silence. A Next.js, Rails or Django
production server prints nothing per request, so a healthy deployment serving a thousand requests a
minute showed thirty-nine lines, ending at `Ready in 236ms`, and never changed again. The page was
not broken; it was answering a question nobody had.

Three defects sat on top of that, all visible on the first deployment anybody opened:

- **stderr was read as a level.** An unclassified stderr line was filed as `error`, which is true of
  a crash and false of npm's notices, Prisma's "Update available" banner and every CLI that treats
  stderr as a second stdout. A freshly deployed, healthy project reported *13 errors*, every one of
  them a version notice inside an ASCII box.
- **Terminal control was rendered as text.** A build tool's progress spinner arrived as
  `B[2KB[1AB[2KB[G Generated Prisma Client`, and the escape bytes were part of the string the level
  scan and the operator's search then ran over.
- **Structured output was unreadable.** An application logging `{"level":"error","msg":…}` got its
  level from a word scan that found either nothing or a key name.

And nothing anywhere recorded a single request to any deployment. `renderDockerCaddyRoute` emitted
`reverse_proxy` with no `log` directive, and Caddy's per-site access log is off by default.

## The decision

"Logs" is one word covering several questions. The page answers them in one pane, over one
timeline:

| View | Question | Source |
| --- | --- | --- |
| **Requests** | Is it serving traffic, and how well? | The ingress's access log |
| **Insights** | What does the window add up to — which page fails, who is scanning, where visitors come from, which exception the release keeps throwing? | The same record, faceted, and the output's exceptions and failed starts |
| **Output** | What did the containers write? | Each container's output, read through its image's lens |
| **Events** | What happened to the container? | Docker's own event stream |

Build transcripts belong to each run under **Deployments**.

The container's output was once taken off this page — for a modern framework it is a startup banner
and then silence, and a tab that never moves teaches the reader to ignore the page — and the first
answer was a handoff to the host Logs page for the minute around a failing request. It came back as
**Output**, beside Requests rather than instead of it, because a game server, a worker and a crashing
release have nothing else to say, and a request's own lines are now inside the request (below): no view
of this page sends the reader to `/logs`. The page opens on Requests where a domain routes to the
deployment and on Output for a game or worker profile or a deployment nothing routes to
(`defaultView`), where "routed" falls back to the saved domains so the page does not flash Requests
first.

The ingress is the right layer for the first because it is the one place every request passes
through regardless of what the application chose to write about itself — and it works for every
framework without asking the operator to add request logging to their app.

Both the container output and the request record can also be copied to a log service as they
happen; see [log drains](log-drains.md).

## Requests

### Recording

`DeploymentRoute` gained `AccessLog`, set by `deploymentRoute` in `activation_executor.go`. The two
ingress drivers already differed and still do:

| Driver | Where | Format | Latency |
| --- | --- | --- | --- |
| Docker Caddy | `/config/just-dashboard/access/<route>.log`, inside the ingress's own `/config` volume | Caddy JSON | yes, `duration` |
| Host nginx | `/var/log/nginx/<route>.access.log` | stock `combined` | **no** — `combined` has no `$request_time` |

nginx has recorded these routes since `deploymentSiteSpec` first set `AccessLog: true`; only the
Caddy driver was silent. The rendered block is:

```
log {
  output file "/config/just-dashboard/access/just-dashboard-env-7.log" {
    roll_size 16MiB
    roll_keep 4
    roll_keep_for 336h
    roll_uncompressed
  }
  format json
}
```

A route written before this existed carries no block, and nothing would rewrite it until its next
deploy — so the ingress lifecycle worker's 30-second pass (`reconcileRoutes`) adds it in place through
the same write, validate, reload and restore-on-failure a network repair takes, recorded as a
reconcile. `renderAccessLogDirective` is the one spelling of the block, so an upgraded route and a
freshly activated one are byte-identical and the next pass reads the upgraded one as recording.

Rotation is Caddy's own: the ingress volume is on no logrotate schedule this dashboard controls, and
an access log is the fastest-growing file a deployment produces. Rolled generations stay uncompressed
so the reader can pick one up from an offset — the tail of a file that rolled between two reads is
recovered from wherever the roller put it, and a gzip has no offsets. The log path goes through
`dockerCaddyAccessLogPath`, which reuses `dockerCaddyRoutePath`'s check — a name that cannot be
trusted to build a config path cannot be trusted to build a log path either, and this one is handed
to Caddy, which creates whatever it is pointed at.

The file lives **inside** the container rather than on the host because the ingress may be one the
operator already owned; adding a bind mount would mean recreating their running web server to turn
on a log. Reads go through one `docker exec` per read (`caddyReadScript` in
`deployment_access_log.go`), the same mechanism route files already use.

While a canary shares a route between two releases, each answer also says which release gave it, by
the release's id: Caddy's entry carries `"release"` from the route's `log_append release <id>`, and
nginx's timed line ends ` rel=<id>`. `accesslog.Entry.Release` reads either and `Filter.Release`
keeps one release's requests, which is what the canary's side-by-side reading is made of
([canary releases](canary-and-replicas.md#canary-releases)). A route serving one release records
none.

A tailnet address — a preview's, or a tailnet-only environment's — is recorded by its front, and one
that names who may open it by its tailnet gate ([tailnet-only deployments](tailnet-apps.md#the-gate)):
on host nginx in the same file, in the timed format with the tailnet address as `$remote_addr` and, on
a gate, `tl=<login>` after it; on the dashboard's own loopback Caddy in the same JSON, with the tailnet
address as `client_ip` and, on a gate, the login as the `tailnet_login` field its `log_append` adds. `AccessLogReader` reads the gate Caddy's record when that
container holds the route, and `accesslog.Entry.User` carries the login, which the Logs page shows in
the client column (the address in its title) and as **Tailnet login** in the request's detail.

A route with [edge rules](edge-rules.md) or the CrowdSec switch also records which rule decided each
request: `er=<name>` after nginx's timed format (empty when none did), and the `edge_rule` field
Caddy's `log_append` adds when the record is written. `accesslog.Entry.EdgeRule` carries it
(`crowdsec` for an address the ban list refused), and the requests summary counts each rule
(`summary.edgeRules`), which is what the Domains page's edge rules show beside each rule.

`RemoveDeploymentRoute` deletes the Caddy record and its rolled generations with the route. It holds
client addresses, and leaving it behind after the deployment it described is gone would keep personal
data on the host with nothing left to read it. nginx's file is left alone — it is in the host's log
tree under logrotate's management, which the existing code has never touched.

### Trace context

A deployment's route sends the application a W3C `traceparent` on every request and records the same
ids beside the request (`DeploymentRoute.Trace`, set by `deploymentRoute` beside `AccessLog`;
`proxysvc/trace.go`). A client that sent a valid one (`00-<32 hex>-<16 hex>-<2 hex>`) has its trace
continued — the trace id is its, the span is the ingress's, and its span is recorded as the parent;
anything else starts a trace. The application's own instrumentation (any OpenTelemetry SDK reads the
header) makes its spans children of the ingress's, which a drain's `traces` stream exports
([log drains](log-drains.md#traces)), so a request is one trace from the edge into the code.

Neither proxy has a random-hex primitive of the right sizes, so each builds the ids from what it has:

| Driver | New trace id | Span id | Sent by | Recorded as |
| --- | --- | --- | --- | --- |
| Docker Caddy | `{http.request.uuid}` with its dashes taken out by a `map` regex | its last 16 digits | `request_header Traceparent "00-{jd_trace}-{jd_span}-01"`, first in the route's handling | `log_append trace_id`, `span_id`, `parent_span_id` fields of the JSON entry |
| Host nginx | `$request_id` (32 random hex) | its second half | `proxy_set_header traceparent` in every proxied location, from two `map`s on `$http_traceparent` | `trace=… span=… parent=…` after the timed log format's fields |

On Caddy the header is set on the request itself rather than the upstream's copy, so a sign-in check
through `forward_auth` carries the same trace, and first in the handling, so a request the fence
refuses is recorded with its trace too. Caddy logs the request as it arrived and evaluates a `map`
when its output is first read — `log_append` reads at the end of the request, after `request_header`
replaced the client's header — so the client's `traceparent` is copied into a variable (`vars`, which
stores the value it reads) before anything is replaced, and the map reads that. `log_append` is Caddy
2.8's; an older ingress (an operator's own) is asked `caddy version` once per container
(`dockerCaddy.recordsTraces`) and serves the route without the trace rather than refusing the whole
Caddyfile. nginx has had `$request_id` since 1.11. The nginx parser reads the rendered header back as
`SiteSpec.Trace`, and a `traceparent` header somebody set by hand on a Proxy site stays that site's.

`accesslog` reads the ids into `Entry.TraceID`, `SpanID` and `ParentSpanID` from either spelling,
keeping only 32 and 16 lowercase hex characters that are not all zeros, so a placeholder or another
format's field is no context rather than a wrong one. A route rendered before this has none until its
next deploy; nothing rewrites it in place. A tailnet-only environment's gate
([tailnet apps](tailnet-apps.md)) is a route of its own kind and sends no trace context, so its requests
are recorded without one; a drain still exports them as spans, each under ids of its own.

### Reading

An access log has no index. It is append-only and time-ordered, so the only way to answer "the last
hour" from the file is to read from somewhere before the last hour to the end — and with nothing to
say where that is, the first version of this page read the last 24 MB on every poll. Two pollers on
one page made that two scans a minute of the same bytes for the same figures, and a busy
deployment's hour did not fit in the window anyway.

`accesslog.Store` follows the same approach as the metrics recorder and the Docker event log.
The long-running backend follows each route's files and shares what it parsed across readers.

- **One record per route, seeded then advanced.** The first question about a route reads the live
  file and then as many rolled generations as a 48 MB budget allows, newest first, in the order they
  were written. Ordinary refreshes read only what was appended since — a stat and a short read
  through the same `exec` — at most once per 400 ms however many pollers and sockets are open on the
  route. A quiet deployment's whole retained record fits; a busy one holds its newest 48 MB and says
  so.
- **A time index in memory.** Entries are held in file order with a running high-water mark of their
  instants. Requests land in the file in completion order, so two that overlapped can be a few
  milliseconds out of time order; the running maximum is monotone regardless, and a window's start
  is found in it by binary search — exact, because everything before the index found is older than
  the window and the filter decides the rest.
- **Aggregation and exports release the route lock.** A reader captures an immutable slice and its
  coverage, then filters, aggregates and sorts outside the lock. Export callbacks likewise cannot hold
  up a live tail while a download waits on its client. Published entries are append-only; retention must
  copy survivors into a new backing array, never compact an array a reader may still hold. The snapshot
  therefore requires no full-record copy per request and still describes one consistent window.
- **Rotation, by identity within a route.** Caddy shares a directory across projects. Both the
  listing and the inode lookup use only regular files under the route's exact name, excluding
  symlinks. The lookup checks the inode on the open descriptor and reads through that descriptor.
  Reuse of a vanished inode by a different route cannot redirect a restore or a log drain.
  The reader finishes the old file, reads intermediate generations in order, then reads from
  the start of the file that was live when the refresh began. It names that last file by inode too,
  so a roll during the listing leaves the newer file for the next refresh without a gap or replay.
  Caddy's UTC timestamps in the filenames give the order, including older
  names without the `-size` or `-time` suffix. For nginx, files modified in the same second follow
  logrotate's numbering (`.10` before `.2` before `.1`) or dates (earlier first). If the generation
  followed has gone, the store falls back to file modification times. Truncation in place
  (`copytruncate`) is recognised by the same identity at a shorter size, and a generation that is
  gone before its tail was read is reported as a hole rather than silently skipped: `Coverage.Complete`
  goes false, and the page says every figure is a floor.
- **A cursor, not a timestamp, for the tail.** Every request gets a sequence that only rises within
  the process's record of its route. The window hands the page its cursor; the socket asks for what
  comes after it. That is exact where "newer than the last time I saw" is not — two requests in one
  second are two, which in nginx's format is every request. When a batch fills, its cursor stops at
  the last request delivered so the next poll can read the remaining arrivals.
- **Bounded, and gone when nobody is looking.** 150k requests per route, 300k across routes, nothing
  older than eight days, and a route unasked-about for half an hour is dropped. To make room, the
  store cuts the least recently asked-about routes to their last 75 minutes, keeping more for wider
  alerts. When that cannot make room, it can evict a whole record, except that a tailed route keeps
  its file cursor and sequence numbers and drops its oldest requests instead. Every `After` call,
  even `FromNow` or a full batch, enforces the store cap after releasing the route lock. Exports
  enforce it as soon as they have their snapshot, before the download starts. Repeated
  strings (paths, user agents, client addresses) share storage. A substantial cut releases the
  interning table too, so it cannot keep discarded paths and agents alive on a regularly polled route.
- **Reading past a cut.** Recent figures still use the held tail. A page, download or wider window
  restores older requests under the same route lock, reading only through the file identity and byte
  offset already followed. The restored rows must end in the held tail and keep its sequence numbers.
  If files have gone away, the store keeps the tail it knows and marks a short restoration incomplete.
  The ordinary refresh follows the original file cursor across appends, rolls and truncation. If the
  same file grew back past its old offset after truncation, a changed last request at that offset
  also tells the restore to read the file from its beginning. A socket or log drain continues from
  the same sequence even if a page opened between its polls.
  The request history below can answer the part of a window that memory no longer covers.
- **Stale reads.** A refresh publishes its rows, sequences and file cursor together, only after
  every generation has answered. If the live read fails after a roll, the retry starts at the last
  successful cursor and no partial batch has reached a tail. The store serves the previous answer
  with `Coverage.Stale` set. The page says the ingress did not answer and when it last did.
  A failed initial read or request for older rows returns an error. If restoration fails, the held
  tail and its cursors stay in place for the next poll and the older rows can be requested again.

### History

The held record is the ingress's files read back, and the files are what the ingress keeps: on the
Caddy ingress five generations of 16 MiB (`renderAccessLogDirective`), read with the 48 MB seed and
the 150k cap above. A site serving 3,000 requests an hour has well under a day of them, and the memory
goes with every restart, so "Last 7 days" used to be the last day presented as a week. The request
history (`internal/requesthistory`) keeps every routed deployment's requests for **30 days**, past the
files and past the process.

- **Its own file.** `requests.db` beside `vpsd.db` in the data directory, opened by
  `store.OpenSideDatabase` (private from the first byte, WAL, the store's lock guard, one writer at
  `synchronous=NORMAL`, a read-only pool). Request-volume writes never queue behind the store's
  writer, and never ride in each update's copy of `vpsd.db` or grow the file the configuration lives
  in. The backup suggestion for the dashboard's data snapshots it beside the store. A file that cannot
  be opened is logged and costs the history only: windows reach as far as the files, as before.
- **The recorder** (`recorder.go`) follows every environment `OrchestrationStore.RecordedRoutes`
  names — one with a live release, in a project and environment that are not archived — listed again
  every minute, whether or not anybody has the page open. It is started beside the traffic alert
  evaluator under `safego` and stops with the server. Every 20 seconds it reads each due route once,
  through the same opener as the store (`openRequestRecord`), at most 8 MiB a route and 32 MiB a pass,
  so a backfill of five generations spreads over a few minutes rather than one long `docker exec`. A
  route with nothing new is read less often, up to every two minutes; a reader is resolved again every
  ten minutes, since an ingress replaced by another fails no read. A route no longer listed keeps
  its history until it ages out, unless its project is deleted: `Archive.Forget` then deletes its
  rows and cursor, refuses any append the recorder still had in flight for it, and has the next
  hourly prune delete the strings only those rows named (`sweepUnnamed`,
  `TestForgettingARouteTakesTheStringsOnlyItNamed`).
- **A cursor kept with the rows.** Each route's row in `routes` holds the generation's identity, the
  offset past the last whole line, the newest instant read, a guard instant and a loss instant; it is
  written in the transaction that writes the requests it covers, so a restart continues exactly where
  the last commit left off — nothing twice, nothing skipped. A route never recorded is read from its
  oldest generation on disk to the live file. A roll is followed as the store follows one: the rest
  of the old generation by identity, each one rolled after it, then the new live file. A truncation
  in place, or a generation gone before its end was read, sets the loss instant and starts again from
  what is on disk; any read that may repeat bytes drops what is at or before the newest instant
  already kept, so bytes found again under a new identity are not kept twice. Requests older than
  the retention are not written.
- **Compact rows.** `requests` is `WITHOUT ROWID`, clustered on `(route, at, seq)`, so a window is one
  range read and a prune one range delete. Everything but the route and the instant is a packed body
  of varints (`codec.go`): status, size, flags, eleven ids into the `strings` dictionary (method,
  path, query, host, protocol, address, user agent, referer, release, login, edge rule), the duration
  as the float64 it was measured as, and the trace context as bytes. A request read back is the
  request written, `Seq` aside (0 for a kept row), and costs about **80 bytes** on disk with the
  dictionary counted (`TestAKeptRequestIsAboutEightyBytes`). Dictionary ids are `AUTOINCREMENT`, never
  given to a second string.
- **Retention and caps.** Pruned hourly, first five minutes after start: rows older than 30 days, then
  each route past **4,000,000 rows** (about 320 MB) is cut to 90% of it from its oldest, then all routes
  past **10,000,000 rows** (about 800 MB) give up their oldest, busiest route first. Every delete moves
  the route's loss instant to the newest request it removed. The dictionary's strings last written into
  a row more than an hour before the retention's start go with them. A pass in which a cap cut rows
  (or that follows a `Forget`) also deletes every string no kept row names (`sweepUnnamed`: the kept rows' ids marked a chunk at a
  time, then the unmarked strings last used before the pass's hour deleted in batches), since a busy
  route's unique queries and addresses would otherwise outlive the rows that named them by a month
  and the caps would bound the rows but not the file (`TestACapTakesTheStringsOnlyTheRowsItCutNamed`).
  Free pages past a quarter of the file are returned to the disk (`auto_vacuum = INCREMENTAL`).
- **Answered with memory** (`accesslog/history.go`). With an `Archive` attached (`Store.WithArchive`),
  a window that starts before memory's first request reads the history for the part before a cut and
  memory for the rest, through one `Collector`, so every figure — summary, columns, facets, audience,
  slowest — is over the window asked. The cut is one second past memory's first request when the
  history reaches comfortably past it; requests are written in completion order a few milliseconds
  apart, so the ones around memory's first are on the history's side, which holds them, and none is
  counted twice. A window inside memory never reads the history. The export reads the same two halves
  oldest first; the live tail is memory's alone. A history that cannot be read costs the history, not
  the answer.
- **Complete, and where history begins.** `coverage.history` is `{from, days, recording}`: the oldest
  kept request (absent until one is kept), the retention in days, and whether the recorder follows the
  route. `coverage.from` becomes the earliest request either half holds. `complete` (and `coverage.complete`)
  is true when nothing the window covers is known to be missing: the window starts inside what is
  held, or the history and memory meet, and no loss instant falls at or after the window's start. A
  window reaching back before the first kept request is complete in the way the held record always
  was — nothing was recorded before it, which `history.from` says ("History since 20 Nov") — and not a
  floor. A gap between the history's newest request and memory's first is.
- **Fast enough for a week.** A scan reads in chunks of 4,096 rows, each continuing from the last, so
  no read transaction holds back the WAL's checkpoint, and it is pipelined: rows are read, their
  strings looked up and the collector fed on three goroutines. The collector recognises each user agent
  and referer once per window. Half a million requests over seven days answer in about 2.7 s on this
  host at a load average of 50 on 12 cores (`JD_REQUEST_HISTORY_SCALE=1 go test ./internal/requesthistory
  -run TestAWeekOfHistoryIsAnsweredQuickly`), and a window of six hours or more that read the history is
  kept for 30 seconds under its route and filter, its ends rounded to that, so the page's ten-second
  polls of "Last 7 days" are one read in three.
- **Callers that want the moment ask for it.** The sleeper asks for the idle minutes before the whole
  stretch since the release went live, so a busy environment's pass is not a read of days of history
  every minute.

The container-side reader uses BusyBox's `stat -L` through `/proc/self/fd` and `tail -c +N` on
the held descriptor. `JD_DEPLOY_LIVE=1 go test ./internal/proxysvc -run TestLiveCaddyAccessLogReader`
exercises the scripts against `caddy:2-alpine`. It rolls a file under the reader, recovers the tail
by inode among the route's named generations, reads the new live file and checks that a vanished
inode reads as absent.

`accesslog.Collector` folds the window into one `Result` in a single pass:

- **Page views** (`Summary.Pages`, `Filter.PagesOnly`) are documents a person opened: `IsPage` drops
  framework prefetches (`_rsc=`, `__nextDataReq`), build-output prefixes (`/_next/`, `/_nuxt/`,
  `/assets/`, …), asset extensions, `HEAD` and `OPTIONS`; a refused scanner probe is not a visit
  either. The "Pages only" chip filters on it. The project's Overview shows the count under Traffic.
- **Probes and scanners** (`IsProbe`, `Summary.Probes`, `Summary.Scanners`): a refused request for
  one of the paths every scanner tries — `/.env`, `/wp-login.php`, `/xmlrpc.php`, `/.git`,
  `/phpmyadmin`, … — or for a `.php`/`.asp`/`.sql` file the site does not serve. A client with three
  or more is named a scanner. Every client facet carries `Refused` and `Probes`, so a visitor who
  followed a dead link and a script trying doors are told apart on the row.
- **Referers** are grouped by host, the site's own host excluded: a link followed within the site is
  navigation, not a source.
- **Per-path p95**: a bounded sample per path (128 samples, 2,000 paths) so the top-paths table says
  which route the slow tenth belongs to.
- **Audience** (`Summary.Audience`, `audience.go`): who the traffic was, the people told apart from
  the programs. A **visitor** is an address and the whole user agent it sent, counted once it has
  opened a page (`IsPage`, not a probe) with a person's browser — a `Mozilla/` agent that `IsBot`
  does not claim; a record with no agent at all (Apache's common log) keys by the address alone,
  since reading it as no visitors would be wrong. `Bots` are the distinct addresses whose agent is a
  crawler, a scanner or a script, with `BotRequests` and `HumanRequests` beside them (an agent that is
  neither — `Dalvik/2.1.0` — is in neither, so the two need not sum to the total). `Devices`,
  `Browsers` and `Systems` count *visitors*, not requests — a phone that fetched forty assets is one
  phone — read by the same rules as the page's `parseAgent` so the two never disagree, and `Top` is
  the twelve most active by pages then requests, each with its first and last request, the first page
  it opened (`Landing`), the outside site that sent it (`Referer`) and up to six distinct pages in the
  order it first opened them (`Journey`). Each chart column carries `visitors`, the distinct people who
  opened a page in it. Bounds mirror the facets': the visitor and bot sets stop admitting at
  `facetCap`, a minute's visitor set at 4,096, and either sets `Truncated`. These are one collector's
  readings: a visitor in two routes counts in both, so they are never summed across records.

- **Rows** are the newest `Limit`, and the readings are computed over the *whole* window — a table
  showing the last 500 requests must not report a p95 of only those 500.
- **Latency** is a distribution (`p50/p75/p90/p95/p99/max/mean`), nearest-rank rather than
  interpolated, so a reported percentile is a duration some request actually took and can be found in
  the rows. A mean alone is the one number that hides the problem. Past `latencyCap` samples the
  percentiles are read from a uniform sample of the whole window (reservoir sampling, seeded the same
  for every collector) rather than its first 250k requests, and the mean and max are over every
  request; a sampled percentile does not set `Truncated`.
- **Facets** carry their own error counts, so "the busiest path" and "the path that is failing" are
  one table read two ways.
- **Slowest** is a running top-5 during the scan, not a sort of the row buffer: the slowest request
  of the day is almost never in the last 500.
- **Buckets** are 60 columns over the requested window, counted by status family, each with its own
  p95 and the bytes its answers sent (`bytes`, which is what lets the Served reading carry its hour as
  a line). A long window widens the column rather than adding columns, and `Summary.bucketSeconds` is
  that width: it used to say 60 whatever the window, so a day's chart captioned each of its 24-minute
  points as one minute. A window a whole number of columns long touches one column more than the
  chart has — "the last hour" asked at 12:00:40 runs from 11:00:40, so it spans 11:00 through 12:00 —
  and the column that goes is the oldest, which the window only clips: dropping the newest, as the
  histogram first did, drew a 5xx the readings had already counted nowhere on the chart or on the
  minute strip. A window asked for whole, both ends on the minute, keeps its own start. Past an hour a
  column is the narrowest whole number of hours dividing a day that fits the window in 59 columns,
  starting on such a boundary in UTC: three hours for a week (56 columns), a day for a month (31), so
  a week's columns begin at 00:00, 03:00, 06:00 rather than every 2 h 48 min from whenever it was asked.
- Bounds: `latencyCap` 250k samples, `facetCap` 20k distinct values per dimension. A path with a
  request id in it produces a new key per request; without a bound the top-paths table is a memory
  leak that happens to render. Hitting `facetCap` sets `Truncated`, and the page says the figures are
  a floor.

`deploy.ObserveRequests` maps an environment to `deploymentRouteName(environmentID)` and asks the
store. `RequestRecord` is an interface so the read model is testable without a Caddy container and
a Docker socket. Transport errors never reach the client: they carry socket paths and daemon
addresses, so the reason shown is the operator's next move.

### Reading on past the newest rows

A window answers with its newest 500 rows (`limit`, at most 5,000) and readings over all of it, so on
a busy site "Last 7 days" and "Last 30 days" open on the same rows. `Store.Rows`
(`accesslog/rows.go`) reads on: the matching requests at or before `before`, the instant of the
oldest row the reader holds, newest first, with `skip` saying how many rows of exactly that instant
it holds (a whole second is one instant in nginx's format). It computes no readings and walks
backwards — memory, then `Archive.ScanBack` — stopping at the page and one row past it, which is
`more`. A history that cannot be read is an error here rather than memory's half: a short page would
say the record ends where it does not.

### One request, whole

An `Entry` and a history row hold what the rows, filters and readings need. Everything else the proxy
wrote — every header both ways, the TLS version, cipher, ALPN and server name, the peer's address and
port, the request body's size, and on nginx the upstream time and cache verdict — is **not kept**: it
would multiply the memory and `requests.db` by about ten for something read one request at a time.
`Store.Lookup` (`accesslog/lookup.go`) finds the request's own line again in the ingress's files when
it is opened, halving each generation by its timestamps (six 64 KiB probes and a short read for a
16 MiB generation, each a `docker exec` on Caddy), and `ParseDetail` (`detail.go`) reads it. So it
reaches exactly as far back as the files do — the Caddy ingress's five generations of 16 MiB, nginx's
live and uncompressed rotated files — and past that the answer is `found: false`, which the page says.

Credentials are withheld before the line leaves the server, in the parsed headers and in the raw entry
alike: a header named like one (`Authorization`, `Cookie`, `Set-Cookie`, anything with `token`,
`secret`, `key`, `session`, `jwt`, `signature`, `assertion` and their like in the name) reads `hidden`,
and the signing parameters of a `Location` or `Referer` (`code`, `token`, `state`, `sig`, …) are
replaced. Caddy itself already records `Cookie`, `Set-Cookie` and `Authorization` as `REDACTED`. A
name is not every secret, so the route is the administrator's (`system.admin`) and is not a deploy
key's. Host nginx records no headers.

### API

| Route | Answers |
| --- | --- |
| `GET /deploy/{id}/requests` | The window: rows, readings, facets, chart columns, and `coverage.history` (`from`, `days`, `recording`) — any window up to the history's 30 days |
| `GET /deploy/{id}/requests/rows?before=&skip=` | The next page of the window's rows, newest first, with `more`; the window's filter |
| `GET /deploy/{id}/requests/record?at=&method=&path=&status=` | One request's log entry (`found`, `record`), from the ingress's files; `query`, `client` and `trace` narrow it. `system.admin` |
| `GET /deploy/{id}/requests/stream?after=<cursor>` | WebSocket: every 400ms, what the store holds past the cursor, batched — a deployment under load writes thousands of lines a second and one frame each would spend the budget on envelopes |
| `GET /deploy/{id}/lifecycle` | Docker events for this environment's containers and networks — the ring's and the persisted record's as one list — filtered by `kinds`, `search`, `since` and `limit`, each correlated against the audit log; `recordSince` and `retentionDays` say how far back the record reaches and how long it is kept |
| `GET /deploy/{id}/lifecycle/stream` | WebSocket: this environment's past from both records, then every arriving event that carries its label |
| `GET /deploy/{id}/availability` | How much of the last 24 h, 7 d and 30 d the live release was running and healthy, from the releases' live spans and the persisted events (below) |
| `GET /api/v1/metrics/deployments` | Every environment in the Prometheus text format, behind the `metrics.read` key the databases' exposition takes (below) |
| `GET /deploy/{id}/requests/export?…` | The window as CSV, every matching request oldest first (up to 50k) — the page's own query, not the whole record |
| `GET /deploy/{id}/runs/{run}/traffic` | Requests/min, 5xx share, p95 and page views over the half hour before and after the run's activation; the after-window is cut at now |
| `GET /deploy/traffic` | Every project's last hour — rate, 5xx share, page views and one point per minute — read from the held record when it is under a minute old, so a fleet of forty cards is one answer rather than forty file reads |
| `GET/POST /deploy/{id}/alerts`, `PUT/DELETE …/{alert}`, `POST …/{alert}/test` | Traffic alert rules (below); writes need `system.admin` |

`GET /deploy/traffic` uses `TrafficTargets` to list project and production environment IDs in one
query, in fleet order. Archived projects and environments are excluded. A project still waiting for
its first release keeps its place. Polling traffic requires no release, run history or slot queries.

An unbounded read walks the whole retained record to answer a question about "now", so a missing
window defaults to the last 24 hours and is reported back — an empty answer is never read as "nothing
ever happened".

A window costs one refresh of the held record — a stat and a read of what was appended since —
plus a pass over the entries in the window, which for an hour of a busy deployment is milliseconds.
The traffic readings, the Requests view's poll and the live socket share the record. One process
reads the log however many pages are open on it.

The window's filter is `requestFilterFrom`, shared by the window, the socket and the export: `path`,
`client`, `host`, exact `status` codes, `classes`, `methods`, `pages`, `minMs` and `maxMs`, and `agent`
and `referer` — an agent family as the Agents list names it (`accesslog.AgentFamily`) and a referring
site as Came from names it, the site's own links excluded — so a row of either list narrows like every
other — and `who`: `people` keeps the requests a person's browser made (`accesslog.IsPerson`: an agent
containing `mozilla/` in any case that `IsBot` does not claim, on a request that is not an `IsProbe`
probe), `bots` everything else, an absent agent included; any other value is a 400 naming `who`.
Every request is on exactly one side. The window also carries where the proxy says why it failed a request: `ingress` (the Caddy
ingress container, whose runtime log has the upstream's refusal) or `errorLog` (the nginx site's
`.error.log`).

These sit on the same authenticated group as every other deployment read, with no extra capability
except `/requests/record`, which is `system.admin`'s for the headers it returns. That matches the existing boundary rather than widening it: `/logs` already serves
`/var/log/nginx/access.log`, which is the same data for the same host.

**A proxy site's requests are the same record.** `/proxy/sites/{name}/requests`, `/stream` and
`/export` answer in a deployment window's shape over the same `accesslog.Store`, under a route of their
own: `file:<the path the site's access_log names>`, resolved from the site's file on every request and
held to `JD_LOG_ROOTS` — generations included, before each open — or, for a deployment's own site and a
Docker Caddy route, the deployment's route itself, so one record is never held twice. Rotated files are
the names logrotate gives (`logsx.Archives`: `.N` and dated) for sites and deployments alike, compressed
ones skipped. `GET /proxy/requests` answers one filter over every site's record and every ingress
route's as one window — the readings over all of them, the newest rows across them each stamped with
its `site`, and a `sites` list saying which keep a readable record — through the same store, each
record read as a single read reads it (`Store.Merged`). The contract is in
[the proxy's](../backend/proxy.md#proxy).

## Traffic alerts

A rule watches one environment's record: `error_rate` (share of requests answered 5xx, as a
percentage), `latency` (the window's p95, milliseconds) or `silence` (a record that has held traffic
holds none for the window — at least five minutes, or a quiet minute is an outage). Rows live in
`deploy_traffic_alerts` (additive, `CREATE TABLE IF NOT EXISTS`); `AutomationStore` owns them
(`ListTrafficAlerts`, `CreateTrafficAlert`, `UpdateTrafficAlert`, `DeleteTrafficAlert`,
`EnabledTrafficAlerts`), and a rule naming a channel that does not exist is refused at the form.

`TrafficAlertEvaluator` takes every enabled rule's reading once a minute from the held record
(`Window` with `Since: now − window`), decides `ok` or `firing`, and announces only the transition:
`traffic.firing` on the way over, `traffic.recovered` on the way back — a rule that stays crossed for
an hour is one message, not sixty. A route with no record is new, not silent, and is skipped; a
latency rule over nginx's duration-less record has nothing to say and is skipped; an unreadable record
changes nothing. The state, the reading and when it entered the state are written back so the page
can say "firing since 03:12, 4.2%" without waiting a minute. A write checks the rule's revision and
previous state and commits the transition with its [channel deliveries](notifications.md#alert-delivery).
Each queued state change advances `transition_revision` so the store can distinguish a direct send
by an older binary during rollback and cancel any older messages for that rule.
The test action sends once and leaves the rule and its queue alone.

Delivery is the notification channels' own: the two events are rendered by `renderTrafficAlert` into
the same provider payloads a run's outcome takes (every chat, push and e-mail kind; a webhook gets the
envelope with an `alert` block verbatim). The rule's channels, or every enabled channel when it names
none. "Send test" delivers the rule as if it had just fired, at twice its limit, with `[test]` in the
title so nobody wakes up for it. The message's link opens the Logs page on the requests around the
moment the rule changed state (`?view=requests&moment=<RFC 3339>`, added by `requestsAt` where the
moment is known, `modules.go` still supplying the page's address) rather than on "the last hour", which
an hour later no longer holds what it was about; the page turns a moment on Requests into a window of
half an hour either side, ending no later than now.

The Logs page's Insights carries the alerts at the end of the window's second line — no alerts, all quiet with the rules as sentences,
or what is firing and since when — naming the channels each rule tells by their logos, and saying
so in amber when a rule tells no channel at all. With no rule yet, the first is written in a sheet
on the page itself, opening on the reading as it stands so the line is chosen against it, and the
form in it is Automation's own (`AlertForm`, drawn in `add-alert-sheet.tsx`), so one rule has one
form wherever it opens. The [shared editor](../frontend/components/alerts.md) keeps a
selected channel visible if it disappears from the list. The operator can clear that
selection explicitly before saving. The traffic form still chooses the threshold and window.

Automation lists firing rules first. Each rule shows its threshold, state and latest reading
even on a phone. Except for silence rules, wide rows with a reading add a meter with a tick
at the threshold. If any rule uses all channels, the header links the enabled count to
Notifications. A rule with selected recipients has its own count that opens **Alert recipients**,
including for read-only roles. Paused channels stay editable and are excluded from these counts.
**Nobody is told** warns when no enabled channel would receive the alert. The form speaks the
rule back before it is saved, and removing one asks first.

## Traffic replay before the cutover

The record is also what a release is tested against before it goes live. With a plan's
`runtime.replay` on, the `replay_traffic` step ([implementation](implementation.md), `deploy/replay.go`)
asks the same held record — `RequestRecord.Window` on the environment's route, the last 24 hours, GET
and HEAD, the newest 5,000 rows, one refresh like any other reader — for the newest distinct requests
the live release answered 2xx, 3xx or 4xx, and sends them to the candidate's own address before the
route moves. It is the record's third reader beside the Logs page and the rollback watch, and the only
one that acts on rows rather than readings, so it holds to what a row carries and no more: the
method, the host, the path and the encoded query. The record keeps no header but the agent and the
referer, so there is no cookie or credential to leave out; a query that names one (`token=`, `code=`,
`state=`, `sig=`, …) is not replayed at all, since its value is in the row. A 401, 403 or 407 was decided
by who asked and a scanner's probe (`IsProbe`) by nobody, so neither is replayed. The duration a row
carries is the ingress's — Caddy's covers sending the answer to the visitor — so the step compares its
own timing over the same requests only by a factor and a quarter-second floor, the rule the rollback
watch reads p95 with (`latencyRegressed`), and over nginx's duration-less record it compares status
classes alone. `accesslog.Percentile` is the collector's nearest-rank reading exported for this, so
the replay's p95 is the one the page would show over the same rows. The replayed requests go to the
candidate, never through the ingress, so they are never in the record: a replay cannot feed the next
one, and the Requests view shows only what visitors sent. A candidate that wants to tell a replay from
a visitor sees `X-JD-Replay: 1`.

## Security intel and blocking

The Insights view opens on the scanners when there are any: a warning `Notice` titled with how many
addresses and probes, laid out as the lists under it are — each address a ranked row with its probes
as an amber bar against the busiest and **Block** in a column of its own (a press on the row narrows
the window to the address), beside the paths they tried, ranked the same way (a press narrows to the
path). It had been one column of addresses hugging the left of a notice as wide as the pane, each
Block landing wherever its probe count happened to end. `Notice`'s content now takes the notice's
width, so content laid out across it is not squeezed to its longest line. The Addresses list names
scanners too and, for `system.admin`, offers **Block** on each
address — `POST /firewall/rules` with a source-only deny, exactly what the Security pages' address
verbs do. This saves a persistent **host firewall rule**, rather than proving an ingress block:
Docker-published ingress ports can bypass the host's inbound firewall. The scanner notice and the
success toast state that limitation for Docker Caddy records. Loopback and
private addresses never get the verb: a deny rule against something already inside the network the
firewall stands at the edge of does nothing.

The workspace reads `/firewall/` on mount and every 20 seconds for administrators, including while
request traffic is live. A saved full-source inbound deny or reject (including a matching CIDR) removes
that address from the scanner action notice; Clients keeps the historical traffic with **Deny saved**,
and the opened request's block action reads **Deny rule saved** and is disabled. It does not delete
requests or change the window's counts. A reload reads the saved rule again; removing it in Firewall
restores the action on the next successful read. Port-, protocol-, destination- and direction-limited
rules do not stand for a full-source deny.

Pending blocks are tracked per address and guarded before React paints, so concurrent blocks cannot
re-enable each other's actions. A successful write updates all three surfaces immediately, then
refreshes the rule list. A refused duplicate is treated as already saved only after a fresh firewall
read confirms the source deny. Other failures show the API's message and keep the action retryable.
An unreadable, unavailable, disabled or read-only firewall disables Block with a reason and a link to
Firewall; the workspace does not enable a firewall on the operator's behalf. The scanner sentence
describes refused **probes**, without claiming that all traffic from a scanner was refused.

"Private" is read from the actual reservations rather than from a prefix. The first version tested
`172.` and so hid the verb for the whole of `172.32`–`172.255`, which is public space — 172.217 is
Google — while RFC 1918 reserves only `172.16`–`172.31`. `isPrivate` in `request-marks.tsx` (the
Insights list and the opened request both ask it) is `networkOf` in `lib/clients.ts` asked one
question — is this the internet — so it covers `0/8`, `10/8`, `127/8`, `172.16/12`, `192.168/16`,
`169.254/16`, Tailscale's `100.64/10` and `fd7a:115c:a1e0::/48`, `::1`, `fc00::/7` and `fe80::/10`,
and unwraps an IPv4-mapped address first. It was a second classifier once, and the two disagreed: a
row drawn with Tailscale's mark offered a firewall deny against a tailnet peer.

## Lifecycle

`dockerx.Event` gained `Owner`, the dashboard's own labels off the actor's attributes with the
`io.just-dashboard.` prefix stripped. Docker puts every label there; keeping this one namespace is
what lets a project page show its own restarts and OOM kills without inspecting a container that is
by then already gone. Only the dashboard's prefix is kept — an arbitrary image's label set is
unbounded and none of it is ours to render. It also carries `signal` (what a kill sent) and, on a row
read back from the store, `requested`.

The buffer is host-wide and bounded (2000), so `handleDeploymentLifecycle` asks for a wide slice and
narrows by `Owner["environment-id"]` in `ownedByEnvironment`: asking for only `limit` events would
return a hundred belonging to other containers and none belonging to this one. The `since` bound is
served here rather than computed in the browser — a reading like "restarts in the last hour" worked
out during render reads the clock on every re-render, so the figure would depend on when React
happened to paint. `kinds` defaults to **containers and networks** rather than containers alone: a
network disappearing under a running release is exactly what this feed is for.

### Kept past the process

The ring is this process's memory, and until 0.8.2 it was the whole record: a restart of the
dashboard emptied it, and the exit at four in the morning was gone by the time anybody asked at nine.
`dockerx.EventStore` (`events_store.go`) now writes a deployment's share of the stream to
`deploy_container_events` (`store/schema_deploy_events.go`) as it arrives. It hears the ring through
`EventLog.Keep`, synchronously and in order — a subscriber's channel drops frames under a burst, and a
record kept for a month cannot afford to miss the one OOM kill in a burst of starts — and keeps an
event when `Event.EnvironmentID` names a deployment: a container by its labels, a network by the name
this dashboard gave it (`jd-e<id>-…`, `jd-preview-e<id>…`), which is the same rule `ownsEvent` applies
at read time. Everything else the daemon says — an operator's own stack, image pulls — stays the
ring's business. Each row keeps the daemon's nanosecond (`ts_nano`, so a row and the ring's copy are
one event to the feed and to the browser's `eventKey`), the typed columns the counters read
(environment, release id and number, run id, kind, action, name, container id, exit code, signal,
`requested`, `source` — the cause as the feed names it: daemon, compose, docker) and the event whole in
`event_json`, so a row is drawn exactly as it arrived. `Trigger` is deliberately not stored: who in the
dashboard caused an event is read from the audit log when the row is shown, as it is for the ring.

`requested` is what the stream can say about intent: a `stop` or a `kill` was asked of the daemon,
whatever it sent, and a `die` is when the rule every page draws names it
([docker-files-logs](../backend/docker-files-logs.md), `dockerx/events_asked.go`): a kill that ends a
process up to thirty seconds before it, or the `stop` Docker writes within two seconds of it, with no
start or other exit of the container between. Docker 29 writes the stop just before the exit, and the
exit is judged as it arrives; when the stop comes after, the store sets the flag on the exit's row
then (`markStoppedExit`, never on a row from before the container's last start). A reload's HUP is
asked for; the exit after it is not. A container in a tight restart loop is sampled rather than kept whole — a token bucket
of 30 events per container, refilled one every ten seconds, which is still every restart Docker's own
backoff allows once it reaches its one-minute ceiling — so thirty days of one broken container is not
ten million rows; the ring keeps every one for the hour. An exit somebody asked for is kept past the
bucket: the availability figure starts a stop's downtime at its kill only once that exit follows, and an
emptied bucket would keep the kill and drop the exit, so the stopped container read as serving.

Retention is `max(30 days, JD_METRICS_RETENTION)` (`dockerx.DefaultEventRetention`): the thirty-day
availability figure is read from these rows, so a week of samples must not shorten them, and a longer
metrics history lengthens them with it; `JD_METRICS_RETENTION=0` turns the samples off and leaves the
events at thirty days. Rows are pruned when the store starts following and then on the first event
after each hour (`eventPruneEvery`), a DELETE by `ts_nano` over an index of its own.

`deploymentLifecycleEvents` merges the two halves (`mergeLifecycleEvents`): the ring's owned slice
first, the store's `Find` with the same kinds, search, window and limit second, deduped on the
nanosecond, kind, action, id and name — the ring's copy kept, with the store's `requested` — newest
first, cut at the limit. Then it settles the exits somebody asked for (`dockerx.SettleAskedExits`),
the rule the container and stack pages draw in the browser: an asked exit comes back a `notice` with
`requested` set, its status still said, so a restart's 143 is a stop on the deployment's Events tab,
traffic strip and chart marks as it is on the container's page, and a reload that crashed is a crash
on both. The socket settles each exit by the kill or stop heard before it (`ExitSettler`), the past
it opens with included, so a stop pressed just before the page opened is a stop on the socket too; an
exit only a later stop names is settled by the next poll, whose copy the page prefers. It subscribes
before it reads that past, as the host feed does, and does not send an event the past already held. A store that cannot be read
costs the history and not the feed. The response carries `recordSince` (the store's oldest row for
any deployment — an environment with no events has been steady only as long as somebody was
listening) and `retentionDays`; `since` is still the stream's own connection time, which the feed
uses only for the not-connected notice.

### Availability

`GET /deploy/{id}/availability` (`handlers_deploy_availability.go`, `deploy/availability.go`) is the
status-page figure: over the last 24 h, 7 d and 30 d, what share of the time the live release was
running and healthy. Two records answer it. `OrchestrationStore.ReleaseSpans` reads each release's
`activated_at` (its readiness checks passing and the route switched to it) to its `retired_at` or
`rolled_back_at`, whichever came first, open while it is live — the time the environment was meant to
be serving. `EventStore.Timeline` is the environment's container events oldest first, and
`ComputeAvailability` walks them per container: `die`, `pause` and `health_status: unhealthy` open a
down interval, `start`, `unpause` and `health_status: healthy` close it; a `kill` whose signal ends a
process, or an `oom`, is where the exit that follows it within thirty seconds began its downtime (a
server stops taking connections when it is told to stop) and nothing on its own — until round 3 of
0.9.22 any kill opened downtime, so a reload's HUP, or the kernel taking a worker the main process
starts again, read as the deployment down from that moment to its next start; a `destroy`
while down keeps the release down until another of its containers starts, and an interval is clipped
to its release's live span, so the old release's exit after a blue/green cutover is nobody's downtime
and a candidate that failed its readiness checks never counts. Overlapping intervals of two containers
are one stretch. An operator's stop counts as down, because it was: the figure is what a visitor would
have found. Each window reports `observedSeconds` (live-release time inside the window the record
covers — what the ratio is over), `downSeconds`, `incidents`, `ratio` and `coverageSeconds`; time
before `recordSince` is not counted either way, so a thirty-day window read on the ninth day is a
nine-day figure that says so, never a steady month. A release switched back to after a rollback has
its activation overwritten, so it contributes its later span alone and the time between reads as
unobserved. `Down` says whether an interval is open at this moment. Stretches asleep by design
([scale to zero](scale-to-zero.md), `deploy_sleep_spans`) are cut out of the down intervals, and an
environment asleep now is not `Down`: a visitor then got the page after a pause, not an error.

### The Prometheus exposition

`GET /api/v1/metrics/deployments` (`deployment_metrics_export.go`) is the databases' exposition's
sibling: the same `promFamilies` writer with the `jd_deployment_` prefix, mounted in the same scoped
group (`mountDatabaseMetricsExport`), so the same `metrics.read` key and the same `prometheus.yml`
job read both, and a session is `403 token_required` as there. It speaks for every production and
staging environment of an unarchived deployment (previews come and go with a pull request), reads the
dashboard's own store and dials nothing but the local Docker socket, once, for which containers are
up; a store that cannot be read fails the scrape rather than dropping series. Labels are
`deployment_id`, `deployment` (the project's name), `environment` (the slug) and, on the series about
one release, `release` (the live release's number — a new release is a new series that starts again
from nothing, which is what a counter of its restarts means anything over); `container` names a
container on the sample series. Never a variable, a domain's secret or a command. Each family has a
`# HELP` line; the names:

| Series | Kind | From |
| --- | --- | --- |
| `info{…,environment_id,kind,release}` | gauge 1 | the environment row |
| `runs_total{result}` | counter | `deploy_runs` by terminal state: succeeded, failed, cancelled, rolled_back, superseded — all five always, so a rate over one that has not happened reads as zero |
| `release_activated_timestamp_seconds`, `release_age_seconds` | gauge | the live release's `activated_at` |
| `up`, `containers_running`, `containers` | gauge | one Docker listing filtered by `io.just-dashboard.managed`, partitioned by release; absent when Docker did not answer, so a scrape never guesses |
| `container_last_sample_timestamp_seconds`, `container_cpu_seconds_total` (Docker's cumulative counter ÷ 1e9), `container_memory_bytes`, `container_memory_limit_bytes` (where a limit was set) | gauge / counter | the newest `metric_container_samples` row of each container the event record saw start for the release (`EventStore.ReleaseContainers`) or Docker lists now; a sample older than three metrics intervals exports its timestamp alone |
| `container_restarts_total`, `container_oom_kills_total`, `container_exits_total{exit_code}` | counter | `EventStore.ReleaseCounts` over the live release's rows: starts after each container's first, `oom` events, `die` events by status — within the events' retention |
| `requests_last_hour{class}`, `request_error_ratio_last_hour`, `request_latency_seconds{quantile}` (0.5, 0.95, 0.99, where the ingress records a duration) | gauge | the request record's cached last hour (`accesslog.Store.Cached`, a minute old at most), so a scrape is not a file read per environment |
| `rollback_watch_state{state}` | gauge | the newest `deploy_rollback_watches` row: 1 on the series naming its state (watching, rolling_back, rolled_back, closing, closed) |
| `maintenance_on` | gauge | the environment's maintenance switch, read through the proxy at most once a minute per environment (`scrapeCache`), since a Caddy ingress answers it by reading two files inside its container |
| `availability_ratio{window}`, `availability_downtime_seconds{window}`, `availability_coverage_ratio{window}` | gauge | the availability figure above, for 24h, 7d and 30d; the ratio and downtime are absent while nothing was observed |

The counters are counts over the retained rows, so one does decrease once a release has been live
longer than the retention and its early restarts age out; a release that old with restarts in its
first days is rare, and `rate()` reads the drop as a reset. The per-class p95 the page shows is not
exported: the summary carries one latency distribution per window, and five reads of the record per
environment per scrape would cost what the cache saves.

A network is not recognised the way a container is. Docker puts an object's labels in the event's
actor attributes for a container, which is what the owner filter reads; for a network it sends `name`
and `type` and nothing else, whatever the network was created with — so the label test silently drops
every network event and adding the kind would achieve nothing. `ownsEvent` falls back to the name for
that one kind, which this dashboard chose and which carries the environment in it: `jd-e7-db-…` for a
database network (`deployment_database_network.go`), `jd-preview-e7` and `jd-preview-e7-…` for a
preview's. The trailing separator is what stops environment 7 claiming environment 70's. This was
found by the live test rather than by reading the API reference, which is the argument for having
one.

`handleDeploymentLifecycleStream` follows the same slice live. Without it the feed learned about a
restart up to ten seconds after the chart beside it had drawn the 502s, which is not one timeline.
The socket sends the buffered past on connect and then every arriving event carrying this
environment's label, and correlates none of them: a single event would cost its own audit query, and
the poll beside it re-reads the same event with its trigger a moment later — which is why the client
dedupes with the polled copy first, so a row stops saying "docker itself" once the poll knows better
rather than flickering back to it.

### Who did it

`correlateEvents` on the host feed matches an audit entry naming the same container, image or compose
stack within a minute either side. Run against a deployment it finds nothing, because a release is
audited against the **project** (`deploy.run` with target `lampino`) and never against the container
it goes on to create — so `handleDeploymentLifecycle` did not call it at all, and every row said
"docker itself" or nothing however the container had been started. The tag the frontend drew for a
correlated event was unreachable code.

`correlateDeploymentEvents` runs both passes over one batch. The container-level match goes first and
is kept, because an entry naming this exact container is a better answer than one naming the project
it belongs to. The deployment pass then matches the project's name across a window that is
**directional**: the entry must precede the event by no more than `deployCorrelationWindow` (15
minutes, because a release's containers appear after the build rather than with the button) and never
follow it — a symmetric window would let a deploy at 10:05 explain a container that died at 10:01,
which reads as "the deploy broke it" when the truth is the reverse.

A sleeping environment's stop and start ([scale to zero](scale-to-zero.md)) are matched before the
release pass (`correlateSleepEvents`): a `kill`, `stop` or `die` to the `deploy.environment.idle` entry
written just before it, a `start` to the `deploy.environment.wake` entry written just after it, the
nearest within eleven minutes on the side it falls — otherwise the directional release pass would file a
wake's start under the sleep before it.

Three actions are never a release's doing however well they line up. `die`, `oom` and
`health_status:*` are the daemon and the kernel reporting something that happened *to* a container,
and filing those under "this dashboard" sends an operator to the audit log for an answer that is not
there. `die` is on the list even though a release genuinely causes one when it recreates a container:
the host feed is right to attribute that, because it has an audit entry naming the container seconds
away, while this pass has a project's name and a fifteen-minute window — which a container that
crashed of its own accord a minute after an unrelated deploy fits perfectly well. An exit is what the
reader came to the page to explain, so a confident wrong answer about it is the expensive one.

`correlateEventsWith` is the shared walk both passes use, and it skips an event that already carries a
trigger, which is what makes "first match wins" true rather than "last one seen wins".

## The three output fixes

- **`StripANSI`** (`logsx/structured.go`) resolves CSI, OSC, DCS/SOS/PM/APC, backspace, and carriage
  returns — a progress bar's whole animation arrives as one line, and the last frame is what the
  terminal would have shown. It runs in `ParseLine`, before the level scan and before the text the
  operator searches is decided.
- **`parseStructured`** reads JSON log lines: `level`/`severity`/`lvl`/`levelname`,
  `msg`/`message`/`event`, `time`/`ts`/`timestamp`, numeric levels on both pino's scale (10–60,
  upward) and syslog's (0–7, downward). The remaining keys become `Fields`, capped at 24 keys and 512
  bytes each. The raw line is kept in `Text`, so a search for a request id still finds it. A line
  that merely starts with `{` is not enough — a pretty-printed fragment inside a stack trace does too.
- **stderr is no longer promoted to a level**, in `readDockerLine`, `followPM2` and `logsx/search.go`.
  The stream is recorded on the line and the viewer marks it; a level the line does not claim is the
  page inventing a reading.

`LogLine` gained `message` and `fields` on the wire. Both are absent for the plain text that is most
of a host's logs.

## Frontend

`ProjectLogs` is a workbench (`docs/internal/frontend/recipes/workbench.md`) since 27 Nov 2026: the
window's height and edges, with no project header over it. The project shell draws no
`IdentityHeader` on `/logs` (`project-shell.tsx`, `<Page fill="workspace">`); the page opens on one
strip of its own (`logs-strip.tsx`, the shared `WorkbenchHeader`): the way back to the Overview, the
project's mark, name, address and state, the four views as tabs (`ViewTabList` inside a Radix `Tabs`
the page holds, whose one panel is the view on screen) with the hour's container disruptions as a
count beside Events (on the bar's Events stop on a phone), and the environment switch where there is
staging. The header's facts and verbs are the Overview's, one press back. The operator asked for
this: the header, four reading tiles and an alerts
line stood between the page and the first request, in a box of their own above the box of requests,
and the tiles read the last hour whatever window was chosen below them.

The views are **Requests**, **Insights**, **Output** and **Events**. **Builds** left the page on the
same day: a build's transcript is its run's page, on Deployments, and an old `?view=builds` link
opens the page's default view. Below `md` the page is one pane the height of the window, the four
views the stops of a bar along its foot (`components/phone-panes.tsx`). Touch screens under
30rem tall omit the address and, from `md`, put the tabs beside the project name to save a row.

Requests and Insights open on the window's controls (`RequestsWorkspace`'s filter bar: the path
field with Pages only, **Everyone / People / Bots** as `Segments` over the API's `who`, the
narrowings as chips, the window, Took, Live and Export). Below `sm`, deployment Logs groups the
audience and HTTP methods under **Filters**, which shows the active choices. The path, Pages only
and response classes stay visible. The field measures the space left beside Pages only and
shortens **Filter by path** to **Path** when the full prompt would clip.
On a touch screen under 30rem tall, **Filters** also holds
the active filter chips, the filter bar scrolls horizontally and the totals follow the last
request. Jump to the newest then sits with the other commands so scrolling leaves the same
height for the rows. On **Requests** the rows follow at once and
take the whole pane: since 28 Nov 2026, at the operator's request, no sentence and no chart stand
over them. **Insights** opens on **the window in one sentence**
(`window-headline.tsx`): how many requests, from how many people and bots (the summary's
`audience`), how many page views, how many failed with their share in the failure's colour, how long
19 in 20 took and how much was sent — about the window on screen, never a fixed hour — and under it
the stretch in words ("over the last 7 days", "between Nov 27, 18:34 and Nov 27, 19:06"), how far
back the record reaches when that is less than the window ("Recorded since Nov 25, 08:00", from
`coverage.history`; "Held since …, so the figures are a floor" where nothing is kept; the words are
the unit-tested `window-headline-model.ts`), and at its end the alerts in a word with the channels
they tell (the rules' sentences are the word's title). The sentence and its line are one height with
a reading and without one. Under it are the charts and the lists. The host Logs page, a site's
pane and the proxy's combined record keep their chart above the rows where it fits. In a narrow
or short reader the chart opens from the filters. The project keeps the chart in Insights.
The ranges are 15 minutes to **30 days**; a window of a day or more is read again a minute apart, a
shorter one every ten seconds.

Only the project's Requests page reads past the window's newest 500 (`use-older-requests.ts` over
`/requests/rows`): the next page is asked for as the list's foot comes into sight, or by its button.
The first such page holds the rows on screen as they are — a window read again would slide its newest
500 on and leave a gap above the older ones — and **Jump to the newest** releases them, as a new
filter, window or Live does. The footer says how many of the window are on screen, 20,000 is the most
held (Export has the rest), and under the oldest row the list says that was the whole window or, when
the window reaches back further than the record, when the record starts and how long it is kept.

All five readers open a pressed request in the same **inspector** (`request-inspector.tsx`).
The inspector has its own scroll beside the list when the pane has room. In a single pane
**Back to the requests** returns focus to the selected row at the same offset. The header,
chart and neighbouring rows keep their places. A live arrival above the selection keeps that
row in place, including when resuming a paused stream. If the selected request leaves the
window its details stay open, both arrows are disabled and closing returns focus to the list.
The proxy's combined record names the site
in the inspector and has no Live or Export cursor. Only a deployment record can ask for
the additional proxy record, and only with `system.admin`.
The inspector reads in the order the questions come:
the code and its word and the time it took against the window, the request line whole; **Who** — the
client drawn as itself, Person, Crawler or Program as a tag (`senderOf`, the browser's side of the
server's `who` rule), the address on its network, the site it came from and the agent string; then
**Details** (the time also in UTC, the duration in milliseconds, the sizes, release, edge rule and
trace ids), the whole address with its query a parameter a line, **Follow it** (Container output at
that second, Container events around it, every request to the path or from the address, Copy or
block), and the lines written while it ran. ↑ and ↓
walk the list while it is open and Escape closes it; a request the next read no longer lists stays
open without its neighbours (`requestIdentity` in `lib/requests.ts`: the sequence where there is
one, else what the request was, since a row from the kept history has no sequence).

Under the request's lines are **In this window** — how many requests, failures, refusals and probes
its client and its path have among the window's ranked lists, and for a visitor the pages they
opened, the landing page and when they were first and last seen — and, for an administrator, what the
proxy's log holds of it (`request-record.tsx`): **Connection**, **Request headers**, **Response
headers** and the entry itself, folded. Copy as JSON carries the record with the row.

What the container did is the Events tab's: its count is the hour's disruptions — an exit
that was not clean, an OOM kill, a restart. An exit with status 0 is not a disruption: it is a
routine stop or the old container of a release swap, which the server already logs as a notice, and
the Events tab does not count it; nor is an exit somebody asked for — a restart's 143 — which the
feed serves settled as a notice (`SettleAskedExits`, above). A kill is not counted either, because Docker reports the exit
that follows it and one stop would read as two. The chart
carries marks through the house chart's `events`: a release going live (`releases[].activatedAt`,
the Metrics page's deploy colour), a container exit that was not clean or an OOM kill (danger), a
restart or a start (warning) — a clean exit is the other half of a release going live or of somebody
stopping it, and is not marked. A spike of red with a deploy mark at its foot is a different
afternoon from the same spike with none.
An opened request names its **Trace** — the id the ingress sent the application — and, when a log
drain exports this project's traces and names where its service opens one, a link to it there
(`traceLinkFor` in `log-drains.ts`: the first enabled drain with the `traces` stream that reaches the
project and has a trace link; the console reads the drains once). A request the ingress sent no
trace with has none to name.
An inspected request shows what was written while it was in flight (`request-lines.tsx`):
**Lines from this request**, the container's lines from its arrival (the answer's time less its
duration, less a second) to a second after it was answered, labelled *approximate* — the ingress
records no request id for the application to log, so on a busy container they are other requests' too
— read from the container that was live then (`containerAt`: the release most recently activated
before the request, else the live one), and, when that release's containers have since been removed,
the release named instead of another container's lines; a record with no durations (nginx's
`combined`) reads the second either side of the answer and says so. A 5xx adds **Proxy said**: the
Caddy ingress's error lines for the request's host within two seconds, read off the ingress
container's output through the caddy lens (`event` refused, timeout or error), or the site's nginx
error log through the nginx-error lens — and nothing found says the application answered the error
itself. Its verbs are **Open in Output**, History a minute either side on that container (absent when
it is gone), and Events scoped to two minutes either side. The address says which view, the moment of
the view on screen (each view keeps its own: Events' two minutes around a request does not leak into
Output, whose moment is kept for the tab with the History it opened), the service on Output, and the
request query in the API's own words. Changes inside Logs use `history.replaceState` so recording the
current view neither restarts the workbench nor adds a history entry. Links, Back and Forward can
change just the query while Logs stays open. Read that address as a new visit, including the
sidebar's bare link to Requests for a routed project or Output for a worker. `?service=` alone opens
Output on that container, which is what a Runtime service's and the game console's Logs verbs send.
The tab remembers the request query (`deploy.<id>.requests`). Each poll resolves a preset window
again, so half an hour on "Last hour" is still the last hour and the export covers the visible range.

**Output** (`project-output.tsx`) is the service logs every page embeds, flush in the page's pane:
one source per container the runtime reports — the live release's first, the one readiness follows or
the project's own before its neighbours, so the application leads its database — then "All services"
(`stack:<project>`) for a release of several, then older releases' containers, each read through the
lens its image calls for, in Live and History only. The page has one Insights, the requests'; what the
containers threw is read on Output, and a project with no request record shows the empty state on
Insights. `useRunStream` (`run-stream.ts`) is the one reader of a run's stream — resync, dedupe,
cap, resume, close — for the run page.

`LifecycleFeed` carries the toolbar the request views have — a search box, kind chips with counts,
and a Live chip over the socket — because it was the only view that could be neither searched nor
followed. Filtering is applied in the browser rather than on the wire, for the reason
the host feed gives: re-subscribing on every keystroke would drop the connection four times a word.
Its footer names the record: "record since Sep 20" (`recordSince`, the clock when it began today) and
"kept 30 days" with a tip saying the events are written to the database and survive a restart. The
"since restart" boundary is gone with the reason for it: the empty state used to have to hedge — the
record was this process's memory, so "nothing since 07:28" could be a restart at 07:28 with the
night's exit gone — and now says when the record began and that it is kept. A row's release links to
the run that put it there and a correlated trigger links to `/audit?action=…`, the same hand-off the
host feed makes.

The Overview gained **Availability** (`components/deploy/availability.tsx`) over the Delivery figures:
a sentence on Docker's mark naming how far the record really reaches ("Up 99.41% of the last 2 days",
"The live release is down right now"), the downtime and whether it was recent under it, and the
status page's ribbon of the last thirty days. The server cuts the record into thirty stretches of 24
hours ending now (`Availability.days`, `availabilityDays`), so the last is the same span as the `24h`
window and no timezone has to be agreed on; a stretch the record does not reach, or with no release
live, is drawn as the bare track rather than as up. One line under the ribbon holds the three
windows' figures, each titled with its downtime, and takes the day under the pointer in their place,
so the block is one height either way. What the figure is read from moved behind the head's ⓘ. The
wording is `availability-model.ts` — two decimals, and "100%" only for no downtime at all, since
99.996% must never round up to a claim the record does not make; steady in the success hue, warning
under three nines, danger below two or while down now — so `bun test` holds it.
Events are grouped by hour. `EventMark` (`components/docker/event-marks.tsx`) uses a known
image's logo or the project's mark for a container, with an action symbol in the corner. A pull
can identify the image by its reference in the event name. A container name alone cannot
identify its product. Rows from the poll or the socket rise as they
arrive. A crash loop is one row: consecutive exit-and-start pairs on one container with one exit code
fold into "Restarted ×N in M min · exit X" (`foldRestarts` in `logs-model.ts`), an OOM kill folded with
its exit and a loop of clean exits said to be clean. Press the event count to read the loop’s
events in a popover. **Last lines** reads the minute before an exit or OOM kill through the
container’s lens on demand. The sample keeps the exit time, container and **Open in Output**
destination together as new events arrive. Closing either popover returns to the same row.
A removed container’s newest failure records that the container is gone.

The project's Overview and fleet card read the last hour's traffic from `/deploy/traffic`. Cards show
the rate, the failing share from 1%, and page views when space permits. (The run page's Metrics view,
which led with
requests/min, failing share and p95 before → after activation, left the page on 2026-10-05.) This
page's figures are its window's: until 27 Nov 2026 four readings above the views were taken over a
fixed last hour whatever window was chosen under them, and a week's rows under "48.8 requests a
minute" read as the page contradicting itself. The Overview is where the hour is read.

`lib/requests.ts` holds the vocabulary. A request log is read by status **family**, not by code —
nobody scans for 418, they scan for "is anything 5xx" — and the four families are the chips, the
chart's stack and the colour of the code in the row. It is the one status map (`CLASS_TEXT`,
`CLASS_DOT`), and the host log console reads its in-line statuses from it too, so a code is one
colour on both pages: 2xx success, 3xx the path hue, 4xx amber, 5xx red. A method is a word, not a
colour: a read stays muted and a write steps forward in the log's method hue, a `DELETE` included —
it is a change, not a danger. The rows, the opened request, the Insights lists and the scanners
notice take their parts from `request-marks.tsx`, over the log console's token classes, so a path,
a query and an address read the same wherever they are drawn; its Colour switch is the log
console's, and turned off it keeps only what is a reading of state — a 5xx, a 4xx and an answer over
a second.

The socket opens with the window's cursor (`after=`), and rows are keyed by sequence, so a live
prepend neither remounts the list nor shows a request twice.

Insights opens on the window's sentence — its people, page views, failures, time
and bytes — where five audience tiles (`AudienceReadings`, Visitors, Page views, Bots and scripts,
Came from, On) stood until 27 Nov 2026: the operator asked for no stat cards on this page, and the
sentence already said each figure. The request chart takes a green **Visitors** line on Insights, under the volume on its
scale: a spike of requests with the line flat under it is one client, not a crowd. The p95 chart is
**Response time**, captioned in words ("19 in 20 of each point's requests answered faster than the
line"), and the page's tile took the same name — "Slowest tenth" named a statistic, not what a visitor
waits for. The first list is **Visitors**: the devices, browsers and systems as `RankList`s with
their marks over one `SplitBar`, and the most active people as rows — the browser over its system (`BadgedLogo`), the
device, the address on its network, the site that sent them, the pages they opened as a trail, and how
many — each narrowing the window to its address. The address list is **Addresses** now, keeping Block. On Insights the readings and both charts scroll with
the lists under them, in one scroller under the filter bar: pinned above the lists, they left a pane of
fixed height a strip a few rows tall to scroll the lists in. In the host's and a site's panes the
chart stays over the rows where it fits. In a short or narrow pane it opens from the filters.

`TrafficFacets` (Insights) draws each reading as a `RankList` (`components/rank-list.tsx`): a name, its
figure and its share of the whole in columns that end on the head's right edge, with no bar per row.
A share of the whole that wants a picture is one `SplitBar` over the list (Visitors' breakdowns, Status
codes, the Came from and On tiles). A failing path says so in its hint. A path row narrows the rows to
it; a client row narrows to the client and, for an admin, blocks it. **Response times**
(`latency-readings.tsx`) are one sentence on the measure's mark ("Half inside 24ms, 19 in 20 inside
412ms, 99 in 100 inside 2.84s; the slowest took 3.12s."; four tiles until 0.8.7), each figure past a
second, or past the line a latency alert watches, in amber, and each a button narrowing the rows to the
requests at least that slow. What was served is a line under Pages (bytes sent, and each on average),
and the heaviest of the busiest pages keep a list of their own.
**Slowest** is a table with its own column heads. Every narrowing the page makes is one of the API's own
filters — `host`, exact `status` codes, `minMs` — and the poll, the socket and the CSV export are asked
the same query, so what is exported is what is on screen.

A filter or a new window holds the last answer on screen, dimmed, until the new one lands
(`RequestsWorkspace`), and nothing is keyed on the window, so the figures change in place without a
skeleton or a remount. A different record (`base`, `scope`) never borrows that answer.

`RequestsWorkspace` reads any record by its API base (`/deploy/12`, `/proxy/sites/shop`), so a
deployment's requests and a site's are one workspace over two routes; the owner adds what it knows
about one request through one inline slot (`renderInline`, called only for the open row: a
deployment's lines and proxy, a site's error log) and an `emptyAction` (a deployment's Add a domain). The Took band (at least / at most) is offered only where the record carries
durations, and the agent and referring-site chips clear themselves like the rest. The bar's controls
share one face — the path field, the window, Took, Live and Export each an outline control at the
field's height, a pressed one on the accent ground — where a filled select, bare chips and a ghost
Export had stood in one row. The window is the log pane's `TimeWindow`: the presets one press each and
a span typed as two times with one Apply, its trigger naming the span once one is set. The host Logs page
reads the same records in its Requests group.

`RequestConsole` draws rows in the log console's own anatomy rather than a `<table>`: a request record
is read the way a log is read, and a nine-column table at this density spends its width on cell
padding and its maintenance on breakpoint rules. Following holds the *top* — newest first — and
pausing holds what arrives rather than dropping it, both carried over from the log console next door.
`content-visibility` rather than a virtualiser, for the same three reasons: an honest scrollbar, real
row heights, and the browser's own find. A request that arrives live rises into place
(`hooks/use-arrivals.ts`). A row opened in place leads with who asked — the client drawn as itself,
its network and address, a scanner tag when it is one — then typed facts (the code and its word, the
time and where it sits in the window's distribution, TLS or plaintext, the referrer as its site), and
its menu carries filter by client, copy as JSON, copy as curl and — for an administrator and an
address that is not private — Block.

`RequestChart` goes through `components/metrics/` like every chart (§10): a `ChartPanel` of request
volume as the chart's ramped area with 4xx and 5xx as lines that sit on the floor until they don't,
and a second, shorter `ChartPanel` of the p95 on the same time axis — a wall of red with a flat p95 is
a deployment refusing requests, the same red with the p95 climbing is one falling over. Numeric time
axis, synced crosshair readout, drag-to-narrow and `events` for the marks come with the house chart;
the legend is a one-line one, because here the chart is a row of a workspace, not the page. Its
header reads the window's own count and failures, and after a drag the span with a way back to the
last hour; the p95 chart draws each enabled latency alert as a line at its threshold. A first
version hand-drew stacked columns to mirror the log histogram and stacked the families solid; on a
working deployment the ok share is ninety-five per cent of every column, and a pale slab that size
swallowed the red sliver that is the only thing anyone looks for.

### On component libraries

The registry ecosystem has close prior art — openstatus's `data-table-filters` (TanStack Table, nuqs,
dnd-kit; faceted counts, drag-to-zoom on a timeline, a live toggle that prepends rows) and several
shadcn access-log blocks. The **patterns** were taken: status-family colouring, a latency bar scaled
against p99, faceted counts on the chips, drag-to-narrow on the chart, live-as-a-toggle rather than a
tab, and row detail opened in place. The **dependencies** were not. This product already has its own
`Pane`, `ReadingLine`, `FilterChip` and log console. Adding TanStack Table and three state adapters to
render rows those primitives already render would have put a second design system in one page. The
registry blocks also draw a filled colour chip per HTTP verb, which turns a column of GETs into a
column of rectangles competing with the status for attention — the method is a word here, and only
the verbs that change something step forward in weight.

## Boundaries

- A deployment with no public route has no request record, and the page says so rather than showing
  an empty table.
- nginx-served deployments have no latency column at all. The page names the reason instead of
  drawing dashes.
- Where neither the history nor memory reaches a window's start without a gap — no history for the
  route, the seed budget, the cap or a roll cutting memory before the history catches up, a loss
  inside the window — every figure is reported as a floor with the instant what is held begins.
- The held record is in memory, per process. A backend restart re-seeds each route on its first
  question and sequences start again; a page holding an older cursor gets everything held rather than
  nothing, and dedups by sequence. The request history survives a restart and keeps 30 days of
  deployments' routes; a proxy site's own record (`file:` routes) and the host nginx traffic page are
  not recorded and reach only as far as their files.
- The history is recorded at the speed of a poll: a request is in it about 20 seconds after the ingress
  wrote it, up to two minutes on a quiet route. Memory answers the recent part of every window, so
  nothing on the page waits for it. What rolled off the ingress before this version recorded the
  route is not in it.
- The Docker event buffer is memory-resident and bounded; it is an hour of a busy host, not an audit
  trail. What the dashboard itself did is in `audit_log`. A restart of the backend — a self-update
  included — empties it, and the Events view, its count and the chart's failure marks all
  forget together. The empty state and the feed's own footer say so rather than leaving a reader to
  infer steadiness from a record that starts three minutes ago.
- Access logs hold client addresses. They are removed with the route, and they sit behind the same
  authentication as every other host log this dashboard serves. The request history holds the same
  addresses: deleting a project (`DELETE /deploy/{id}/permanent`) forgets its environments' history
  (`Archive.Forget`), whether or not it frees their routes; an archived project's stays, for a
  restore, until it ages out.

## Verification

```bash
scripts/test-changed.sh
```

The trace context: `proxysvc/trace_test.go` (both renderers, first in Caddy's handling, nothing for a
route with no application, the nginx file read back as traced, the Caddy version gate),
`accesslog_test.go` (both spellings read, the junk refused, the client class),
`TestLiveDockerCaddySendsAndRecordsATraceparent` (`JD_DEPLOY_LIVE=1`, as root: a real
`caddy:2-alpine` ingress in front of `traefik/whoami`, which answers with the headers it received —
a new trace and a continued one, each recorded with the ids the application saw, the client's span
as the parent), `TestLiveDeploymentRouteTracesOnNginx` (the host's nginx, unprivileged, the same two
requests) and `TestLiveDockerCaddyServesRouteRules`, whose route is traced so the directives are
checked inside the route block a fence puts the handling in.

`internal/accesslog` covers both formats, the junk that is not either, the filter, nearest-rank
percentiles, facet error counts, histogram coverage of the requested window, each column's bytes
and its real width, the minute happening now kept on the chart, that the row limit does
not cap the readings, and the store against a fake disk: that only appended bytes are read, that a
half-written line waits for its newline, a roll with and without the old generation surviving,
truncation in place, the seed budget and its ordering of generations, eviction past the cap without
renumbering, `After` from a cursor, `FromNow` and a stale cursor, out-of-order instants inside a
window, the idle sweep, an absent record that later appears, stale-on-failure, and a removed route
emptying. Failures on the last file of a seed or a roll exercise retries, including a full route.
`recent_test.go` checks that a wider read between tail polls preserves sequences over an
append, a roll with or without the old file, and a truncation, that a cut releases discarded strings,
and that downloads and tails alone keep the store within its cap without losing live cursors.
`internal/proxysvc` covers the rendered log block, its rotation and `roll_uncompressed`, the
in-place upgrade of a pre-recording route (byte-identical to activation, credentials and TLS kept,
idempotent, foreign content refused),
the framing of the container script's two reports, the host-file reader across appends, a rename and
a truncation, and — live — the script against `caddy:2-alpine`. A local fixture runs the same scripts
through a cut, an equal-sized file reusing the inode under another route, a restore and a tail poll.
Both readers follow files of identical modification time whose inode order is the reverse of their
rotation order. `internal/logsx` covers ANSI, carriage-return frames, structured levels on both
numeric scales, and that a brace alone is not JSON. `internal/proxysvc` covers the rendered log
block, its rotation, and that the reader and `sites_render` agree about nginx's path.
`internal/deploy` covers the observer against a fake ingress, and the traffic replay's selection from
a real store's rows, its comparison and its step against a loopback candidate (`replay_test.go`);
`TestLiveTrafficReplayStopsACandidateThatBreaksARecordedRoute` replays a real Caddy ingress's record. `internal/api` covers the lifecycle feed
itself: that it shows one environment's events and not the host's, that the window and the limit are
the caller's, that an environment with no events reads as an empty list rather than a null, that the
default kinds are containers and networks and a junk `since` is ignored, that persisted rows are the
feed when the ring has never connected (with the record's reach and retention, and every filter
answered by the store), that an event held by the ring and the store is one event with the ring's
copy standing, and — for the correlation —
that a release names itself as the cause of its own containers, that it never explains what happened
before it or outside its window, that an OOM kill and a health flip are never the dashboard's doing,
that another project's release and a refused action explain nothing, and that an entry naming the
container itself wins over the one naming its project. `internal/dockerx` covers the store
(`events_store_test.go`): a deployment's events kept and nobody else's, a network by its name with the
separator, the row read back as it arrived with no trigger, the feed's filters, `requested` on a stop,
a kill and the exit that followed one, the thirty-day floor and the prune, a crash loop sampled while
a sibling's exit is kept, one release's counts, and a burst reaching the table whole through `Keep`.
`internal/store` covers the table reaching fresh and 0.6.6 installs. `internal/deploy` covers the
maths (`availability_test.go`): an exit until its start, down now, a cutover charged to nobody, two
containers' overlap as one stretch and health flips, a removed container down until its release comes
back, no figure without a record or a live release, a failed candidate ignored, and `ReleaseSpans`
ending where traffic left a release. `internal/api` covers the exposition
(`deployment_metrics_export_test.go`): a valid body with every family explained, the series values
over seeded releases, runs, events and samples, a stale sample exporting its timestamp alone,
archived and preview environments left out, and the callers — no credential 401, a session
`token_required`, a deploy key and an MCP key `key_scope`, the metrics key and an ordinary key
admitted; `TestAScopedKeyReachesNothingButTheMetrics` now excepts both scrapes.
`TestLiveDeploymentEventsAreReadFromDockerAndNamedWithTheirCause`
drives the whole path against a real daemon — a labelled container exiting 137 and a named network
destroyed, read back through the real routes and the real socket — because the one thing the unit
tests cannot hold is whether Docker still carries an object's labels on its events. It then replaces
the ring with one that has never connected, a restart as far as the feed can tell, and reads the exit
back from the store with its code, its labels and its cause.
`internal/accesslog` covers the audience (`audience_test.go`): one visitor per address and browser, a
crawler, a script and an asset-only browser never one, a probe not a page, an agentless record keyed by
its address, devices, browsers and systems counted per visitor, the journey's order and bound, the
landing page and referring site, each column's visitors and the filter respected.
`internal/accesslog` covers the history half of a window against a fake archive (`history_test.go`):
a week spanning the history and memory counting each request once with its columns and its facets, a
window inside memory never reading the history, a gap between the two and a loss inside the window read
as a floor, an unreadable history answered from memory alone, the export oldest first and once, the
half-minute cache of long windows, `who`, a week's and a month's columns, and percentiles sampled over
the whole window. `internal/requesthistory` covers the archive (`archive_test.go`: every field of a
Caddy, a stock nginx and a timed nginx request read back identical, the cursor kept with its rows and a
loss only moved later, the retention and its strings, each route's cap and the total's, the bytes a row
costs) and the recorder against a fake disk (`recorder_test.go`: a backfill from the oldest generation
over several passes, steady appends, a roll through every newer generation, a truncation and a vanished
generation recorded as losses, bytes found again under a new identity kept once, a restart continuing
from the kept cursor, a quiet route read less often, an unlisted route no longer recording), and
`TestLiveRequestHistoryFollowsTheCaddyIngress` (`JD_DEPLOY_LIVE=1`) drives the recorder through the
real container-side script on `caddy:2-alpine`: a backfill, a roll followed by inode, and a restart
on the reopened history continuing from its cursor, every request once and nothing recorded lost.
`internal/store` covers the side database's modes and its read-only pool, `internal/deploy` the
`coverage.history` wire shape and the sleeper asking for the idle minutes first, and `internal/api`
`who` read or refused (`TestRequestFilterReadsWhoOrRefusesIt`).
`internal/accesslog` also covers the agent and referring-site filters, and `internal/api` the filter
reading them (`TestRequestFilterReadsTheAgentAndTheSiteItCameFrom`) and a site's record read from the
file its site names, held to the roots, re-resolved when the file moves, streamed and exported
(`TestSiteRequestsReadTheFileTheSiteNames`); `internal/proxysvc` covers where a site logs
(`TestParseSiteSpecReadsWhereTheSiteLogs`) and the site's route held to the roots; `internal/deploy` the
alert link's moment. `components/deploy/logs-model.test.js` covers the default view, the window
resolved at `now`, the address round trip, which container answered a moment, the picker's order and
the restart folding. `components/deploy/availability-model.test.js` covers the percentage's decimals and its refusal to
round up to 100%, the downtime wording, the tone, the short-record sentence and a tile's reading.
`tests/browser/deploy-project.spec.ts` covers the Overview's Availability panel — the three figures,
the downtime and incidents, the record's reach, its place over Delivery, and the unavailable
reason in place of a figure. `tests/browser/deploy-logs-page.spec.ts` covers the four views,
old Builds links, the request inspector and the filters on rotated phones.
`tests/browser/deploy-requests.spec.ts` covers the inline lines and Proxy said for Caddy and nginx, a removed
release, Output's picker (with the proxy that answers last) and `?service=`, Insights' visitors (the
readings, a person's row drawn as its browser on its system with its trail, narrowing to its address), the crash loop and Last lines, the agent, referer and
Took narrowings, the query surviving a reload, the alert's moment, chip narrowing, the opened row, the
absent-record sentence,
the Events toolbar (kind chips, search, the no-match sentence, the socket), the audit and run links
on a correlated row, the empty feed naming when the record began and how long it is kept, `?view=`/`?moment=` surviving a reload, which
addresses are offered a Block, saved denies clearing only the action notice, saved state surviving
reloads and view changes, per-address concurrency, duplicate verification, readable refusal messages
and disabled/read-only firewall feedback. `components/deploy/request-blocks.test.js` covers the scope
and address-family matching of saved source denies and the firewall availability gate. The
[before](https://raw.githubusercontent.com/JustDashboard/Just-Dashboard/397e711c0c5c01e4c0c32b9ed34061f3198e4dc4/docs/audits/2026-10-06-deploy-logs/scanner-before.png),
[after](https://raw.githubusercontent.com/JustDashboard/Just-Dashboard/397e711c0c5c01e4c0c32b9ed34061f3198e4dc4/docs/audits/2026-10-06-deploy-logs/scanner-after.png) and
[recording](https://raw.githubusercontent.com/JustDashboard/Just-Dashboard/397e711c0c5c01e4c0c32b9ed34061f3198e4dc4/docs/audits/2026-10-06-deploy-logs/scanner-block.webm) show the scanner action clearing while
the historical client stays in the list.
The saved-deny journey and the multi-width screenshot walkthrough use `test.slow()` for their page
changes, reloads and captures; assertion timeouts remain unchanged.

The browser spec also holds that the page fits at 390 and 1280 — and that a code, a latency
and a client on Insights each narrow the window through the API's own filters, that a chosen method
can be cleared from its chip or from **Filters** on a phone, that a row opens from the keyboard,
that a clean exit reads as a stop and that a role which cannot add an alert rule is pointed at Automation
instead of a form. `tests/browser/deploy-alerts.spec.ts` covers the first rule written from the
sheet on the Logs page, recipient counts and the exclusion of paused channels in Automation.
