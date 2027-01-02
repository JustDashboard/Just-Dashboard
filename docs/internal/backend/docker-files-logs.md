# Docker, files, and logs

Container bind sources, devices and local volume backing paths are checked against the configured
file roots in the host mount namespace, where Docker resolves them.

## Docker

`internal/dockerx` uses the official SDK over the socket. It shells out in exactly three places —
compose, the streaming compose runner, and `Build` — because the Engine API has no equivalent; all three
build argv explicitly.

Every request reaches the SDK's client through `Client.api(ctx)`, and on a client `New` made, none
has it before its API version is settled (`settleVersion`). The SDK would settle the version on a
request's first versioned call, under a lock, but `Events`, a filtered container, image, volume or
network list and a few others read the version before that call and outside the lock, so the first
requests on a fresh client raced each other's settling (the race gate caught it in 0.9.22). Instead,
the first request to need the version pings the Engine, the requests that arrive meanwhile wait on
that one ping, and the version is written once from its answer and never again. Each request waits
only as long as its own `ctx`. A ping that cannot reach the Engine fails the requests waiting on it
with that error, as their own connections would have. One that fails otherwise (an error status,
such as a socket proxy refusing `/_ping`, or no answer within 30 seconds) sends them at the SDK's
own version, as the SDK sends a request whose ping failed, but through a second client fixed at that
version, so nothing writes a version a request is reading. Either way the next request asks again.
`client_version_test.go` holds this: the first requests together and the first ping refused, under
`-race`; the first ping unanswered, by the pings sent and the version each request went at; an
Engine that starts later; and `diskUsageReady`, which must not wait, not waiting for the version.

Container-table WebSockets share one two-second inventory/stats sampler while viewers are connected.
Each cycle still reads Docker, including changes made outside the dashboard, and sends inventory before
stats in the existing envelopes. **When a beating feed has gone quiet** is one rule on both sides of
the socket: three times the longest of its last six gaps between frames (a gap under 250 ms is
frames sent together, not a beat), never under six seconds nor over thirty, and thirty before a beat
is known. The overview, the Containers page and a container's rail say *Not updating* by it
(`frontend/src/lib/feed-pace.ts`, through `hooks/use-feed-dropped.ts`), and the feed hands a new
viewer its latest frames only until it has been quiet that long, measured on its own frames
(`replayFresh`): a page that reconnects later in a daemon's hang is handed nothing, and one that
reconnects before then says *Not updating* that long after the pair it was handed. One table holds
the two to the same answers (`frontend/src/lib/feed-pace-cases.json`). A slow viewer retains only the
latest pair and cannot block collection. Its stats sample takes writable sizes only when the disk
cache already has them (`WithCachedSizes`) and never waits for a walk: every start, stop, removal and
prune forgets the cache, and the wait would read as a feed gone quiet. No reader of the stream shows
those sizes (the frontend's stats type has none, and Just Hub does not read the stream).
`GET /docker/containers/stats` can wait for the disk walk. The recorder measures writable layers
separately, as described below. The final unsubscribe cancels the feed sampler and drops the snapshot.

The full container and stack lists and the backup resource report use `WithInventorySnapshot`.
Overlapping reads of all containers marked `ReadToShow` (below), including a feed cycle, share one running Engine list with at
most four concurrent inspections. The last reader leaving cancels that work, which also has a
30-second deadline. A reader joins it only while nothing has overtaken it: one that arrives after an
event, or after a change made here, starts its own. Ownership and redaction apply to copies. Mutation
checks stay independent. Read-only database discovery can separately use `WithReadSnapshot` within
one request.

**The container listing is kept until the Engine reports a change** (`listing_cache.go`).
`GET /containers/json` is the dearest question the dashboard asks: with the containerd image store the
daemon reads every container's image manifests again for each listing, about half a processor-second
for twenty-six containers, and every page here lists on a timer while the feed lists every two seconds.
One unfiltered listing is kept while the event stream is connected, for fifteen seconds at most, and
dropped by any event that could change a line of it (`changesListing`: a container's own events but
not `exec_*`, `top` and the like; an image's, since a listing names the tag that is on it now; a
network's) and by any change this client makes, once the Engine has answered it. That second rule is
the client's HTTP transport (`engine_transport.go`), so a new mutation is covered without being told to,
and `FollowCompose`, `RunCompose` and `RunComposeRelease` drop it when the compose process ends. A listing
that was out when either came answers its own readers and is not kept. Nor is one asked for within a second
of a network's join or leave, a pause or an unpause (`settlesLate`): the daemon reports those before it
writes the state its listings are read from. (An inspection waits for the container's lock, which the daemon
holds over both.) Running-only and labelled listings are picked
from it as the Engine's filters would, and an age still said in seconds (`Up 5 seconds`) is counted on.
**Only reads marked `ReadToShow` use it, the kept inspections below, or another reader's inventory.**
`MarkGETs` marks every GET of the feature routes and takes the mark off every other request, and the feed
and the server map mark their own; a deployment's checks, a mutation's preconditions and anything else
unmarked ask the Engine for the listing and for each inspection, `InspectRunning` and `HostPortBindings`
included. A GET that makes a change takes its mark off: the stack runner, which is a socket. A background
loop that only shows or records what it lists may mark its own context. Never mark a read a change is
decided on.

The same transport gives a plain read (a container, network or volume list or inspection, `info`,
`version`) one minute to be answered (`plainRead`), after which the page is told `504 timeout`. A daemon
that takes a question and says nothing used to hold each open page's request for as long as the page was
open. What streams, or walks a disk to answer, is not bounded there.

**Inspections are kept until the Engine reports a change** (`inspect_cache.go`). A listing inspects
every running container, for its uptime, limits and health, so forty containers were forty-one calls
for each open page at each poll. The event log follows the daemon's stream anyway, and an inspection
is now kept until an event names its container (a network's join or leave included, a health check's
own `exec_*` events not). A kept inspection whose state, name, health or start contradicts the
listing's own `Up 5 minutes (healthy)` is read again, so a restart made here shows even while its
event is on the way. Nothing is kept while the stream is not connected,
for the first second after it connects, past one minute, or when an event, or a limits,
restart-policy or network change made here, came while the inspection was out. It serves the listings and
the reads inside `WithReadSnapshot` of a context marked `ReadToShow`; whatever is unmarked, and an
`Inspect` outside a snapshot (a container's page, a check before a change), has the Engine's answer of
that moment.

`GET /docker/containers/?view=summary` respects the usual `all` filter and returns only id, name,
image, state, Compose stack and service, and the masked OCI title and source labels when present.
This listing and the Logs source picker use `ListContainerSummaries`. Only rows that show an image
ID get an inspection to recover the configured image name when a tag has moved.

`dockerErr` (`api/handlers_docker.go`) turns a daemon error into a sentence, with the daemon's own text kept as
`raw`. A daemon that is not reached at all is told apart by type before any text is read
(`dockerx.Unreachable`: no client, or the SDK's failed connection, whether the socket is missing, refuses, may not
be opened or times out) and answers `503 docker_unavailable`, "The Docker daemon is not reachable from this
dashboard.": the SDK's words for a socket this process may not open say "permission denied", which the text
cases read as Docker refusing. An object the Engine does not have answers `404 not_found`, by its text ("No
such container") or, since 0.9.22, by the error's kind (`cerrdefs.IsNotFound`): the Engine says "network X not
found" of a network, so every network route answered a missing one with `502 docker_error` until then.
The kind is asked after the refusals, because a registry's "pull access denied … does not exist" comes back
as the same kind and is a refusal (`403 denied`), not a missing object.

### Network creation

`POST /docker/networks/` requires `service.control` and is audited. `NetworkSpec` accepts the legacy
`subnet`, `gateway` and `ipRange` fields or an additive `ipam` array, never both. Each pool contains a
canonical IPv4 or IPv6 subnet with optional gateway and allocation range inside it. IPv6 pools require
`ipv6: true`; up to sixteen pools are accepted and pools in one request must not overlap. The Engine
receives every pool and remains responsible for driver availability and conflicts with existing
networks. Names and metadata are validated before calling it. Labels and options have at most 32
entries, 256-byte keys, 4096-byte values and 16 KiB total per map.

Custom drivers and any driver options require `system.admin`, including options for `bridge`.
`host`, `none` and `null` are existing system networks and cannot be created here. Manually supplied
`io.just-dashboard.*` and `com.docker.compose.*` labels are refused so a manual network cannot claim
deployment or Compose ownership. A supplied pool containing the connection's observed client address
is refused with `409 would_lock_you_out`. This guard does not prove absence of conflicts with other
host, VPN or provider routes.

The creation dialog keeps the simple name/internal/subnet path and exposes driver, gateway, allocation
range, attachable, IPv6 pools, labels and driver options under Advanced settings. Non-administrators
can create ordinary bridge networks but do not see driver or option controls. It checks explicit pools
against the last listed Docker networks, retains the draft after an Engine refusal, and disables
creation after an inventory read failure until a successful refresh. The internal-network setting
does not claim isolation for containers also attached to another network.

Focused coverage is `network_spec_test.go`, `docker_network_spec_test.go`,
`network-create-reading.test.js` and `docker-network-create.spec.ts`. Engine-wire tests inspect both
address families after creation; browser tests cover mobile/desktop payloads, refusals, stale inventory
and role-specific controls. These fixtures do not constitute native driver or provider acceptance.

`GET /docker/networks/drivers` reads the Engine's driver catalogue when asked
(`dockerx.NetworkDrivers`: `/info`'s network plugins and `/plugins` with the `networkdriver`
capability). Each driver is `builtin` or `plugin`, creatable or refused with a reason — `host`/`null`
are network modes, `overlay` needs this Engine to be a swarm manager, a disabled plugin is refused —
and built-in drivers carry the option keys Docker documents. Creation checks the same catalogue before
the Engine is asked (`api.checkNetworkDriver`): a driver this Engine lacks, a refused one, or a
macvlan/ipvlan `parent` that is not a host device answers `400 driver_unavailable`; any driver but
`bridge` is refused with `503 drivers_unread` when the catalogue cannot be read. The form suggests the
creatable drivers, says why one is refused, labels a plugin's options as passed through unchecked, and
names option keys a built-in driver does not document, which Docker silently ignores. A plugin driver
is still only as good as the installed plugin; no third-party plugin is installed or accepted here.

### Network ownership, dependencies and guarded changes

Every listed and inspected network carries `owner` (`dockerx.OwnerOfNetwork`, from its labels):
`system`, `dashboard` (the dashboard's own Compose project, told by the data directory its backend
mounts — `proxysvc.SelfProject`), `database-link` and `deployment` (managed labels with the
environment joined to its project's name while it exists), `compose` or `manual`. A failed container
listing no longer reads as an unused network: the list sets `membersKnown: false` with
`membersError`, and the detail sets `membersError` and per-member `unread` when a member's inspect
failed. Members carry their other networks (the containers joining this network to the rest),
`ingress` for the shared public Caddy (`dockerx.IsIngressContainer`: the provisioned label or name, or an
adopted Caddy publishing 80 and 443 on every interface) and `dashboard` for the dashboard's own.
Where the Engine reports it (Docker 25 and later, API 1.44), a member carries `dnsNames`: exactly the
names the network's DNS answers for that endpoint (its name, its aliases, its short id, its hostname),
which the page prefers to deriving them from `aliases`; an older Engine leaves it out, and so does the
default bridge, which resolves nothing. The members' own inspects run at most eight at once
(`inspectMembers`, `dockerx/network_members.go`) and answer in the order asked, so a busy default bridge
is not forty round trips in a row; `NetworkDependencies` reads its members the same way. A key of a
network inspect's `Containers` that is not a container's id (`isContainerKey`: a swarm overlay's
`lb-<network>`, the routing mesh's `ingress-sbox`, a sandbox-less `ep-<id>`, all with a hyphen, which
a container id never has) is Docker's own plumbing: it is neither a member nor inspected, so it is never
an unread member, a failed inspect or a stale endpoint to force off. A verbose inspect of a swarm overlay
lists its services' tasks on every node; the ones with no endpoint on this server are `remote` (task,
service, address, the node's address), said apart from the members, which are this server's containers.

Changes are previewed from one fresh reading (`dockerx.NetworkDependencies`: verbose network inspect,
every container including stopped ones, every network, and an inspect per member and per candidate; a
failed container or network listing fails the reading, `503 dependencies_unread`, rather than
reporting no dependents). The pure previews return conflicts at three levels — `block` (refused by the
mutation as well, `409 network_conflict`), `warn` (a consequence the dialog confirms, recorded as
`acknowledged` in the audit entry) and `info`:

- `GET /docker/networks/{id}/connect?container=&alias=` (`PreviewConnect`): already attached,
  host/none/`container:` network modes, a swarm network without `--attachable`, an alias the resolver
  cannot answer, aliases on the default bridge, every IPv4 pool full (members counted in the pool
  their address is in) and the dashboard's own network are
  blocks; a name another member already answers to (Docker returns both), overlapping ranges with the
  candidate's other networks and attaching to a deployment's or database-link network are warnings.
- `GET /docker/networks/{id}/disconnect?container=` (`PreviewDisconnect`): the dashboard's own
  containers, the shared ingress and a database-link network's members are refused; the last network,
  published ports carried on this network, peers that lose the member's names and a deployment's
  network are warnings; Compose putting it back is a note. An endpoint whose container the Engine says
  no longer exists is a stale endpoint, removable with `force`; one whose container was merely unread
  is refused.
- `GET /docker/networks/{id}/removal` (`PreviewRemove` plus the dashboard's records): system networks,
  running members, the dashboard's own stack and a deployment's network whose environment still exists
  are refused, as is the swarm's routing-mesh network; stopped containers that still name the network
  (the Engine removes it anyway, and they then fail to start — shown natively below) and shared IPAM
  reservations still recording it as owner — or reservations that could not be read — are warnings;
  Compose recreating it and an orphaned managed network are notes. An unreadable deployment record
  counts as existing.
- `GET /docker/networks/prune` (`PruneCandidates`): every local network the Engine's own prune would
  take (swarm networks are their managers'), each `removable` only when nothing blocks or warns. `POST /docker/networks/prune` with `{ids}` removes
  exactly those reviewed IDs that are still removable now and reports the rest as `skipped`; without
  ids it removes every removable network. It never runs the Engine's prune. The disk page's cleanup
  category and the global sweep remove the same removable set (`removableNetworks`), treating every
  managed network as its deployment's.

The UI draws the owner on each card and in the detail, offers attach on any local network (the old
non-attachable hint was a swarm-only rule applied to bridges) but not on the dashboard's own, shows no
detach control for the dashboard's containers or the ingress, and previews every attach (as the draft
changes, keeping the draft when the preview fails), detach, removal and prune before confirming; a
refused confirmation reads the preview again and stays disabled until the new reading lands. The
mutations act on the full ID the reference resolved to, and audit it.
`docker_network_dependencies_test.go`, `network_dependencies_test.go`, `network_drivers_test.go` and
`docker-network-maturity.spec.ts` cover these.

The Engine-wire fixture `JD_DOCKER_NETWORK_LIVE=1 go test ./internal/dockerx -run
'^TestLiveNetworkDependencyPreviewsAgainstTheEngine$' -count=1 -v` creates two uniquely labelled
internal /28 bridges in free benchmarking space and three owned containers from a cached
`python:3.11-slim`, runs the previews and the reviewed prune over them, then removes the owned dormant
network to show the Engine removing a network a stopped container names and that container failing to
start. Cleanup removes only objects carrying its run's label and verifies none remain.

### Containers and inventory

- **`ContainerSpec` is the dashboard's shape, not `container.Config` + `HostConfig`.** Those are split on
  the historical accident of which fields the daemon could change after creation, and rendering them as a
  form is how Portainer's create page became twelve accordions. `toEngine` translates and warns about
  what is legal but probably unintended (a port on every interface, no memory limit, an anonymous volume,
  a writable bind mount of a sensitive path). `SpecOf` reads a container back into that shape, which is
  what makes duplicate, edit-and-recreate and "save as a stack" possible. `Files` are written into a
  container between its creation and its start — in every container a port-conflict retry makes —
  and a container they could not be written into is removed rather than left to be started without
  them; it is how a provisioned PostgreSQL gets its first-boot script. The field has no JSON name, so
  a spec decoded from a request cannot carry one, and one read back has none.
- **`Recreate` is the verb Docker lacks.** Editing means destroy-and-recreate, which is fine until the
  create fails and the operator has nothing where their service was — so the old container is renamed
  aside (`<name>_jd_replaced_<random>`), restored if anything later fails, and removed only once the replacement
  is in its place. Compose-managed containers are refused with `ErrComposeManaged`, and a second
  replacement of a container whose first is still under way with `ErrBeingReplaced` (409
  `being_replaced`). The image is pulled (or found on the server) **before** anything is touched, so a
  slow pull lengthens no outage and a failed one (a missing tag, a rate limit said in the pull's
  stream) leaves the container running as it was. The Docker page's replace and update set
  `KeepRunState`: a stopped container is replaced and left created, a running (or paused, or
  restarting) one is started, and `ReplacementSpec` reads `start` as the container's run state; the
  database paths leave it unset and start the replacement, which they go on to reach. The old
  container is stopped with ten seconds' grace, or its own stop timeout when that is longer, as long
  as it takes (`-1`) included, but never past the caller's deadline less a minute for the replacement
  (`stopWait`). From the parking rename on, the replacement is carried through without the caller's
  cancellation, held to its deadline (`carriedThrough`; a quarter of an hour when it has none): the
  daemon carries a stop on after the request gives up, so a replacement cut short by a closed tab
  would put back a container that then stops. `UpdateResources` is separate
  because limits genuinely can change in place. Docker's update has no "none": zero leaves a figure as
  it is, memory under 6 MiB and a negative CPU count are refused (Engine 29, API 1.51–1.56). So
  `-1` (`NoLimit`) lifts a memory or CPU limit by raising it past the machine (`limits.go`): memory to
  4 EiB with swap to match, a `--cpus` limit to every core, a quota to `-1`; every reader takes a figure
  that high as no limit (`memoryLimitOf`, `cpuLimitOf`; the Configuration tab's Settings takes the
  detail's `cpuLimit`, and a process's cgroup in the process inspector reads a `memory.max` past a
  pebibyte or a `cpu.max` of every core as none). A CPU figure is written in the form the
  container already holds (`quotaForm`), since Docker refuses `--cpus` beside a quota and the reverse.
  The figures only creation sets (reservation, weight, pinning, period) are refused by an update. `UpdateRestartPolicy` also uses an Engine update,
  preserves the running process, and refuses Compose ownership and incompatible auto-remove settings.
  The service-control route is `PATCH /docker/containers/{id}/restart-policy`; mutations are audited.
- **`render.go` keeps the form from being a black box**: a spec back into the `docker run` line and the
  compose service, rendered **on the server** so "what does this spec mean" has one implementation. The
  YAML is hand-written, not marshalled — key order carries meaning and a marshaller would sort it into
  something correct and unreadable. Both are held to what Docker and `docker compose config` accept
  (Engine 29.9, Compose 5.6): a health test renders behind its `CMD`/`CMD-SHELL` marker, an exec
  form's words quoted on `--health-cmd`; a process limit goes under `deploy.resources.limits` when
  that block is written (compose refuses a `pids_limit` beside it); a `--mount` or long `--network`
  field with a comma or a quote is CSV-quoted; `--cpuset-mems`, which compose has no key for, is a
  comment; a working directory, an environment name or a label key YAML would read otherwise (` #`,
  `: `) is quoted; a memory mount's size is kept (`/scratch:size=8m`); and an entrypoint of several
  words is `--entrypoint <program>` with its other words ahead of the command, since the CLI does not
  split `--entrypoint`. Unlimited swap beside a memory limit reads back as `NoLimit` and renders as
  `--memory-swap -1` / `memswap_limit: -1`, so a replacement (and a database's memory change through
  `SetMemory`) keeps it.
- Docker inventory reports the Engine's container state, health checks and recorded events.
  The advisory diagnosis and anomaly scans, `/docker/health`, `/containers/{id}/failure` and
  `/containers/{id}/anomalies` were removed in 0.7.5. Pages do not collect or display attention findings.
  `format.go` retains formatting and native health-check presence for inventory consumers.
- **`exposure.go` is the one definition of what a published port means.** `0.0.0.0:5432` and
  `127.0.0.1:5432` differ by a character and by everything else, and three places computed "is this
  public" with three slightly different rules. The vocabulary is about *binding*, never reachability:
  "bound to every interface" is a fact, and the conclusion that needs the firewall is drawn once, in
  `handleContainerRoutes`, where the proxy and firewall are also in reach.
  A port bound to `127.0.0.1` is a link only on a page opened on this server; anywhere else its tag
  offers it on the tailnet instead ([tailnet shares](tailnet-shares.md)).
- **`imageref.go` says what an image string is.** `nginx:1.27`, `nginx@sha256:…`, a bare `sha256:…` id and
  `<none>:<none>` arrive through one field and mean four different things. Normalising blindly appended
  `:latest` to an id, so the daemon read it as the repository `sha256` with a hex tag and answered
  *invalid reference format: repository name (library/sha256…) must be lowercase* — which made every
  dangling image unopenable, since an id is its only handle.
- **`writable.go` measures container storage.** `AnalyzeWritableLayer` runs `du` through `ExecCheck`
  with explicit argv and reports its own failures. Given `?path=` (repeated),
  `GET /docker/containers/{id}/writable-layer` measures those paths instead of the fixed scan roots
  (`writable_paths.go` `MeasureWrittenPaths`): only paths `docker diff` lists as written are kept,
  cleaned, never one a mount covers (`docker diff` lists every mount point as added, and a volume's or a
  host folder's contents are not what *Not kept* is about; the mounts are Docker's `Mounts` and the
  `--tmpfs` folders, which Docker keeps only in `HostConfig.Tmpfs` and the detail carries as `tmpfs`,
  `ContainerDetail.keepingMounts`, and the plan refuses a path either covers), never one inside
  another asked for (du
  walks what it has seen once, so nested paths read as nothing or the sum counts twice), at most 200
  and 32 KiB of paths, so the Storage tab's *Not kept* sizes are the rows it shows. Only `du`'s
  standard output is read, up to 64 KiB, and only complete `SIZE<TAB>PATH` lines naming an asked path:
  its complaints about a path gone since `docker diff` arrive unbuffered on standard error and, read
  together, could land inside a buffered line. An exit of 126 or 127 with no line read says `du`
  could not be run there. `GET /docker/containers/{id}/changes`, which the Storage tab's *Not kept*
  lists, is `WrittenChanges`: `docker diff` without what a mount keeps — a mount point, what is under
  one, and a folder made only to hold one (`/var/lib` for a volume at `/var/lib/appvol`) — so a volume's
  own folder is no longer listed as data the next recreate loses. `PlanMigration` prepares steps and
  commands without executing them. Its copy streams the directory out of the stopped container into
  `VOL.tar` and fills the volume from that file:
  `(set -C && docker cp NAME:PATH/. - > VOL.tar) && docker run --rm -i -v VOL:/dest alpine tar -xf - -C /dest < VOL.tar`.
  tar keeps each entry's numeric owner, the volume root's too, but leaves a symbolic link itself owned by
  root (busybox does not `lchown` one; `docker cp -a` into the volume would keep it but sets the root
  folder to root, which is worse). `--volumes-from`, which it used before 0.9.22, shares only volumes and
  so never reached the writable layer the path lives in. The archive is the copy the plan says to keep,
  since recreating the container — which `docker compose up` does once the file changes — removes the
  writable layer and the original with it; written first, it is whole or the line stops (`tee` beside the
  copy, round 2, went on past a file it could not write, the line still succeeding), and `set -C`
  refuses one already there. A compose service is started again by its project's name, files and
  environment files as compose recorded them (`cd WORKDIR && docker compose -p PROJECT -f FILE…
  --env-file ENV… up -d SERVICE`, the last from `com.docker.compose.project.environment_file`): from the
  folder alone, a project started with `-p` was not found and compose started a second copy of the
  service under the folder's name, and one started with `--env-file` came back with what the folder's
  `.env` said instead (both proved live). A compose label with a control or invisible
  formatting character refuses the plan, as the path does. The volume's name is the suggested one or the first free
  `-2` … `-20` after it (`docker volume create` on a name in use changes nothing, and the copy would
  land on that volume's data). The compose patch uses the long syntax with an `external: true`
  volume: the short `VOL:PATH` read a second colon as options (`/srv/a: b` mounted at `/srv/a`, proved
  with `docker compose config`), and a non-external volume is one compose makes itself, named after
  the project and empty. The standalone line is `-v VOL:PATH`, or `--mount` with a CSV-quoted target
  for a path with a colon. Every value in the commands is shell-quoted and every compose value a YAML
  scalar, so a path with spaces or quotes stays one argument. The path is cleaned and taken as asked
  (a trailing space docker diff listed is part of it); one with a control, line-separator or invisible
  formatting character (a right-to-left override would show a different path than the one pasted) is
  refused, and so is one that is not a folder in the container (a file, a link to one, or nothing
  there — read with Docker's archive stat), since `PATH/.` copies only a folder's contents. These requested storage tools remain independent of the removed advisory scans.
- **`exec.go` is a container's shell, and closing it ends what it started.** Docker leaves an exec'd
  process running when its connection closes, and has no call to signal one, so before 0.9.22 a closed
  tab left its shell, and whatever ran in it, in the container for good (Engine 29). `ExecSession.Close`
  therefore hangs up the shell's terminal session, as closing a terminal window does
  (`exec_hangup.go`): the exec runs on a TTY, so its process leads a session, and every process of that
  session gets SIGHUP. The shell, its foreground program and its background jobs end; a job started with
  `nohup` ignores the signal and one that called `setsid` is in a session of its own, so both keep
  running. The PIDs come from the Engine and are signalled on the host, so it acts only when it is sure
  they name the exec's processes, and otherwise leaves the shell running as Docker would:
  - The Engine's numbers mean the same processes here only when this process shares its PID namespace
    (`pid: host` in `docker-compose.yml`, or installed on the host). `engineInThisPIDNamespace` asks the
    kernel who is at the other end of the Engine's unix socket (`SO_PEERCRED`, given in this process's
    namespace, 0 when it cannot see it) and compares that process's `ns/pid` with its own. A TCP, SSH or
    named-pipe Engine, a container without `pid: host`, a rootless Engine in a namespace of its own and
    Docker in Docker all answer no. Round 1 trusted the cgroup alone, and in a container without
    `pid: host` whose cgroup paths show the container's id (cgroup v1, or `--cgroupns=host`) a shell
    opened into the dashboard's own container hung up an unrelated process that happened to hold the
    exec's host PID (reproduced live, 9 Dec 2026).
  - The socket's other end proves less than it seems: a unix-socket proxy in this namespace (socat, an
    SSH forward, a VM's forwarded socket) in front of an Engine in another one passes it, and then the
    exec's number is another process here (proved live, 9 Dec 2026: a session leader in the dashboard's
    own container given the shell's host PID was hung up). So the process at that number must also
    have *begun while the session was opening*: its start (`/proc/PID/stat`, boot clock ticks of 10 ms)
    no earlier than the request that created the exec and no later than the first `ExecInspect` that
    named its PID (`execStartedBy`, at most two seconds after the attach; unseen, nothing is ever
    signalled for that session).
  - The exec must still run, its process must lead its own session, and every process signalled must be
    in that session and have a cgroup naming the container's full 64-character id.
  - Each process is held by a pidfd before it is judged and is signalled through it, and the exec is
    read again once its leader is held, so a number handed to another process meanwhile is never the one
    signalled. A kernel without pidfds (before 5.3) leaves the shell running.
  `exec_hangup_test.go` holds the rules over a fake process table and Engine;
  `TestLiveClosingAShellHangsUpOnlyWhatItStarted` (`JD_HANGUP_DOCKER_LIVE=1`) closes a real shell and
  passed as root on the host and in containers with `--pid=host` (cgroup namespace private and host), and
  without it, where everything kept running; run as a non-root user, `ns/pid` of the Engine cannot be read
  and nothing is signalled. `TestLiveAProxiedEngineHangsUpNothingElse` (`JD_HANGUP_PROXY_LIVE=1`) is the
  proxy case above, and fails on the code before the start check.
- **A loop asks the event log before it asks Docker.** `EventLog.Changes` (`changes.go`) counts each
  event kept, network joins included, and each connection and disconnection. `api.dockerQuiet` checks
  the count before a pass so that an event during the pass makes the next one due. A change in the
  loop's own state, a retry after a failure or the loop's maximum wait also makes a pass due. Docker
  can acknowledge a stream before subscribing it and report a network change, pause or unpause
  before the listing reflects it. The loop runs every time while disconnected, during the first
  two seconds of a subscription and for one second after those events. It runs once more when
  the listing becomes reliable, even if the count stayed the same.
- **Background readers share one listing.** The hub heartbeats, metrics recorder, host alerts, log
  drains and self-update check use `s.backgroundContainers` and `s.backgroundStacks`
  (`api/docker_background.go`). These keep one unfiltered listing until Docker reports a change or
  five minutes pass, subject to the same event-stream rules. A refresh takes the caller's deadline
  and cancellation but skips any snapshot the caller read earlier. A cancelled read returns an error.
  If a running container's inspection or configured health result is missing, the current reader
  can use the other data, but the next reader lists again. The alert rule leaves that container
  unjudged unless a restart loop establishes it is down. Compose files are read from disk again
  each minute because no Docker event reports edits. A stopped container can change networks
  without an event. The [database network reconciler](../deployments/database-networks.md#runtime-ownership-and-replacement)
  checks membership from its own fresh listing and network inspection.
  The cleanup sweeps have their own gates. `s.labelledRows` filters managed containers by label
  locally from the shared listing and reads volume labels with `ListVolumesUnmeasured`, avoiding
  a walk of every volume on disk. If one listing fails, the sweep checks the IDs the other
  supplied and retries after one owner interval. A row that cannot be read is left for that
  retry. A page's inventory and checks before a change or removal do not use the background listing.
- **The recorder measures writable layers separately.** `WithSizesEvery` asks for containers alone
  (`/system/df?type=container`) five minutes after the last successful measurement. Only the first
  sample waits, for up to three seconds. Later samples keep arriving while one walk runs, with a
  thirty-minute deadline for the walk. After an ordinary failure the recorder retries in a minute,
  or after the usual five minutes on cancellation or timeout. A previous measurement expires ten
  minutes after it completed, even during a slow refresh or repeated failures. Samples then carry
  zero for an unavailable size until a new measurement succeeds.
- **`events.go` keeps what Docker throws away**, so "why did this restart at 04:00" has an answer. An
  in-memory ring: an event log worth keeping across restarts belongs in the audit table. `oom` and
  `health_status: unhealthy` justify the feature alone. `EventFilter{Kinds, Search, Container, Stack, Network}`
  is the one question every reader asks of it, and `Find` applies it **while walking the ring** rather
  than to a slice of its newest entries — one container's events are a sliver of a busy host's, and a
  limit taken first answered a quiet container with two hundred of everyone else's. A container matches
  by its whole id, an id prefix of twelve characters or more, or its name; a stack by the compose
  project label, which network events do not carry; a network, the same three ways as a container,
  and only network events. `GET /docker/events` and `WS /docker/events/stream` take `container=`,
  `stack=` and `network=` (a name Docker would accept, and `stackProject`), refused with a 400 before
  the upgrade; asked nothing they are the host's feed as before.
  **A network's joins and leaves have a ring of their own** (`events_joins.go`, 1000 events, 0.9.22).
  Docker connects a container to each of its networks every time it starts and disconnects it every
  time it stops, so in the host's 2000-event ring a restart loop's joins would evict the OOM kill the
  ring exists to keep; they were dropped at the stream until 0.9.22. Now they are kept apart and
  answer only a question about networks alone (`network=`, or `kinds` naming `network` and nothing
  else, which the Networks list's recent changes ask): `Find` merges the two rings by time, `Match`
  refuses a join to any other question, so the host feed, a container's, a stack's and a
  deployment's (`kinds=container,network`, whose scan a ring of joins would crowd) are what they
  were. A subscriber is handed only what its question matches (`SubscribeFor(filter)`, which the
  stream uses): a send to a full 64-event buffer is dropped, so an event a reader would throw away
  must not take a slot from one it reads, and another network's restart loop cannot push a network
  page's own join out. A plain `Subscribe` — the tailnet shares' follower, a deployment's socket —
  is the empty question, every event but a join (a deployment's socket also skips joins in
  `ownsEvent`). The keepers — the deployments' event store and the ingress upkeep — are not handed
  joins either. `kinds` is read trimmed and in lower case, so `kinds=network, ` asks about networks
  as `kinds=network` does. For a network's question `KeptSinceFor`
  answers `since` with the later of the two rings' starts. The socket subscribes **before**
  it reads the buffered past, so an event recorded between the two is sent rather than lost — one
  recorded in that instant arrives twice, and every reader drops the copy. The past is sent even when
  it is empty (`[]`): the first frame is how a page knows its stream is live again after a drop.
  `Event.Service` is the compose service (`db`, where the event's name is `shop-db-1`), which is what
  a stack's log calls a container.
  `GET /docker/events` answers `since` from `KeptSince()`: when the stream was first followed, or,
  once the 2000-event ring has overwritten its oldest, the oldest event it still holds, and nothing
  before the stream is followed — "watching since" the first moment claimed history a busy host had
  already dropped.
  `Covers(t)` says whether the ring still holds everything since `t` — followed since before it and
  nothing that old overwritten — which is when a kill missing from it is evidence; the host alerts'
  `container_down` reads it, with `exit.go`'s `LastExit` (one inspect of a stopped container for its
  start, finish, exit code and OOM verdict), to tell a crash from a stop
  ([Host alerts](observability-security.md#host-alerts-told-when-the-machine-itself-goes-wrong)).
  `JD_DEPLOY_LIVE=1 go test ./internal/dockerx -run TestLiveLastExitAndEventsTellACrashFromAStop -count=1 -v`
  asks a real daemon: a container that exits 3 on its own has no kill in the log, one `docker stop`
  ended has one, and the log covers the window it followed.
  **Which exit was asked for** is one rule everywhere it is drawn (`events_asked.go`, the browser's
  `settleAskedExits` in `lib/docker-events.ts`, round 3 of 0.9.22): a `kill` of the same container up
  to 30 s before the exit whose signal ends a process (`KillEndsProcess`: TERM, KILL, INT, QUIT by
  number or name, or none said), or Docker's `stop` within 2 s of it on either side, with no start
  or other exit of the container between. A HUP or USR1 asks for a reload, so the crash after one is
  a crash; a restart's TERM is answered by the restart's own exit, so a new process crashing on boot
  is a crash. Docker 29.9 writes the `stop` a few milliseconds *before* the `die` (`kill 15`, `stop`,
  `die 143`, `start`, `restart` for a `docker restart`, read off a throwaway container), which the
  older "stop just after the exit" rule missed. `SettleAskedExits` settles a list (a deployment's
  feed and the assistant's lifecycle tool), `ExitSettler` a stream as it passes (the deployment
  feed's socket: by what came before an exit), the event store's `requested` column records the same
  verdict, and `judgeStop` asks it of the ring for the host alerts.
  `Event.Container` is the container a network's `connect` or `disconnect` moved, by id — Docker puts
  nothing else of it in the event, so the Networks page names it from the container listing.
  **"This dashboard" on a network's event** (`correlateEvents`, `auditNamesNetworkEvent` in
  `api/docker_network_events.go`) needs the audit entry to be the same act, not just the same name:
  `docker.network.create` for a create, `docker.network.remove` (or a `docker.network.prune` whose
  `deleted` lists it) for a destroy, and for a connect or disconnect the matching entry whose
  `containerId` is the container the event moved. Matching by name alone let an attach pressed here
  claim the joins compose made in the same minute, and a create claim every join after it.
- **A container's inspect names its image's defaults.** `handleContainerInspect` reads the image's
  `Config.Env` (`Client.ImageEnv`, one image inspect cached per image id — the id is the
  configuration's digest, so an entry never goes stale; the cache holds 256) and sends `imageEnv`,
  the names in `env` the image already set to the same value (`ImageEnvKeys`), so the Environment
  tab can put what the container was given above PATH and the runtime's version. The split compares
  the real values, so it runs before `RedactEnv`; below `system.admin` a variable `RedactEnv` hid is
  dropped from `imageEnv` (`KeysNotRedacted`), because saying a hidden value equals the image's
  hidden one still says something about it. A failed image read leaves `imageEnv` out (`envView`).
  `RedactEnv` (and the raw inspect's and the specification's redaction) hides a variable by its name
  (`IsSecretEnvKey`, including a name ending PASS or `_PWD` but not `PWD` itself) or by its value read
  as a command line holding a credential (`IsSecretEnv`: a URL's password, `REDIS_ARGS=--requirepass
  x`, `JAVA_OPTS=-D…password=x`, a JSON value's `"password"` field, a header), and Docker's absent
  environment is sent as an empty list, never `null`.
- **Command lines and labels are withheld below `system.admin` too**, by the rules in
  `redact_command.go`. `redact_views.go` applies them to the views:
  - **What is withheld.** The value of a flag named for a credential (`IsSecretFlag`: a name ending
    PASS or holding a word of `secretFlagHints`, PASSWORD, SECRET, TOKEN, API_KEY and the like, but
    not one ending `-file`, `-path` or `-dir`). A `KEY=value` under a credential's name: an upper-case key reads by the
    environment's list, any other by the label rule. A named client's password flag
    (`CLIENT_PASSWORD_FLAGS`: `mysql -px` attached only, `redis-cli -a`, `mongosh -p`, `sqlcmd -P`,
    `sshpass -p`, the password half of `curl -u`). A header that carries a credential
    (`Authorization: Bearer x` keeps the scheme and withholds the token; `Proxy-Authorization`,
    `Cookie`, and a header named for a credential such as `X-Api-Key`), and a JSON or YAML field
    named for one (`{"password":"x"}`, `password: x`, a registry's `"auth"`). A name with neither
    quotes nor a space after its colon is not read as a field (`secret:latest`). A URL's password
    (`urlPasswords`, word by word: from the colon after the user to the word's last `@`, with or
    without a scheme, so Azure's `user@server:pw@host`, a Go DSN's `app:pw@tcp(db)/app`, a
    proxy's `user:pw@proxy:3128` and a UNC path (a CIFS volume's `device=//user:pw@server/share`)
    are read; an image digest's `@sha256:`, `mailto:`/`sip:` and other addresses, a Windows drive's
    path (`C:\app\…\@types`, `d:/art/logo@2x.png`), an empty
    password and a reference are not). A label whose dotted part is a
    credential's name or `basicauth`/`digestauth` (`IsSecretLabel`).
  - **What is left.** A `$VAR` or `${VAR}` reference, the server's own placeholder, and everything
    else as it was.
  - **Shapes.** An argv (`MaskCommandWords`) has the word after a credential flag withheld whole. A
    one-line command (`MaskCommandText`) is read in one left-to-right pass that never takes one
    item of a list for another's value. `sh -c '…'` is read as one more line, without expanding or
    unescaping anything; a value quoted inside it (`\"…\"`) runs to its closing escaped quote. A
    setting or flag that takes no credential consumes only its name, so its value is read in turn
    and a line is read once: every rule is linear in the line's length (`TestReadingAValueIsLinear`
    holds 23 shapes of half a megabyte to it; a process's argv is anyone's to write). An argv the
    Engine keeps in parts (entrypoint and command, path and args) is read as the one argv it runs as
    (`MaskCommandParts`), so `ENTRYPOINT ["redis-cli"]` with `CMD ["-a", "x"]` is read together.
  - **The views.** The container listing and its stream (`WithheldContainers`, a new slice: the
    listing snapshot and the feed's one broadcast value are shared). The detail
    (`WithholdDetail`: command, path, args, entrypoint, labels, annotations, a start's error). The
    raw inspect (`redactRawInspect`: `Path` with `Args`, `Entrypoint` with `Cmd`,
    `Healthcheck.Test`, `Labels`, `HostConfig.Annotations`, `LogConfig.Config`, each inline mount's
    `VolumeOptions.Labels` and `DriverConfig.Options`, `State.Error` and each health check's
    `Output`). The specification (`WithholdSpec`: env, command, entrypoint, health check, labels,
    log options). The image list's labels. An image's detail (`WithholdImageDetail`: env, labels,
    command, entrypoint, and history lines such as `ENV DB_PASSWORD=…`, a `LABEL` or a build's
    `RUN |1 DB_PASSWORD=…` argument; `withholdHistory` reads ENV, ARG, LABEL and a RUN's arguments
    as the unquoted assignments a builder records, each value withheld whole, and follows the SHELL
    steps oldest first, as `cleanHistoryLines` does). An image's raw inspect, `GET /docker/images/{id}/raw`
    (`redactRawImageInspect`: its `Config` as a container's is, with each `OnBuild` trigger read as the
    Dockerfile line it is (`MaskBuildTrigger`: quoted, escaped and ENV's old `NAME value` form
    withheld whole, any other trigger as a command line), and the `ContainerConfig` the classic
    builder leaves beside it, which holds the same environment and labels a second time). A volume's
    labels and options (a CIFS `o=…,password=…`) on the list and the inspect, and on its raw inspect
    (`redactRawVolume`: `Options`, `Labels`, a cluster volume's `VolumeContext` and
    `PublishContext`, and the driver's `Status` read as labels at every depth, a key named for a
    credential withheld whole whether it holds a string, a number, a list or an object, which the
    typed read never sends), a network's labels and options.
    The events' `owner` labels on the list, its stream and a deployment's lifecycle feed
    (`WithholdEvents`). The daemon's report on `/docker/info` (`WithholdInfo`: its labels, a
    proxy's and a registry mirror's address).
  - **Replacement and creation.** `POST /{id}/recreate` and `POST /docker/containers` refuse a
    specification still holding the placeholder in any of those fields (`MaskedField`).
  - **Tests.** `testdata/credentials.json` is the vectors `redact_command_test.go` and the
    frontend's `container-env.test.js` both run, with the lists each side compares against its own.
- **A container's and a stack's output are log sources**, `docker:<id>`, `stack:<project>` and one
  service's `stack:<project>/<service>` on the `/logs/*` routes (see [Logs](#logs)). `GET /docker/containers/{id}/logs` (removed), its `/logs/stream` and
  `GET /docker/stacks/{name}/logs/stream` (removed) are gone: a second reader of the same lines with no lens and no
  filter, and nothing called them once both pages embedded the service logs.
- **`CheckUpdate` compares the registry's current digest against the pulled one** — a more useful question
  than "is there a newer tag", because it catches a moving tag that moved. Only successful registry
  digests are cached for 30 min, with a four-worker pool because Docker Hub rate-limits by address.
  The bounded cache belongs to one Docker client and keys on the normalized reference and local digest;
  local state is inspected on every check, so an external pull, tag change or removal cannot reuse an
  old verdict. A changed local digest also refreshes the remote answer. Concurrent misses share a read;
  forced checks and ordinary image pulls invalidate the reference and reject older in-flight fills.
  `checkedAt` retains the registry read's timestamp on a hit. Unreachable or credentialed registries are
  `unknown` with the reason; a locally built image is `local`, a digest reference is `pinned`, and neither is a
  failure — reporting "not checked" for something that cannot change reads as a broken check. Errors
  are not cached. These are anonymous registry reads; adding credentials requires a credential-scoped key.
- **An image is removed whole only while nothing was made from it.** `DELETE /docker/images/{id}?force=true`
  is what an image with two names needs, because Docker refuses an id two names point at; but a forced
  removal also takes an image a stopped container was made from, leaving that container unable to start
  again. So the handler reads the image's users first (`ImageUsers`: every container, running or not,
  whose image id is this one) and answers 409 `in_use` naming how many while there are any. The page
  reads the image again before it asks, so the refusal is for a container started in between. An
  image's detail counts its users the same way: a container whose `ImageID` the Engine left empty is
  nobody's user, where it used to count as every image's (a prefix of the empty string). The image's
  history is read with it, and a history the Engine could not read is said (`historyError`) rather
  than shown as an image with none.
- **`preview.go` and `deployments.go` make a compose deploy predictable and reversible.** Docker keeps no
  history: `up` replaces what was running and the previous configuration is gone, so "what changed" and
  "roll back" have no answer. `SnapshotStack` records the compose file, the digests each service was
  *actually* running and the git commit immediately before every state-changing action, into
  `docker_stack_deployments` (append-only, 50 per project); environment values are **hashed, never
  stored**, because an .env file beside a compose file holds every password the stack uses.
  `PreviewDeploy` diffs the current file against that record and says which services are expected to be
  recreated, and states explicitly that no volume is removed, which is the commonest fear about the
  button. Since 0.9.22 it follows Compose's own rule: a container is recreated when its service's
  config hash (`docker compose config --hash "*"`) differs from the `com.docker.compose.config-hash`
  label, or when the image its reference names now has another ID than the `com.docker.compose.image`
  label (a pull since). The hashes are read only for an administrator on a stack the dashboard manages
  (it runs Compose); without them the answer is the static comparison, labelled inferred, of every key
  Compose hashes — `build`, `pull_policy`, `depends_on`, `profiles`, `scale` and `deploy.replicas` are
  left out, as Compose leaves them out. A service its profile keeps off (`COMPOSE_PROFILES` in the
  `.env`) is unchanged; a scale change creates or removes containers rather than recreating them; a
  changed `.env` (its hash against the record's) is named where the hash moved, or said as a caveat
  where no hashes were read. The diff is bounded: equal head and foot lines are trimmed, and a middle
  over 4M cells falls back to removed-then-added, as `line-diff.ts` does in the editor. A stack
  started from several files is deployed from all of them, so a record also keeps the files after
  the first (`other_configs`, JSON, each read as the first is; `''` on a record from before they were
  kept, never sent with a record). Those are bounded as a project's files are (`stackOtherFiles`):
  the 15 a project may run with besides the first, and 8 MiB of them together, a file past either
  bound kept unread and named by its path (a preview's caveat names three and counts the rest), so a stack's
  labels cannot make a preview or the record kept with every run read and store an unbounded
  amount. The preview's `files` lists each that changed since, with its
  own diff: one new since is all added, one the stack no longer starts with all removed. The static
  rows read the files together (`mergedServices`: mappings merge key by key, a sequence is extended,
  anything else replaced, near enough to compose's merge that a change in any file reads as one), so
  an override's change is a recreate and a service only an override declares is no orphan. A file
  that cannot be read is named in a caveat; a record from before the other files were kept is
  compared on its first file alone, the others taken as they are now, and a caveat says so; a
  recorded file outside `JD_FILE_ROOTS` now is left out (`readableRecordFiles`), as a withheld
  record's first file is.
- **A stack's compose file is read as Files reads it (0.9.22).** `GET /config`, the preview's diff,
  the file recorded with each deployment and the static service list all go through
  `files.Service.Read` (`api/stack_compose_file.go`) or `dockerx.ReadComposeFile`: the path a
  container's label names must be inside `JD_FILE_ROOTS`, a regular file and under 8 MiB, opened
  without blocking, so a label naming a pipe or `/dev/zero` cannot hang the stack list or a request.
  Outside the roots `/config` and `/preview` answer `403 outside_roots`, a pipe or device
  `422 not_regular`, a binary file `422 not_text`, an oversized one `422 too_large` and a missing one
  `404 no_compose_file`; a deployment recorded from outside the roots answers with its file withheld
  (`withheld: true`) and the recorder stores none. The kept `<name>.bak` is written through a temp
  file and a rename, so a link planted at that name is replaced, not written through.
- **A stack is run as it was started (0.9.22).** Every compose command a stack's own page runs (the
  POST verbs, the WebSocket runner, `DeclaredServices`, `ServiceHashes`) takes a
  `dockerx.ComposeProject` from `dockerx.StackProject(stack)` (`compose_project.go`), and builds
  `compose --project-name NAME --project-directory DIR -f FILE… --env-file ENV… ACTION` from what the
  containers' labels record: the project, `com.docker.compose.project.config_files` in order, and
  `com.docker.compose.project.environment_file`. Before, the dashboard ran plain `compose` in the
  folder, so a stack started with `-f compose.prod.yaml` was deployed from the folder's default file, one started
  with `-p shop` in `shop-prod` became a second project `shop-prod`, and an `--env-file` was dropped.
  A stack found only on disk keeps compose's default files (`COMPOSE_FILE` from the folder's `.env`,
  else compose's own default file and its override). Discovery uses `diskProjectName` to read
  `COMPOSE_PROJECT_NAME` in `.env`, then a top-level `name:`, then the normalised folder name. A
  list can show a fallback name even if the actual name depends on interpolation. Before an
  action, `StackActionProject` checks that the name on disk can be determined literally and matches
  the selected stack. An uncertain or changed name fails with `compose_refused`. Each step checks
  again and passes the checked name with `--project-name`, including for a folder with no declaration.
  Where containers exist, their project label remains authoritative through file edits. A
  folder `/srv/shop-prod` whose file says `name: shop` folds into the running project `shop` instead
  of listing beside it. So does a folder a running project was started from under a name of its
  own (`docker compose -p shop up` in `shop-prod`, `runningFolders`): its containers' labels name the
  folder and one of its own files, so it is that project and not a never-deployed second stack whose
  Deploy would start a second copy; a project the folder ran from other files only (`-f other.yaml`)
  leaves the folder's own file a stack of its own. Each running project's folder and files are
  resolved once per list, not once for every folder found on disk. A folded folder whose file gives
  the project another name (`name:` or `COMPOSE_PROJECT_NAME`) says it on the stack
  (`namedInFile`), since compose run there without `-p` starts a second copy under that name. An address kept from before names the folder (`/docker/stacks/My.Blog`, which
  now lists as `myblog`): `GET /docker/stacks/{name}` alone also finds a stack by its folder's base
  name when exactly one stack is that folder (`findStackByFolder`), and the page moves to the name it
  answers with. Every action, log, config read and a site's restart still names a stack exactly, so a
  folder's name is never a second name to act on a stack by, nor to reach the dashboard's own.
  **The dashboard's own stack is read, never run, from every route (0.9.22).** The POST verbs, a
  service's verbs (`?service=`), the WebSocket runner and `PUT /docker/stacks/{name}/config` (which
  History's Restore saves through) answer `409 own_stack` for it before anything is checked, confirmed,
  recorded or run (`refuseDashboardsOwnStack`, `stack_own.go`): the project of the container mounting
  the data directory (`Server.selfProject`), the shipped name `just-dashboard`, or a project one of
  whose containers is labelled `io.just-dashboard.role=dashboard` or is a `backend` service on the
  dashboard's image, the rule the Stacks pages withhold its verbs by; a deployment's project is the
  deployment's whatever image it runs. The pages withheld them before, but the assistant and any API
  client act through these routes, and a `stop` or `down` of it stops the backend that would start it
  again. The refusal is audited as the verb's own action, unsuccessful, with `refused` saying why (the
  runner's too, though it is a GET). The runner refuses after the socket opens, as an error frame with
  the reason, so the run's output says why rather than that the connection failed; a plain GET of it
  still answers `409`. The runner's action comes from its query, so it is held to the ones compose is
  run for (`KnownComposeAction`) before it names anything: any other is refused with `400` before the
  socket opens and audited as `docker.stack.run`, unsuccessful, never under the name the request gave
  (the POST verbs' entries are named by their routes, which a request cannot choose). Reads, the
  preview and Validate stay open, and the reads say which stack the routes refuse (`own` on
  `GET /docker/stacks` and `GET /docker/stacks/{name}`, `markDashboardsOwnStacks`), and which
  containers are its (`own` on each container of `GET /docker/containers` and its live feed,
  `markDashboardsOwnContainers`, said on a copy of the feed's shared update and before a reader's
  labels are withheld), so the pages withhold its verbs and the Containers list leaves its containers
  out of a chosen Stop by the server's word where the listing alone cannot tell a dashboard known only
  by the data directory it mounts. The container routes themselves do not refuse the dashboard's
  containers: their own rows keep Stop and Restart on purpose (a stuck frontend or proxy is restarted
  there), and only a bulk verb leaves them out. The updater and
  Restart the dashboard run compose themselves (`selfupdate`, `selfconfig`), never through these
  routes, and a linked site's `stack.restart` is refused before it reaches them (`refuseOwnStack`).
  `COMPOSE_FILE`, `COMPOSE_PROJECT_NAME`, `COMPOSE_PROFILES`,
  `COMPOSE_ENV_FILES` and `COMPOSE_PATH_SEPARATOR` are stripped from the child's environment: they
  are the dashboard process's own, never a stack's. A label is written by whoever made the
  container, so before anything runs or a deploy is recorded the project is checked
  (`ComposeProject.Check`): a name compose would refuse, a relative folder, more than 16 files, or a
  file or env file that is missing, not a regular file (a pipe, a device) or over 8 MiB is refused as
  `ErrComposeProject` — `422 compose_refused` on the POST verbs, the error frame on the runner. A
  relative path in a label is joined with the folder, as compose joins it. A service a verb names
  (`?service=`) must be a name compose accepts (`ValidComposeService`: letters, digits, `.`, `_` and
  `-`, not starting with `-`, so `_migrate` and `.hidden` pass; `.` and `..` do not, as they are
  path segments in a log source and an export's name), refused with a 400 before
  anything is recorded, so a value such as `--build-arg` never reaches the argv as a flag. A draft
  is checked as the stack is run (`ValidateStackCompose`): the same argv, with the edited file's
  `-f` replaced by `-f -` and the draft on stdin, the stack's other files and env files kept and the
  environment stripped, so validate and save answer for the file compose will read, not a lone copy
  of it in the folder; a draft of a folder no stack runs yet (`ValidateCompose`) is checked with the
  same stripped environment. The POST verbs and compatibility socket share `FollowCompose`,
  checking the stack again before each later step and allowing 30 minutes, so
  `build`, `update` and `recreate` exist on both and an update stops at a failed pull. `ServiceHashes`
  adds the port override (`.just-dashboard-ports.yml`) when its fingerprint is current, as the up
  that applied it did, so a remapped stack is not reported as about to be recreated. `GET /config`
  also says `files`, every file compose reads in order, of which `path` (the editor's) is the first.
  The deployment remover's `down` of an archived deployment's stack runs by its own project
  (`jd-e<env>`): the live stack's labels where it still has containers, else `--project-name` with
  the recorded folder, so a folder whose compose name differs from the project is still taken down.
  Where compose cannot (the folder or its files are gone, a variable it needs has no value) or exits
  non-zero, the remover then takes the project down by its label (`TakeDownComposeByLabel`,
  `compose_leftovers.go`): every container labelled with the project and with the deployment's own
  `io.just-dashboard.managed` and environment id is stopped and removed, held to those labels exactly
  again past the daemon's filter, then every network compose made for the project (its
  `com.docker.compose.network` label as well as the project's) that has nothing attached, so a
  network somebody made by hand under the name stays as such a container does; volumes stay. What that took down is in the `deploy.resources.remove` audit as
  `takenDownByLabel`. Before, a failed `down` counted as removed and a missing folder failed the
  removal every time, its containers and networks left. A compose project is only its name, so
  before either runs the remover refuses a target that is not a deployment's name (`jd-e<id>`) and
  one under which any container lacks the deployment's labels (a stack started by hand under that
  name, another environment's), naming it: nothing of it is taken down.
  The env hash the preview compares and a deploy's record keeps
  (`stackEnvHash`) is of the env compose reads: the recorded `--env-file` files in order where there
  are some, else the folder's `.env`, one file hashed as it is so earlier records still match.
- **`cleanup.go` previews each sweep.** Each category reports what it holds, what
  removing it reclaims (Docker's own figure, which counts a shared layer once) and what that costs.
  Volumes are always listed and never recommended. Selecting them uses ordinary confirmation.
  The dashboard checks the selected categories against another preview before posting them.
  The preview estimates disk usage and names up to four examples per category. Docker decides
  membership when it prunes. `RunCleanup` removes stopped containers first and volumes last, so a
  volume left unused by the first step can go in the last one.
- **A volume's standing follows the daemon's own rule.** `ListVolumesWithUsers` joins every
  container's mounts, running or stopped, and each listed volume says what its driver options mount
  (`mountType`: nfs, cifs, bind — an `o` with `bind` or `rbind` — or custom) without carrying the
  options — a CIFS `o=` holds the share's password, so the options stay on the inspect route. When
  the container listing fails the volume says so (`usersUnread`) rather than that nothing mounts
  it, and the page claims no prune for it. Docker's prune removes only local
  volumes without options that nothing references: a stopped container's volume is kept, and what a
  prune takes is what `docker compose down` or a container removed without `-v` left behind. The
  Volumes page reads the list again before it names that set and before requesting a prune.
  It compares the prune's report with the set afterwards, because the reference count it would
  otherwise trust is cached.
- **Deleting one volume.** The dashboard sends `DELETE /docker/volumes/{name}` with an
  `expected` object containing the reviewed `name`, `createdAt`, `driver`, `scope`, `mountpoint`,
  `mountType` and `dataPath` (empty strings for absent fields). No labels or driver options go back.
  `dockerx.RemoveVolumeIfUnchanged` asks the Engine to inspect that name immediately before removal.
  An inspect failure stops the request. A mismatch returns `409 volume_changed`, including with
  `force=true`. Bodyless clients keep the existing name-only operation. Both use the same
  destructive gate and `docker.volume.remove` audit entry. The Engine offers no atomic conditional
  removal. A replacement with identical metadata or one made between inspect and remove can
  escape this check.
- **A volume's inspect and the list say where its files always are (`dataPath`).** The local
  driver mounts a volume only when its options name a `type` or a `device`; without either its
  files are the mountpoint's. With `o=bind` they are the absolute `device` folder, which Docker binds onto the
  mountpoint only while a container uses the volume, so the mountpoint is an empty folder the rest
  of the time. A share, a tmpfs, a relative bind and another driver's volume send no `dataPath`:
  their files are on this server only while something mounts them. They send `elsewhere` instead
  (`share` for nfs, cifs and the other network filesystems, `memory` for tmpfs and ramfs, `mount`
  for a disk or other filesystem the options mount, `driver` for a driver other than `local`), so
  no reader takes the empty mountpoint for the volume's files: Back up… and the backups coverage
  report read the same pair (`dockerx.VolumeFolder`, on the list, the inspect and a created
  volume). The options carrying the folder
  are masked below `system.admin`, so `dataPath` is sent apart from them to every reader, as a bind
  mount's source is (`volumeDataPath` in `dockerx/resources.go`,
  `TestVolumeInspectSendsWhereItsFilesAreToEveryReader`). The list sends it too, so Open in Files
  is the same folder from the list's menu and the page's. The volume page's Files view opens it
  through the ordinary `/files` routes, so `files.Resolve` and `JD_FILE_ROOTS` decide it as for any
  path: the shipped compose mounts `/var/lib/docker/volumes` (with `rslave`, so a share mounted onto
  a mountpoint shows through) and the Files service runs in the host's mount namespace, and a bind
  folder outside `JD_FILE_ROOTS` answers `outside_root`, which the view says as such.
- **Authorization uses effective container resources.** Creation and recreation validate the selected
  spec, including a spec reused from an existing container. Limited accounts may use plain local
  volumes; references to existing named volumes are inspected first. Custom drivers or driver options
  require `system.admin`, as do host/shared network namespaces and device-backed network drivers.
  Inspection failures refuse creation. Local filesystem volume `device` paths must be absolute and
  remain subject to `JD_FILE_ROOTS` for administrators; NFS/CIFS remote names retain their syntax.
  Compose create, config-write, validation and every execution endpoint (including
  the WebSocket runner) require `system.admin` until authorization covers Docker's complete resolved
  Compose model, including includes, substitution and plugins. Ordinary stack reads remain available;
  non-administrator detail requests retain static YAML service names and never execute Compose to
  resolve includes or environment substitutions.
- **Running Compose.** `api/stack_jobs.go` starts one exclusive `docker.compose.<project>.<action>`
  job for the whole project, even for one service. A second start while it runs or stops gets
  `409 compose_running`. The winner alone records the pre-change deployment. The stack page sends
  one POST with `async=true` and receives a running job (`202`). The list, bulk commands and
  existing POST clients wait for that same job's `ComposeResult` (200 or 502). Disconnecting a
  browser watcher leaves the job running. A linked account or hub owns its restart. Cancellation
  or the command's ten-minute deadline stops the runner, which keeps the lock through cleanup.
  A legacy `/run` socket must upgrade successfully before starting. It receives the job id and
  retains its output and done/error frames. If automatic port recovery fails, the legacy socket
  sends the cause in an error frame and synchronous output includes it alongside the initial
  bind conflict. Ordinary nonzero exits still use the done frame with the command's exit code.
  Reattach only through `/jobs/{id}/stream?after=N`.
  The command and its Compose config reads run in process groups so cancellation reaches their
  children. A service on `down` is rejected because removal always affects the whole project.
  The Docker reader drains lines over 256 KiB without discarding later lines. The job marks
  shortened lines with `[truncated]` inside its 64 KiB limit, both live and in history.
- **History and outcome.** The jobs list, detail, stream and cancellation require `system.admin`
  for this family. The audit records the requested verb and a separate `.finished` outcome for
  dashboard actions, correlated by id, without command output. For a linked restart the
  `docker.stack.restart.finished` entry carries the link actor, verified command id and job id,
  including on cancellation or recovery of an interrupted job. The outcome and terminal record
  commit in one transaction. Mirror the audit to the log only after commit. The sealed `docker_compose_jobs`
  record holds the start marker and, on completion, the real exit code and up to 5,000 lines
  (64 KiB each, 1 MiB of text in total). The store keeps 50 finished Compose records, and the
  in-memory list shares the jobs manager's usual cap. A backend restart restores the saved history.
  An unfinished marker becomes a failed job under its original id with exit code -1. Docker may
  already have applied changes. There is no automatic replay or rollback.
- **Compose steps.** `FollowCompose` forwards output line by line. `composeSteps` maps actions to commands. `update` is a
  pull **then** an up, so a registry that is down leaves the running stack alone. `ValidateCompose` and
  `ValidateStackCompose` feed the candidate to the parser on **stdin** so a syntax error never touches disk;
  `WriteComposeFileChecked` goes through a temp file in the same directory and keeps `<name>.bak`,
  guarding what validation cannot catch — a correct file that says the wrong thing. `DeclaredServices` costs a subprocess per stack and is read
  on demand for administrators, and again only when one of the files compose was given (the compose files,
  their env files, the folder's `.env`) changes or the answer is a minute old (`dockerx/declared_cache.go`);
  a stack whose files use `include` or `extends` is asked every time. The cache checks for those directives
  with `ReadComposeFile` too. If that read finds a pipe or more than 8 MiB, the lookup stops before
  Compose starts. Other users receive the static declared-service list from discovery.
  Compose config reads return a SHA-256 `revision`, and config saves may carry
  `expectedRevision`. The editor retains that revision with a draft across view changes; a forced
  save of invalid YAML still checks it. The write shares the Files path lock,
  compares the current bytes before staging and again before replacement, and refuses stale saves
  with `409 content_conflict`. A stale save does not update the source or its backup. A failure to
  write the backup also refuses replacement. The editor keeps the draft and offers **Review current
  file** or confirmed **Discard draft and reload**; reviewing explicitly adopts the newly read
  revision before the next guarded Save.
- **`Build` drives the `docker` binary** because BuildKit is a separate builder the classic API path never
  reaches, and silently building with the legacy one produces images differing from the same Dockerfile
  from a shell.
- **Efficiency rules that are load-bearing**: `ListContainers` carries `Mounts` (the Engine summary
  already has them); membership joins for volumes, networks and images, and image-reference discovery
  use the summary without fetching unused inspection fields. The network listing carries each member's
  address from the same summary — `Network.Endpoints` (container id and name, IPv4 and IPv6 with their
  prefix, MAC) and `Network.Gateway`/`Gateway6` — kept off the containers socket (`Container.Endpoints` is
  `json:"-"`); the summary has no aliases, so the names a member answers to beyond its own are
  `NetworkDetail`'s, which inspects. A network's inspect lists endpoints, and a stopped container holds
  none, so `NetworkDetail` adds every container the summary places on the network that the inspect
  left out — without an address, with its state and aliases — and counts it: Docker removes a network
  whose members are all stopped, and they then fail to start. The history recorder reads the enriched
  listing because it persists explicit memory budgets, including a limit equal to host RAM, which the
  stats response alone cannot distinguish from an unlimited container. The shared live table sampler
  reuses the inventory it already collected and samples those IDs without another listing.
  `ListStacks` builds on `ListContainers` so it inherits resolved health and uptime;
  `Diagnose` inspects each container once, reusing that payload for enrichment and every rule.
  A stack's state (`describeStack`) counts services, not containers: a service scaled to three is
  one service that runs while any replica does, and where the file is read only the services it
  declares count against it, so an orphan left running never stands in for a declared service that
  is down (the "Running · 3/2 services" of a scaled stack with its database stopped). With no file
  the sentence stays about containers. A job that ran and is done is not down: `SettleFinishedJobs`
  marks a service whose containers exited 0 and whose latest event is a `die` nobody asked for (the
  asked rule of `SettleAskedExits`) as finished, read from the event log's whole ring only when some
  service has exited. A finished service counts as done, so a migration beside a running web is
  "Running · 1/2 services · 1 finished" rather than Partially running, a stack whose every service
  ran and exited is `finished`, and the list and a stack's page (`listStacks`) say the same: each
  service carries `finished` (the page's own 300 events decide where they hold the job's exit, this
  where they do not), so the Stacks list and the Docker overview draw a finished job as done,
  and a finished stack is left out of a bulk Deploy, its row's Deploy in the menu. A job
  somebody stopped, or one that exited non-zero, still counts as down. `GET /docker/stacks/{name}/routes` (stack-detail capability,
  read-only) traces every published binding of the stack's services as a container's
  `/docker/containers/{id}/routes` does one container's, through the shared `portRouteFor`: one read
  of the proxy's sites and of the firewall (`RecentStatus`) for the whole stack, the bindings taken
  from the listing the stack is built from (nothing inspected), each way in once a service (a
  binding's IPv4 and IPv6 halves and two replicas' copies are one), with the service named.
  already has them, and "what uses this volume" for every volume at once is otherwise an inspect per
  container per poll); `ListStacks` builds on `ListContainers` so it inherits resolved health and uptime;
  `Diagnose` inspects each container once and runs every rule against that payload.
  `ListRunning` is the Engine's list of running containers mapped with no inspect at all, for the ports
  page, which asks every fifteen seconds only which container a published port belongs to.
  `ListContainersWithLabels` applies exact label filters in the Engine list call before health/uptime
  enrichment, so a deployment detail read inspects only its matching running containers.
  `ListContainersWithLastRun` is the same listing that also inspects the matching stopped ones, for the
  exit code, OOM verdict and restart count the Runtime services carry (`Container.Restarts` and `Exited`,
  off the listing's wire); only the runtime services read asks for it, so the
  cleanup and recovery paths that share the labelled listing pay nothing for it. Every listing also
  asks Docker's OOM verdict (`State.OOMKilled`, on the wire as `oomKilled` and only when true) of a
  stopped container whose status says `Exited (137)`, the one status `docker stop` and the kernel's OOM
  killer share; no other stopped container is inspected for it, and one inspected for its name (below)
  carries it for a 137 alone. Docker sets the flag for any process the kernel killed in the run, a
  child's too, so the pages let the event log's word win where it holds the exit. It is asked once
  per exit and kept by id (`oom_verdict.go`) until the status says a later exit than the one kept,
  the container is listed in another state, or five to ten minutes pass (a share fixed by its id, so
  the verdicts one listing asked do not all come due in one listing again); a read that fails keeps
  the verdict of the exit it holds, never an earlier run's. A complete listing drops the containers
  it no longer has, and past the bound (4096 standing 137s) the oldest exits are the ones left out,
  so the cache never starts over. So the feed's two-second listing does not inspect it every tick.
  The event log knows the same until it forgets, and a restart of the dashboard forgets everything.
  The uptime pass also collects limits, health-check presence and restart policy from the inspect it
  was already making, and marks the rows it did not inspect (`Inspected`) so the UI never renders an
  absence as an answer.
  It also inspects any container, stopped or not, that the Engine lists by bare `sha256:…` id — which it
  does once the container's tag has moved on to a newer pull — and reports the name from the container's
  own config instead, as `Inspect` does. An id named no product, so every page drew such a container as
  Docker's whale and database discovery (which reads the engine off the name) skipped it.
  `GET /docker/containers/stats` reads `ListRunning` rather than the enriched listing and samples through
  the shared `StatsSampler`, which is **not** the recorder's. Its `WithMaxAge(30s)` drops a previous
  sample older than the bound, so CPU is a recent interval or `cpuReady: false` (the first call, or one
  after a gap), never an average over however long ago anyone last asked. A call that names only some
  containers keeps the others' baselines until they pass the bound, so two pages polling different
  projects do not erase each other's. The optional `ids` query
  (comma-separated, full container ids or prefixes of at least 12 hex characters, at most 64; a bad
  value is a 400) restricts the stats reads to those running containers; the response shape is unchanged.
  This endpoint takes writable-layer sizes from the shared disk cache. The history recorder uses
  its own container-only walk as described above.
- **Disk accounting has bounded staleness.** One client shares a disk walk between concurrent cold
  readers. After 60 seconds it refreshes in the background; the previous snapshot may be reused for at
  most three minutes from the start of its source read. Older snapshots wait for a refresh, and a failed
  refresh then reports unavailable instead of serving old figures indefinitely. Cancelling one waiting
  request does not cancel the shared walk, which has its own two-minute deadline. Pulls, builds,
  container lifecycle/create/recreate/removal, volume creation/removal, prunes and Compose execution
  invalidate on completion, including partial failures. A generation check prevents an older read from
  restoring invalidated data. These caches are local to one backend; independent instances do not share
  invalidation. Authorization and destructive preconditions remain outside the caches.
- **`httpx.URLParam`, not `chi.URLParam`.** chi routes on `r.URL.RawPath` whenever a request carried one
  and slices the parameter out of the same string, so a handler receives the percent-escapes the browser
  sent. Every Docker route uses the decoding wrapper; `urlparam_test.go` pins it.

### Container usage measurements

`stats.go` retains the Engine's sample timestamp and raw counters. Memory working set subtracts
`total_inactive_file` on cgroup v1 or `inactive_file` on v2, in Docker CLI precedence order; raw usage,
excluded cache, anonymous memory and swap (when reported) are separate readings. CPU counts 100% per
core and carries a readiness flag, quota, host core count and throttling counters. Streaming limits
refresh every 15 seconds because Docker permits in-place resource updates.

Network availability is determined by reported interfaces, never positive traffic. The stream carries
each interface's bytes, packets, errors and drops; the Usage tab derives bytes/second and packets/second
from successive Docker timestamps. First samples, resets, topology changes and reconnects establish a
new baseline. Host networking has no isolated container traffic attribution; `container:` networking
reports a shared namespace. These are interface totals including local/container/LAN traffic, not an
internet billing meter. Block I/O is device traffic, not filesystem occupancy or cached application I/O.

The definitions follow [Docker stats](https://docs.docker.com/reference/cli/docker/container/stats/),
the [CLI calculations](https://github.com/docker/cli/blob/master/cli/command/container/stats_helpers.go),
[runtime metrics](https://docs.docker.com/engine/containers/runmetrics/) and
[resource constraints](https://docs.docker.com/engine/containers/resource_constraints/).
`stats_test.go`, `metrics/container_usage_test.go`, the store migration test and
`frontend/src/lib/container-usage.test.js` pin conversion, availability and rate boundaries. Browser
coverage lives in `docker-ui.spec.ts`, including pause/reconnect, stale data, disabled retention,
host networking, stopped containers and desktop/phone layouts; `container-page.spec.ts` covers the
Overview's readings off the same stream.
For read-only acceptance against a running container, run from `backend/`:
`JD_DOCKER_STATS_CONTAINER=<id> go test ./internal/dockerx -run '^TestLiveContainerUsageStream$' -count=1 -v`.
The test opens the existing stats stream, reconciles totals and memory, and checks cancellation;
it creates or changes no containers.

## Files

**The Files page sees the server, not this container.** Its handlers use `modules.hostFiles`, whose
every operation runs in the host's mount namespace through `hostexec.InHostMounts` (see
[runtime boundaries](../architecture/runtime-boundaries.md#reaching-the-host-and-containing-paths)),
so a path outside the directories `docker-compose.yml` mirrors — `/tmp/claude-1000`, `/var/lib/apt`,
`/usr/sbin` — opens what the terminal shows instead of answering "not found" from the image's own
tree. When the namespace cannot be entered the page falls back to the container's view and the backend
logs one warning. `mounts_test.go` checks the namespace under `--privileged --pid=host`; outside that it
skips.

Owner and group names are memoised only within a listing or completion request. The next request
performs NSS lookups again, so account renames and reused IDs are not hidden until backend restart.
User and group IDs have separate maps, and numeric IDs remain the filesystem identity.

Copy and move pin configured roots with Go's `os.Root` while traversing entries. Copy resolves a
destination that is intentionally followed, rejects existing symlink children and same-inode or
descendant copies, and writes regular-file replacements to an exclusive sibling temporary file before
rename. Existing destination ownership, mode bits and POSIX access ACLs survive replacement;
ACL read or preservation errors fail before replacing it. Move replaces final file
symlinks as entries; directory destinations are resolved and contained before appending the source
basename. A copy error leaves an existing regular destination intact.

**Nothing clobbers unless told to.** `Move` and `Copy` take an `overwrite` flag (the `/files/move` and
`/files/copy` bodies carry it) and answer an occupied destination with `fs.ErrExist` — a 409
`already_exists` — without it; rename(2) used to replace silently, which was how "move a.txt here" ate
the a.txt already there. `Move` also refuses a directory into its own subtree with a sentence rather
than rename's EINVAL, and treats a move onto itself as a no-op. `Touch` and `Mkdir` are the "New file"
and "New folder" verbs and refuse an existing path the same way (`Mkdir` still creates missing
parents).

**A new entry belongs to the folder's owner.** The backend is root, so a folder or file made by
`Mkdir`, `Touch`, `Write`, `Upload`, `Copy` or `Extract` in a folder another account owns is handed to
that account (`files/owner.go`) — what the verb typed in that account's shell would have left. Without
it a folder made in `/home/ubuntu/app` was root's: its owner could not write into it, and the Git page,
which runs git as the checkout's owner, could neither clean nor pull into it. A folder root owns keeps
getting root's entries, a replaced file keeps its own owner, and a symbolic link stays root's. A single
new file is changed through its own descriptor before it is published; the folders and files of a
`Mkdir`, `Copy` or `Extract` are recorded as they are created (not ones they replace or merge into) and
handed over afterwards through `hostexec.GiveBack`, deepest first, so each folder stays closed to its
owner until what is in it has been changed. `owner_test.go` checks every verb under `sudo go test`. Uploads go through `Upload`, which writes to a temporary sibling and publishes it atomically:
without overwrite, a no-replace rename (or a hard link where unsupported) claims the destination only
if it is still free after the transfer; with overwrite, a rename replaces it. An interrupted transfer
never leaves a truncated file. An existing file keeps its owner and mode across the replacement
(which is what lets the image editor save over a picture the web server owns), and `?overwrite=true`
is what permits the replacement at all. The handler sends one
request per file from the page, maps a body over `maxUploadBytes` (2 GiB per request; the page sends anything over 32 MiB in pieces, below) to 413
`too_large`, and drops any directory part a client put in the filename. Empty `from`/`to`/`path`
fields are 400s rather than "the first root", which is what an empty path resolves to.

Image editor reads use `GET /files/raw?revision=true`. The server takes a bounded 64 MiB
snapshot of a regular image file, returns `X-JD-Content-Revision` for exactly its served bytes,
and disables caching and partial reads on this path. The ordinary media preview keeps its existing
range/cache behavior and allowlist; requesting an image revision does not permit other media or HTML.
The editor decodes that response through a Blob URL, so the opened canvas and revision cannot come
from separate native readings. Opening the full editor keeps the revision beside its RAM canvas
handoff; modification-time refreshes do not replace unsaved canvases.

`POST /files/upload` accepts an optional `expectedRevision` query parameter and returns a `revisions`
map keyed by uploaded name. Image saves over the original always send the opened revision; converted
copies and Save as retain the no-overwrite publication rule. `UploadChecked` compares binary content
before staging and under the Files/Compose path lock immediately before publishing, re-resolves the
client path and preserves the target's owner and mode. Staging runs outside the lock so a slow browser
transfer cannot block other saves. A changed or removed image, a changed allowed symlink destination,
or a competing dashboard save returns `409 content_conflict`; its transformed canvas remains available for
Save as or review, and reloading the server image requires confirmed discard. Subsequent successful
original saves use the returned saved revision. Legacy uploads without a revision keep their previous
overwrite behavior. The same narrow native comparison/rename window described below still applies.
Uploads open the resolved parent through the allowed root and keep its directory handle for staging,
final revision reads, publication and cleanup. Mode and ownership changes use the still-open staging
file descriptor and must succeed before publication. A moved parent followed by a replacement
directory or symlink at its old pathname
cannot redirect staging cleanup or metadata to an unrelated file. Publication rechecks both the
resolved client path and the parent directory's identity; outward retargets retain the resolver's
refusal and in-root parent replacements conflict, including replacement directories with identical
file bytes. New-name publication uses directory-relative no-replace rename with a pinned-root hard
link fallback. `upload_parent_test.go` covers legacy and revisioned uploads, complete and interrupted
transfers, outward/inward symlink retargets, same-path replacement directories, untouched shadow files
and cleanup of staging in the original moved directory.
`image_snapshot_test.go` and `handlers_files_revision_test.go` cover bounded regular-file snapshots,
exact binary revisions, changes during staging, concurrent text/image writers and the HTTP contract;
`files-ui.spec.ts` checks conflict retention, Save as, confirmed reload and full-editor handoff.

Editor reads (`GET /files/read`) return a SHA-256 `revision` of the bytes they read
(`internal/contentguard`, which Compose and crontab edits share). The Files, Git and
Terminal editors send it as `expectedRevision` to `PUT /files/write`, whose successful response
returns the saved revision (and the saved file's `identity` and `previousIdentity`, for the Files undo,
below). `WriteChecked` serializes the content comparison and atomic publish
with Compose saves to the same resolved path, checks the bytes before staging and immediately
before publish, and reports a stale, removed, nonregular or oversized backing file as
`409 content_conflict`. Guarded disk reads use nonblocking open and an opened-file type check, so a
FIFO introduced by a native writer cannot leave Save waiting for a pipe producer.
All three editors retain the draft after refusal. Files and Git offer a fresh comparison or
confirmed discard and reload. Terminal keeps the original revision for a retry, including across
a branch switch. **Save as** sends an empty expected revision, requiring a name that remains
unoccupied when it is published. API clients that omit the precondition keep their previous
unconditional behavior.
These are optimistic guards: an independent native writer can still change a path between the final
comparison and rename. They do not make outside processes participate in a filesystem transaction.
`revision_test.go`, `revision_shared_test.go`, `compose_revision_test.go` and
`handlers_files_revision_test.go` cover stale/native edits, removal, concurrent Files/Compose
saves, Save as occupancy, refusal of FIFOs without waiting for a producer, and the HTTP conflict
contract on temporary files.

**A save keeps what it replaced** (`internal/fileversions`, `files/kept.go`,
`api/handlers_files_versions.go`). `WriteKept` and `UploadKept` are `WriteChecked` and
`UploadChecked` with one more step inside the locked publish, after the final revision check and
before the rename: they read what is at the path (nonblocking, `O_NOFOLLOW`, checked as a regular
file after opening, at most 8 MiB) and hand it back as `files.Replaced`, so the content kept is the
content the rename replaced. The guard itself is unchanged and not duplicated. `PUT /files/write`,
every replacing `POST /files/upload` (a picture saved over its original is `reason: image`) and a
restore then give it to the keeper, which runs in the backend's own namespace, after the save, under a
five-second bound: a version that cannot be kept is a warning in the log, never a failed save.
Contents are kept once each, named by their SHA-256 (the editor's revision), under
`JD_DATA_DIR/file-versions/objects/<2>/<64>` (folders 0700, files 0600, written to a staging
sibling and renamed); `file_versions` holds path, time, account, size, revision and why, and
`file_version_heads` what the dashboard last wrote at each path. A save that finds something else
there labels the version `outside` (changed outside the dashboard) and keeps the dashboard's own
earlier write too, as a `displaced` version, when its content was held. A save of the same bytes
keeps nothing. Bounds: `JD_FILE_VERSIONS` per path (default 50, `0` is off) and
`JD_FILE_VERSIONS_MB` in all (default 512), oldest first across every file, a content's file removed
with the last row that names it; a sweep once per process removes copies a crash left without a row.
History is keyed by resolved path: `/files/move` carries it, and everything under a moved folder,
with `MoveEnds` (as a folder's colour), byte-compared so `/srv/app` never takes `/srv/app2`'s; a
delete leaves it where it was, so a file put back at its path (the Trash's restore) finds it again.
What a Replace puts in the Trash is the exception: its history and head leave the name with it, held
under `trash:<item id>` (`holdReplacedVersions`, never a path a client can name), so the file that
takes the name does not inherit it and a move back does not carry it off. The Trash's restore gives it
back at the path the item returns to (an occupant a `replace` restore displaces is held first), and
removing, emptying or expiring the item drops it (`Keeper.Forget`, only for the ids that left).

`GET /files/versions?path=` lists a path's versions with the backup runs that hold it, by time:
`backups.Store.FileCopies` reads only the store (each job's successful runs whose complete manifest
has a source over the path and no exclusion over it or a folder above it) and never a destination.
`GET /files/versions/content?path=&version=e12|b7` is a file read: the path goes through `Resolve`
and an edit version must be that path's row. `as=text` (default) answers JSON for the diff, `as=image`
answers bytes only for a type `MediaType` lists as an image, with the raw route's `sandbox` policy
and `no-store`, and `as=download` an attachment. A backup's copy is read by
`backups.Runner.ReadFileCopy` through `localArtifact` (pinned, fetched from a remote destination,
proved against the manifest's digest, decrypted), at the archive path the run's own manifest gives,
bounded to 8 MiB; a run that covers the path but did not hold the file is `410 version_gone`.
`POST /files/versions/restore` (`file.write`) and `POST /files/versions/restore-backup` (also
`s.destructive`, the backups' restore gate) take `{path, version, expectedRevision}` and publish the
content through `WriteKept`, so a stale revision is `409 content_conflict` exactly as a save is, what
the restore replaces is kept, and the audit entry (`file.version.restore`) names the version or run
and a byte count, never content. A person the Backups read routes would not answer sees no backup
copies (`backups: false`). Reading a backup copy's content (`/files/versions/content` with a `b` version) asks
`system.admin`, as `GET /backups/runs/{id}/download` does: the bytes leave an archive, and reading one
may fetch and decrypt the whole of it. Anyone else sees the copy listed and may restore it in place
behind the restore's own gate; the page says only an administrator can open it. `fileversions_test.go`, `kept_test.go`, `file_copies_test.go` and
`handlers_files_versions_test.go` cover the capture, the outside label, the bounds and orphan removal,
a failure to keep that leaves the save standing, moves, the conflict, the roots and another path's
version, and listing backups with a destination that fails the test if it is reached.

`ResolveArchive` checks an archive download before a header goes out — the base directory, and each
member through `ResolveEntry` so that a selected symlink is archived as the link it is — and refuses a
member that is not under the base. Resolving members through `Resolve` used to put a link's *target*
into the archive under a name computed from wherever the target lived, which for a link out of the base
was an entry beginning `../`: an archive this server writes must never carry the traversal its own
extractor refuses. `Compress` then streams what was resolved and checks no path itself. It walks with
`WalkDir` (whose folder opens use `O_DIRECTORY`), keeps a pipe or a device as the tar entry it is
without reading it, leaves a socket out (tar has no form for one, and `archive/tar` refused the whole
download over it), and opens each regular member with `O_NOFOLLOW|O_NONBLOCK`, leaving it out unless
what opened is still the file the walk found; a member's bytes are its size when opened, so a log
growing meanwhile no longer overruns its tar header. A final flush failure from tar, gzip or zip
fails the write. Extraction uses the same link checks as backup restore and hands newly created
parent directories to the destination owner. The links themselves stay owned by root.

`internal/files` used to be a listing, a reader and a writer, with a page that answered every click by
loading the file into Monaco — right for a config file, wrong for a picture, a tarball, a video and a
two-gigabyte log.

- **`preview.go`** reports what a thing *is* without loading it: a trimmed head for text (whole lines, no
  rune cut in half), image dimensions, the first 200 entries of a zip or tar without unpacking, child
  counts for a directory. `Editable` is separate from `Kind` on purpose — a preview of a huge log must not
  offer a Save that writes those hundred lines over it. Extensions decide media kinds, **bytes** decide
  the rest (a `.log` is sometimes a rotated binary; a file with no extension is usually a script).
  `imageSize` parses webp and svg by hand: half of what a web root holds, and neither has a stdlib decoder.
  A device, a pipe or a socket is never opened here: it previews as `binary`, and `Read` and `Open`
  (a download, `/files/raw`, a thumbnail), `Checksum` and `Extract` (an archive path) refuse it
  (`ErrNotRegular`, `400 wrong_type`), since `/dev/urandom` read as a file never ends and a pipe with no
  writer never answers. Every route that reads a client's file opens it through `openRegular`
  (`files.go`): looked at before the open (a device may act on one), opened with `O_NONBLOCK`, and looked
  at again through the opened descriptor, so a pipe swapped in between is refused rather than waited on;
  `Read` then reads at most its 8 MiB limit from that descriptor. The image editor's snapshot looks first
  too and keeps its `409 content_conflict`. A save (`Write`) over a device, a pipe or a socket is refused
  with `ErrNotRegular` rather than renamed over it, as an upload already refused. A preview reads a link
  at its end, and only through `Resolve`: a link out of the roots previews as `binary` (or a folder with
  no counts), where it used to show the head of whatever it pointed at. A copy (and a move between roots
  or filesystems) refuses a special file as before and opens a regular one without waiting, only while
  it is still the file it looked at. Folder reads cannot wait on a pipe: `os.ReadDir` opens with
  `O_DIRECTORY`, and `ContextPaths` and the name index do the same.
- **A link's entry says where it ends.** `linkTarget` is the link's own text; `linkEnd` is where the
  server lands after following every link on the way, set only when that is under a root. The Storage
  tab's Files judges a link that leads out of a mount by it, so a link to a link is caught where a
  reading of the first target alone would pass it.
- **`MediaType` is a security boundary.** `GET /files/raw` returns a file's bytes with a content type the
  browser acts on, on the same origin as a session that drives the Docker socket — so it is a closed
  allowlist (images, video, audio, PDF) and everything else is refused rather than sniffed. **HTML is not
  on it and must not be**: served inline it runs as this dashboard. The route tightens CSP to `sandbox`
  (which neuters a directly opened SVG) and is the one route with a short `Cache-Control` instead of
  `no-store` — forty thumbnails otherwise re-read every JPEG on every scroll; callers append mtime so a
  saved image is a new URL. The page's `media.ts` mirrors the allowlist by extension: a name not on it
  never gets a thumbnail or a viewer, because the request would be refused. A video thumbnail is the
  browser's own first frame, fetched with the range requests `http.ServeContent` honours, so a poster
  for a two-gigabyte recording costs a few hundred kilobytes.
- **`internal/thumbnail`** makes the small copy a listing draws of a picture, once, and keeps it.
  `GET /files/thumbnail?path=&v=` is a read route beside `/files/raw` with the same posture: it
  answers only for PNG, JPEG and GIF (`thumbnail.Decodable`, mirrored by `media.ts`'s
  `hasServerThumbnail`; a WebP, SVG, AVIF or icon is still drawn from the raw route, as before),
  only with a JPEG or a PNG it made itself (PNG where the picture has transparency), inline, with
  `sandbox` and the 30-second private cache, and `Last-Modified` from the source. The path is opened
  through `hostFiles.Open` (the resolver, in the host's namespace) on every request before the cache
  is consulted, and the cache keys on what the *opened* file is — device, inode, size and
  modification time, never the path — so a copy is never served for a path the caller could not
  read through `/files/raw`, and a changed file is a new key. Making one is bounded: a canvas over
  50 megapixels is refused from its header before any decode (`413 too_large`), at most 128 MiB of
  the file is read, the decode reads through the request's 15-second context, two decodes run at
  once across the server and concurrent asks for one new picture decode it once. The EXIF orientation
  tag of a JPEG is read by hand (no EXIF library in `go.mod`) and applied, so a portrait photograph is
  upright as the browser draws the original. Copies live in `<JD_DATA_DIR>/thumbnails` (made 0700 on
  first use, files 0600 through a temporary sibling and a rename), at most 256 MiB in total; past that
  the least recently used go first, down to nine tenths, and a use is written to the file's
  modification time so the order survives a restart. `thumbnail_test.go` covers each format, the
  pixel limit, truncated and hostile files, orientation, the bound and eviction and a changed file;
  `handlers_files_viewing_test.go` the headers, the refusals and paths outside the roots.
- **Text and media in the page** (`rendered-text.tsx`, `text-contents.tsx`, `text-view.ts`): a
  Markdown file (`.md`, `.mdx`, `.markdown`, a `README` that reads as Markdown) is drawn through the
  same reader as a pull request's description (`lib/markdown.ts`, never HTML), with
  `parseMarkdown(source, { relative: true })` keeping a scheme-less reference as another file: a link
  opens it in Files (`linked-file.ts`), a picture beside it is drawn through `/files/raw` and its
  allowlist, and a picture from another site is named and not fetched. A CSV or TSV is a table and one-line JSON
  is indented by walking its characters, so a head cut at 64 KiB still reads. All of it works on the
  preview's bounded head and says when that head is not the whole file. Fenced code is coloured by
  Monaco's own tokenizer, loaded from this origin (`code-highlight.tsx`). In the viewer a folder is a
  gallery (`gallery.ts`, `gallery-strip.tsx`: position in words, a strip, swipe, two pictures fetched
  ahead, a slideshow); audio plays through one page-wide queue (`audio-queue.tsx`) whose player is a
  line in the listing's foot; and a video the browser cannot decode is a sentence and a Download
  (`playable-video.tsx`). Nothing is transcoded: there is no ffmpeg in the stack.
- **`find.go`** is the fuzzy finder (`search.go` is the literal/regex one, optionally grepping contents).
  Subsequence matching scored so the basename beats directories, a run beats scattered characters, a
  boundary beats mid-word and a shallow path beats a deep one; terms ANDed; positions as **UTF-16
  offsets**. Where the typed term occurs as a run in the name, that run is scored too and the better
  kept, with a bonus, so `promo` finds `…-Promo.mp4` above `proxy-tls-monitor.spec.ts`. The walk is
  **breadth first**: depth first spent its budget inside the first large directory it met and never
  reached a shallow match beside it. Bounded three ways (time, visits, matches) and it *says* when it
  stopped early (`truncated`) — a fuzzy search that quietly answers from a third of the disk is worse
  than one that admits it — while `total` counts the matches before the best `limit` were kept, which
  is a ranking rather than a partial walk.
- **`search.go`** pins the search directory inside an allowed `os.Root`, walks without following
  symlinks, and opens only regular files with a nonblocking flag and an opened-file stat. Content
  scans are limited to 4 MiB per file, 100,000 visits, twelve directory levels and the requested hit
  limit; binary files and generated/system directories are skipped. The palette requests
  `detailed=true`, which returns every matching line plus `hits`, `truncated`, `visited`, `unreadable`
  and `elapsedMs`, under a three-second deadline. Snippets centre on the first match and carry UTF-16
  ranges for literal and regex highlighting. `hidden=false` skips dotfiles; invalid regex is a 400.
  Callers without `detailed=true` retain the hit array and first matching line per file.
- **`places.go`**: `Home` prefers `$HOME`, then `/root`, then a single account under `/home`, then the
  first configured root — every candidate checked through `Resolve`, because a shortcut landing outside
  the roots is worse than no shortcut. A notable place's `name` is what it holds (*Configuration*,
  *Websites*, *Logs*, *Apps*, *Served files*, *Local software*, *Temporary*); its `hint` keeps the
  longer description. `Complete` treats a trailing separator as "inside this directory"
  and anything else as a component being typed; dotfiles appear only once a dot is typed.
- **`Usage`** accumulates per-child totals in the *same* bounded walk (forty children would otherwise be
  forty-one walks) and reports `Truncated` rather than quoting a partial total. A symlink counts as the
  link, or a tree with links into /usr reports the size of the operating system.
- **`GET /system/disk-usage` is a file operation.** Its requested mount passes through `files.Resolve`,
  and only two scans run concurrently. The walk (`sysinfo.DirBreakdown`) is bounded by a 45-second deadline
  and five million visits, and is read by four workers, each run in the host's mount namespace through
  `modules.onHost` — a goroutine does not inherit it, so one started inside a single `onHost` would count this
  container's files. It stays on the scanned mount: a child that is another filesystem (`/proc`, `/sys`, a
  second disk) is left out, or `/proc/kcore` would count as 128 TiB. When the deadline or the work runs out it
  answers with what it counted, each entry it did not finish marked `partial` — a floor, which the Metrics page
  writes as "at least" — and so is an entry part of which could not be read; it used to refuse any tree past a
  quarter of a million entries, which is every server's `/` with Docker on it. Only a directory with more than
  10,000 entries directly inside it is refused (`422 disk_scan_limit`). A result limit controls the response
  size; it is not mistaken for a bound on the work needed to rank those results.

**A delete goes to the Trash** (`files/trash.go`, routes in `handlers_files_trash.go`). Trashing is a
rename and never a copy, so there is one Trash folder per filesystem: `<JD_DATA_DIR>/.jd-trash` for
whatever is on the data directory's mount (the same path on the host), otherwise `.jd-trash` at the
top of the entry's own mount, found from the mount table of the thread's namespace
(`/proc/thread-self/mountinfo`, since the Files operations run on a thread that entered the host's).
A Trash folder is made on first use, 0700, and must be a real directory this process owns or it is
refused. It is pinned by handle: opened once per operation without following a link in its own name,
its type, owner and mode checked on the open descriptor, and everything inside it (holders, records,
listing, renames in and out, removal, expiry, the size walk) done through an `os.Root` made from that
descriptor, because the top of a mount may belong to another account that can swap the folder's name
for a link or a folder of its own between a check by path and a use by path. One the dashboard owns
but that is open to group or others is refused rather than trusted, since anything could have been
put in it while it was open. Each item sits alone in `<folder>/<id>/<name>` with its owner, mode and contents untouched,
beside a 0600 `<id>.json` record (where it came from, when, by whom, its size once measured in the
background); the record is written before the rename, the rename is a no-replace `renameat2` from the
source's folder opened through the pinned root, and the listing is read from the folders on every
request, so it survives a lost database and an item whose record was lost is still listed (by its
holder's only entry, with nowhere to restore it to). An entry that cannot go to the Trash is refused
with the reason (`TrashUnavailableError`, a 409 `trash_unavailable`): a configured root, a mount point,
anything in a Trash folder or holding one or the data directory, a read-only filesystem, a pseudo
filesystem, or a mount whose top cannot hold the folder; `EXDEV` is refused too, never copied.
`GET /files/trash/check` answers the same question without changing anything, and the page asks it
before its confirmation. `DELETE /files/delete` trashes and answers `{trashed, path, item}`;
`permanent=true` is the old delete. Restore (`POST /files/trash/restore`, a file write) resolves the
recorded path through `ResolveEntry` again, remakes a vanished parent with `unmade`/`handDown`, and
renames back with no-replace; a taken place is a 409 `already_exists` unless `conflict` is `keep`
("name (2).ext") or `replace` (the occupant goes to the Trash). Deleting one item
(`DELETE /files/trash/item`) and emptying (`DELETE /files/trash`) are behind `s.destructive`.
The page sends `{expectedIds}` with every id from the confirmed listing. `Trash.EmptyMatching`
compares the entire set of listed items across all pinned folders before removing anything. Holders
without an item stay untouched because a put may be in progress. An addition, removal,
replacement or duplicate returns 409 `trash_changed`. Only the holders in that reading are removed,
so later arrivals stay. The handler forgets version histories only for ids removed, including after
partial failure. Older clients can still empty without a body. An id is checked against
`^[0-9a-f]{32}$` before it reaches a path. Items older than `JD_FILES_TRASH_DAYS` (30;
0 keeps everything) are removed hourly by `expireFileTrash`, each removal an audit entry
(`file.trash.expire`, actor `system`); the same sweep removes the leftovers of a trash that never
finished. A move or copy answers 200 `{identity, replaced?}`: `identity` names what now has the
destination's name (`Service.Identity`: device, inode and, where the filesystem records it, birth
time, so a rename keeps it and a copy or a file renamed over the name does not), and the page's undo
sends it back as `expect` on `POST /files/move` and `DELETE /files/delete`, which answer
`409 entry_changed` and touch nothing when the entry at that name is no longer the one named.
`PUT /files/write` writes a new file and renames it over the name, so a save changes that identity too:
its answer (the entry and its `revision`, as before) adds `identity`, the saved file's, and
`previousIdentity`, the file it replaced (absent for a new file), and the page carries an undo still
waiting on the replaced file to the saved one (`carryIdentity` in `undo.ts`). Something else at the name
keeps its own identity, so its undo is still refused. A move or
copy with `overwrite` first puts what it replaces in the Trash (`trashReplaced`) and names it in
`replaced: {item}`: a move renames the occupant
away; a copy keeps a regular file by a hard link, so the copy's atomic replacement still reads the old
file's owner, mode and ACL, and renames a folder away (so Replace replaces rather than merges); a
symbolic link at a copy's destination is left to Copy, which refuses it. If the operation then fails,
the occupant is put back. Find, content search, a folder's measured size and an archive of a parent
skip any folder named `.jd-trash`, and so does a backup run of a parent
([Git, backups and users](git-backups-users.md)). `trash_test.go` covers same-filesystem and tmpfs-mount trashing
(the second under `sudo`), restores with and without a conflict and into a vanished parent, owner and
mode, links, containment, expiry and the refusals; `handlers_files_trash_test.go` the routes.

**Find answers from a name index** (`files/index.go`, wired in `handlers_files_index.go`) when
Dashboard settings → Features enables it and `JD_FILES_INDEX` allows it. Full and existing installs start
with indexing on. Essentials and Custom start with it off and use the live walk for each search.
A failed settings read also uses the walk. Turning indexing off skips scheduled and search-triggered
refreshes, and a build already underway can finish. The index is `<JD_DATA_DIR>/files-index/names.idx` (0600 in a 0700 folder, with
`names.json` beside it): a line `\x01<folder>` for each folder followed by a kind letter and the name
for each entry in it, written depth first by a walk on a thread of its own at nice 19 and the idle I/O
class, never following a link, reading a folder 4,096 entries at a time, and published by a rename. It
is built two minutes after start when missing or six hours old, and in the background when a search
finds it more than an hour old. The walk leaves out `/proc`, `/sys`, `/dev`, `/run`, `/var/run`,
Docker's and containerd's layer and container stores under `/var/lib/docker` and `/var/lib/containerd`,
the index's own folder and the dashboard's other stores beside it (`file-versions`, `thumbnails`,
`file-uploads`), Trash folders, a transfer still arriving under its staging name, the contents of the
folders `find.go` never enters
(`node_modules`, `.git`, `vendor` and the rest of `skipDirs`), and every mount of a pseudo or network
filesystem (`proc`, `sysfs`, `cgroup`, `nfs`, `cifs`, `sshfs` and the rest of `pseudoFS` and
`networkFS`); names containing a newline are left to the walk. A search streams the file through a
256 KiB buffer, tests each line with a byte subsequence filter, scores the survivors with `find.go`'s
own `scoreCandidate` and keeps the best `limit*2+20` in a heap, so its memory is bounded by the limit,
not the server. Every kept result is resolved through `ResolveEntry` and `Lstat`ed before it is
returned: gone, moved out of the roots, or reached through a link that now leads out of them, it is
dropped. Beside it a 300 ms walk of the folder on screen (`here`, else the search's root) is rebased
onto the search's root and merged, so a file made a moment ago is found. The answer carries
`source` (`index` or `walk`) and `index` (`builtAt`, `ageSeconds`, `entries`, `complete`, `building`);
`truncated` means the index's walk stopped on its bounds. Before the first build, and with the switch
off, Find is the walk it was. `index_test.go` covers build, refresh, vanished results, containment, the
skipped trees, the merge, and half a million names searched in well under a second with a few MiB
allocated.

Bookmarks live in the `settings` table (`handlers_files_browse.go`), not the browser — which directory
matters is a fact about the server and should be there from a phone. Recent folders are the opposite and
stay in `useViewState`. The bookmark list is saved whole, so an add, a removal and a reorder cannot
disagree about order; every path is resolved before storing.

A folder's **colour** is the same kind of fact and lives beside them (`files.colours`, a map from the
entry's resolved path to one of nine names — blue, teal, green, yellow, orange, red, pink, purple,
graphite), returned with the places as `colours`. The strip's global choice is stored as
`files.defaultColour` and returned as `defaultColour`; `PUT /files/colours/default` (`file.write`,
audited as `file.colour.default`) sets it and clears individual labels in one transaction so every
folder changes at once. New individual labels take precedence until the next global choice.
`PUT /files/colours` (`file.write`, audited as
`file.colour`) sets one path per request, or clears it with an empty colour, so two tabs labelling two
folders cannot undo each other; a name outside the closed set is refused, and so is a path the roots
refuse. The label follows its folder: a move (a rename is one) re-keys it and everything labelled under
it, using `files.MoveEnds` to learn where the entry actually landed, and a delete drops it, so a new
folder of the same name starts with the global colour, or blue if none was chosen. Both are best-effort
after the filesystem operation has succeeded.

Frontend `components/files/`: the page is **one workbench surface**, run to the window's edges with
no frame of its own and no page header above it — a
strip across the top carrying where you are (a compact folder button for the global colour, the
path and its star) and every page command (Find, content search, refresh, the view, arrange, the GitHub
account, New, Upload, and the toggles for the two side columns), grouped into outlined boxes
(design-system §14), then a sidebar, the listing and an
inspector as three flush columns with a hairline between each, resizable through `panel-size.ts`. The
sidebar (`files-sidebar.tsx`) has no header of its own and is a fixed list the way a desktop file
manager's is, not a folder tree, in four sections that fold and stay folded (`files.sidebar.folded`):
**Home** (the dashboard's home and the accounts), **Starred**, **This server** (`/` as *File system*,
then the notable directories) and **Recent**, each row one line and a drop target, with the browsed
folder marked when it is one of them. It does not change as the listing walks into folders — the
walking happens in the listing. `placeSections` in `places-menu.tsx` builds that list once for the
sidebar and for the phone's menu alike, and draws each place as what it is (`PlaceMark`: `/` as the
host's distribution, a home as a folder with a house in it).

The search palette (`quick-open.tsx`) searches *This folder*, *Home* or *Everywhere*. Home is
`homeFor` the folder (`search.ts`): the account home it is inside, else the one account's home on a
one-account server, else the dashboard's own — the same home the strip's house button goes to. It used
to be the dashboard's `$HOME` alone, so on the usual install "From home" searched `/root` while the
operator was browsing `/home/ubuntu`.

Folder navigation uses native browser history (`use-folder-navigation.ts`, `navigation.ts`). Each
visit pushes a `?path=` address, so browser Back/Forward and mouse history buttons traverse folders;
the toolbar and Alt+Left/Right or Cmd+brackets use the same history. The folder and cursor read
the native address together. A paste after Enter or a traversal uses the destination even while
Next is still applying the navigation. The initial home or remembered folder replaces its address
without creating an extra visit. History survives reload, a new visit
after Back drops the forward branch, and exhausted folder history lets browser Back leave Files.
The Parent control, Backspace, Alt+Up and Left in details view use a parent within the server's roots;
Right in details view enters a folder. During loading, the places response supplies the root limits.
The tab remembers up to 40 folder visits: available selections, the active item, view and scroll.
State is saved as interaction happens; a stable history listener restores listing keyboard focus
without stealing focus from a toolbar control. Removed entries cannot remain selected or inspected.

`keyboard.ts` scopes the page and path-bar shortcuts to Files, leaving text fields, composition,
open dialogs/menus/listboxes and the dashboard rail in charge of their own keys. What each key does
on the page is decided in `keymap.ts` (`filesKey`, unit-tested in `keymap.test.js`) from the press
and the page's state, and the page's listener only carries the answer out. F5/Ctrl/Cmd+R
refreshes only the folder; a modified hard refresh keeps the browser's behavior. Ctrl/Cmd+F opens
name search; Ctrl/Cmd+Shift+N creates a folder, Ctrl/Cmd+Shift+. toggles hidden files and Ctrl/Cmd+Space
toggles the active item. Name typing jumps through entries, repeated letters cycle matches, and
tile arrows follow the actual rendered columns. Escape clears the selection/active item before
canceling the internal clipboard. The footer's Files shortcuts control (also `?`) opens
`shortcuts-dialog.tsx`. New keyboard mutation paths invoke the existing guarded operations.

Ctrl/Cmd+C, X and V reach the system clipboard (`os-clipboard.ts`). The keydown handler does not
`preventDefault` them; it marks the shortcut as pending, and the `copy`, `cut` or `paste` event it
causes takes that mark, so only a shortcut the listing owns touches the clipboard and a field keeps its
own text paste. Copy and cut write the paths as `text/plain` (one per line, for a terminal or editor on
the desktop) and as `application/x-just-dashboard-files` JSON, so another dashboard tab can paste them.
A paste is decided by the system clipboard, the newest thing copied: our format pastes those paths
through the guarded copy/move; files (desktop files, a copied picture, a screenshot) upload into the
current folder through the normal upload review; other text uploads as `Pasted text <time>.txt`. A
screenshot's generic `image.png` is renamed `Pasted image <time>.png`. If a pasted folder is unreadable,
Files suggests dragging it into the listing. When the browser sends only `file://` locations, the
warning suggests dragging or using Upload, without displaying the paths or saving them as text.
Chromium reads a file
manager's copied files (`text/uri-list`) as real files on Linux as well as Windows and macOS. The browser cannot place a server file on
the desktop as a file, so copying out of the dashboard gives paths, not contents. A browser that sends no
clipboard event falls back on a zero-delay timer to the in-memory clipboard.

`file-icon.tsx` is the vocabulary (~200 extensions, the files with none — Dockerfile, authorized_keys,
lockfiles — and ~90 folders whose name says what they hold) and draws it itself rather than from an icon
set: a folder is a two-tone folder in its colour (its label from `FolderColourProvider`, else the
chosen global colour, else graphite for build output and installed dependencies, else blue) with a product's Simple Icons mark
(`public/logos/mono/`) or a Heroicons glyph pressed into its face; a file is a page with its corner
folded, the format's own logo on it (`public/logos/`, devicon's language marks among them), and a band
along its foot in the format's colour (`--language-*`, `--tag-*`) carrying the extension where the icon
is large enough. `folder-colour.tsx` is the picker — swatches in the inspector for one folder, a menu
behind the strip's small folder button for all folders — and `file-actions.tsx` offers the individual
choice as a submenu on every folder's menu and on the
background menu for the folder being browsed. The inspector (`preview-panel.tsx`) opens on the thing
large — the picture or video on a stage, or its folder or page — with its name, its extension in the
format's colour, its kind and size, a folder's colour swatches, and its verbs: the one most people
want named and wide (Edit, View, Open folder, or Download for a binary or archive) beside glyphs for
the rest (View, Crop, Download, Checksum). Under that, grouped sections: what is inside (the text
head, the PDF, the archive, a folder's folder and file counts with Measure size and its largest
entries as a `RankList`, each with its share of the folder's total when the walk reached all of it), Details (modified with the date, size with the byte count, lines, language,
owner and group, a link's target), Access (the mode as an owner/group/everyone grid and in one
sentence, `access.ts`), and Location (the path as crumbs to walk up, with Copy path). It describes the
folder being browsed while nothing in it is chosen. `thumbnail.tsx` draws a picture as itself and a video as its first frame on a
row and a tile alike (images lazily, a video only once it scrolls into view, and playing muted under the
pointer on a tile). `file-actions.tsx` declares every verb **once, as data**, and renders it into the
listing's context menu (`ui/context-menu.tsx`, one root over the
listing that reads the row from `data-entry-path`); the space between rows gets the folder's verbs.
What a row's menu offers follows the reader's capabilities (`RowCaps`): the file ones, and the
terminal's for a folder's *Open a shell here*, which an account without it is not offered, on
`/files`, a container's Storage tab and a stack's Files alike (the terminal refuses it anyway).
`dnd.ts` makes folder rows, sidebar places, crumbs and starred folders drop targets for paths dragged from
the listing (Ctrl or Alt copies) and for files from the desktop. The listing itself has no overflow
dots. Right-click, Shift+F10 on an entry's name or touch long-press opens its menu. In the wider
layouts a plain click inspects and a double-click or Enter opens. In the single pane, one tap
opens a folder or makes a file current for Details, in both list and grid. Once a checkbox or a
modifier starts a selection, a plain press toggles an entry, folders included. Checkbox clicks
also establish the Shift-range anchor. `entryPress` in `selection.ts` ignores a second tap on a
folder just unchecked. Back restores the folder's scroll position and selection.
`selection.ts` holds range and rectangle hit testing; `use-marquee.ts` captures background mouse
gestures in scroll-content coordinates, selects intersecting entries in either direction, preserves
the initial selection with Ctrl/Cmd/Shift and scrolls at the listing's edges. Release commits; Escape,
pointer cancellation or loss restores the snapshot; a background click clears. Touch scrolling and
native entry dragging remain available. A drag carries the selected group (or just an unselected
source), draws a compact count preview, fades its sources and highlights accepting folders; a folder
never advertises a drop into itself or its descendants. After a successful move, the inspector clears
an entry moved away (including a descendant of a moved folder); copies and failed moves retain it.
Selection and clipboard actions are animated
foot overlays with reduced-motion support, leaving the listing's layout unchanged. The grid leaves
metadata to the inspector and details view; all tile sizes use compact fixed columns and 4px gaps.
`uploads.tsx` is the queue — one
`XMLHttpRequest` per file for progress, three at a time, folders walked through the entries API so a
dropped folder is its contents rather than an empty file named after it — and `conflict-dialog.tsx`
asks once per operation (replace, keep both, skip) before an upload, move or paste touches a name that
is taken; "keep both" is `photo (2).jpg` for a transfer and `photo copy.jpg` for a duplicate.
`upload-plan.ts` reads every relevant destination folder before creating directories or enqueueing
files, keeps names separately per directory, and reviews nested conflicts by their relative paths.
Existing folders are explicitly approved for merging; the chosen Keep both, Skip or Replace policy
applies to matching files inside each folder. Files or symlinks blocking a directory, directory
replacement by an uploaded file and duplicate incoming targets under Replace are refused before
uploads begin. A Cut paste removes only successfully moved source paths from its clipboard;
cancellation, skipped items and failed moves remain available for another paste. Pure upload
planning is checked by `upload-plan.test.js`; `files-ui.spec.ts` covers the transfer and review flows.
`media-viewer.tsx` is the full-screen look (a `Modal` at `size="full"`): pictures fit or 1:1, video,
audio, PDF through a blob, and the same head or archive listing the inspector shows for anything else;
Space in the listing opens it, the arrows walk the folder's files. Text and image editors open beside
that listing. **Open full editor** transfers the current draft and its opened content/revision
in memory to `/files/editor`, which
shares the same editor controls beside a collapsible `FileTree`, which unfolds the current file's
ancestors. On a phone, Files and Editor switch between the two panes without losing the draft.
Contents are never put in browser storage. Monaco exposes Find, Replace, commands, undo/redo,
formatting, language, indentation, wrap, minimap and font size, with a cursor/UTF-8 size status and a
diff review (`diff.ts`, a prefix/suffix-trimmed LCS capped at a few million cells) drawn by `DiffView`.
Ordinary review compares the draft with the opened version. After a save conflict, **Review current
file** reads the current bytes while retaining the draft, then compares those versions before a
subsequent guarded Save.
Content-search results reveal their matching line. `quick-open.tsx` shares one keyboard palette for
names (Ctrl/Cmd+P) and contents (Ctrl/Cmd+Shift+F), with immediate current-listing name matches,
cancelled stale requests, hidden/case/regex controls, a wider scope and explicit partial/error states.
The palette keeps a fixed viewport-bounded frame, with independently scrolling results and reserved
footer space for partial/unreadable notices. The search input has no active border or outline; the
caret, selected result and keyboard navigation carry its state. Results fade in and out without
resizing the frame; exiting rows immediately become inert and hidden from assistive technology, and
reduced motion shows each state immediately. A failed disk request leaves current-listing matches
available. The listing follows the disk (*Live folders*, below) and refetches
hidden-file flips in place; the parent row is offered only where the parent is inside the roots; a bulk
delete that includes a folder uses ordinary confirmation like a single one. Two layout rules are easy to undo: **the
listing body does not scroll** (a sticky table header sticks to its nearest scrolling ancestor), and
**the sidebar's tree waits for `/files/places`** before mounting, since it caches and would keep showing
the refusal from listing a root it cannot. The image editor commits each operation to a **new canvas**
rather than a live parameter pipeline, with bounded undo/redo, original comparison, zoom, resizing,
rotation, flips and live brightness/contrast/saturation. `react-image-crop` supplies touch and keyboard
crop handles and aspect-ratio constraints; native canvas operations stay local to the browser. Save
bakes live adjustments into PNG/JPEG/WebP, preserving `.jpeg` when applicable. The ordinary upload
route gets `overwrite=true` only for the source path, preserving owner and mode; a copy refuses an
occupied name. Both editors guard closing a dirty sheet. The full workspace guards file changes,
links, unload and cancelable browser-history traversal (see `frontend/shell.md`).

Large listings keep every filename and metadata cell mounted: native find, sorting, filtering, range
selection and select-all still address the complete directory. One shared intersection observer defers
offscreen thumbnails and heavier row controls; keyboard focus keeps its current control mounted.
The row/tile checkbox is a controlled two-state button, while select-all keeps its mixed state.
Overflow menus instantiate on first activation and remain mounted afterwards for focus restoration.
The listing API still returns the complete directory; these rendering savings do not reduce its disk
reads or response bytes.

### Files that know the server

`GET /files/context?path=&hidden=` (`handlers_files_context.go`, mounted by
`mountFilesContextRoutes` in the `/files` read group) says what the folder on screen and each entry
in it is to this server: a Docker volume and the containers using it (at its mountpoint, and a bind
volume at the folder it binds too, which Open in Files opens; a top-level one does not make everything
in it the volume's, `TestContextNamesABindVolumesFolderAsTheVolume`), a container's bind mount, a
Compose project's folder and file, a site's root, configuration and logs, a certificate and its
folder, the backup jobs covering it (or "not backed up" on a folder that matters, which a bind's, a
share's or memory's volume's empty mountpoint is not, `TestContextSaysNotBackedUpOnlyWhereAVolumesFilesAre`), a backup job's
local destination, a Git checkout with its branch and uncommitted count, a deployment's source and
data folders, a database server's data directory and configuration, a unit file, a PM2 app's folder,
script and logs, and the dashboard's own data and install folder.

- **No new probing.** Every source is the reading its own page already makes, held on the server
  map's shelf (`map_sources.go`) under the map's keys, so the two pages share one read:
  `containers`, `volumes`, `projects`, `vhosts`, `certificates`, `backups`, `repositories`, `units`,
  `pm2` (the map's `mapReadProjects`, `mapReadVHosts` and `mapReadBackups` are named so both call
  the same function). Two the map does not draw are held there too: `stacks` (`ListStacks` over
  `JD_COMPOSE_ROOTS`) and `deployFolders` (a deployment's `bind_path` storage and legacy
  `RepoPath`). The databases come from the inventory's kept reduced reading (`keptInventory(false)`,
  no container environment), never waited on. Each source waits at most `contextBudget` (800 ms);
  one still being read when the budget runs out is left out and named in `partial`, which the page
  writes as "Still reading Git". A source that failed (no Docker socket, no proxy on the host) is
  left out without being called partial, so the page never waits on something that will not answer.
- **One place matches.** `internal/filecontext` is pure: the handler turns each reading into
  `Thing`s (a fact and its paths) and `Job`s (sources, excludes), and `Resolve` answers. A new source
  is one more builder in `contextThings`. Matching is on whole segments (`/srv/app` is not inside
  `/srv/app2`); a fact that `inherits` reaches what is inside its path, marked `from` that path and
  said once, at the nearest. Children carry only their own facts plus their coverage where it
  differs from the folder's (their own job, or `backup-excluded`); the page adds the folder's
  inheriting facts itself, which keeps a folder of thousands of entries small on the wire.
- **Resolved paths.** The folder goes through `Resolve` and its entries are read by
  `files.ContextPaths` in one move into the host's mount namespace: a directory read without a
  listing's stats and owner lookups, each symlinked entry resolved through the roots (one pointing
  outside keeps its own path and matches nothing it points at), and every inventory path resolved
  from its nearest existing ancestor. Inventory paths are only compared, never opened. At most 5,000
  entries are matched (`truncated` past that) and 500 links followed.
- **Bounded commands.** The only command is a checkout's `git` summary, for the checkout on screen
  (or the one it is inside) and entries that are checkouts, at most six, each held 15 s on the same
  shelf (`git-summary:<path>`); the repository list itself is held for five minutes.
- **Who sees what.** `contextSourceNeeds` names the capability each source's own page requires
  (every one is `read` today); a fact or a `partial` source the reader could not open is not sent.
  No secret, environment value, bucket or URL is in a fact: a backup says its target's kind.
- **Facts are data.** A fact is a kind, its names, product or image, state, a detail word, count,
  times and the link to the page that owns it; the sentence is the page's
  (`components/files/server-context-words.ts`). The route is read-only and not audited.

On the page, `useServerContextFeed` (called once in `components/files/file-manager.tsx`) asks after the listing is
drawn and again whenever the listing is read again; a failure, a refusal or an answer of another
shape is no facts, and the rows are drawn as they would be without it. `EntryContextPhrase` puts
the most telling own fact after a row's name with its logo (a volume no container uses gives way to a
container's bind of the same folder, so a live folder is never called unused because a bind volume
nobody mounts names it too): it has no intrinsic width (`w-0 grow`),
so it never widens the name column and is the first thing to go when there is no room.
`TileContextMark` is the logo in a tile's top corner with the phrase as its tooltip.
`ServerContextSection` ("On this server") is the details pane's account: own facts, then what the
entry is inside, each a link, with "Not backed up" said there and for the folder on screen, never
on a row. `files-context.spec.ts` checks the phrases, one row height at 1280 and 390, the tiles,
the section's links, the phone pane and a listing drawn when the route fails or never answers;
`server-context-words.test.js` holds the wording.

**Live folders** (`files/watch.go`, `handlers_files_transfer.go`, `components/files/live-folder.ts`).
The folder on screen follows the disk. `GET /files/watch?path=&hidden=` is a read route and a
WebSocket: the folder is resolved and watched *before* the upgrade, so a path the roots refuse is an
ordinary 403. One inotify instance (`WatchHub`) serves every watch, so the per-user instance limit is
spent once; the watch is added inside `hostexec.InHostMounts` (the server's folder, not this
container's) and the descriptor stays valid outside it. Two pages on one folder share its kernel watch,
refcounted by watch descriptor. A watch counts against its session (16) and the total (256); past
either, or on a filesystem inotify cannot report (NFS, CIFS/SMB, FUSE, 9P, proc, sysfs and the like,
by `statfs` magic) or when `inotify_add_watch` answers ENOSPC, the socket opens only to send
`fallback`, and the page polls `GET /files/changes`, a SHA-256 fingerprint of each name's size, times,
mode and owner read without the listing's name lookups, every two seconds, reading the listing again
only when it differs. Each watch has one goroutine that coalesces: a first change waits 150 ms for its
burst, a batch never follows the last sooner than 300 ms, and a batch of more than 200 names (or a
kernel queue overflow) is sent as `resync`, which the page answers with one listing read. A batch
(`changes`) carries the changed names' entries exactly as `List` draws them and the names removed;
`gone` says the folder itself was removed or moved. Dotfiles are left out unless `hidden`, staging
names always. The page lays the batches over the last listing by name (`live-patches.ts`), so a row
nobody changed keeps its object; selection, the inspector (which follows the active entry's
`modified`), a rename dialog, scroll (Chrome's scroll anchoring holds the rows being read) and an open
menu are untouched. The twenty-second listing poll runs only while neither is in effect. The socket
closes when the page leaves or the tab is hidden, which releases the watch; on reconnect the page reads
the listing once. The editor follows its one file (`?name=`, `editor-follow.ts`): with no unsaved edits
it takes the new contents quietly, with unsaved edits it raises the existing `ContentConflict`, and its
own save arriving back is neither. `watch_test.go` and `handlers_files_transfer_test.go` cover create,
remove, rename, growth, coalescing, the limits and fallback, a path outside the roots, release and a
moved folder; `files-transfer.spec.ts` the page.

**Uploads in pieces** (`files/resumable.go`, `components/files/upload-pieces.ts`, and the queue in
`uploads.tsx` that drives it). A
file over 32 MiB goes to `POST /files/pieces` (`file.write`, audited as `file.upload.begin`), which
checks the destination as a one-request upload would and the disk's room for the whole file, and
creates a staging file `.jd-part-<id>` (0600, root's) beside the destination, on its filesystem. Pieces
of 8 MiB (at most 64 MiB) go to `PUT /files/pieces/{id}?offset=`, written at their offset; the session
keeps merged byte ranges, so a repeated piece is harmless, an out-of-order one is kept, and a piece cut
off keeps what arrived: `next` is the first missing byte, where the page carries on. A landed piece is
not audited (a large file is thousands), a refused one is. Each piece reaches the staging file through
its folder found again by path and checked to be the same folder (device and inode) and the same file
with one link, so a moved or swapped folder, a link or a hard link put in the staging name is a
conflict, never a write elsewhere; it is opened with `O_NONBLOCK`, so a pipe put there is a conflict
too rather than a wait for a reader with the session's lock held (which held its listing), and a
cancel removes only a regular file. `POST /files/pieces/{id}/complete` publishes through the code
`UploadChecked` uses, now factored out of it in `staged.go` (`openUploadTarget`, `seal`,
`publishStaged`): the parent pinned through the allowed root, the expected-revision check, the owner
and mode, the no-replace rename or deliberate overwrite, all under the path lock. A refused completion
keeps the staged bytes. `DELETE /files/pieces/{id}` removes them, following the folder held open
since the upload began even if it moved. Sessions belong to the account, are kept as one 0600 JSON
record each in `<JD_DATA_DIR>/file-uploads` (0700, made silently) so a restart or a reloaded page
carries on, are bounded (64 an account, 512 in all), and are removed with their bytes after a day
untouched (an hourly sweep). `GET /files/pieces` lists an account's, which a reloaded page shows as
stopped with Cancel; dropping the same file again (same folder, name, size and the page's key of name,
size and modification time) continues it. Every piece checks the room left against a reserve of two
per cent of the disk, between 64 MiB and 1 GiB, and refuses in words (`507 no_space`). Staging names
are never in a listing, a completion, a find, a search, a watch or a fingerprint (`IsStagingName`).
The page sends pieces one after another, three files at a time; after a dropped piece it waits 1, 2, 4
… 30 seconds, or less when the browser is back online or the tab is in front again, asks where the
upload stands, and carries on; a file can be paused, resumed and cancelled. `resumable_test.go` reuses
`upload_parent_test.go`'s cases (moved parents, outward and inward retargets, a replacement folder,
cleanup) and adds resume at an offset, out-of-order and repeated pieces, overwrite and no-overwrite,
the revision conflict, disk room, a restart and expiry.

**Fetching a link** (`files/fetch.go`). New → *From a link* posts `POST /files/fetch`
(`file.write`, audited as `file.fetch` with the link shown without query, fragment or credentials,
`ShownURL`). The fetch is a job of the server's, not of the request: it carries on when the page goes,
`GET /files/fetches` lists running ones and those finished in the last hour (each marked `mine` for
the account that started it), and `DELETE /files/fetches/{id}` cancels a running one, waiting for it
to clean up, or takes a finished one off the list. Only `http` and `https`, redirects followed up to
ten and each checked to stay on those schemes; the request carries the link and a `User-Agent` and
nothing else: no cookie jar, no dashboard header, no `Accept-Encoding` (the bytes are kept as served).
The name is the response's `Content-Disposition` filename, else the link's last path segment, with any
folder part dropped and unsafe names refused (`SafeName`); a taken name becomes `name (2).ext` rather
than replacing anything. The bytes stage beside the destination like an upload's and publish through
`publishStaged`; a known length is checked against the room first, an unknown one every 16 MiB, and a
download that stops early, sends nothing for a minute, is cancelled or would fill the disk leaves
nothing behind. A panic inside a download fails that fetch like any other error. Four running fetches
an account, eight in all. `fetch_test.go` covers success, a redirect chain, refused schemes, a name with
a path in it, cancel, a connection dropped midway, disk room and no clobber, a panic, and the headers
sent.

## Logs

The host Logs frontend records sources, modes, run handoffs and settled searches in browser history.
Back/Forward restores the question and its in-memory record/following state; match controls and local
read refresh operate in the current pane. [Workspace interactions](../frontend/patterns/keyboard-and-place.md)
defines identity, storage and keyboard rules; discovery, search and stream routes retain their guards.

`logsx` + `handlers_logs.go` were three products wearing one page: the grep box and level chips applied
to *file* tails only, `/logs/search` and `/logs/logrotate` had no caller, export ignored the filter, and
rotated archives were unreachable — so "when did this start" could not be asked past last night's
logrotate run, which is the question that sent people back to ssh and zgrep.

- **One filter, compiled once, applied to every kind.** `logsx.Filter` is the single description of what
  the operator wants; `handleLogStream` turns a file, a container, a PM2 process and the journal into the
  same `logsx.Line` before filtering. A bad regex is refused **before** the socket upgrades, so it is a
  form error rather than a stream that opens and stays empty. `logsx.Collector` does the same for history.
- **A filtered tail opens on n *matches*, not n lines.** `TailLines` scans backwards through the last
  32 MB collecting matches, then follows from the byte the scan stopped at — a byte earlier duplicates a
  line, a byte later loses one. `Prefill` distinguishes "few matches" from "we only looked so far back".
- **Archives are part of the log.** `Archives` orders rotated generations by **mtime**: the two schemes
  count in opposite directions (`syslog.1` is newer than `syslog.2`; `syslog-20240612` is older than
  `-20240613`), so ordering by name reports an incident running backwards. gzip and bzip2 read
  transparently; xz and zstd are skipped rather than offered and then refused.
  Source discovery counts rotations and their bytes for every live file in a directory in one
  archive scan (`countArchives`), using the same suffix checks as `Archives`. `DiscoverFiltered`
  checks the live file and each rotation against the caller's auth policy in that pass. Cancellation
  stops both the walk and the count. A single-source search still reads and orders its own generations.
- **`unknown` is a level.** Most lines carry no level word, so a filter without that chip hid every
  unclassified line — including the continuation lines of the stack trace being hunted.
- **The journal's numbers and a text log's words are one vocabulary** (`LevelFromPriority`).
  `maxJournalPriority` pushes only the *maximum* down to `journalctl -p 0..n`, since the chips are a set
  and `-p` takes a range; the exact test is still done here. A text filter is deliberately **not** pushed
  down — `journalctl -g` needs a PCRE2 build nobody can assume — so the window is widened instead.
- **A tail search reads the journal newest first.** Read in the journal's own order, a window the
  60-second limit cut short lost its newest end — the lines the search was for — and a crash-looping
  unit writes a hundred thousand lines a day. `searchJournalTail` runs `journalctl --reverse`, holds the
  newest 50 000 records, reads anything older forward up to the oldest held (stopping at its cursor),
  and feeds the collector oldest first, since a lens and a record are only readable in that order. When
  the newest end took so long that the rest cannot fit in the time left, the rest is not started and
  the answer is one stretch up to the window's end, marked incomplete. `order=asc` keeps the forward
  read. A container's window goes to Docker as RFC 3339 with nanoseconds: in whole seconds an `until`
  was cut back to the start of its second, and "the minute before the crash" lost the crash line. The
  journal's goes to `journalctl` to the microsecond and spelled `… UTC` (`journalTimeSpec`): it runs on
  the host, reads a stamp with no zone in the host's local time, and moved every window by the host's
  offset — leaving a hole before the newest records a tail search held.
- **Nothing is offered that cannot be opened**: `Discover` runs `Allow` over the well-known paths, or an
  install that narrowed `JD_LOG_ROOTS` gets a rail of files that refuse to open. Source kinds that cannot
  be queried return an explanation in `missing`; an installed PM2 with no managed processes reports that
  empty state explicitly rather than disappearing from the rail. `/logs/sources` does not list the
  journal's readings by program (`journal-id:sshd,…`, `journal-id:CRON,crond`, `kernel:`): any host with
  a journal can open them, so the rail adds them client-side (`railSources` in `source-rail.tsx`) where
  no listed file already holds the same lines. `GET /logs/source` describes one source and answers under
  the id it was asked by — `file:<path>` stays `file:<path>`, a container asked by name keeps its name.
- **Retention is a verdict, not a rule list.** `MatchRetention` finds the file no rule governs — precisely
  the entry a rule list cannot show. Two parser details, both found against a real host: a stanza's paths
  may be listed **one per line before the brace** (exactly how Debian ships rsyslog's, so reading only the
  brace line reported syslog, auth.log and kern.log as governed by nothing), and the globals at the top of
  `logrotate.conf` sit at the same indentation and must not be mistaken for paths. A rule that has not run
  in a fortnight is a warning — that is the failure this panel is for.
- **Parsing performance is the difference between usable and not** (a five-file auth.log scan: 19 s → 2 s):
  a word scan with a map lookup (`detectLevel`) instead of a regex, timestamp layouts chosen from the
  first byte rather than tried in turn, and case-insensitive substring folding in place. The ISO timestamp
  is read as a **token**, not a fixed width — slicing 25 characters chopped the zone off
  `2026-08-28T23:03:24.804642+02:00` and filed the line an hour wrong outside UTC. `Filter.Highlights`
  returns **UTF-16** offsets, because Go counts bytes and the browser slices by code unit.
- **A lens is what the dashboard knows about one kind of log** (`lens.go`, one `lens_<id>.go` each):
  how Postgres spells a failed login, what nginx means by `*42 upstream timed out`, which sshd line is a
  scanner. Its `Reader` runs on every line **after `ParseLine` and before any filter test** and names
  what the line records (`Line.Event`) and the values in it (`Line.Attrs`), so the live tail, the
  history, the histogram, the facets and the export agree — they all read the line through the same
  lens before anything judges it. Twenty-one are registered: `postgres`, `mysql`, `redis`, `mongodb`,
  `clickhouse`, `mssql`; `http-access`, `nginx-error`, `nginx` (a container's access and error lines by
  shape) and `caddy`; `auth`, `firewall`, `kernel`, `fail2ban`, `systemd`, `cron`, `certbot`,
  `packages`; `app` and `pm2` for application output (requests, exceptions with their stack frames,
  starts, and the failures deployments die of); and `syslog`, a composite that hands each line to the
  lens its program has (`ProgramLens`, one table for the composite and the journal alike) and records
  which on the line (`Line.Lens`). Readers are single-pass and forward-only — a value is carried onto
  later lines, an emitted line is never edited — allocate attrs only for a line they recognise, and gate
  every expression behind a cheap prefix or substring test: the budget is twice the no-lens search, and
  `BenchmarkSearchLens` measures the shipped lenses against it over a million mixed lines (the worst was
  about 1.6× when they landed). Parsing lives only here; the browser reads `event`/`attrs` off the
  wire and never re-derives them. Where a lens read a prefix into the line's time, level and attrs it
  marks where the message starts (`Line.Body`, `SetBody`, counted in UTF-16 units like the match
  ranges): Postgres past its pid, `user@db` and severity (a `DETAIL` from its severity word, so it still
  says what it is), MySQL past its thread, label, code and subsystem, Redis past its pid, role and level
  character. A lens reading a copy of the message (syslog's envelope, jsonlog) leaves it unset. The
  database lenses keep a statement's time apart from everything else timed: Postgres's session length is
  `session_ms` and a lock wait `wait_ms`, so `duration_ms` — the measure Insights ranks as statement time
  — is statements alone. **Level precedence** is a lens's `SetLevel`
  (the format's own severity token, or a status or crash rule), then a JSON or logfmt level key, then the
  journal's priority, then the word scan — which files, Docker and PM2 get and journal lines never do.
- **A record is kept or dropped whole.** A Postgres `ERROR` is followed by its `DETAIL` and `STATEMENT`,
  a Java exception by forty frames; judged line by line, a search for "deadlock" matched the ERROR and
  lost the DETAIL naming the processes, and a level filter dropped the STATEMENT, which has no level of
  its own. A lens marks such lines `Cont`, and `Stream` (`stream.go`) gives each the verdict of the head
  it follows: kept iff its head was, drawn in its head's level, never counted in `matched`, the
  histogram, the facets or the measure. Every reader runs the same four steps — `Skip` before parsing,
  `ParseLine`, `Read`, `Keep` — and the text pre-reject may skip a line only while no lens reads the
  stream and no kept record is open: a lens carries values forward (a transaction's Start-Date onto its
  Upgrade line, a connection's address onto the FATAL that ends it), so a line it never saw would read
  one way with a query and another without, and lose the stamp that keeps it out of a window. The gate resets per file and per stream, and a continuation line at the top of a window, whose
  head nobody saw, stands on its own. Docker's and the journal's own stamps are re-applied after the
  reader, so no lens can move a line in time.
- **Detection runs in the handlers, never in the search or the tail** (`DetectLens`), so those read
  `Filter.Lens` and nothing else and the package's own tests still describe what they always did. A file
  by its directory or basename, never a substring of the name (`/var/log/postgresql/` is Postgres,
  `auth.log`/`secure` auth, `ufw.log` firewall; `/var/log/myapp/cronjobs.log` is an application's); a
  container by its image's last path segment, where a list that reports the image as a bare
  `sha256:`/hex id is looked up through inspect's `Config.Image` and kept per image id
  (`Server.logImageRefs`) — a Postgres container read as an application is the first thing a database
  page would get wrong; a unit by its own name — an unknown one as an application, but a known system
  daemon (`tailscaled`, `NetworkManager`, `dnsmasq`, `unbound`, `named`, `docker`, `containerd`, and the
  `systemd-`, `wg-quick@`, `openvpn@` families) as `systemd`, since reading resolved or WireGuard through
  the HTTP lens offered 5xx and exceptions it never writes; a MySQL or MariaDB slow or general query log
  (`IsQueryLog`: "slow" or "general" in its basename) as an application rather than the error lens its
  directory would give, which cannot parse a slow log; a `journal-id:` source by its first identifier; the whole
  journal as `syslog`; PM2 as `pm2`; a stack container by container. `lens=<id>` forces one, `lens=none`
  reads no lens, and an unknown id is a 400 from `NewFilter`, before a socket upgrades.
- **A field predicate narrows by what was read out of a line, not by its text** (`predicate.go`):
  `f=user:postgres` finds the lines where postgres is the user, where a search for "postgres" also finds
  the database, the path and the comment. `f=<key>:<value>` repeats, at most 32, each value at most 256
  bytes, split at the **first** colon (`client:2001:db8::1` is an address); keys are
  `[A-Za-z0-9_.@-]{1,64}` and resolve through `Line.Value` — `event`, `stream`, `source`, then the attrs,
  then a structured line's fields. `level` is not a key: the level chips are. A bare value is exact and
  case-insensitive, `=lit` is the escape for a literal that starts with an operator, `!lit` not equal,
  `*` present, `!*` absent, `~sub`/`!~sub` substring and not, `>n` `>=n` `<n` `<=n` numeric (a
  non-numeric value never matches; a non-finite bound is refused). A line without the key satisfies only
  the negations — hiding the lines where user is postgres keeps the ones with no user — and the virtual
  `pattern` (below) is a key too, so a pattern pressed in Insights narrows. Within one key the exact and
  substring forms are alternatives and the negations and comparisons constraints on them —
  "status ≥ 500 and not 503" is the range meant — and different keys AND. `Match` is text, level and
  fields; the sites that test the text before parsing call `MatchParsed`. A predicate-only filter is not
  `Empty()`, so it takes the filtered prefill and `meta.filtered` is true. The browser evaluates the same
  grammar over a live tail (`matchFields` in `lib/log/filter.ts`), and `testdata/predicates.json` is the
  one set of vectors both are held to.
- **A search can answer "who" as well as "which lines"** (`facets.go`), counted in the same pass that
  collects the matches, from the same lens reading, so a bar in Insights and the lines under it cannot
  disagree. `facets=` (≤ 12 keys: any field key, `level`, and the virtual `pattern` — the message with its
  digits, hex, addresses, UUIDs and quoted strings replaced by `<*>`, computed only when asked) returns
  each key's top `facetLimit` values (12, at most 50) with their error count, first and last stamp,
  `distinct`, `other` and `missing`; past 20 000 distinct values or 4 MB of value bytes per key the rest
  folds into `other` and `distinctCapped` says the ranking is approximate. `measure=<key>` adds `sum` and
  `max` per value and the key's p50–p99, max and mean from a fixed-seed reservoir of 100 000, so asking
  twice gives one answer; `sample=` keeps the last value of up to three keys beside each value of the
  first facet (the statement beside its fingerprint, the usernames an attacking address tried).
  `histogramBy=<key>` splits the columns by a key's values instead of by level — interned to 64 during
  the scan, the top eight kept, the rest `*` — and `histogramValues=` pins exact series, which is what a
  page's readings ask. Readings ask about the last hour on every page load, so a search with `since` on
  a live uncompressed file first bisects on line stamps (`since.go`: at most 16 probes of 64 KB, from
  2 MB up, backing off to the start whenever stamps are missing or run backwards) and skips an archive
  whose mtime is older than the window.
- **The journal's lines carry what the manager knew** (`journalLine`, `procs.ParseJournalLine`). The
  manager's "Started …" and "Failed with result 'exit-code'" are written by PID 1, so their
  `_SYSTEMD_UNIT` is `init.scope`; the unit and the run they are about are in `UNIT` and
  `INVOCATION_ID`. The kept attrs are `unit` (`UNIT` ‖ `USER_UNIT` ‖ `_SYSTEMD_UNIT`), `program`, `pid`,
  `invocation` — the named unit's run for a manager line, preferred over the writer's own, or every run
  of a user unit folds into `user@1000.service`'s one — `message_id`, `result`, `exit_code` and
  `exit_status`. `MESSAGE` goes through `ParseLine`. One journalctl run holds two kinds of line, so
  `journalRoute` hands the manager's to the `systemd` lens and, where the lens was detected rather than
  forced, every other program's to its own (`ssh.service`'s lines come from `sshd-session`); a forced
  `systemd` lens leaves other programs' lines unnamed. With a lens reading, `-p` is never pushed below
  6 — a lens raises lines a program filed at info, and Postgres writes its FATAL to stderr — and a
  predicate or that clamp widens a tail's `-n` twenty-five times, as a text filter does.
- **Three kinds of source were added.** `stack:<project>` (`handlers_logs_stack.go`, a compose project
  name) is every container of the project from `ListContainers(all)` — replicas and exited ones, whose
  history is the stack's too — merged by Docker's stamps, each line's `source` the service and its attrs
  carrying `service` and the short `container`, each container read through its own lens with its own
  record gate. The tail opens on each container's last n merged by stamp and then follows each running
  one from its own newest stamp (the newest, not the last read: stdout and stderr arrive through two
  pipes, out of order). Docker ends a follow when its container stops, and restarts, crash loops and
  redeploys are stops while the rest of the stack runs on, so every `stackRejoin` (2 s) the project's
  containers are listed again and one that runs and is not followed is — the same container from its own
  newest line, a redeploy's replacement from the newest line its service sent, one stopped when the
  socket opened from then; the socket sends `eof` once nothing in the stack runs. History and export
  merge into one collector, so a stack's search has one limit, one histogram and one set of facets.
  `stack:<project>/<service>` (0.9.22; the service any name compose accepts, `ValidComposeService`) is the same narrowed
  to one service's containers — its replicas, and the one a redeploy left exited beside its
  replacement — for search, tail, export and `/logs/source` (labelled by the service, detailed as
  "<project> · n containers", its lens the one those containers share), and 404 when no container
  runs it. A container's output goes with the container: one compose removed on a recreate is not in
  any later search. Every line of a stack's container carries its service, so a search or tail whose
  `service` field chips rule a container out (`Filter.Admits`) does not read that container's log at
  all. `journal-id:<ident>[,<ident>…]` is `journalctl -t` per
  identifier (1–16, each `procs.ValidateName`'d) and `kernel:` is `journalctl -k`; both are followable and
  searchable like `journal:`. `/logs/sources` lists one stack per compose project with its `images` and
  a status; `Source` and `LogJournalUnit` carry `lens`. `GET /logs/source?source=<id>` describes one
  source — its lens, path, size, modified, archives, archive bytes and status — for a page that embeds
  one log and should not walk every root and ask Docker, PM2 and systemd about everything else; it has
  `/logs/sources`' capability and answers 404 for a file that is not there and 400 for one outside the
  roots. For the whole journal (`journal:`) it also carries `size`, what `journalctl --disk-usage`
  reports, and `oldest`, when the first record still kept was written (`procs.ReadJournalFacts`: the
  first line `journalctl --output=json` prints, after which the command is stopped; both within six
  seconds, and either left out where journalctl would not say). A unit's journal carries neither, and
  `/logs/sources` asks for neither. The stream's `meta` carries the lens, and `eof` is a frame.
- **Auth data is `system.admin`'s** (`logTargetFor`). Every `/logs` route that reads a source — the
  stream, the search, the export, the retention verdict and `/logs/source` — parses the id through it,
  so there is no second door to the same lines. It refuses, with a 403 for anyone else, `auth.log` and
  `secure` (with their numbered generations, `auth.log.1` and `secure-20240612`, and any file resolving
  to one of them), systemd-logind, the SSH sockets, the `ssh`/`sshd` units and their `ssh@`/`sshd@` instances, and a `journal-id:` naming
  `sshd`, `sshd-session`, `sshd-auth`, `sudo`, `su`, `login` or `systemd-logind`; `/logs/sources` leaves
  those files and units out for a non-admin, so nothing is offered that cannot be opened. A file is also
  gated when one of its rotated generations resolves to auth data, since a search with archives reads
  them, and so is a PM2 process whose out or error file does: its owner names them. Whatever the gate,
  a generation is read only when it resolves inside the roots itself (`searchPaths` runs `Allow` on
  each), since a name beside the live file can be a link to anywhere. The reason is
  `/logins/failed`'s: "Invalid user <what was typed>" is sometimes a password typed into the username
  prompt, and a sudo line carries the command that was run. **The whole journal (`journal:`) stays
  readable at `read`**, as it was before the gate existed — narrowing it to sshd is what is gated — and
  that is a known gap rather than a boundary. `TestAuthLogsNeedAnAdministrator` pins each door.

Frontend `components/logs/`: the page is a workbench like the terminal — one frame, the source rail
(`source-rail.tsx`, hideable and resizable, remembered through `view-state` and `panel-size`) beside
`log-workspace.tsx`, a hairline between them. Below `md` a switcher under the title moves between two
full-height panes, **Log** and **Sources** (`components/phone-panes.tsx`). In **Log**, the source
name opens its details and Export stays in reach. A mode picker beside the time window holds
every view. Search stays visible and **Filters** counts the active choices and opens a sheet for
levels, lens shortcuts, fields, the journal unit and search options. In a short window the
same bar gives the whole frame to the selected pane, including at increased text sizes.
Open the source name for its full facts. A request record keeps its chart in Insights and
offers it from the filters when the chart would crowd out the rows. From `md` to `lg` with
enough height the rail stacks over the lines and the page scrolls.

From `md` up, the chosen source sits above the frame as on a deployment's Logs page.
`SourceIdentity` in `source-facts.tsx` follows the Overview's `IdentityHeader` shape. It shows the
product, name, kind, state, path, size and rotated set, with Export and the shortcuts key at the
end. A request record uses `RecordIdentity`. The lens row's chips hold the readings as counts,
so the console keeps the height. The workspace has at most three rows above the lines.
The first is a strip of `ViewTabs` buttons with `aria-pressed`. On `/logs` the rail
toggle precedes **Stream**, **History**, **Insights** and the source's own views. A service page
calls the first view **Live**. Its strip starts with the source's name and `SourceFacts`, which
adapt to the strip's width, and ends with the page's actions, including Export as an `IconAction`.
The modes scroll together beside those actions when the name needs its own line.

`filter-bar.tsx` puts the search field, journal unit, time window and **Options** on one row.
The field measures its available text area and uses **Filter entries** or **Search logs** when
the longer hint would clip. The full hint remains its accessible description. The field holds
the `.*` (regular expression) and `Aa` (match case) switches and, in History and Insights, Search.
When space is tight, the switches move into **Options** or the **Filters** sheet.
The **Options** popover counts active choices for the exclusion, lines around
each match, **Read as** (Auto with the detected lens, each lens or None), rotated files and This
boot only. The window (`time-window.tsx`) shows **Latest lines** with a clock on the stream,
or the chosen preset or span. Its popover offers the live tail where available, six presets and
two times with one Apply. Choosing a preset or a span on the stream opens History for that window.
`lens-bar.tsx` gathers the filters in one row. It shows active Options as chips that clear them
(hiding "…", ±N lines, with rotated files, this boot, read as
…), the field predicates and the lens's defaults, the **level chips** with their counts (an error or
critical count red, a warning amber), Fields, the quick views and the readings, and **Clear filters** at
its end outside the scroll whenever anything narrows the lines. A field chip with one exact value draws
it as what it is (`FieldMark` and `FieldValue`: an address with its network, a user in its hue), and a
duration or size bound says its figure (`duration ≥ 1.84s`), as the request record's chips do. The level
chips are only the levels the reading on screen holds and any the reader chose (`presentLevels`), as the
record's class chips are; a log whose lines carry no level at all gets none, since a chip for "other"
narrows nothing there. Their counts are of the lines the filter lets through, so choosing one leaves it,
and the chosen chip is the way back. The levels used to sit on the strip above
the lines with the chart between the two rows, so the narrowings were in two places. The histogram sits
over History's lines. On phones the logs page and stack logs fold it under **Timeline** and wrap
lines by default unless the reader has chosen a **Wrap** setting. The strip above the lines shows
History's matches, scanned lines and time, or the stream's state. A stream shows **Connecting**
until the open socket receives metadata or lines. Only a running, unpaused stream shows **Live**
and the last minute's pace (`live-pulse.tsx`, thirty two-second columns by each line's own timestamp,
errors red at their tops, "N a minute"). A footer carries the counts, the search's notes and the
retention verdict. One filter, because "these errors are scrolling past, when did they start" is
one thought. The stream applies it as you type, restarting the socket after a debounce so the
prefill matches. History re-runs when a chip, a field, the lens or the regex switch changes.
Search text waits for Enter because a full scan can read gigabytes per keystroke. A `key:value`
word typed in the box, for a key the lens reads, becomes a field chip on Enter (`12:30` stays text). `/`
focuses the filter of the pane last pressed or focused.

A dropped connection retries automatically. A reconnect to the same query skips lines already
seen in the replay. An `eof` frame stops retries. Even if paused, `tailBuffer` appends the held lines once.
The console keeps the output, shows **Stopped** and replaces Pause or Resume with **Reconnect**.

`log-console.tsx` draws each line as columns — a level edge, the line number, the time (`lib/log/view.ts`:
off, clock, date, UTC, or the delta since the line above), then the **event word the lens named** in the
level's column (`eventMeta` in `lib/log/lenses.ts`: "auth failed" says more than "err"), sized by
`eventColumnFor` to the longest word on screen within 6–17 characters, or the level's word where no line
names an event (`LEVEL_MARK` in `lib/log/filter.ts`, `LEVEL_WORD` in `log-text.tsx`); with Colour on, up
to three of the lens's columns for values its text buries (a Postgres line's duration, user and
database, drawn by `field-value.tsx`), shown only while some line on screen has one and only from 900 px
of the console's own width — one drawn as its text (an upstream, a jail, a namespace) as wide as its
longest value on screen within 6–24 characters (`columnWidthFor`), an address, a duration or a status by
its kind; the journal unit or a stack's service in its lane's hue; then the message
drawn by its shapes: `lib/log/tokens.ts` cuts the text into spans (time, host, program, pid, level, key,
string, number, address, URL, path, method, status, id, failure and success words) over the original
string, so the server's match ranges still intersect them, and `log-text.tsx` colours them from one map
(design-system §14). In a narrow pane the message moves to a line of its own under the event word and
the lane rather than starting past the edge. While the time column is on, the line's own leading
timestamp is not drawn, and neither is a syslog hostname that is this host's, and a line whose lens
marked its `body` is drawn from there — the prefix it skips is the columns and the event word beside it;
a search hit inside the prefix draws the whole line. A record's continuation lines draw no time of their
own. Error and critical rows are
washed, warnings too; `stderr` is a muted mark, not a verdict, since Postgres writes everything there,
and it is not drawn on a line the lens read (`body`) or a record's continuation lines. A
line the server parsed as structured (`message` and `fields` on the wire) is drawn as its message and
fields in logfmt order, most telling field first — except in a History result, whose match ranges are
over the raw JSON. A record's continuation lines stay under their head, three inline and the rest behind
an "N more lines" fold that a search hit inside forces open; a run's start (`divider`: a unit started,
an application came up) draws a rule across the pane of one service's stream — a container, a process,
a stack, an application's file, a unit's journal (`oneService`) — and never across a whole host's, where
it ruled off every timer that fired. On the stream, consecutive repeats — same source, level, event and
words, the leading time aside — are one row with `×N` (the Repeats toggle), keeping the first line's key
so an opened row stays open as the run grows.
Tokens are cached by text, because a server's log repeats itself, and each row is memoised and keyed by
its arrival (`lib/log/line-key.ts`, a `WeakMap` sequence on the line object) rather than its buffer
position, because the live tail appends and trims: evicting old lines at the 4,000-line cap reuses the
retained rows and keeps the opened line attached to its text, the weak keys hold no evicted history, and
identical messages from separate arrivals keep separate keys. A "Colour" toggle, persisted with Wrap, Time and Repeats in `lib/log/view.ts`, shows every line exactly as
written. Those four are one group with one edge, each a segment filled while it is on, their words
shown from a 48rem console; Pause, Copy and Clear after it are glyphs with no ground of their own,
where a row of loose buttons, some on a ground and some not, read as four kinds of control. Below a
console width of 28rem the group is one **View** menu. In the phone's **Log** pane, **View**
also holds **Copy all lines** and, on the stream, **Clear lines**. Pause and the search arrows
stay on the strip. A press on a line opens it **in place** only when nothing is selected, so a
drag still copies. `line-detail.tsx` follows the request row's shape with the event as its title,
its values as facts, each with "Only lines where …" and "Hide lines where …", the raw text in a `Well` (indented
when it is JSON), and "Lines around this", two searches either side of the line's instant with nothing
narrowing them, fetched only on the press. `j`/`k` walk the lines and Enter opens one while the
console (`aria-label="Log lines"`) has focus. The source rail draws each source as its product (a
container as its image, nginx, PM2, the system files as the host's distribution, a lens's product where
it names one). The console uses `content-visibility` rather than a virtualiser: off-screen rows skip
layout while the scrollbar stays honest, wrapped rows keep real heights, and the browser's own find
still works. The level chips carry the counts and share their swatches (`LEVEL_DOT`) with the
level column and the histogram; info is the chart blue rather than ink, because a quiet log is nearly
all info and an ink histogram of a healthy day was a grey wall. **Pausing holds incoming lines instead of dropping them**, a new
question's opening window included — the empty pane then says how many are held and offers Resume,
rather than that nothing matches.
`histogram.tsx` is matches over time by level, or by the key a search split them by (a status class in
its family's colour, events by their tone); a press on a column narrows the window to it and a drag
across several to the span. At rest its head names the busiest column; under the pointer it reads the
column out by series, in their colours.

**A lens's presentation is data** (`lib/log/lenses.ts`, types only from `lib/log/fields.ts`, which names
each attr's label and kind): per lens, its event labels and tones (`mark: false` for the high-volume
neutral ones — a request, a connection — which keep the level word; `divider` for a run's start:
systemd's `started` and an application's `startup`; a hint under 25 characters),
its **quick views** (a question as fields and levels: Postgres's Slow, Auth, Locks, Maintenance), its
**readings** (figures over the lens's window), its **groups** (a key ranked under the group's own
predicates, with a sample and a measure: slow statements by their shape with the query beside it,
attackers by address with the usernames they tried), its facets, measure, columns and **defaults** (the
auth log's scans hidden), applied on first open as chips the reader can press away. `lib/log/lenses.test.js`
reads the Go golden (`testdata/lenses.golden.json`) and holds the registry to what the parsers emit, both
ways. `lens-bar.tsx` scrolls sideways on the strip and wraps in the phone's **Filters** sheet.
Active filters come first as chips that clear on a press. **Fields** opens a popover of each
facet's top values (a press includes, an icon excludes). Quick views follow, with counts from
History's facets or the lines in the stream. A view that a reading already answers (`answered`) carries
no duplicate count. A unit's journal adds systemd's Failures to its own lens's views,
since most of a failing unit's journal is the manager's lines about it. Applying a view replaces the
question's fields and levels; pressing it again lets them go. A lens whose defaults are levels alone
(ClickHouse's "Info and above") shows them as the defaults chip too, and they go with it when the pane
moves to a source in another lens, unless the reader changed them. `insights.tsx` is **Insights**, any lens's version of the request log's: one overview search
(`facets`, the measure, `histogramBy=event`) and one per group, in parallel, over the window and the
filter on screen, drawn the way the request record's Insights is: the events over time under a block's
head, the measure's figures where it is milliseconds, a `RankList` per key — the value as what it is, its
lines and its share of the window, a press narrows and stays — with one `SplitBar` over a key every line
has one of (the levels, the events, a status class) in the chart's colours, then the groups and
the log's patterns. `InsightRanking` keeps them in the server's order. One or two rows and
narrow columns use `RankList`. A wider column compares three or more in a table.
The row filters the group or opens the pattern in History. A separate button in the
ranked list shows the full text, samples, dates and available figures without applying the filter.
A level list of one level is left out, and so is a level list that would be the only
list. The readings, the chart's legend and the level chips already count them. A new question keeps the
last answer on screen, dimmed and `aria-busy`, until the new one lands, and nothing remounts; an answer
is never held over a change of source.
`lens-readings.tsx` is the readings: those on one key share a search, those on levels another, and a
distinct count asks on its own (`lib/log/insights.ts`), read again each minute over the lens's window
and independent of the filter on screen and of the view, so they hold still while the reader moves
between the stream, History and Insights. `LensReadingLine` animates the figure with `NumberTicker`.

Insights computes its own readings for the chosen window. `Readings` in `insights.tsx` shows
matched lines, errors, warnings, the busiest minute and, where available, the number of distinct
addresses and the busiest one. Press Errors or Warnings to narrow the levels. The peak rate
includes its time. A positive peak under one line per minute reads `<1/min`. Only a completed
empty search confirms zero. A log without timestamps says why it has no busiest minute.
These figures use
`ReadingLine` (a row of `StatTile`s until 14 Dec 2026, #724). The full chart follows the readings
and a measure's p95 appears with its figures below it. The database Logs page passes
`insightTiles={false}` through `ServiceLogs` to open Insights directly on the chart.

A page with its own readings hands the results of `useLensReadings` to the pane (`answeredBy`).
`only` limits which readings are queried. On SSH and fail2ban, `DayCounts` shows the **Last 24
hours** counts as one group of labels and figures. A dash means unavailable and zero means
no matches. Selecting a count opens the matching log lines. On SSH a second press clears it.

**`service-logs.tsx` is the one thing a page that shows a service's log embeds** — a database's server
log, a container's output, a site's access log, a unit's journal — so no page sends the reader to
`/logs`. The page hands over its sources (a picker appears for several), the lens where it knows better
than detection, its own views (`ServiceLogsView`: a database's Queries, a container's Events, a unit's
Runs, each handed a context with the source, the filter and `openHistory` — History on a stretch of
time, on another of the page's sources if it names one, narrowed if asked; or a function of the source
on screen, so a pane mixing a unit and a container gives each its own, `kindViews` in `kind-views.ts`
being Events for `docker:` and `stack:` and Runs for a unit's journal), a `window` to open History on (a crash
window, a request's moment, narrowed where the page knows how) and `onLeaveWindow` for when the reader
moves off it, an `ask` for a reading pressed on the page, an `initialRange`, `readings`
(`true` for reading lines from `sm` up, `"chips"` for the counts on the lens row's chips), and `layout="sheet"`
for a detail sheet. It merges `GET /logs/source` under what the page said — a page that answers `{}`,
or a server without the route, loses the facts and nothing else; `described` skips the second read for a
source the page already asked about; a 403 is a refusal said as the server's sentence, with no socket
and no search — keeps its state for the tab under the page's `storageKey` (never `logs.*`, which is the
host page's) or in React state without one, opens an emptied file with its rotated set, clears the
fields when the source's lens changes, keeps a **Read as** on the source it was chosen on, and issues
no search on mount but History's own run.
**Each page's pane offers the logs that belong to it**, from what the page already knows, rather than
the one file it was built with. The proxy overview's engine log keeps host Caddy's journal beside an
ingress container and offers `/var/log/caddy/access.log` once it is found there; a site's page adds the
application its upstream reaches (the container or unit holding the socket, `upstreamLogSources` in
`site-log-plan.ts`) and nginx's shared access log when the site writes to it; a deployment's Output ends
on the proxy that answers for it — the Caddy ingress narrowed to the project's hostnames, or the nginx
site's error log (`proxyOutput` in `deploy/logs-model.ts`, `?service=proxy`); a container's page adds its
compose stack and `docker.service`. Three Network pages gained a pane at their end: **DNS log**
(`systemd-resolved`, a host dnsmasq, unbound or named, and every resolver, adblocker and provisioned DNS
container the page lists — `network/dns/log-sources.ts`), **VPN log** (each systemd-managed
`wg-quick@<iface>`, `tailscaled`, a Headscale container — `network/vpn/log-sources.ts`) and **Link log**
on Interfaces (the kernel ring through the kernel lens, beside whichever of `systemd-networkd` and
`NetworkManager` is not inactive — `network/interfaces/log-sources.ts`). Each derivation is a pure
function with its own `bun test`.

`service-views.tsx` is where a source's page views are defined once, for the owning page and `/logs`
alike: `docker:` and `stack:` get Events, a unit's journal Runs, a container or a host log that is a saved
connection's server Queries (a container through `/databases/fleet`, a file or unit by asking each of
the host's connections of that engine for its log sources), and an nginx site's access or error log
Requests.

In Runs, the count on a folded row opens the latest 50 matching invocations in a bounded
popover and says how many came earlier. Each invocation opens its own lines in History.
**Back to Runs** restores the group, scroll position and keyboard focus on the invocation.
The place is kept in memory for the page and source. On `/logs`, the return follows the
same browser history entry as the original question.

The Requests and Queries readers share `components/logs/inspection.tsx`. A selected record
opens beside the list when there is room or occupies the pane with a Back control. Arrow keys
walk the current results. Escape and the visible Back control return focus to the row.
Supported phone Back does the same while the inspector replaces the list. A record that falls out of the
window stays readable without neighbours. A trip into History remembers the selected key,
scroll offsets and action in memory for the return to that source.

The page (`app/(dashboard)/logs/page.tsx`) is every service page's reading in one place. The rail groups
sources as System, the Systemd journal (with the journal's readings by program: SSH log for an
administrator, Kernel ring, Cron — each only where no file holds the same lines), Containers, **Stacks**,
**Requests** (`request-records.tsx`: each deployment whose route has a record, from `/deploy/traffic`,
and each nginx site with an access log of its own, from the vhost listing, read in the workspace column
through the same `RequestsWorkspace` their own pages use, under the question those pages keep), the web
server, PM2 and applications. A visit with nothing chosen opens syslog (or messages, or the journal),
because nine times out of ten the answer is there. A source switch that changes the lens drops the
fields and applies the new lens's defaults, and what a view or a request opens — "the server log around
this statement", a failed request's error log — lands here, on History around the moment.

The address carries `source`, `mode` (`live`, `search`, `insights` or a view's id), `q`, `unit`, `since`,
`until`, `f` (repeated), `levels`, and `lens` only when the reader forced one; a request record is
`?requests=deploy:<id>` or `site:<name>`, with `mode=insights` for its Insights and the request query in
the request log's own words. Time bounds must be explicit ISO instants with a timezone; they select
History and remain exact through search and reload, including during a repeated daylight-saving hour.
The controls display browser-local time without replacing the original instants. Invalid/reversed link
bounds require choosing a new window before any search. Field predicates and levels a link carries that
the server would refuse are dropped in the browser rather than sent. An explicitly requested source
that discovery does not list under that id is asked about on its own through `GET /logs/source`, which
parses it and applies the administrator gate exactly as reading it does: a page's log card can name a
container by its name where `/logs/sources` lists its id, or the kernel ring that the rail leaves out
beside a `kern.log`. Only a source that answer cannot describe stays unavailable, never swapped for
another; only an unselected visit defaults. Rescan or choosing a source provides recovery. The old `components/log-viewer.tsx` and `lib/log-format.ts` are gone with their last
callers.

Published port conflicts during container creation and Compose startup trigger bounded retries with
available concrete host ports. Existing port owners stay running; bind addresses, protocols, container
ports and unpublished services keep their meaning. `CreateResult.ports` reports actual bindings and is
included in the create audit. Compose keeps generated bindings in `.just-dashboard-ports.yml` (deployment
releases use `<release override>.ports.yml`), invalidating them when source ports change. This file has
mode 0600, contains no resolved environment values, and uses Compose 2.24.4+ `!override` semantics.
Direct host-network applications still require application-specific port configuration.

Compose checks whether saved automatic port mappings still match the source using a pure fingerprint of
network mode and port fields. This check does not bind sockets, so stopping a stack does not depend on
its former listening interfaces still being available. Environment and image edits do not invalidate
saved port choices.

Container recreation parks the inspected container under a random name using Docker's atomic rename.
A parking-name conflict is retried without deleting its occupant. All subsequent mutations use the
inspected container ID. If replacement fails, only the returned candidate ID is cleaned up, then the
original name and running state are restored with a cancellation-independent cleanup timeout. Cleanup
failures report the retained original's parking name.

PM2 discovery cannot expand log roots. Its file paths must pass the configured `JD_LOG_ROOTS` check,
including symlink resolution; custom PM2 log directories require explicit administrator configuration.

## Network configuration

`GET /docker/networks/{id}/raw` (`handleNetworkRaw`, `dockerx.NetworkRaw`) is a network's escape
hatch, as `/docker/containers/{id}/raw` is a container's: the Engine's inspect document as a map, so a
field this dashboard has no type for (Engine 28's `EnableIPv4`, Engine 29's `Status`) reaches the page.
It is not verbose: it is what `docker network inspect` prints, and verbose adds only a swarm network's
services and their tasks, which nothing here reads. It is a read beside the inspect, behind no other
capability and not audited; a missing network is `404`. Below `system.admin` it withholds the network's
labels, driver options and IPAM options as labels (`redactRawNetwork`, `dockerx.MaskLabels`), as the
typed inspect does. The page's Configuration tab reads it for Settings and Inspect, and
`/docker/stacks/{name}/config` for a compose network's block. A network's `gateway` is its first IPv4
pool's and `gateway6` its first IPv6 pool's (`Network.readPools`, shared by the list, the inspect and
creation); before 0.9.22 it was the first pool's of either family, and the inspect left out `bridge`.

## Container configuration

The Configuration tab (`components/docker/container-configuration.tsx`) reads `/{id}/raw` for its
settings and **Docker inspect** section and `/docker/stacks/{name}/config` for a Compose
container's service block. Its Edit view reads `/{id}/spec`. Compose containers are edited in their owning Compose file.
Standalone specifications are edited only by an administrator, include the supported credentials and
host settings, and are previewed (`POST /preview`) before a confirmed replacement (`POST
/{id}/recreate`).

A volume's Configuration view (`components/docker/volume-configuration.tsx`) reads
`/docker/volumes/{name}/raw` when **Docker inspect** first opens — the Engine's `docker volume inspect` document, unmodified
for an administrator and masked below one as `/docker/volumes/{name}` is (`handleVolumeRaw`,
`dockerx.VolumeInspectRaw`) — and `/docker/stacks/{name}/config` for the volume's entry under the
compose file's top-level `volumes:`: its own project's file, or for a volume compose did not make
the file of a stack whose containers mount it, where it is declared `external`. Driver options are
masked by `dockerx.MaskLabels`, which reads a value whose name is not a credential's as a line, so a
CIFS or Ceph `o`'s `password=`, `pass=`, `credentials=` and `secret=` parts and a UNC path's password
(`device=//user:pw@server/share`) are withheld and the share's address and user kept; a plugin's
option named for one (`sftp-pass`) is withheld whole.
Docker cannot change a volume's driver, options or labels once it is made, so the only edit offered
is the compose file's, on its stack's page.

`SpecOf` reads a container back as the settings somebody chose. Since 0.9.22 it carries a health check
set on the container (`--health-cmd`, `--no-healthcheck`, its start interval included) and a swap limit
somebody chose (`spec_readback.go`): the Engine copies the image's HEALTHCHECK into the container's
config, so a check equal to the image's is left to the image (a replacement from a newer tag gets the
newer image's), and swap at the daemon's default of twice the memory, or unlimited (`-1`, no spec
form), stays the default. It also carries the domain name, stop timeout (any negative one as `-1`,
which the Engine reads them all as), `--tmpfs` mounts (`tmpfs`,
apart from `mounts`, as Docker keeps them), DNS search and options, and the memory reservation, CPU
weight, pinning and quota period (`limits.cpuPeriodUs` keeps a `--cpu-quota` limit in that form). A
memory mount's `bind`, `rbind` or `remount` option is refused: the Engine hands those to the runtime
as mount flags.
Every caller that makes another container from a spec (a database copy, a rehearsal, a pooler) reads
this.

Replacing a container in place reads more (`ReplacementSpec`, `spec_carry.go`), and it is what
`GET /{id}/spec`, `POST /preview?replacing=<id>` and `POST /{id}/recreate` use: the names it answers by
and its fixed addresses on each network (`networkEndpoints`, with a MAC address it was created with — API 1.51, the newest the client speaks,
reports one chosen as `Config.MacAddress` and nothing when Docker chose it; a copy beside the container
must not take them, so `SpecOf` leaves them out), every mount including a `-v` beside `--mount`s and the anonymous
volumes holding its data, the ports it exposes beyond its image's, and `Kept` — security options,
PID/IPC/UTS/user/cgroup namespaces, the runtime, extra groups, device cgroup rules, other device
requests (a CDI device renders as `--device`), the OOM score and killer. `Kept`, the ulimits, sysctls and GPUs have no JSON name: the editor
cannot send them, and the recreate route gives an edited spec its container's own exactly
(`KeepHostSettings`), never one a request names. An edited spec whose variable still holds the mask
`GET /{id}/spec` shows below system.admin is refused before anything changes: the mask is never a
value, and the old container, which has the real one, goes with the replacement. Those that widen the container's reach of the host
(`KeptSettings.WidensHostAccess`, and GPUs) need system.admin in `authoriseSpec`, like a privileged
spec. What no field holds — links, publish-all, swappiness, disk I/O limits, real-time CPU, storage
options, annotations, a volume driver, a network's driver options, link-local addresses or gateway
priority, a port published on a host port Docker picks or on a range of them (the spec's host port
is one number, zero being "exposed only"), and mount options (propagation, recursion, a volume's
sub-folder, a memory mount's mode, an SELinux label) — is named in plain words: the preview answers `{"run", "compose", "dropped": [...]}`
(`dropped` only when replacing and there is something), and the recreate adds it to its warnings, a
MAC address whose network the container has left among them. A MAC address chosen on a network joined
later reads the same as one Docker generated, and is neither carried nor named. The preview's
`run` and `compose` render every carried field, so the line an operator copies is the container that
will exist. The editor previews as the replacement (`?replacing=` its own id) and shows `dropped`
as a *Not carried* line and in the confirm; the recreate route reads what it keeps itself, from the
id the inspect resolved, so a preview can only describe it. Database replacements (TLS, access,
resources, PITR) still recreate from `SpecOf`, as before; the resources route's lift moves a swap
limit read back with the memory (`ResourceLimits.SetMemory`), since Docker refuses swap without a
memory limit. The previous configuration is restored if replacement fails. The editor does not scan for
changes to recommend. Restart policy, resource updates, cleanup and storage APIs retain capability,
audit, confirmation and ownership checks. Resource updates use the existing PATCH route.

### Advanced network native acceptance

`JD_DOCKER_NETWORK_LIVE=1 go test -race ./internal/dockerx -run '^TestLiveAdvancedNetwork' -count=1 -v`
uses the actual local Engine. The opt-in fixture requires `ip` and a locally cached
`python:3.11-slim`; it never pulls, starts a public listener or publishes a port. It reads both
families of host routes and existing Docker pools, then selects nonoverlapping benchmarking/ULA
pools for a uniquely labeled internal bridge. It verifies exact IPv4/IPv6 subnets, gateways and
allocation ranges, driver/MTU option, labels, attachable/internal/IPv6 flags, native overlap refusal,
and one owned full-ID container's both-family addresses and alias through disconnect/reconnect.
Cleanup rechecks exact names/labels/IDs and never prunes or touches another workload. The fixture
creates only its own temporary host bridge/routes through Docker; it does not edit existing ones.

This establishes the supported native bridge path. Third-party drivers/options still depend on
installed Engine plugins and native support; a fixture does not establish provider connectivity.

## Docker detail freshness and export coverage

Container detail identity and associated route bindings poll every ten seconds and refresh after an
in-page action. Child editors retain their drafts while these readings update. An unavailable or
invalid detail tab falls back to the first available view; stopped containers do not leave an empty
Shell panel. The Images verdict includes secondary tags/digests, and a matching outdated reference
wins over an otherwise current alias. Unknown/failed registry checks are unverified; only an actual
verified current answer contributes to the green current verdict.

Native Docker/stack/journal log exports remain bounded to 20,000 selected lines and the native scan
budget. Their downloaded text begins with coverage metadata: returned/matching/scanned counts,
selected-line limit, unfinished scans, unread stack sources, and the journal's implicit last-48-hours
scope when no start date is requested and Current boot is not selected. Any such omission makes coverage PARTIAL. The pane states the
native bound before download; file and PM2 exports remain uncapped. A native read error is returned
before attachment headers, and journal process exit failures are checked. Stack member read failures
are retained by source; a partially readable stack is PARTIAL, and an entirely unreadable stack returns
503 before attachment headers. Docker scan and incomplete multiplexed-frame errors are retained by the
reader and consumed by buffered searches, so a closed channel does not certify successful EOF. Streaming file failures
before output return an error; a failure after output appends an explicit incomplete-artifact warning.
Consumers of native text exports must account for the comment-prefixed coverage header.

Custom time windows share validation between pane, time-window dialog and export. Native HTML
extended-year values are parsed, then years outside RFC3339's four-digit range, an empty custom window and
reversed windows receive field errors. Invalid ranges do not trigger search or enable Download;
server downloads also reject malformed bounds. Export fixture tests exceed 20,000 records, exercise
native failures and partial coverage, and verify uncapped file output. Datetime unit and browser tests
cover year 10000 and invalid/order recovery.

Root-level upload jobs keep the destination's canonical path rather than adding a trailing slash.
Their completion therefore refreshes the currently browsed directory just as nested uploads do;
`upload-plan.test.js` and the desktop-drop browser case cover this identity and refresh contract.
