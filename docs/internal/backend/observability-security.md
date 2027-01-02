# Observability, host security, and packages

## Metrics and saturation

The frontend can pin a shared chart instant, inspect adjacent samples and link to the surrounding
journal History window. Audit/Security filters and package inspectors also preserve URL questions,
while counted incoming audit, connection and login rows wait for explicit reveal. These client
interactions use the existing reads described here; see
[workspace interactions](../frontend/patterns/keyboard-and-place.md).

`internal/metrics` samples on the server's own timer into SQLite: a live socket only describes the time
since a tab was opened, and charts that start empty every visit cannot show last night's spike.

- Live `/system/stream` sockets on one backend share a collector when their sampling intervals
  match (`api/system_stream.go`). Each interval has its own priming read and rate counters. Each
  socket keeps its own authentication, host greeting and pending frame. A slow reader receives the
  newest frame when it catches up. The last departure stops that interval's collector. The history
  recorder keeps its own schedule.
- The host Overview reads current resources from the live feed. It asks for the past day's events
  for Recent activity, without fetching `/system/metrics/history` for the resource rows. The rows
  open Metrics, where the charts show the selected window.
- `GET /system/metrics/history` buckets **in SQL**, and every series carries its bucket's **peak** beside
  its mean — a 100% second inside a ten-minute bucket averages away to nothing.
- Capacity is **per filesystem** (`metric_mount_samples`, `GET /system/metrics/storage`), never a
  worst-of line: when the fullest mount stops being the fullest, one line drops to the runner-up and
  reads as freed space on a disk that never changed. Pseudo filesystems are filtered before the write,
  and so are images that are always full (`iso9660`, `udf`, `cramfs`, `romfs`, `erofs`).
- The mount table is the host's (`/proc/1/mountinfo`, through the shared PID namespace), so each mount
  point is **measured in the host's mount namespace** too (`sysinfo/mounts.go`, `hostexec.InHostMounts`).
  A `statfs` from inside the container answers for the image's own directory of that name: `/boot` was
  recorded at the root disk's size, and `/boot/efi` or a second disk at `/data` was absent. A filesystem
  that does not answer within two seconds (a detached volume, a dead network device) is left out of the
  sample; its one outstanding call is shared by every collector and is not repeated until the kernel
  answers it, so a hung mount cannot stall the recorder or pile up threads. Sizes are counted in
  `f_frsize`, the unit statfs counts in (`usageFrom`), and not gopsutil's `f_bsize`: on a share the two
  differ by whatever the far server says.
- **Shares are filesystems too** (`sysinfo/remote_mounts.go`, `remote` on a mount). gopsutil's list is
  what sits on a block device, so NFS, SMB, sshfs, rclone, CephFS, 9p and virtiofs mounts are read from
  the same mount table beside it: the kernel's own by name (`remoteFS`), FUSE by exception
  (`localFUSE`, and anything served from a path), since each FUSE program is a type of its own. A
  filesystem mounted or bound in several places is one mount, where the most of it shows, and names up
  to sixteen of the others in `alsoAt` (a bind of a folder in it, another Docker volume of the export),
  so the Files page's footer (`mountOf` in `files/media.ts`) says the share's free space under them and
  not the root disk's. Left out: a
  share that says it has no size, which is what one only its owner may enter (a FUSE mount without
  `allow_other`) answers root; a made-up size (an object store's 256 TiB or 1 PiB, EFS's 8 EiB); a
  read-only FUSE image with nothing free; and a disk a share is mounted over, whose path answers for
  the share. What a mount's source was signed in with is not sent (`shareName`): a URL's password
  (`https://me:secret@host/`, or curlftpfs's `curlftpfs#me:secret@host` with no scheme), and the
  settings of an rclone connection string (`:s3,secret_access_key=…:bucket` is `:s3:bucket`).
- **A share's last answer is kept** (`mountProbe.last`), because it answers over the network and its
  size changes slowly: ten seconds (`remoteFresh`) without asking again, then while a new one is waited
  for a quarter of a second (`remotePatience`), and for five minutes (`remoteKeep`) when none comes.
  Without it a share slower than two seconds now and then would leave the sample and come back, and
  `disk_filling` would recover and fire again each time. One that fails (its program died, its server
  refused) is gone at once. A disk is asked every time, as before.
- **Workloads are recorded once a minute** (`metrics/workloads.go`), so "who was using the machine at
  03:00" has an answer. The sampler (`Server.workloadSampler`) reads its own `procs.Table` — never the
  inventory's, whose rates belong to whoever polls it — labels the rows with `labelProcesses` (PM2 and
  containers, the same code the table uses) and groups them with `procs.Workloads`. A sample keeps the
  union of the twelve heaviest by CPU, by memory, by disk and by network (network only where measured
  and moving something), plus one `other:` row ("Everything else") holding what the rest summed to, in
  `metric_workload_samples` (`procs`, `cpu_percent`, `mem_bytes` with shared pages counted once,
  `disk_rate`, and `net_rx`/`net_tx` in bytes per second). A workload's network is written only when
  its `netReady` is true and is NULL otherwise, which reads as *not measured*, never as zero; the rest's
  is the sum of what was measured of it, NULL when none was. The sampler's table measures network over
  the recorder's own minute (`procs.Table.MeasureNetworkOver`): readings up to two minutes apart are
  differenced and a scan waits for its own socket read, where the pages' table keeps a thirty-second
  bound and never waits. A connection opened during the minute is counted from zero; one that opened
  and closed inside it is still missed, so a minute of many short connections reads low (see
  [Network rates per process](processes-terminal-github.md#network-rates-per-process)). The extra
  socket read costs about 150 ms wall and 180 ms of one core per minute. A workload's key and names are written once in
  `metric_workload_ids`, capped (key 160 bytes, names 80, cut on a character boundary): **names only, never a command line, its
  arguments or the environment**. The first read only primes the rates and is not written. Pruning
  follows `JD_METRICS_RETENTION`; with it at `0` nothing is sampled and both reads answer
  `recording: false`.
- `GET /system/metrics/workloads` (`range` or `from`/`to`, `points`, `by` = `cpu|memory|disk|network`,
  `limit` 1–24, default 8) ranks the workloads by their sum over the window, buckets each one's mean and
  peak **in SQL**, and appends "Everything else" last (`other: true`), with the workloads not ranked
  folded into it, so the layers stack to the recorded total. `GET /system/metrics/workloads/at`
  (`at` repeated or comma-separated, unix seconds or RFC 3339, at most 50) answers each instant from
  the nearest sample within five minutes, with that sample's own time (`ts`, null when none is near).
  Both are reads behind the same session and capability as `/system/metrics/history`.
- Containers are sampled into `metric_container_samples`, keyed by **name, not id** — a compose redeploy
  replaces the container and seeing across the restart is the point. Docker being absent is logged once,
  not an error. `/docker/containers/stats/history` returns recorded series by name in one query.
  One container's chart (`/docker/containers/{id}/stats/history`, `ContainerRange`) also follows a
  rename, by the id: its own samples under any name it had, and the name's samples from before it was
  first sampled (the containers it replaced); the name's samples of another container from then on (one
  that held the name alongside it before this one was renamed into it) are left out, so two containers
  are never drawn as one line. The read is three index lookups (the name's, the id's in both spellings),
  pinned by `TestContainerRangeReadsByIndex`.
- Every sample of a container spells the container's 64-character id out, in the row and again in the
  `(container_id, ts)` index, which is about half of the largest table in the store. The short form
  writes an id once, in `metric_container_ids`, and has a sample hold that row's number in
  `container_ref` with `container_id` left empty (`metrics/container_ids.go`). **0.8.6 reads the short
  form and does not write it** (`Recorder.numberIDs` is off; only tests turn it on), because of the
  rollback: `manage.sh rollback` puts the previous binary back over the database as it is, and every
  release up to 0.8.5 finds a release's samples by `container_id` alone. Read by 0.8.5, a store whose
  samples hold numbers has empty release charts, nothing for right-sizing to judge and a different CPU
  average in a container's chart where the container was replaced; that was measured, not supposed.
  So the readers ship a release ahead of the writer, and the writer may be turned on only where the
  binary a rollback returns to has them, which an install that skipped 0.8.6 does not;
  `TestSamplesSpellTheirIdOutForTheBinaryARollbackReturnsTo` holds the present behaviour and says what
  has to be answered first. Once the short form is written nothing is rewritten: a sample that spells
  its id out leaves with `JD_METRICS_RETENTION` like any other, so the saving arrives over one
  retention. Every read of a sample's identity goes through three fragments — `containerIdentityJoin`,
  `containerIdentity` (`COALESCE(i.container_id, s.container_id)`) and `containerIdentityIn`, whose two
  halves the `(container_id, ts)` index and the partial `(container_ref, ts)` index serve — so a
  container whose samples are in both spellings is one series;
  `TestTheChartsReadTheSameNumbersFromEitherSpellingOfAnId` reads every container chart and the sizing
  figures from the same history as 0.8.5 wrote it, as this release writes it, in the short form and
  mixed, and they are equal. A container that reports no id gets no number. The recorder remembers the
  numbers (4,096 at most) and pruning deletes the ids no sample refers to, under the lock a write
  holds, so a number is never used after its row has gone; ids are `AUTOINCREMENT`, so one is never
  given to a second container. A reader outside `metrics` that needs a sample's container id must use
  the fragments; the ones in `api` and `netx` key on `name`, which is still text in the row. That is
  what is left of the audit's proposal: a name (and an interface's, a mount's) is short and three
  packages read by it, so it stays until it is worth changing them all at once.
- The recorder measures writable layers in one container-only disk walk (`WithSizesEvery`), then
  uses the result for `size_rw` in the samples that follow. It starts another walk five minutes
  after a successful measurement. Only the first sample waits, at most three seconds. A slow or
  failed refresh can leave the last size in use for up to ten minutes from completion. Zero also
  means the measurement was unavailable or had expired. Native usage history retains the sample
  even though the anomaly advisor was removed in 0.7.5.
- Samples also retain the observed container ID for release attribution. The additive `container_id`
  column defaults to empty for old rows, which stay visible in name-continuous charts but cannot be
  attributed to a release. `ContainerIdentityRange` reads 1..64 distinct IDs in one aggregation with
  CPU/memory means, peaks and sample counts; its half-open window is limited to 24 hours and requested
  resolution to 600 buckets per container. Empty series remain empty, and retention-disabled reads
  return no samples. An `(container_id, ts)` index is installed after the column migration.
- Container network/block totals are stored as Docker's **cumulative counters** at Docker's sample
  timestamp (`sample_time` retains fractional seconds; legacy rows use their integer timestamp).
  `container_usage.go` differences consecutive samples **before** bucketing, with a bounded
  look-behind for the first visible sample. Means are weighted by measured elapsed time; peaks are the
  highest measured interval rate. Single-sample buckets retain the interval from their predecessor.
  Missing counters, identity changes, backwards CPU/I/O counters and gaps over three sample intervals
  return null rates, not zeroes or spikes. Additive nullable availability/limit/counter columns leave old
  rows unknown; positive legacy counters can still establish availability. Only explicitly configured
  memory limits become historical limit lines, rather than Docker's default host RAM ceiling.
- `cpu_percent` is `NOT NULL`, so a sample with no interval to measure is stored as 0. `ContainerRange`
  treats those as absent — the first sample after a container starts (no predecessor under its id), a
  counter reset, or a gap — and `cpu`/`cpuPeak` are `null` for a bucket with no measured interval, so a
  deploy does not draw an idle dip. Rows from before `container_id` existed keep their stored value. A
  recorder restart under an unchanged container id is not distinguishable and still stores a 0.
  Each point also carries `pidsPeak` (the bucket's maximum) beside the mean `pids`.
- The recorder keeps its **own** `sysinfo.Collector` and `dockerx.StatsSampler`: rates are deltas, and
  sharing with request handlers would let a one-shot `GET /system/metrics` shorten the next interval.
- Samples also keep Docker's cumulative CFS counters, `cpu_periods` and `cpu_throttled` (additive,
  nullable): written only for a container with a CPU quota, so a NULL is "no limit or not yet kept",
  never "never throttled". [Right-sizing](../deployments/right-sizing.md) differences them per
  container into the share of periods a limit throttled.
- **Volume sizes** of the volumes deployments own go to `metric_volume_samples` every quarter hour
  (`metrics.VolumeInterval`, `Recorder.WithVolumes`), on a loop of their own so Docker's disk walk never
  delays a host sample, and are pruned with the rest. The sampler (`api.sampleDeploymentVolumes`) reads
  the cached walk the Docker pages share and skips a size the walk did not reach.
- `GET /system/metrics/capacity` fits a least-squares line through hourly means of each filesystem's
  used bytes and each deployment volume's size and says when each disk fills at that rate, with the
  fit's R² and a confidence; see [right-sizing and the capacity forecast](../deployments/right-sizing.md).

**Saturation series** answer "is work waiting", which utilisation cannot: CPU **by mode** including
`steal` (on a VPS the one whose fix is outside the machine); PSI pressure (`Supported: false` renders as
"cannot tell", never three reassuring zeroes); disk IOPS/service time/%util as the **worst device** (a
disk saturated by small random writes moves almost no bytes); socket totals from `/proc/net/sockstat`
(enumerating connections is thousands of lines a sample); `load.Misc.Blocked`; and inodes per mount,
where a build server hits the ceiling first on a filesystem every capacity chart calls half empty.

Two **live-only hardware readings** ride on the snapshot and are never recorded: `files` is
`/proc/sys/fs/file-nr` (open handles against the kernel's ceiling, with `max` reported as 0 where a
container runtime hands out the 64-bit maximum, so nothing divides by it), and `sensors` is every hwmon
or thermal-zone temperature gopsutil can read, hottest first, each with the driver's own high and critical
marks. A VPS usually reports no sensors, and the UI shows none rather than a cold machine.

**Graphics processors** (`sysinfo/gpu.go`) ride on the snapshot as `gpus` and `gpuProcesses`, both
`omitempty`, so a host without a GPU sends exactly the frame it always did. The reading is made by one
shared reader (`sysinfo.ReadGPUs`) and kept for five seconds, thirty after a failure. Collectors at
different intervals all use that reading. A stale reading is refreshed
on a goroutine of its own, under its own deadline (two `nvidia-smi` calls and the sysfs reads, at most
fifteen seconds), one refresh at a time; the caller that found it stale, like every other, waits at
most 400 ms for it and otherwise takes the previous reading. A wedged driver therefore costs the
process list, a live tick or the recorder's sample 400 ms, never the command's timeout, and a socket
that closes mid-read does not cancel the reading everyone shares. An `nvidia-smi` stuck in the kernel
cannot be killed and its refresh never lands; once a refresh has run twenty seconds (the deadline plus
exec's wait after a kill) every caller gets the cards at once with nothing measured on them and no
processes, rather than the figures from before the wedge served as current or a 400 ms wait per call. On a host without `nvidia-smi` the
reading is sysfs alone and lands well inside the wait. Where it comes from:

- **Which cards count** is decided by driver, from `/sys/class/drm/card*/device/driver` (gopsutil's
  `HOST_SYS` rule): `nvidia`, `nouveau`, `amdgpu`, `radeon`, `i915` and `xe`, an allowlist. A KVM
  guest's `virtio_gpu`, `bochs-drm`, `cirrus`/`cirrus-qemu` and `qxl` cards, the firmware's
  `simple-framebuffer` (simpledrm), VMware's `vmwgfx`, Hyper-V's `hyperv_drm` and a bare-metal
  BMC's `ast` or `mgag200` chip are display adapters, not processors anyone schedules work on, and
  counting any of them would put a Graphics section on nearly every server.
- **NVIDIA**: `nvidia-smi --query-gpu=index,uuid,name,pci.bus_id,utilization.gpu,memory.used,
  memory.total,temperature.gpu,power.draw,power.limit --format=csv,noheader,nounits` and
  `--query-compute-apps=pid,used_memory,gpu_uuid`, through `hostexec.Command` with an explicit argv
  and a five-second timeout per call. A binary once found stays found (`nvidiaLookup`); each lookup
  crosses into the host's namespaces under a two-second deadline of its own
  (`hostexec.AvailableContext`), so it cannot hold up the refresh. One not found is looked for again every three minutes only while the host has an NVIDIA display device (a DRM card
  the `nvidia` driver holds, or any PCI device of vendor `0x10de` in class `0x03`, which is how a
  headless card or one whose driver is not installed yet shows), so a driver installed after the
  dashboard started is found without a restart; a host with no NVIDIA card looks once in its life and
  never runs the binary. A field that reads `[N/A]` or `[Not Supported]` is null (not measured), never zero. When the
  command fails or hangs, the NVIDIA cards sysfs lists are still reported with nothing measured, and
  the page shows them rather than an error; each keeps the UUID and name `nvidia-smi` last gave it
  (`gpuReader.keepNvidiaIDs`, by PCI address), so its line on the live page does not split while the
  driver is broken. A card `nvidia-smi` has never named is listed by its PCI address, and so is one
  whose PCI vendor and device ids differ from those its slot had then (another card swapped in). A process's name is read from
  `/proc/<pid>/comm`. The id is the card's UUID.
- **AMD**: `gpu_busy_percent`, `mem_info_vram_used` and `mem_info_vram_total` from the device's sysfs
  directory; the id is the PCI address.
- **Any card**: temperature and power from the device's hwmon (`temp1_input`, `power1_average` or
  `power1_input`, `power1_cap`). Intel and anything else has no cheap busy figure in sysfs, so it is
  reported by name (the driver's `product_name`, then the host's `pci.ids`) with utilisation null;
  `intel_gpu_top` is never run. Which processes hold memory is NVIDIA's alone: AMD's answer is in every
  process's fdinfo, a walk of the whole process table each read.

The recorder writes each card's utilisation, memory used and total and temperature to
`metric_gpu_samples`, keyed by that id (nullable figures, pruned with `JD_METRICS_RETENTION`; a card
that measured nothing at all writes no row, so an Intel card adds no row of nulls a sample and an
NVIDIA card whose `nvidia-smi` has never answered, keyed by its PCI address, does not come back as a
second card of the same name once it does), and
`GET /system/metrics/gpus` returns them bucketed in SQL with the mean and the peak, as
`/system/metrics/storage` does for mounts; with no GPU nothing is written and the route answers
`gpus: []`. Power is live only. `GET /processes` and `GET /processes/{pid}` carry `gpuMemory`
(`omitempty`, summed across cards) from the same shared reading (`procs.MarkGPUMemory`), never a
command per process. It is marked on those two request paths after `labelProcesses`, not inside it:
the workload recorder's sampler shares `labelProcesses`, and its workloads carry no GPU figure.

Each of the snapshot's `net` rows carries a `kind`
(`netsec.ClassifyInterface`: physical, tunnel, bridge, virtual) and they arrive in that order, so the
metrics page can open on the host's own devices and set Docker's veth pairs and bridges aside — a host
running a dozen containers otherwise lists thirty interfaces with the uplink among them.

The recorder also keeps how connections fared. `sysinfo.ReadTCPCounters` reads `/proc/net/snmp`
and `/proc/net/netstat` (TCP's MIB is shared by both families) and the collector turns them into
per-second rates; `ReadTCPLatency` asks `sock_diag` (`NETLINK_INET_DIAG`, `INET_DIAG_INFO`) for every
established socket's `tcpi_rtt` and keeps the median and 90th percentile of those whose peer is off
this host's networks (loopback, link-local, RFC 1918 and ULA peers are left out; the tailnet's
100.64/10 is kept). It sends nothing. The rates and the RTT live in additive nullable columns
(`tcp_out_segs`, `tcp_retrans`, `tcp_attempt_fails`, `tcp_estab_resets`, `tcp_listen_drops`,
`tcp_rtt_ms`, `tcp_rtt_p90_ms`), so an hour from before they were sampled reads as unmeasured, not as
clean. `Range` returns the bucket's resent share (`retransPct`) with the worst sample's as its peak,
failed attempts and accept drops with peaks, and the mean median RTT with the highest 90th percentile
as its peak; the metrics page charts them as Resent segments, Connection RTT and Failed connections.
They are recorded and charted; with Health removed, nothing judges them into findings.
`metrics.Events` (`GET /system/metrics/events`) is the annotation layer, answered from `deploy_runs`,
`backup_runs` and `audit_log` — this dashboard *is* the thing that ran the deploy. A deploy event
carries its project's id, so the Overview's activity row draws the project's own icon. Reboots need no
storage: a sample whose `uptime_seconds` dropped means the machine went down, which also catches
restarts nobody initiated here. Works with `JD_METRICS_RETENTION=0`; only reboot markers go quiet.

The deployments have a Prometheus exposition of their own, `GET /api/v1/metrics/deployments`
(`api/deployment_metrics_export.go`), behind the same `metrics.read` key as the databases': per
environment, the live release's age, its containers' CPU seconds and memory from the newest
`metric_container_samples` row, restarts, OOM kills and exits from the persisted container events
(`deploy_container_events`, kept at least thirty days whatever `JD_METRICS_RETENTION` says), run
outcomes, the last hour's requests by status class and latency quantiles, the warm-release window's
state, the maintenance switch and the availability figure over 24 h, 7 d and 30 d. The series and
what each reads are tabled in
[request observability](../deployments/request-observability.md#the-prometheus-exposition).

## The server's name

`internal/hostname` renames the server, from *Rename this server* behind the Overview's `⋯`.

- **Routes**, both `system.admin`: `GET /system/hostname` (`{hostname, tailscaleName?}`: the name and
  what the server is called on its tailnet, asked of `tailscale status --json` on the host) and
  `PUT /system/hostname {hostname}` (`system.hostname.set`, with the previous name in the detail; the
  answer adds `previous` and `warnings`). A name is refused with 400 `invalid_hostname` before
  anything runs: lower-case letters, digits and hyphens in labels a dot may join, 64 characters at
  most (the kernel's limit), never `localhost`. Upper case is folded. What the host itself refuses is
  502 `hostname_failed` with the host's words.
- **What a rename does**, in order: holds the tailnet name, sets the name, checks the kernel answers
  to it, then records it in the hosts file. `hostnamectl set-hostname` sets it wherever systemd keeps
  the name; a server without `hostnamectl`, or one whose `hostnamed` will not answer, gets
  `/etc/hostname` written and `hostname <name>` run instead. When `hostname` then refuses, the file
  is put back as it was (or removed, where the server had none), so a refused rename leaves the name
  the server boots with as well as the kernel's. Asking for the name the server has changes nothing.
- **The tailnet name is held, not followed.** Tailscale reports a new host name to its control
  server and the node's MagicDNS name follows it, which would take the dashboard's own address, its
  certificate and every address published on the tailnet away in one press. So before the name
  moves, `tailscale set --hostname=<the node's current name>` tells Tailscale to go on asking for the
  name it has. When that fails on a running node the rename is not made; on a stopped one it is a
  warning. Renaming the node itself stays a decision made in Tailscale.
- **The hosts file.** A server has to resolve its own name without the network, or `sudo` warns on
  every command and some servers will not start. The dashboard keeps one line of `/etc/hosts`,
  `127.0.1.1 <name> # Just Dashboard: server name`, found by its marker and replaced at the next
  rename; it is left out when a line somebody else wrote already carries the name. No other line is
  touched, and the file is edited as bytes. Where the file carries cloud-init's `manage_etc_hosts`
  header, cloud-init regenerates it at every start from `/etc/cloud/templates/hosts.*.tmpl`, so the
  same line goes into those templates. cloud-init leaves the name itself alone once it differs from
  the one it set (`update_hostname`), so nothing of its configuration is changed. A hosts file that
  is not an ordinary file is left as it is, and that, like any other failure here, is a warning on a
  rename that has happened. In the shipped stack the server's `/etc/hosts` and `/etc/hostname` are
  mount points in the backend's namespace (Docker's own files, mounted over the copies `- /etc:/etc`
  gives it), and the kernel refuses to rename over them even by their `/host` paths. So these writes
  go through `hostexec.OnServerPath`, made in the server's mount namespace by their own paths; see
  [runtime boundaries](../architecture/runtime-boundaries.md). The hosts file and cloud-init's
  templates are read the same way, in the view they are written in. The backend takes itself to be
  in that stack when anything is at `/host/etc/hosts`, a link whose absolute target names nothing
  from the container included, the rule `internal/netx` uses for host records: a link resolves to
  the server's own file only in the server's namespace.
- **Reading the name.** The backend's container has a UTS namespace of its own, holding a copy of
  the host's name that Docker records when it creates the container, and a rename of the server
  never reaches a running container's copy. `hostexec.Hostname` reads the name in PID 1's namespace
  instead and sets the container's copy to match, so `/system/host` and every other reader (`os.Hostname` included) follow
  a rename whoever made it, the dashboard or a shell.
- **Tests.** `hostname/hostname_test.go` renames a host of fakes under a temporary `/etc`;
  `api/handlers_system_hostname_test.go` covers the routes, the roles and the audit row. No test
  renames the machine it runs on.

## Host alerts: told when the machine itself goes wrong

The host's **Alerts** page (`/metrics/alerts`, under Monitoring beside Metrics, for administrators;
Metrics' identity line links there with the firing count) holds rules that tell the deployments'
notification channels through [the shared queue](../deployments/notifications.md#alert-delivery).
Set up a channel once on `/deploy/notifications` to hear when the machine is in trouble and when that
is over. It is the
proxy alerts' shape ([Proxy alerts](proxy.md#proxy)): rules, subjects, mutes and a
bounded history, a reading line for each area saying whether a rule watches it, the channels with the
ones no rule tells marked, and a test per channel and per rule. Source: `api/host_alerts.go` (rules, the pass, `stepHostAlert`, history), `api/host_alert_readings.go`
(each kind's source and judge), `api/handlers_host_alerts.go` (routes); tables `host_alert_rules`,
`host_alert_state`, `host_alert_events` in `store/schema_host_alerts.go`; the page is
`components/metrics/alerts-page.tsx` over `lib/host-alerts.ts`, with the parts it shares with the
proxy's page in the [alerts kit](../frontend/components/alerts.md).

- **Seven kinds, a closed vocabulary** (`hostAlertSpecs`). `cpu_high` and `memory_high` take a line
  (default 90%, 10–100) and a window (CPU 10 min, memory 5 — the OOM killer does not wait ten; 1–1440):
  the **mean of the recorded samples** in `metric_samples` over the window, with its peak, so a spike
  inside a quiet window is a high peak and not an alert (Netdata's stock CPU alarm averages ten minutes
  the same way). A window the record does not cover yet — fewer than two samples, a newest sample older
  than three intervals (at least two minutes), or a first sample later than the window's start plus
  two intervals — is not judged. A firing message ends with the container that used the most over the
  window from `metric_container_samples` ("1.8 cores on average", Docker counting a core as 100%, or
  bytes for memory). `disk_filling` (default 90%, 10–99) reads the recorder's newest
  `metric_mount_samples` batch and fires a mount on its space **or** its inodes, since a filesystem out
  of inodes reports free space and refuses to create a file; a mount missing from the newest batch has
  been unmounted and leaves. `container_down` (minutes 2, 1–1440), `backup_failed`, `image_vulnerable`,
  `tunnel_down` (minutes 2, 1–1440) and `account_changed` are below.
- **One pass a minute** (`hostAlerts.Start` from `Server.Start`, clock, observer and deliverer fields
  for tests); each source is read once a pass and only when an enabled rule needs it. CPU, memory and
  disk are queries of what the recorder already keeps; with `JD_METRICS_RETENTION=0` those rules are
  unjudged and say so.
- **A container is down** when it is running with a health check reporting unhealthy, Docker restarted
  it by its restart policy three times in ten minutes (a loop, counted from `RestartCount` across passes;
  a deploy's or an operator's restart is not counted by Docker at all), it is `restarting`, or it
  **stopped without being asked to**. The [shared background listing](docker-files-logs.md#docker)
  inspects running containers for health and restart count. A missing inspection or configured
  health result leaves the container unjudged unless a restart loop establishes it is down. The
  next reader retries the listing even if Docker sends no event. A stopped container is inspected
  once per stop (`dockerx.LastExit`, cached by id and the exit code its status prints) for its
  start, finish, exit code and OOM verdict. A stop counts only when it finished after the rule began
  watching on its current terms (`watch_from`), so containers stopped long ago, or while the rule was
  paused, never page. Then `judgeExit`: `dead` and an OOM kill are down; an exit the event log says
  was asked for is on purpose (`judgeStop`, by the rule every page draws, `dockerx/events_asked.go`:
  since the container's start, a `kill` whose signal ends a process up to 30 s before the finish —
  docker stop's SIGTERM, compose, a deploy's cutover and this dashboard all send one — or Docker's
  `stop` written as it went down; a crash or the kernel gets only a `die`, and a reload's HUP or a
  restart's TERM before the new process crashed on boot is not a stop); exit 0 finished rather than failed; 130 and 143 were signals asking it to
  stop; 137 is down only when the event log was listening and still holds the ten minutes before the
  stop (`EventLog.Covers`) and saw no kill — otherwise it is read as a stop that outlasted its grace
  period, because a false page is worse than a late one; any other code is a crash. A deploy's release
  task and a `compose run` container are one-shot by design and never subjects, a `paused` container
  (a backup freezing its volumes) is fine, and a removed container leaves. A down container whose image
  is MongoDB 8 (by its tag), on a kernel MongoDB 8 refuses (Linux 6.19 to 7.0.13) and without the
  dashboard's mitigation label, has why added to its detail: MongoDB SERVER-121912 and that the
  Databases page applies the fix (`mongoKernelAlertLine`; *MongoDB 8 and the kernel* in
  [Databases](databases.md)). It is the same kind, not a new one.
- **Every backup job** — files, volumes and database dumps alike — is a `backup_failed` subject
  (`job:<id>`), judged by its newest finished run in the database alerts' own words (`judgeBackupJob`
  over `readAlertBackupJobs`, the reader both share): it stays failed until a run succeeds. A job an
  enabled database `backup_failed` rule already follows (one for every database, or one for a database
  the job dumps) is **left to that rule** (`databaseBackupRules`), so one failed run is told once and
  keeps the database page's link; a job leaving the host rule that way is told it is over if it was
  firing.
- **A deployment's image is vulnerable** (`image_vulnerable`, nothing to set, one pass) when its
  environment scans and its live release's latest scan found a vulnerability with a published fix at
  or above the environment's severity floor in what a base carries (never a development tool's or the
  application's own, which a newer base does not fix) **and** a base the release was pinned on (or, for an
  upstream image, its own tag) now names a newer image in the registry — together, what says a
  rebuild is likely to fix something (`imageAlertReading` over `deploy.LiveImageScans`). The subject is
  `env:<project>:<environment>`, labelled "shop · production", and the message links to the
  project's overview, whose panel offers the rebuild. A scan not run yet, in flight or failed keeps
  its subject where it was; an environment that stops scanning, or whose release is replaced by one
  scanned clean, is told it is over. The scans are the deployments'
  ([image vulnerabilities](../deployments/image-vulnerabilities.md)); the rule only reads them.
- **The Cloudflare Tunnel is down** (`tunnel_down`, `tunnelAlertReading`) when its connector container
  is not running, or is running and its metrics say it holds no connection to Cloudflare's edge; the
  detail carries cloudflared's own words where it said why (the manager's last reading,
  [Cloudflare Tunnel](../deployments/cloudflare-tunnel.md)). One subject, `tunnel:<id>`, linking to
  Proxy › Tunnel; with no tunnel connected the rule is unjudged rather than quiet. It holds two passes
  and the rule's minutes, as a container does, because a connector reconnects by itself after a blip of
  the edge.
- **The host's accounts changed** (`account_changed`, `accountChangeReading`, `host_alert_accounts.go`)
  when a pass finds a new account, SSH key or sudo rule that reaches root, or root has signed in since the
  last pass. It reads the host through `linuxusers.TakeSnapshot` and compares with the reading it kept in
  the settings store (`system_account_baseline`), so a change made outside the dashboard is caught, which
  is the one that matters. A first pass, or a reading older than a day (the rule was off, not the dashboard
  restarting), sets the line and tells nothing; a pass that cannot read or store is unjudged. It is the one
  kind that is `oneShot`: a key that was added has nothing to recover from, so the next pass ends its
  subject without a word. What disappeared is not told, and neither is a key relabelled.
- **Hold and state** (`stepHostAlert`, one pure function). A subject is told once when it has been over
  the line for its kind's passes and minutes — one pass for CPU, memory (their window is the hold) and
  backups, two for disks, two and the rule's minutes for containers — and once when it comes back,
  never in between; one that comes back before it was told ends without a word. A reading that could
  not be taken, or a percentage between the line and five points under it, keeps the subject where it
  was. A subject the reading no longer finds is cleared, told it is over if it had fired. State rows
  exist only while a subject fires, holds or is muted; a rule's `revision` moves on every edit and a
  pass writes a subject only while the revision it read still holds. An edit that loses the same
  revision check during validation returns 409 `revision_conflict`. New terms, a pause or a resume
  start the rule over (mutes are kept, `watch_from` moves on); new channels alone do not. The newest 500
  events are kept, a test marked as one. Older events with active recipients stay until the next
  history sweep after [delivery](../deployments/notifications.md#alert-delivery) settles.
  A pass commits the shared account snapshot, subject
  changes, history and per-channel work together. History counts pending recipients until their
  last attempt settles. Muting cancels pending messages for that subject.
- **Messages.** `host.alert.firing` / `host.alert.recovered` with `NotificationEnvelope.Host`, rendered
  by `renderHostAlert` ([notifications](../deployments/notifications.md)); a rule with no channels tells
  every enabled one, a paused channel gets nothing, a muted subject is followed but not told.
- **Routes**, all `system.admin` and audited: `GET /system/alerts` (rules with why the last pass could
  not judge each, `unjudged`; firing, holding and muted subjects; the last 100 events; `metrics`, whether
  history is recorded). The view marks enabled rules unjudged until the first pass after startup
  or an edit and when two intervals have elapsed since the last recorded pass. This uses the
  server clock and keeps stored subjects visible. `POST /system/alerts/rules` (`host.alerts.rule.create`),
  `POST /system/alerts/rules/{id}/test` (the rule's message, `[test]`, to its channels;
  `host.alerts.rule.test`; 409 when no enabled channel is told), `POST /system/alerts/test {channelId}`
  (`host.alerts.test`), `POST /system/alerts/evaluate` (a pass now; holds still apply;
  `host.alerts.evaluate`); behind `destructive`, because each stops somebody being told:
  `PUT /system/alerts/rules/{id}` (`.rule.update`, can pause), `DELETE /system/alerts/rules/{id}`
  (`.rule.delete`), `PUT /system/alerts/mutes {ruleId, subject, muted}` (`host.alerts.mute`/`unmute`).
- **Tests.** `host_alerts_test.go`: validation and defaults, the state machine's holds and transitions,
  each kind's reading with made-up readings (the window's mean, coverage and band; space and inodes per
  mount; a crash told from a stop, a loop, a one-shot and a stop before the rule; every job but those a
  database rule follows), the restart window, and the store queries.
  `handlers_host_alerts_test.go`: the admin gate on every route, audit, firing once after the hold,
  unknown and unjudged passes, a muted recovery, both tests, a pause clearing state, an edit during a
  pass, and the server's own observer on staged backup jobs and a CPU rule with no samples.
  `events_test.go` covers `Covers`, `notifications_test.go` the message, `schema_host_alerts_test.go` the
  tables on fresh and upgraded installs, `lib/host-alerts.test.js` the page's words and form ranges, and
  `tests/browser/host-alerts.spec.ts` the page. Not verified here: a real container crashing under a
  live daemon end to end and a real channel's delivery (the readings and the delivery path are the ones
  the tests drive).

### Server heartbeat

An offline host cannot evaluate a rule or deliver a message. A separate monitor keeps the deadline and
the Telegram or Slack connection. See the [operator steps](../../guides/administration.md#hear-when-the-server-goes-offline).
The dashboard has no heartbeat destination by default. This signal is independent of account and Hub links.

- `api/host_heartbeat.go` runs under `Server.keep` at startup and every minute. Enabling or replacing an
  enabled URL wakes it immediately. It reads the sealed JSON setting `host_alerts.heartbeat` on each
  attempt. A missing, invalid, unreadable or paused setting sends nothing. A change cancels the
  previous request and discards any late result. The worker serializes sends and stops at shutdown.
- The monitor receives an empty HTTPS GET on port 443 with a ten-second deadline. Each TCP attempt
  has at most three seconds so a stalled first address leaves time for a fallback. The public-site
  parser and numeric dialer used by Hub site checks reject special-use addresses, including mixed
  DNS answers. TLS verification is mandatory. No environment proxy, redirects, cookies or response
  content are used. Only a fixed error or numeric status can reach the UI.
- `GET /system/alerts` includes `heartbeat` with configured and enabled flags, interval in seconds and
  optional last attempt, success and error since restart or edit. No part of the URL is returned.
  The three writes in `handlers_host_heartbeat.go` require `system.admin` and refuse Hub sessions.
  Behind `destructive`, `PUT /system/alerts/heartbeat` takes `enabled` and a new `url` (omit to retain)
  and `DELETE /system/alerts/heartbeat` clears it. `POST /system/alerts/heartbeat/test` sends a real
  ping to an enabled check. A failed delivery sets the returned status's error and marks the audit
  entry failed. Audit actions are `host.alerts.heartbeat.save`, `.delete` and `.test`.
- `host_heartbeat_test.go` covers URL rules, the wire request, cancellation and replacement.
  `handlers_host_heartbeat_test.go` checks authorization, sealed persistence and redaction.

## netsec: exposure and login history

The Security overview's SSH reading says the riskiest fact about how a login reaches a shell, from the
same `GET /ssh/config` the SSH page reads (an administrator's; anybody else's tile says so and asks for
nothing): *Keys only*, *Passwords allowed* in the warning tone, or *Root can sign in* in the danger tone
when `PermitRootLogin yes` stands beside password authentication, with the ports sshd listens on as its
hint (`components/security/ssh-reading.ts`, unit-tested). An absent directive is read as sshd's own
default, as the SSH page reads it. The Firewall reading says *inbound policy unknown* where
the backend reports none, rather than a dash.

The Security overview's Intrusion reading describes fail2ban only: its current bans and jails,
whether it is installed or running, or a status read that failed. It never infers that no engine
blocks repeated failures from a missing fail2ban. CrowdSec and the combined engine evidence remain
on Intrusion; a failed overview read stays unknown rather than being described as no protection.

`netsec` reads records the host already keeps rather than polling: the login record, sshd's own
lines for the failed attempts, and fail2ban's log (`handleBanHistory`). Polling a jail would invent
events between samples and miss every ban shorter than the interval.

### The login record

The record moved under the distributions in 2025: Debian 13, Ubuntu 25.04+ and openSUSE replaced
util-linux's `last`/`lastb` with `wtmpdb` (a SQLite file whose `last` prints `+0000` offsets and a
"wtmpdb begins" footer), sshd 10 no longer writes btmp, utmp went with it (Ubuntu 26.04's `who` prints
nothing while people are signed in; Tumbleweed has no `who`), and Debian 12+ has no `auth.log`
without rsyslog. So every read has sources in order, says which one answered, and is captured per
distribution in `netsec/testdata/logins/<distro>/` (Debian 12 and 13, Ubuntu 22.04, 24.04 and 26.04,
Rocky 9, Fedora, Tumbleweed, Arch; real output of the tools in those images, with sshd logins and
failures made inside them) and tested table-driven over every capture. Every tool runs through
`hostCommand` with `TZ=UTC0 LC_ALL=C`, so no time is read in the container's zone.

- **Who got in** (`GET /logins/history?limit=`, `netsec.LoginRecord`; `GET /logins` keeps the bare
  list): `last -x -w --time-format iso` (util-linux or wtmpdb, told apart by the footer), then
  `wtmpdb last`, then older flag sets for BusyBox, then sshd's accepted lines and the journal's boots
  (`source: "journal"`, or the auth log). Runlevel rows are skipped; `crash`, `down` and `gone` say
  how a session ended. Each answer carries `source`, `begins`, `more` (older records past the limit,
  paged by asking for a longer read, up to 2,000), and for every login sshd's "Accepted" line for it
  (same account, within 5 s, the same address) joins `method` and the key's fingerprint, `failedBefore`
  (refused attempts from that address in the day before: a guessed password is a run of failures and
  then an accept), and `first` (no earlier login in a record reaching two weeks further back; an
  answer cut at its limit reaches only as far as its oldest row, so an account whose last login is
  past the cut is not called new).
- **Who is trying** (`GET /logins/attackers?hours=&top=` and `/logins/failed`, both `system.admin`:
  a name typed at a login prompt is sometimes a password, so neither is logged nor audited): sshd's
  lines from the journal (`SYSLOG_IDENTIFIER=sshd`, `sshd-session`, `sshd-auth`, `--since` the window,
  newest first with `-r -n 200000`, turned back into order before folding) when the journal reaches
  back over the window (probed with one line `--until` its start). A public host's month can be
  hundreds of thousands of lines and journalctl reads a few thousand a second when the host is busy,
  so the read is bounded at 25 s and what it had by then is kept: newest first, that is the end of
  the window, with `capped` and `begins` at the oldest line read. A journal that does not reach back
  and holds no sshd line begins at its first boot (`--list-boots`), never "covered and quiet".
  Otherwise btmp read directly (384-byte records, backwards from the end to the window's start, never
  the whole file, at most 200,000 records and then `capped`; a torn last record is left out, an IPv6
  peer is read from `ut_host` where the address bytes cannot tell it from IPv4, `.gz` rotations are
  skipped and an unreadable rotation ends the read as not covered), when it reaches further, was
  written inside the window and holds a record (logrotate leaves an empty btmp where sshd no longer
  writes one). Any source that does not
  reach back and gives nothing to say where it begins counts as beginning at the read, never as exact;
  otherwise the journal or `/var/log/auth.log` /
  `/var/log/secure` with rotations (`.1`, `.2.gz`, `-YYYYMMDD`, yearless stamps dated against the
  file's mtime in the host's zone and never in the future, Feb 29 in the last leap year) with `begins`
  set where the source starts inside the window. The auth log is bounded at 256 MiB, spent from the
  newest file back (a compressed rotation is charged ten times its size), so a cut drops the oldest
  part and `begins` is the first line read, from any program. The file read partway starts at the line after the
  byte the budget reaches (passing over that line without holding it) and stops at the size it was
  measured at. Each file is opened when the budget is counted, so a rotation between counting and
  reading reads the files counted; it is opened as a regular file without waiting (`O_PATH`, `fstat`,
  then that descriptor reopened, so a FIFO or a device in a log's place is passed over, never opened),
  and its first stamp is read from the descriptor held, not the name again. The names are listed
  and then opened one by one, so each name and the file it leads to are taken again once every file
  is open, and a rotation in between counts the files again (at most three times): one file opened
  under two names (auth.log, then auth.log.1) read its lines twice, and the auth.log.2 the list did
  not hold was missed while `begins` said the record reached past it. A file met under two names in
  one count is read once. btmp is opened the same way, as a regular file only and each file once. A file that is shorter
  when read than when counted (logrotate's `copytruncate`) is read again as a read stopped by the
  time bound is, from the files listed again, with a budget of half what the first read managed in
  the time it took over the time left (at least 1 MiB, at most the bound). The files are read oldest first, so a read stopped by the time bound,
  which would have kept the oldest lines and lost the newest, is thrown away and the log read again from
  the newest back, an eighth of what it reached (at least 1 MiB), and cut like a byte-bound read. The
  whole read, the read again included, takes at most 20 s: the first gets 15 s and the read again the
  rest, and a read again stopped too keeps nothing and `begins` now. A read is also stopped when its
  request goes, and is not cached. After a journal that fails only at its own 25 s timeout the auth log
  gets what is left of 30 s (at least 5 s). One sshd read is shared by the requests that ask while it
  runs and need no further back than it reaches; it runs on no request's deadline, each request
  waits for it only as long as that request lasts (the handler's own timeout included), and it is
  stopped when the last one waiting goes, so a poll answers in about 30 s and never waits behind
  another request's read for longer than its own. A cut read that kept no
  whole line `begins` now. A compressed rotation holding
  more than its allowance is read short of its end; what came before it is let go and `begins` is the
  next file's first line, so no window has a hole in it. Every reader passes over a line longer than 64 KiB
  rather than stopping at it: sshd logs what a client sends as the account name. The sources are never summed. Each "Failed …" line is one attempt; a connection
  that named an account and left without one is one more; PAM's lines are never counted (they repeat
  sshd's). btmp writes two records for an attempt on a missing account, so it counts high, and the
  page says when it is the source. A bound that stopped the read sets `capped`, and every figure is a
  floor; a bound cuts the oldest end, so a shorter window answered from that read (the overview's day
  from the week's) that starts after its oldest line is whole and not `capped`. The summary folds by address (with `accounts`, how many names) and by account tried
  (`invalid` from sshd, `exists` from the host's accounts, and `noLogin` for one whose shell is
  `nologin` or `false`) and lists the `breaches`: an accept by password, keyboard-interactive or an
  unnamed method after failures from the same address (a key cannot be guessed, and failures before
  a key login are the client's agent offering its other keys); the scan is
  cached 30 s, the history 15 s, so three panels opening at once read once (an account's History
  reads the failures before the record for the same reason: the method join narrows that month). A console attempt has no
  address; it is counted and not listed.
- **Who is on now** (`GET /ssh-sessions`, `netsec.Sessions`): logind's sessions (`loginctl
  list-sessions` and `show-session`, class `user*`, not closing) merged with `who -u` by leader pid,
  by user and terminal, or by user, address and minute (Ubuntu 22.04's logind leader is not `who`'s
  pid). `/proc` gives the terminal from the leader's descendants, the foreground command (`running`),
  and the idle time from the terminal's access time. `how` is `ssh`, `console`, `local` or
  `dashboard`: the handler names this dashboard's own terminals by their process, and marks `you` on
  the session from the request's own address (never for loopback). The address is all it knows, so
  two people behind one NAT both match; the page says "your address", never "you".

`POST /ssh-sessions/{pid}/disconnect` (`system.admin`, inside `s.destructive`, ordinary confirmation,
audited as `ssh.session.disconnect` with `pid`, `tty` and `from`) acts only on a PID on the list just
built (never 1 or the backend's own; a PID that is not a 32-bit number is `400 invalid process id`,
never narrowed onto another process) and never on the session the dashboard runs inside (its leader is one of the
backend's ancestors, or logind put the backend in its scope: a development run or an install without
the container): `409 session_holds_dashboard`. Otherwise `loginctl terminate-session` where logind
knows it, `kill -HUP` otherwise — for a session only utmp lists, only once `/proc` shows its process
started no later than the login (plus two minutes for `who`'s minute), since a stale utmp row's PID
may belong to something else by now, which is `404 session_not_found` — then reads the list again
for up to three seconds. A session still
open answers `409 session_still_open` and is audited with `result: still_open`, rather than reported
ended; an unknown PID is `404 session_not_found`. A session whose leader has gone lists with no PID;
`POST /ssh-sessions/logind/{id}/disconnect` (same capability, `s.destructive`, audit with `session`,
`tty` and `from`)
ends it by logind's id (letters and digits, at most 64) with the same guard, the same answers and
the same three-second check, by `loginctl terminate-session` alone. An account's page ends one sign-in
(`DELETE` on the account's `/sessions`, `handleSysUserSessionsEnd`, with `pid`, or `session` with
logind's id for one whose leader has gone) through the same check, the session the account's own (another account's is `400`, one no
longer listed `404 session_not_found`, a PID of 0 or 1 `400 invalid process id` as on the Logins
route), and gets the same answers and audit (`endLoginSession`, mapped by `disconnectRefusal`); the page reads the account's sign-ins again whatever the answer. A host with no source for a read answers `503 login_history_unavailable` with
the sources tried and, from `/etc/os-release`, the package that brings `last` back (`wtmpdb` on Debian
13+, Ubuntu 25.04+ and openSUSE, `util-linux` elsewhere).

`netsec.Exposure` grades who can reach this panel (`tailscale`, `tunnel`, `private`, `public`, `open`)
from the allowlist and the host's interfaces. Each entry is graded by the whole range it holds, not
its first address: `100.0.0.0/8` holds addresses outside the tailnet and is `public`, an IPv4-mapped
entry (`::ffff:100.64.0.0/106`) is graded as the IPv4 range it is, and entries that together cover
one family's whole space (`0.0.0.0/1` with `128.0.0.0/1`) are `open` as `0.0.0.0/0` is. The tailnet
is `100.64.0.0/10` and Tailscale's IPv6 `fd7a:115c:a1e0::/48`; link-local ranges count as private.
Overlay devices are named by prefix (`tailscale`, `wg`, `tun`, `zt`, `nebula`; not `tunl0`, the
kernel's IP-in-IP device Calico brings up) or by the kernel's `DEVTYPE=wireguard` in
`/sys/class/net/<name>/uevent`, so a WireGuard link called anything else is still found. Tailscale's
device is the one carrying an address Tailscale itself gives this node (`Self.TailscaleIPs` from
`tailscale status --json`, read by `selfcfg.DetectTailscale`), so `tailscaled --tun=<name>` is found
whatever it is called and with IPv6 off, and Cloudflare WARP's device, which holds a CGNAT address too,
never is. The question is bounded (3 s) and its answer held for 30 s (`netsec/tailnet_self.go`): one
request asks at a time and the rest take the last answer. Where Tailscale is absent or does not
answer, the device is the one named `tailscale*` or holding an address in its `fd7a:115c:a1e0::/48`,
which no other network hands out; an ISP's CGNAT address on an ordinary device is not a tailnet, and
nor then is one on a renamed device of a host with IPv6 off. The kernel's own tunnels (`sit0`, `ip6tnl0`,
`gre0`, `gretap0`, `erspan0`, `ip_vti0`, `ip6_vti0`, `ip6gre0`) are no overlay. The backend shares the
host's network namespace (`network_mode: host`), so these are the host's devices. `TailnetInterface` names that device, for the boundary. The setting lives in an env file nobody re-reads after
install day, which is exactly why it belongs on screen. The handler adds `Client`, the address the
request arrived from — `DescribeExposure` stays pure — because every lockout guard on the Security
pages compares against that address and the pages should say what it is; the jail tuning offers it to
fail2ban's allowlist by name. The firewall-rule and ban guards are handed `networkClient(r)` instead,
which for a request on loopback is the address of the SSH session carrying the tunnel
([`OperatorAddress`](network.md#three-rules)): a rule that refuses that address cuts the tunnel, and
the browser with it.

`BanHistory` falls back to the last 20,000 journal lines when no fail2ban log can be read.
It skips lines without `Ban` or `Unban` before matching the full action, so routine failed
attempts cost only a scan of the line. For files it reads at most the last
`banLogTailBytes` (8 MB) of each fail2ban log and drops the line
the seek tears in half. Each log is opened only as a regular file and a link at its name is not
followed, as the auth log is: Ubuntu gives `/var/log` to the syslog account's group, which could
leave a pipe there that a plain open waits on for good, or a link to a device. fail2ban writes a "Found" line per failed attempt, so a host under a campaign
has a log of hundreds of megabytes, and the repeat offenders (`/fail2ban/offenders`) read it when requested; the tail holds the events every reader wants. The Intrusion
page no longer calls `/fail2ban/history`: its Activity section reads fail2ban's log itself, through
the `fail2ban` lens on the `/logs` routes, and — unlike the ban table it replaced — a host where
fail2ban writes only to the journal is read from `journal:fail2ban.service` rather than said to have
nothing.

**fail2ban is read the same on every release it ships as (0.9.22).** `fail2ban.go` parses what
0.11.2 to 1.1.1 print (Debian 12 and 13, Ubuntu 22.04, 24.04 and 26.04, Rocky 9 from EPEL, Fedora,
Arch and openSUSE Tumbleweed, each captured from its own package; captures under `netsec/testdata/fail2ban/<distro>/`, tested by
`fail2ban_distro_test.go`): a jail that reads the journal carries its `journalMatch` rather than an
empty file list, the banned list is capped at `maxBannedListed` (2000) with the exact count beside it
(`bannedCapped`), files the jail names that the host lacks are `missing`, and each jail's `banTime`,
`findTime` and `maxRetry` come with the status. One status read is shared for three seconds, each jail's
numbers for five minutes and the bans' times for fifteen seconds; a change made here drops them, and a
reading it overtook is remembered by nobody (`fail2banState.changes`). The client
is a Python program and starting it is nearly all a question costs, so a page's questions are put to
one `fail2ban-client -i`, a line each (`fail2ban_session.go`): the jails the last read listed are asked
about with the list itself, and a poll is one start however many jails there are. An answer that does
not look like one, and every client that does not work this way, is asked on its own, four at a time; a
ban, a release and a reload always are. An installed fail2ban that does not answer carries a `fault`
(`fail2ban_fault.go`): systemd's state for the unit, and from the unit's journal or the client why —
`missing-log` (a jail's log file is not on this host, Debian 12 without rsyslog being the common
case), `config`, `socket` or `permission` — with the line that said so. `POST /fail2ban/{jail}/journal`
(admin, audited) answers `missing-log`: it points that jail at the journal in the dashboard's drop-in,
then reloads the jail, reloads the configuration where the server runs without it, or starts
fail2ban where it could not start, and is done only once the jail answers its status. Where that
reload or start fails, or a jail that ran before the switch does not answer after it, the previous
drop-in is put back under the write lock (unless another change has landed on it since) and the same
reload or start runs again on it (`undoJournal`), and the error says both; the jail (or the server,
where it ran without that jail) is then asked again, and one still not answering is said. Once the
drop-in is written, the reload, the wait and any put-back run on their own two-minute clock, so a
dropped request cannot kill the reload halfway and leave the put-back unable to start. A switch kept
with its jail still not running (it was not running before) is audited `written_not_running` with the
file; one that failed after its write is audited `put_back`, or `written_not_put_back` where the
drop-in could not be put back or changed since, with the file too. Only a switch refused before its
write is a bare `failed`. It refuses
first on a host without systemd and where fail2ban's interpreter (the server script's `#!` line,
with its flags: Rocky's `-s` leaves out the user's site-packages) cannot import `systemd.journal`: the configuration test does not load that module, and Debian 12's
fail2ban installed without `python3-systemd` passed the test, then started with no jails at all
("Failed to initialize any backend"). Every drop-in write (`updateOverride`) is tested in a copy of
the configuration directory (`fail2ban-client -c <dir>/.jd-test-* -t`, a copy that is not whole is
never tested, since fail2ban calls an empty directory valid) and only then renamed over the live
file, so the live file is never one fail2ban refused, even when the request is cancelled or the
process dies part way. The copy is private (a `0700` directory, each file keeping its own mode:
`action.d` holds API keys), bounded before anything is read (5,000 files, 32 MiB), copies a linked
directory as a directory and leaves the drop-in out whatever kind of entry it is, and the candidate
is created fresh with no link on its way, so no write into the copy reaches the live files. A link to
a file is never kept by its text, which one level down would name another file: one into the
configuration names the same file in the copy (to the drop-in, the candidate), one elsewhere is
copied as that file with its mode, and a dangling one is left out; a configuration directory that is
itself a link is walked through its real name. The live write renames over the drop-in, so a drop-in
that is a link is replaced by a file, never written through. Each test is capped at runOnHost's 30
seconds; copies a dead process left are cleared by the next write and by the status reads after a
restart until none is left (those older than a write's two-minute clock, so a copy another backend
on the host may still be reading is kept, and never while a write of this process holds the lock).
A link loop under the configuration is followed four levels and then refuses the change as
untested, rather than testing a copy that leaves the loop out. Where the live configuration
already fails on the same named line the change is kept with a warning; on any other line, or where
neither test named a line (a killed test), it is refused. Writes take one lock, so two changes cannot
merge into the file the other replaces. A jail's name from the address is never one of the
configuration's own sections (`[DEFAULT]` there would set every jail), never starts with a dash or
a dot (`writableJail`, on every fail2ban mutation, before the host's client runs), and no section is
written for a jail the running server says it does not have. A ban takes an IPv4 or IPv6 address or
network (`IsBanTarget`), and the boundary gate refuses one that covers the caller. `/0`, any range
reaching into 127.0.0.0/8 (Debian names the host 127.0.1.1, systemd-resolved answers on 127.0.0.53),
one holding ::1, and the unspecified address are refused for fail2ban as for CrowdSec
(`refuseEveryoneOrLoopback`, which refuses what CrowdSec's single-address form already did): the
caller check alone never sees a ban of the other family. A release of an
address written another way than fail2ban holds it (`::ffff:192.0.2.6`, upper case) is asked again
in the form the ban route writes. Release all names the addresses in batches, since the jail-level
`--all` releases nothing, and its audit entry carries how many went even when a later batch failed;
the page asks first, naming how many. Where fail2ban
writes no log file the ban record (`/fail2ban/offenders`) is read from the unit's journal, and
`source` says which was read, or is empty where fail2ban kept no record.

`GET /fail2ban/{jail}/bans` (any reader of `/fail2ban/`, whose status already lists the addresses) is who the jail holds with when each ban began and ends, from
`fail2ban-client get <jail> banip --with-time` (`fail2ban_bans.go`). Every release prints the same
`IP \tstart + seconds = end`, in the host's local zone, with `+ -1 = 9999-12-31 23:59:59` for a
ban that never ends (`permanent`); a line it cannot read keeps the address without times, and the
list stops at 2000 (`capped`). `GET /security/blocks` asks the same of every running jail that holds
anyone (in one session of the client, kept 15 s, `Fail2banBanTimes`), so a fail2ban holder in the merged list says
`since`, `until` or `permanent` as CrowdSec's decisions already did.

**Each area's own log is read on its page, and login records stay the administrator's.** SSH reads
`auth.log`, else `secure`, else the journal's `sshd`, `sshd-session`, `sshd-auth`, `sudo`, `su` and
`systemd-logind` lines (`journal-id:`), through the `auth` lens; Firewall reads `ufw.log`, else
`kern.log`, else the kernel ring (`kernel:`), forced through the `firewall` lens since kern.log is
mostly other things; Intrusion reads `fail2ban.log`, else its unit's journal. Each page asks after its
own files with `GET /logs/source` rather than the whole log index, and names in the pane why it fell
back — the file is missing (404) or outside `JD_LOG_ROOTS` (400). The auth lens leaves a failed or
invalid login at info — its tone in the UI carries it, and a public SSH log must not be a sea of amber —
and raises only a failed `sudo` or `su` and sshd's too-many-attempts to warn. The same reasoning that
puts `/logins/failed` behind `system.admin` applies to these lines, and the log routes enforce it on the
source rather than on the page: auth.log, secure, their numbered generations and anything resolving to
them — including a link among another file's generations, and a PM2 process's out or error file, which
its owner names — the `ssh`/`sshd` units, and a `journal-id:` naming any of those programs or `login`
are refused to anyone else on every `/logs` route and left out of `/logs/sources`
([Logs](docker-files-logs.md#logs)).
The SSH page makes no log request for a non-administrator. **The whole journal (`journal:`) is still
readable at `read`, as it was before the gate** — narrowing it to sshd is what is gated — so a determined
reader without the capability can find those lines in the unfiltered journal; that is a known gap, not
the boundary.

Security pages display exposure, firewall, SSH, intrusion and connection records directly. The
security posture collector, findings UI and `GET /security/posture` were removed in 0.7.5. Exposure
returns the observed access arrangement without a recommendation. `port_reach.go` retains the binding
and firewall attribution used by listener inventory and requested connection diagnostics. The SSH
editor exposes current values, options and legal constraints without `recommended` or `secure`
judgements. Its lockout guards, preview, confirmation, audit and recovery still apply.

## sshd

`netsec/sshd.go` reads the **effective** config (`sshd -T`, falling back to parsing) — a file setting
`PasswordAuthentication` twice does not behave the way it reads. Two sshd semantics are load-bearing and
get read backwards by anyone treating the file as an ini: the **first** value wins, and everything after
a `Match` is conditional **until the end of the file it is in** (checked on Debian 13 and Fedora: an
`Include`d file starts unconditional again). `Port` and the four `Allow`/`Deny` lists are the exceptions
that accumulate across every line and file. The parser (`sshd_layout.go`) reads the whole tree — the main
file, its `Include`s (relative to `/etc/ssh`) and their globs — records where each value is set
(`SSHSetting.Origin`/`OriginLine`) and every `Match` block with its file and line (`SSHDConfig.MatchBlocks`;
`Own` marks the backup partners' drop-in).

Where sshd lives differs by distribution, and every variant is a fixture under
`netsec/testdata/sshd/<distro>/` (`sshd -T`, `sshd -V`, `os-release`, the default config tree, captured
from the official images of Debian 12/13, Ubuntu 22.04/24.04/26.04, Rocky 9, Alma 8, Fedora, openSUSE
Leap 15.6 and Tumbleweed, and Arch; `sshd_distro_test.go` reads them all):

- The binary is `/usr/sbin/sshd`, or `/usr/bin/sshd` on Arch. `sshd -T` prints lowercase keys before
  OpenSSH 10.6 and CamelCase after (Fedora, Arch, Tumbleweed); lists one name per line.
- The main file is `/etc/ssh/sshd_config`, or Tumbleweed's vendor `/usr/etc/ssh/sshd_config`, which
  includes both `/etc/ssh/sshd_config.d/*.conf` and `/usr/etc/ssh/sshd_config.d/*.conf`. Alma/RHEL 8 and
  Leap 15.6 include no drop-in directory at all.
- OpenSSH before 10 refuses `-T` and `-t` while `/run/sshd` is missing (Debian 12, Ubuntu 22.04/24.04
  in a fresh container, or a host where the unit never started): `ensurePrivsep` creates it and asks
  again, instead of reading the file and failing every apply as "rejected".
- Arch's `AuthorizedKeysCommand /usr/bin/userdbctl ssh-authorized-keys %u` reads the same files; any
  other command (`sss_ssh_authorizedkeys`, LDAP) hands out keys no file holds, so
  `SSHKeySources.Partial` says the key list may be short and the lockout guard does not claim nobody
  has a key.

`GET /ssh/config` (`SSHDView`) adds what only the SSH page reads: the unit and whether it runs
(`systemctl show` on `ssh.service` and `sshd.service`; a socket holding the port counts as running), the
version (`sshd -V`, which pre-9 releases answer with a usage error that still carries it), the host keys'
public halves with their SHA256 fingerprints, and sshd's own message when `sshd -t` refuses the
configuration (`Invalid`). With no sshd it sends the package and command that install one, read from
`/etc/os-release` (`apt`, `dnf`, `zypper`, `pacman -S openssh`). Only directives the installed sshd prints
are offered: offering one it does not know writes a line that stops it starting. Every account in
`/etc/passwd` is read for keys through `AuthorizedKeysFile`'s patterns (`%h`, `%u`, `%U`, `%%`, absolute or
relative to the home; only the first `AuthorizedKeysFile` line counts, as in sshd), each file read
through `readRegularWithoutWaiting`, which never opens what sshd would refuse. Links are followed, as
sshd follows them, but the name is resolved with `O_PATH`, which opens nothing: the dashboard reads as
root where sshd opens a key file as the account, and opening `/dev/watchdog`, which a key file can link
to, would arm the hardware watchdog. That descriptor is judged first: `fstat` refuses anything but a
regular file (a FIFO, a device, a directory), and `fstatfs` refuses a file on /proc, /sys or another
filesystem the kernel makes up as it is read (`kernelMadeFS`: /proc/kmsg calls itself regular, and a
read of it takes the host's kernel messages from rsyslog) or on FUSE, whose open and reads wait on its
daemon whatever `O_NONBLOCK` says. Only then is the file opened, through `/proc/self/fd`, non-blocking,
and checked to be the one judged (device, inode, still regular). Those checks are `openJudged`, the
one place a host file is judged and opened for reading: the engines' opener (`regularFromPathFD`,
below) calls it too, so the two cannot drift apart (`TestTheKeyReaderAndTheEngineOpenerJudgeAlike`).
Such a file holds no key instead of
hanging every read or touching a device (`TestAKeyFileLinkedToADeviceIsNeverOpened`,
`TestAFileOnFUSEIsRefusedBeforeItIsOpened`) — at most 1 MiB and 500 keys; a key is sent as its type, bits,
fingerprint, comment and options, never the key. An account whose shell refuses logins is marked
`NoShell`; one whose every key carries `command=` or `cert-authority` is `confined`. Homes that cannot be read are counted, not fatal. Accounts that exist only in LDAP or SSSD
are not seen.

SSH apply and boundary preview both validate and canonicalize the submitted directives before
checking the operator's access. Two names for one directive in the same change are refused.

`sshd_apply.go` writes in the proxy editor's order: refuse certain lockouts → simulate → write →
`sshd -t` → check `sshd -T` took the value → label the port for SELinux → move the socket → reload.

- The write target is `sshd_config.d/00-just-dashboard.conf` **when the tree includes that directory
  anywhere**; otherwise the main file, where the directive is replaced in place and later duplicates
  commented out. The name sorts first because the first value wins: as `99-just-dashboard.conf` it lost
  to cloud-init's `50-cloud-init.conf` and an apply reported success while changing nothing. A legacy
  `99-just-dashboard.conf` is folded into the new file and removed in the same apply (`foldLegacy`); a
  line in it that another file was beating moves as a comment naming that file, because in the earlier
  file it would win and switch on a value nobody staged (a `PasswordAuthentication no` cloud-init had
  beaten would have turned passwords off on an unrelated save, past the lockout guard). Only the lines
sshd adds up move as they are (Port, ListenAddress, HostKey, HostCertificate, AcceptEnv and the
Allow/Deny lists); `SetEnv` keeps its first line and `Subsystem` its first line per name, so a
losing one of either moves as a comment (OpenSSH 9.2 refuses a second `Subsystem sftp` outright, 9.9
keeps the first). `PerSourcePenalties` (9.8+, global only) keeps each sub-key's first value across
lines and any sub-key turns penalties on over an earlier `no` (`servconf.c`, 9.8p1 and 10.0p1), so a
line of it that sets a sub-key no earlier line set moves as it is, and only one whose every value an
earlier line set moves as a comment (`sshd_penalties.go`).
  `SSHDConfig.LegacyFile` says the old file is still there, and the review names the move.
- **Going back to 0.9.21 or earlier moves the drop-in back** (`sshd_downgrade.go`). Those versions read
  and write only `99-just-dashboard.conf`, so with `00-` left in place every setting named in both would
  keep this version's value whatever they saved. `scripts/manage.sh rollback` runs
  `just-dashboard --ssh-downgrade [--check] VERSION` (`backend/cmd/server/ssh_downgrade.go`) with the
  running image before the older images come back. A `:previous` backend that knows the command
  itself (it prints `usage: --ssh-downgrade`) reads `00-` and gets no step, whatever its number:
  versions compare by number, so a `0.9.3` would sort below `0.9.21`. Otherwise VERSION is what its
  `jd` calls itself, and only one at or below `0.9.21` (`lastLegacySSHVersion`, the last release that
  never writes `00-`), or one that cannot be read, gets the step. The rollback stops the backend
  before the move, so no SSH save between the move and the recreate puts `00-` back or opens a change
  the older version cannot settle, and starts it again if the move refuses. Under the network journal
  lock, waited for at most one of the command's two minutes so the move keeps time for sshd, it refuses while an SSH change is in any
  unsettled phase (`netx.WithSSHChangesSettled`, below), then
  `PlanSSHDowngrade` writes `00-`'s unconditional lines, then whatever `99-` held, then the Match blocks of
  both, drops the "named to sort first" header, and compares every value sshd decides and the Match order
  before and after (`decidedValues`, `matchesReordered`). Read after cloud-init's and the distribution's
  drop-ins, a line can lose (a `PasswordAuthentication no` beaten by `50-cloud-init.conf` would switch
  passwords back on), so any change refuses the move, naming the line that would decide each setting,
  and nothing is written. `ApplySSHDowngrade` keeps `00-` as `.bak`, writes `99-` atomically (a new
  one takes `00-`'s mode), removes `00-`, runs `sshd -t`, and compares `sshd -T` before and after
  (both with the privilege-separation retry); a failure of either puts both files back. An `sshd -T`
  that cannot give the before reading, for any reason the retry does not mend, refuses the move before
  anything is written (`ErrSSHDowngradeUnchecked`, audited as a failed `ssh.downgrade`): the after
  reading would have nothing to be held to, and an sshd that cannot read its files now would fail
  `sshd -t` after the move as well. A host with no sshd binary has no reading to compare, and its
  `sshd -t` cannot run, so a move made there is put back and says why. `--check` asks both before
  anything is written (`CheckSSHDowngrade`: the before reading, or `sshd -t` when there is no binary),
  so the rollback says it before it stops the backend. sshd is not
  reloaded, because what it uses has not changed. A move that wrote `99-` and stopped before removing
  `00-` is recognised (`movedFrom`: `99-` is exactly what moving `00-` into its old content writes) and
  finished by removing `00-` alone, checked against the files as they were before it began, so no line
  or Match block lands in `99-` twice. Each move tried is audited as `ssh.downgrade` (root, actor
  `cli`, with the version, both files and any error) in the dashboard's store; a store that cannot be
  opened is said and does not stop it.
  The dashboard's own updater needs none of this: it runs the image of the version it updates from, so
  its rollback never lands below the version running it.
- **A save changes only what was staged.** The plan reads the tree before and after the write;
  any unconditional value that moves and was not staged (read as sshd reads it: lines that add up as
  a set, `Subsystem` by name, `PerSourcePenalties` by sub-key, anything else by its first line), or a
  change in the order of the
  `Match` blocks that can change what a connection gets (of two that match one connection the earlier
  decides, and the fold can move an old block ahead of another; `matchesReordered` counts a swap
  only of two blocks that set a keyword in common that goes by its first value and could both match
  one connection, so an old block for another account moves past the backup partners'
  `Match User jdpeer-…` blocks, which sort before it), refuses the change as
  `409 would_also_change` (`ErrSSHSideEffect`, audited `refused_side_effect`). Every captured
  distribution saves its ordinary changes past it, with and without the old drop-in
  (`TestEveryDistributionSavesItsOrdinaryChanges`). A plan is checked under
  `sshdWriteMu` against the files it was made from (the socket drop-in too, where it moves the socket), so two saves reviewed together cannot write over
  each other: the later one fails with *review it again* (`ErrSSHChanged`). A pending apply refused
  that way wrote nothing, so its change is settled without restoring its snapshot
  (`netx.AbandonSSHChange`): taken before the other save wrote, putting it back would undo that save.
  The error names the file that changed. A put-back after a failed step writes each file whole
  (`replaceFile`) and a put-back that fails is reported as such (`ErrSSHRestore`, which the job's
  error passes on as it is), never as *restored*. sshd's files, their `.bak`, the backup partners'
  drop-in, the socket drop-in and fail2ban's jail drop-in are all written one way (`swapInFile`): a
  temporary file beside the target, its mode set on the open file rather than by name after the
  close, synced, then renamed over it.
  `matchesReordered` reads each block's whole criteria (the page's `Criteria` is clipped at 200
  characters) and its lines, so two blocks with the same criteria that set a keyword to different
  values are told apart. Two blocks cannot both match when a criterion both carry cannot hold for one
  connection (`sshd_match_disjoint.go`, read as `match_cfg_line` tests each): `User` and `Host` lists
  of plain names that share none (`Host` in lower case), `Address` or `LocalAddress` ranges whose every
  overlap lies inside one negated range of either (`addr_match_list`, `net/netip`), or two `LocalPort`
  numbers. `Group` never makes two blocks disjoint, since one account is in many groups. A quoted,
  escaped or patterned name, a list past 64 names or 8 addresses, an IPv4-mapped or zoned address, a
  repeated criterion or an unknown one reads as able to meet anything, and the pairing stops at 256
  blocks, past which any change of order counts.
- The plan is simulated against the tree before anything is written; a value another file still sets
  first is refused as `409 not_in_force` naming that file and line, and a port another `Port` line keeps
  open is refused the same way, and so is a port move where a `ListenAddress` names its own port
  (sshd listens there whatever `Port` says; after the write, every `listenaddress` `sshd -T` prints
  must carry a wanted port too). After the write `sshd -T` must report every changed value, or the file
  is put back and the job fails with *the previous file was restored*. `sshd -T` without `-C` applies no
  `Match` block, so a block setting a changed directive is not refused: the plan names it
  (`SSHMatch.Keys`, which counts the keywords of a file an `Include` under the block names, one level
  deep; `SSHApplyPlan.Conditional`), the job says that block keeps its own value for whom it
  matches, and the review lists it.
- `guardSSHLockout` refuses the certain cases: no way in that a keyed account can still use. Passwords
  count when `PasswordAuthentication` or keyboard-interactive with `UsePAM yes` is on (PAM asks for the
  same password). A key counts only for an account that `PermitRootLogin`, `AllowUsers`/`AllowGroups`
  (wildcards included) and `DenyUsers`/`DenyGroups` let in and whose shell allows a login, and only when
  some `AuthenticationMethods` list can be satisfied, and not when its every key is `confined`. Whatever
  passwords do, a change to the allow and deny lists or root login that admits no account with a login
  shell is refused (only when the account files could be read, and only where `nsswitch.conf`'s
`passwd` and `group` lines name local sources alone: a host that also takes accounts or groups from
sssd, LDAP, winbind or NIS logs people in as accounts, and in groups, no local file lists; there the
apply job says before it writes that the lists were not checked). Keys are still judged by the local
files on such a host, which errs toward refusing and is what the page says ("No account holds a
key"); an `AuthorizedKeysCommand` marks them partial instead. A `DenyUsers` pattern with a host part
(`alice@203.0.113.5`) shuts the account out from that host only, so neither guard counts it as
denying the account; a host part of wildcards alone (`alice@*`, `*@*`) is every host, as sshd reads
it, and counts. A `Match` block that sets its own
  authentication keeps it for whom it matches (its first value per keyword, an `Include`d file's
  included), so an authentication change that leaves an existing block other than the dashboard's own
  with no way to authenticate is refused, naming its file and line. Disabling
  passwords where somebody has a usable key is correct and must never be blocked.
- The directive list is **closed** (`sshd_directives.go`) — an open set makes this a config editor that
  can take the machine off the network. It has four groups (Authentication, Access, Sessions,
  Forwarding): `KbdInteractiveAuthentication` is written as `ChallengeResponseAuthentication` on an sshd
  that knows no other, `AuthenticationMethods`, `MaxStartups` (`start:rate:full`), `LoginGraceTime`,
  `ClientAlive*`, `AllowGroups`, `DenyUsers`, `DenyGroups`, `X11Forwarding` and several ports joined the
  list in 0.9.22. Every value is checked for a newline.
- `Port` takes one to eight distinct ports, written one line each. `guardSSHPort` refuses a move to a port
  a default-deny firewall has no rule for. On an SELinux host in enforcing mode the new port is labelled
  `ssh_port_t` with `semanage port -a` (then `-m` where it is already defined); without `semanage` the
  move is refused as `409 selinux_port` with the exact command to run.
- `AllowUsers`/`DenyUsers` are `kind: "list"`, normalised through `strings.Fields`. An emptied list is
  commented out — sshd refuses to start behind a bare keyword.
- The bastion directives (`allowtcpforwarding`, `gatewayports`, `allowagentforwarding`, `permittunnel`,
  `maxsessions`) lead the SSH page's Forwarding section. Forwarding choices
  do not enter `guardSSHLockout`: forwarding cannot cost access to SSH itself. They can cost access
  to the dashboard, though: a request arriving on loopback came through an SSH tunnel,
  which rides on TCP forwarding, so `handleSSHApply` refuses `allowtcpforwarding no` or `remote` from
  one with `409 would_lock_you_out` (the current tunnel would stay up and the next would be refused).
- `permitrootlogin` folds `without-password` onto `prohibit-password`, because `sshd -T` still prints the
  deprecated spelling distributions ship as default and a dropdown missing it renders empty.
- The reload is `systemctl try-reload-or-restart`, which never starts a stopped sshd: a save on a host
  whose sshd is stopped writes and tests the file and says it is not running (`NotRunning`). The page
  offers Start through `POST /systemd/{unit}/start` behind `service.control`. `rc-service` and `service`
  remain the fallbacks. A read-only `/etc` or an immutable file is explained in words.
- **A pending apply is kept only once this session returns a fresh dashboard response.** With
  `X-JD-Network-Apply: pending` (the SSH page sends it wherever `GET /network/changes/current` says the
  independent watchdog is available, behind a "Restore unless confirmed" switch), `handleSSHApply`
  plans as before, then `netx.BeginSSHChange` snapshots every file the plan writes
  (`SSHApplyPlan.Files`: the managed file, the legacy drop-in it removes and, for a socket port move,
  the socket drop-in) into the network journal with subsystem `sshd`, arms the ninety-second
  `systemd-run` timer and only then starts the job. The change reads `begun` until the job reaches
  its write: there, under `sshdWriteMu` and once the plan is found current,
  `netx.HoldSSHChange` (`SSHApplyPlan.HoldWrite`) moves it to `prepared` under the journal lock and
  holds that lock until the files are written (deferred too, so a panic cannot keep it). The timer
  settles a `begun` change without restoring anything (it wrote nothing, and its snapshot would undo a
  save another apply made while this one waited for the lock), the hold then refuses it
  (`ErrSSHChangeSettled`, nothing written), and a `prepared` change, from this release or a journal
  0.9.2 left, is put back whole. The hold also refuses a change whose snapshot is not what its files
  hold at the write (`ErrSSHSnapshotChanged`, then abandoned with nothing put back): the plan was just
  found current, so such a snapshot was taken while another save's files were on disk, one that save
  then put back, and the watchdog would have restored that refused configuration. The socket move, the one step after the write that a restore run
  before it does not undo, runs through `netx.GuardSSHChange` (`SSHApplyPlan.GuardSocketMove`): under
  the journal lock while the change is still `prepared`, so the timer waits for it, and refused
  (`ErrSSHChangeRestored`) once the timer has put everything back. The hold, the guard, the abandon
  and the finish take the journal lock alone, never netx's service mutex, so an SSH write does not wait
  behind an unrelated network change. A network change still takes the service mutex and then waits for
  the journal lock behind a socket move or a failed apply's put-back (up to a minute); the drift read,
  which also takes the mutex, waits for it at most two seconds and then reads without it, saying the
  network changed during inspection ([drift](network-drift.md)). A change the timer settled before its job finished is never reported as applied.
  The job's body is `pendingSSHJob`; `TestThePendingSSHJobHoldsAbandonsAndGuards` runs its branches
  against a real journal with the apply stood in (`applyPendingSSHPlan`). The journal accepts only `sshd_config`,
  `sshd_config.d/00-just-dashboard.conf`, `sshd_config.d/99-just-dashboard.conf` (the legacy name, so
  a recovery can put it back) and
  `<ssh|sshd>.socket.d/10-just-dashboard.conf` beside the boot unit, and an undo vocabulary of
  `reload` (`systemctl reload-or-restart ssh`, then `sshd`) and `socket <unit>` (`daemon-reload`,
  `restart`); any other file, command or subsystem is refused before recovery touches anything. A
  reload or socket failure, which an immediate apply reports as partial success
  (`SSHApplyResult.Failure`), restores the snapshots at once in pending mode. The confirmation is the
  network one — verify, then confirm within thirty seconds, from the same account, session and
  source — and the global notice words it as an SSH change. Unconfirmed, the standalone
  `--network-recover` helper restores the files and reloads sshd without the backend; at boot it
  uses `--no-block` and `try-reload-or-restart`, since the recovery unit is not ordered against sshd.
  A journal is one change at a time: a pending SSH change blocks network changes until it is
  confirmed or recovered, and the other way round. It blocks an immediate SSH save too
  (`409 ssh_change_pending`, audited `refused_pending_change` with the phase): the watchdog restores
  the files it snapshotted, so a save written on top of the pending one would be undone with it after
  its job said done. That check runs when the save is asked for, and its job can then wait behind a
  pending apply's write; a pending apply that fails after writing puts its own files back, which lets
  the immediate plan pass as current, and its finish would then restore the journal's snapshot over the
  save. So the immediate write checks again under `sshdWriteMu` (`netx.HoldImmediateSSHWrite`, the
  plan's hold): it refuses while an SSH change is unsettled, with the same words and nothing written,
  and holds the journal lock while it writes. A change put back only in part (`degraded`) holds it as well, since boot recovery
  restores it again at every boot; the refusal says so, and the global notice offers the administrator
  who applied it "Restore again" (`POST /network/changes/{id}/recover`, which accepts a degraded change).
  When that account is gone, disabled or no longer an administrator who may restore, any administrator
  who passes the route's destructive gate may (`netx.RecoverChangeAs`; `GET /network/changes/current`
  says `orphaned`), audited as that administrator with the owner named. A restore that keeps failing
  (a read-only `/etc`, say) can be pressed again as often as needed and runs again at every boot; until
  one succeeds every SSH save and journaled network change stays refused, and there is no verb that
  clears the journal without restoring.

**Where sshd listens is not always sshd's decision.** Ubuntu ships socket-activated SSH by default on
24.04+: `ssh.socket` holds the listener, `sshd_config`'s `Port` is read, reported by `sshd -T`, and
ignored — which made the port control the one setting that reported success and did nothing.
`sshd_socket.go` reads and writes the unit alongside the daemon; `SSHDConfig.Socket` carries which unit
holds the port and which port that actually is. A move writes a drop-in and **restarts** (systemd
rebinds addresses only on restart; `daemon-reload` leaves the old port bound while reporting success).
Three drop-in details, each found against real systemd:

- An empty `ListenStream=` before the new one, because systemd *appends* — without it a socket moved to
  2222 still answers on 22.
- Both families named explicitly: a bare `ListenStream=2222` binds the IPv6 wildcard, and under
  `BindIPv6Only=ipv6-only` that takes IPv4 SSH off the machine.
- `BindIPv6Only=ipv6-only` repeated in the drop-in, since naming both addresses is only legal with it.

A socket that will not restart on the new port may be listening on none, so the apply puts the sshd
files and the socket drop-in back, restarts the socket on them and fails (`ErrSSHSocket`), in immediate
mode as in pending mode, rather than reporting the file written. The put-back's `daemon-reload` and
restart run on their own 30-second clock, not the job's: a job cancelled or timed out while the socket
restarted is the likeliest way there. A put-back that fails too is said (`ErrSSHRestore`: SSH may not
be listening on any port), never *put back*. The drop-in is written whole (`replaceFile`), so systemd
never reads half of one. A socket drop-in that exists and cannot be read refuses the plan,
since read as absent the put-back would delete it.

Addresses are rewritten rather than replaced (a socket bound to one interface stays bound to it), with
wildcards as fallback. Refusing the move would have been the safe-looking choice and would leave the
control broken on the commonest server distribution.

Network diagnostics, managed networking and the complete probe inventory are documented in
[the network module guide](network.md#diagnostics-and-host-support). Diagnostics remain administrator-only;
packet summaries can contain sensitive decoded fields and have bounded time/output.

## Firewall: one page, three backends

The page is `/network/firewall` since 0.7.1, in the Network section beside the gateway table the
[network module](network.md) owns; the routes below are unchanged. A port forward or NAT entry made there
admits its own connections past these rules by a connection mark, so it needs no rule here
([forward admission](network.md#gateway-and-protection)).

`netsec/firewall.go` dispatches to ufw, firewalld, the network module's owned nftables table or
iptables (`firewall_{ufw,firewalld,nft,iptables}.go`).
`RecentStatus` (`firewall_cache.go`) is `Status` for a page that polls it — a container's
`GET /docker/containers/{id}/routes` and a stack's `GET /docker/stacks/{name}/routes`, every few seconds from every open container or stack page: a reading begun
up to five seconds ago is reused (its age counts from the start of the read, so a slow read is not
passed on as fresh), concurrent callers share one read, and a read runs detached from the request that
began it and from its values (30-second bound), so a closed tab neither cancels it for the others nor
starts another. Every change the dashboard makes to the firewall drops the reading, and a read that
started before the change is not kept; a failed read is never kept. That is netsec's own changes
(rules, defaults, enable, logging, reset, the owned table, an applied plan) and, through
`netx.Service.OnFirewallChange` wired to `FirewallChanged` in `api/modules.go`, the network module's:
every committed network change (the owned table reloads with it), a guarded ufw or firewalld change once
its recovery is over, and every recovery it runs (a missed confirmation, a reverted change, a drift
repair). A change made outside the process — by hand, the assistant's shell, or the host's recovery
timer — shows once the reading is five seconds old. The Firewall page's rule list and access checks
and the network overview use `SharedStatus`. They join an ongoing read in the same generation and
never reuse a completed one. Each access check evaluates the requesting client's own paths. Rule
changes and their verification continue to read `Status` directly.
**Validation and both lockout guards live in the dispatcher**, so a fourth backend cannot be added
without them — that placement is the reason the refactor was worth doing. The shared `run` is a
**variable** so recorded transcripts can stand behind it; the fixtures in the three test files are copied
from the tools themselves, since a host running one backend is no way to check the other two.

ufw's grammar has shapes that are accepted and mean something else, checked against a real ufw with
`--dry-run` (`TestUFWAppProfileGoesInATargetClause`):

- **An app profile is a destination, and only a `to` clause reads it as one.** `allow in app OpenSSH` is
  refused; `allow in from 10.0.0.0/8 app OpenSSH` is accepted and binds the profile to the *source* port.
  Every rule names both ends: `from <src|any> to <dst|any>`, `app` inside `to`.
- **`ALLOW FWD` is a third direction** (ufw-docker writes many). An unrecognised direction leaks into the
  source address, and a rule parsed with no direction reads as inbound — which let a host whose only
  rules were forwarding rules pass `admitsAnything` and switch its inbound default to deny. They are
  refused by `replaceRule` and hidden from the edit control.
- **The destination column carries an address when the rule names one** (`10.0.0.5 5432/tcp`), so the
  port is its last field; `presetForRulePort` expands the lists and ranges the form itself writes
  (`6379,6380`, `8000:8010`) before consulting the catalogue. Both were silent: the rule parsed and the
  catalogue warning never fired.
- **ufw writes every rule twice and deletes one of them.** The page folds "(v6)" duplicates away, which
  is right for reading and was catastrophic for deleting: closing a port removed the IPv4 line and *hid*
  the standing IPv6 one. `DeleteRule` reads the rule first and finds its twin **afterwards** by shared
  fields (`sameRule`) — afterwards, because a delete renumbers everything below it.
- **ufw answers a duplicate by doing nothing and exiting zero.** "Skipping adding existing rule" read as
  success, and the `number+1` delete that followed removed the rule *below* the one being edited.
  `AddRule` reports `errRuleExists`, and only when *nothing* was written (a v4 accepted with its v6 twin
  skipped is a real add).
- `AddRule` has `insert` because ufw stops at the first match — a deny added after a broad allow does
  nothing at all, which looks exactly like a deny that works. **A source-only deny or reject with no
  position goes in front on its own** (`blocksASource`, `frontPosition`): that is what "block this
  address" from the Connections, Intrusion and Logins pages writes (the Connections page's as a
  recorded block, below), and appended after `allow 22` it
  never saw the SSH traffic it was written to refuse. The positions are ufw's, checked with
  `--dry-run` against a real dual-stack host: an IPv4 block at 1, an IPv6 block at one past the last
  IPv4 rule (ufw numbers the v6 rules after the v4 ones and refuses an insert outside the family's own
  range), and an empty family appended to, because ufw refuses `insert 1` into nothing. An explicit
  `position` is kept.
- **A block from the Connections page has a reason and an end** (`netsec/blocks.go`,
  `network_address_blocks`). `POST /firewall/blocks` (admin, audited) validates one remote address
  (no loopback, unspecified or multicast), a one-line reason, a length of five minutes to ninety days
  or none, and an optional saved diagnostic run as its incident (checked to exist), then writes the
  same source-only deny through `AddRule` with the caller's address — so the lockout guard refuses
  the operator's own address — commented `jd-block <id>`. The rule goes in before the record; a
  record that cannot be written takes its rule back. An address already blocked, or already denied by
  a plain rule somebody wrote, is refused rather than shadowed. A loop started with the server lifts
  ended blocks every minute, removing exactly the block's rule — found by its comment, or on a
  firewall that keeps no comments by its exact shape, which creation refused to duplicate — reading
  the list again before each delete; a failed removal leaves the block active with its error and is
  retried, and each outcome is a `system` audit entry (`firewall.block.expire`). Lifting only ever
  opens the firewall, so the loop can cut nobody off. `GET /firewall/blocks` (the rules' standing)
  lists them with whether the firewall still lists each rule; `DELETE /firewall/blocks/{id}` (admin,
  destructive) lifts one now. The Intrusion and Logins pages keep the plain permanent deny.
- **A ban is a deny rule wearing another name**: `netsec.Ban` refuses the caller's own address, the same
  guard the firewall route has, and the jail sheet now reaches it. `IgnoreIP` writes through to the
  jail.d drop-in — `addignoreip` changes only the running server.

firewalld differs in ways that are the work: no rule numbers (a zone holds services, ports and rich
rules, each removed by handing back exactly what was added — numbers are positional from
`Service.Status`, and `Rule.Handle` is never serialised or accepted from a client), everything written
`--permanent` and reloaded (a runtime rule dies at reboot), ports spelled `8000-8010` with no multiport
at all (validation accepts the ufw spelling and `firewalldPorts` translates, one rule per port in a
single call rather than a partly-applied rule), and `AppProfiles` returning predefined services by name
only, since resolving several hundred would be a subprocess each — which is why the picker is searchable.

**iptables is read-only on purpose**: it has no persistence of its own, so a rule added here works until
reboot and leaves a page saying protected in front of a host that is not. `FirewallCapabilities` lets
each backend declare what it can do and `ReadOnlyReason` explains the absence — a greyed-out button with
no reason is worse than one that is not there. Its chain verdict arrives in the shared words
(`iptablesPolicyWord`: ACCEPT → allow, DROP → deny, REJECT → reject; `Default` keeps the verdict
verbatim). The structured policy is compared against `"allow"` by the exposed-port
grading and `guardSSHPort`, and `"accept"` matched none of them: an iptables host with an ACCEPT
policy was never told its inbound default was allow, had every exposed database graded as though a
firewall were refusing it, and was refused an SSH port move as a lockout the policy could not cause.

Cross-cutting:

- `FirewallStatus` carries the three default policies structured plus the logging level: allows in front
  of a default of *allow* are decoration, and a firewall that drops silently leaves no record.
  `ufw status numbered verbose` is rejected by ufw outright — it takes exactly one of the two words — so
  the old single call returned no rules and reported every firewall as inactive. Two calls now:
  `numbered` for rules, `verbose` for policy (soft failure).
- **What ufw printed last stands for a page while nothing it is printed from has changed**
  (`ufw_listing.go`, `UFWStatus`). ufw is a script that starts some ten programs per listing and holds a
  lock, and most pages of Network, Proxy and Security need both listings. A page's read compares ufw's
  files (`/etc/ufw`, `/lib/ufw`, `/etc/default/ufw`), the forwarding settings and the loaded chains with
  what they were, and asks ufw again when any differs or after five minutes. Only a GET is answered that
  way. A change, its preview and its check afterwards ask ufw itself. `GET /firewall/preflight` turns
  off shared reads before looking up the client's paths. `ProfileMap` also chooses its backend and
  reads its profiles without sharing. It keeps the result for a minute only if the read completed
  and every ufw profile supplied ports. The network module reads ufw through `UFWStatus` too.
  A listing says which number a rule has, so one that is older than the state it is filed
  under would name the wrong rule for minutes: the state is read again and ufw is run after it, neither from a
  run another page began (`hostexec.WithoutSharedReads`); pages that find the same state wait for one run; a
  listing that says "inactive" while the state has ufw's chains loaded, or the reverse, was printed in the
  middle of a reload and is not kept; and `firewallChanged` drops them all, with every shared read.
- **`ReplaceRule` order is the safety property.** Neither ufw nor firewalld has an edit, so the
  replacement goes in **first**; deleting first and failing to add leaves a hole in the firewall, the one
  outcome an edit must never produce. The rule is read before anything is added and found again by what
  it says rather than where it sat. Ordering lives in `replaceRule`, separate from backend detection.
- **A published container's port is not these rules' to refuse.** Docker forwards it before the input
  chain they belong to (`PastFirewallDocker` in the port grading), so a database's *Allowed addresses*
  are kept by the gateway table's prerouting drop ([kept ports](network.md#gateway-and-protection)).
  The rules the database reach route writes here — one from anywhere, or one per listed network,
  commented `just-dashboard database <port>`, as firewall plans inside `protectFirewall` and filed in the
  history — are for this page's own listing and the traffic the firewall does see: docker-proxy's, and a
  native listener's ([databases](databases.md)).
- `SetDefaultPolicy` and `SetLogging` check the direction, policy or level before asking which
  firewall the host runs, so bad input is refused without running a firewall tool.
- `SetDefaultPolicy` refuses an inbound deny on a host admitting nobody. With the request's access
  context (below) it also refuses a default that would refuse a required way in.
- `ServiceCatalogue` (`GET /security/services`) is the rule form's teaching layer, served from the server
  so the form's warning and the audit's finding are the same claim. `annotateRule` attaches it centrally
  so firewalld's rules read like ufw's — and `parseUFWRule` must find the port, since `ufw allow 6379`
  writes a destination with no slash and a portless rule dropped the catalogue's warning entirely. It
  warns only when the source is unrestricted; the same port on a private range is the recommendation.
- **fail2ban jail tuning writes `jail.d/99-just-dashboard.local` as well as the running server** —
  fail2ban reads that directory last and a runtime change is gone at the next restart.
  `mergeJailOverrides` rewrites one section and leaves every other jail, and any hand-written line inside
  its own section, alone. The write is tested in a copy before it replaces the live file (above).
- **fail2ban-client does not print a list.** 1.x draws a tree under a heading and answers an empty set in
  a sentence (`No IP address/network is ignored`); `parseClientList` knew only the two shapes 0.x
  printed, so the allowlist panel showed entries reading "These", "IP", "addresses/networks". All four
  shapes parse now; the ambiguous bare line is settled by what the words look like — every real value is
  an address, a network or a path, and prose is not.
- **No start/stop for a jail**: `fail2ban-client status` lists only running jails, so one stopped from the
  UI would vanish with nothing left to start it. A control usable once is a trap.
- **A jail's policy is explained, not only shown.** `GET /fail2ban/{jail}/policy` (`JailPolicy`, read
  like the config) reads the running values, `logpath`, `journalmatch`, `ignoreself`, the actions and
  each action's `port` and `type`, and `ExplainJailPolicy` turns them into the rule as a sentence
  ("5 failures within 10 minutes earn a 2-hour ban"), what the jail reads, what each action does
  with a ban (firewall, blackhole route, Cloudflare edge, report only, unknown — classified by the
  action's name; `allports`, `type=allports` or `0:65535` cover every port), and findings: no action
  that blocks is critical, a watch with neither file nor journal match is a warning, and for the
  `sshd` jail a ban whose ports do not cover a port sshd actually listens on (service names from
  `/etc/services`, ranges included) is critical. Values in `jail.d/99-just-dashboard.local` that differ
  from the running server are marked as what a restart will load — the dashboard's drop-in only; the
  distribution's files are not merged. `get <jail> actions` prints several actions on one
  comma-separated line, which the address-list parser read as prose; `parseActionList` reads it.
- **Every engine's refused addresses are folded by address.** `GET /security/blocks` reads fail2ban's
  banned addresses, CrowdSec's `ban` decisions on an address or range (`CrowdSecDecisions`, the
  decision list alone) and the firewall's inbound `DENY`/`REJECT`/`DROP` sources concurrently, and
  `MergeBlocks` keys them by canonical prefix: each entry names every source holding it and the
  broader blocks (any engine) that already contain it, found by asking each prefix length the ranges
  use once rather than every range, so thousands of banned networks fold in linear time. Community decisions no local source touches
  are counted, not listed; an engine that was not read is reported as such. The Intrusion page draws
  it first, and both ban forms say which engine already holds the address being typed. The posture verdict used `len()`
  of a 500-record btmp listing, which made the 2000-attempt threshold unreachable and the 200-attempt
  notice permanent on every host with a public SSH port.

### Which firewall, which rules, and who can still get in

- **Selection is by activity, not presence** (`firewall_detect.go`). Each candidate reports
  `active`, `inactive`, `unknown` or `not_checked`: `ufw status`, `firewall-cmd --state` (read even
  from its non-zero exit), the owned table's own state and `iptables -S` holding rules or a non-accept
  policy. The first active front end is in charge; otherwise the first installed one that can be
  switched on; then the owned table; then raw iptables for reading. Both front ends are always asked,
  and two active at once is a conflict: `capabilitiesFor` withdraws every write with the reason. Past
  an active front end the rest are not probed. `availableOnHost` is a variable for tests.
- **An inactive ufw lists nothing** — `ufw status numbered` prints only its status line — though it
  holds rules it loads the moment it is enabled. `show added` is read instead (`parseUFWAdded`, the
  command grammar ufw echoes), `rulesFrom: "configured"` says so, and the rules stay **unnumbered**:
  ufw numbers its IPv6 twins only once it loads them, and a number-based delete then (checked against a
  real ufw in a sandbox) leaves the twin behind. Its defaults come from `/etc/default/ufw` the same way.
  `(out)` closes an outbound source column, an IPv6 source carries no `(v6)` marker, and `on <device>`
  sits in either column, before or after `(v6)`; all three are parsed. An interface-scoped rule cannot
  be edited from the form (it would widen to every device) and is refused like a route rule.
- **Every rule has a stable identity** (`assignRuleIDs`, `fw-` and twelve hex digits): a digest of
  what a ufw rule says, of firewalld's handle and zone, or of the saved ID in the owned table. Edit and
  removal routes take `?id=` and follow a rule to its current number. A vanished identity answers
  `409 rule_changed`. **Ordering findings**
  (`analyzeRules`) mark a ufw or owned-table rule shadowed or redundant when an earlier rule selects
  everything it does (family, direction, interface, protocol, source and destination containment,
  port ranges); firewalld evaluates denials before allowances whatever the listing shows, so it gets a
  note instead of invented findings.
- **The access guard** (`firewall_analysis.go`, `firewall_change.go`). The API puts an
  `AccessContext` on the request: the operator's address and arrival device, the port the dashboard was
  reached on, sshd's ports, the uplink, and Caddy's public ingress on 80 and 443 in both families.
  Every rule add, replace and delete, enable/disable, default and reset is first simulated on a copy of
  the status and each required check evaluated before and after — first match for ufw and the owned
  table, the landing zone (source binding, then interface, then default) with denials before
  allowances and the zone target for firewalld. A required way in that is admitted, limited or
  unfiltered now and refused afterwards is `AccessRefusal` (`409 would_lock_you_out`, with the check
  and the deciding rule). A rule the evaluator cannot read (a destination address, an unresolved
  profile, a device when the arrival device is unknown) is followed both ways, up to four deep: when
  both reach the same decision that is the verdict, so an allow that may or may not apply in front of
  one that admits anyway changes nothing. Otherwise the verdict is `unknown`, never admitted, and a
  required way in that is admitted now and `unknown` afterwards is refused like one that is refused.
  A status that cannot be read refuses a guarded change (`ErrUnreadable`, `503 firewall_unreadable`).
  A browser that reached the dashboard through an SSH tunnel is judged by the SSH session's address
  (`netx.OperatorAddress`), so its SSH check is kept.
  `GET /firewall/preflight?op=` returns the same comparison for the confirm dialogs, and the page shows
  the current verdicts as "Preserved access" (`GET /firewall/access`).
- **Staged verification and timed recovery.** ufw and firewalld changes run inside the network
  journal (`netx.ProtectFirewallChange`). Under its lock the change runs first with
  `netsec.Scoped(…, checkOnly)`, which stops every mutation at `ErrChecked` after its validation and
  access guard: a refused or invalid request opens no journal and sets off no recovery that would
  rewrite and reload an unchanged firewall. Both passes are bound to the firewall the journal was
  prepared for; one that changed hands in between is `409 firewall_changed`, never written through
  another path. A rule named by identity is resolved inside the protected change. The tool's own files
  (`/etc/ufw/*.rules`, `ufw.conf`, `/etc/default/ufw`; firewalld's `firewalld.conf` and the zone file)
  and whether it ran are snapshotted first; firewalld's boot unit is restored only from a plain
  `enabled` or `disabled` (`systemctl is-enabled`), any other answer leaving it alone. A firewall whose
  state cannot be read is not changed at all, since neither the guard nor the recovery can be prepared. After the change the firewall is read back and the access comparison repeated
  (`VerifyAccessAfter`); a failure restores the snapshot at once. With `X-JD-Network-Apply: pending` the
  change waits for the same reconnection confirmation as a network change and the independent host
  helper restores it at the deadline. Recovery is a closed vocabulary: those files and `ufw --force
  enable|disable`, `ufw reload`, `systemctl start|stop|enable|disable firewalld`, `firewall-cmd
  --reload`. ufw's enable starts a stopped firewall but does nothing to a running one, so an enabled
  state is restored by enable then reload — found by the real-ufw sandbox test.
- **Plans** (`firewall_plan.go`, `POST /firewall/plans/preview` and `/plans`): up to twenty adds,
  replacements and removals named by identity, validated and guarded together, run adds first and
  removals last, each re-resolved by identity just before it runs. A failure takes back the steps
  already made in reverse and the review says which steps applied, failed, were skipped or compensated.
  A device-scoped or forwarding rule cannot be removed in a plan: the form could not write it back as it
  was if a later step failed.
- **History** (`firewall_history.go`, `firewall_rule_events`): every dashboard rule change, refusal
  and failure is filed under the rule's identity, a replacement linking new to previous so a rule's
  history follows its edits; `GET /firewall/history?rule=` (administrators, as the audit log). Edits made
  with the tools directly leave no event, and the response says so.
- **firewalld zones and reset.** Status lists the active zones with their interfaces, sources, target
  and rules (read-only beyond the default zone), and the effective policy per family and interface.
  Reset reloads the default zone's shipped definition (`--load-zone-defaults`), only for a zone
  firewalld ships under `/usr/lib/firewalld/zones` (read through `/host`); the result is simulated
  from that file and judged by the access guard first.
- **The owned nftables table** (`BackendNFTOwned`, `netx/firewall_owned.go`): where no ufw or firewalld
  runs, table `inet jd_firewall` filters input for both families from the network spec, rendered to
  `firewall.nft`, checked with `nft -c`, loaded, read back and restored by the boot unit (never removed
  by its stop). Before its rules it admits established and related traffic, loopback, ICMP and ICMPv6,
  DHCP client replies, the gateway's translated connections by mark and the trusted operator sets.
  `ProtectOwnedFirewallChange` holds the network change lock from the lookup by identity through
  the access guard and every write of an edit or plan. Each write goes through the ordinary commit,
  journal and pending confirmation. Any other change that alters
  its render, such as a trusted address added or revoked on the Protection page, loads the table beside
  its own runtime change (`withFirewallLoad`) and takes both back together; otherwise a revoked address
  would stay admitted ahead of every rule until the next boot. No other table is read as
  its own or changed; their names are listed, since an accept here cannot override a drop there.

Routes under `/firewall`: `GET /`, `/apps` and `/access` (the requester's checks, kept off the status
several pages poll) for any reader;
for administrators `GET /history` and `GET /preflight`, `POST /plans/preview`, `POST /rules`,
`PUT /rules/{n}?id=`, `POST /logging`, and inside `s.destructive` `POST /enabled`, `/policy`, `/reset`,
`/plans` and `DELETE /rules/{n}?id=`. Every change is audited; the covered ones accept pending apply.

## CrowdSec: enforcement is verified, not assumed

`CrowdSecView.enforcement` (`AssessEnforcement`, pure) decides whether the decisions are dropping
anything. A bouncer counts only if its key is valid, it pulled within three minutes and, for the
firewall bouncer, `crowdsec-firewall-bouncer` is active. A fresh firewall bouncer is `enforcing` only
when the kernel holds a CrowdSec set with a drop or reject rule in a chain attached to a netfilter
hook — read from `nft -j list tables` and `nft -j list table <family> <crowdsec…>`, or from
`ipset list -t` with the `iptables -S`/`ip6tables -S` rule matching the set — and the sets are not
empty while ban decisions are in force; otherwise `degraded`. Proxy bouncers alone are `partial`
(HTTP only; their drop cannot be read here); an unreadable kernel or an unknown bouncer kind is
`unverified`; no fresh pull is `stale`; none registered is `unenforced`; a stopped engine is
`stopped`. An unreadable bouncer list is `unverified`, never `unenforced`. Every read is a listing.
The view claims protection only for `enforcing` and `partial`. Historical posture rules raised
`intrusion.crowdsec-unenforced` (warning), `-partial` or `-unverified` (notices) from the same
verdict. The nft fixtures are nft's own JSON from a throwaway namespace; the ipset one follows
`ipset list -t`'s format.

The rest of the view is read as each cscli version writes it (fixtures for 1.4.6, 1.5.5, 1.6.4 and
1.8.3 in `testdata/crowdsec-v*`): `cscli version`, `lapi status` (its success sentence, else the
last meaningful line as the error), `console status` (1.7+ says whether the engine is enrolled;
earlier versions print only the sharing options, and any version without Central API credentials
is offline), `metrics -o json` (1.4's nine concatenated objects or one keyed object) for what each
acquisition read and parsed and for the decisions in force by origin, and `hub list -o json` (kept
five minutes) for items out of date or edited by hand. The acquisition file and directory
`/etc/crowdsec/config.yaml` names (`acquisition_path`, `acquisition_dir`; `.yaml` and `.yml`, the
directory opened only as a directory (`listDirNoWait`, `O_DIRECTORY`, so a pipe at its name is refused
rather than waited on), listed to at most 4,096 entries and its first 256 files by name, each up to 1 MiB)
are read with yaml.v3; a known service log on the host that no acquisition names, or that is read without its
collection, is a `logGaps` entry (sshd, nginx, apache, caddy, traefik; the journal counts for sshd).
Bouncers carry `revoked`, not `valid`, from cscli 1.5 on, and 1.4/1.5 write a never-pulled
bouncer's `last_pull` as its creation time, which is dropped. `--limit` on `decisions list` counts
alerts, so the list is capped at 500 alerts and `decisionsCapped` says when that was reached.
`yours` lists the decisions covering the reader's own address. A missing cscli gets an `install`
hint for the distribution (`install_hint.go`, from `/etc/os-release`), and a running
`crowdsecurity/crowdsec` container is named rather than called absent.

Every Security page that chooses by distribution (sshd's install line, fail2ban's and EPEL, the
engines' hints, the package that brings `last` back) reads os-release through one reader,
`netsec/osrelease.go`: `/etc/os-release`, then `/usr/lib/os-release`, through the host's root
(`hostexec.HostPath`). The container mounts the host's `/etc` without its `/usr`, and on most
distributions `/etc/os-release` is a relative link into `/usr/lib`, so read at its own path the
link lands on the image's file and names the wrong distribution. The reader follows each link itself
(`resolveUnderRoot`), one name at a time with the host's root as `/`: the kernel resolves an absolute
link met under `/proc/1/root` against the dashboard's own root, and `..` stops at the host's root, so
no link reaches a file outside it. It reads through `readRegularWithoutWaiting`, shared with the
key-file reader: the resolved name is taken with `O_PATH|O_NOFOLLOW`, which opens nothing, so a link
there now is a link descriptor and not regular; `fstat` on it refuses all but a regular file and
`fstatfs` a file on /proc, /sys, the other filesystems the kernel makes up (whose kmsg would block, or
hand over the host's kernel messages, while calling itself regular) or FUSE, all before anything is
opened; only then is it opened through `/proc/self/fd`, `O_NONBLOCK`, and checked to be the file judged
(device, inode, still regular); and the bare descriptor is read, so whatever else would wait fails with
`EAGAIN` rather than waiting on Go's poller, as an `*os.File` would. It reads at most 64 KiB and
unquotes values as os-release(5) says (single quotes literal, `\` before `$ " \` and a backtick in
double quotes). `TestOnlyOneReaderOfOSRelease` fails on any Go file in the backend module, outside
`osrelease.go`, whose strings name an os-release path, however the string is written (quoted, raw, or
joined with `+`), and on any other file in the package that uses the file list or the parser directly.
Other packages can call `netsec.HostDistribution` for the distribution ID and full version. The
[VM installer](vms.md) uses both when selecting an APT recipe.

Two admin jobs fix what the view finds: `POST /security/crowdsec/hub/upgrade` (`cscli hub update`,
`cscli hub upgrade`, then a reload) and `POST /security/crowdsec/logs/{service}`, which installs
the service's collection if it is missing, writes `just-dashboard-<service>.yaml` into the
`acquisition_dir` that file names (CrowdSec's directory found where it resolves on the host, so
`/etc/crowdsec` as an absolute link to `/opt/...` is followed there, and the directory listed there
for the view; made under the host's root where Debian's 1.4.6 names one
and ships none; refused where it names none or cannot be read, because `crowdsec -t`
passes on a file the engine never opens, where it is not inside `/etc/crowdsec` by name or by its
links resolved as the host resolves them (an absolute link from the host's root, so one to
`/etc/crowdsec/sources` is followed there and one to `/etc/sudoers.d` refused with where it leads),
since the dashboard writes as root and `/etc/sudoers.d` would be read by sudo, where a link cannot be
followed, and where that file exists), all settled before the collection is installed and found again
just before the write. Each missing level of the directory is made one at a time (`mkdirat` through
an `os.Root` on CrowdSec's directory, which follows no link out of it, so a level swapped for a link
after the check is refused; a level that is there has to be a directory, not a link), and the job
holds each level it made open. The file is created (`O_EXCL`) through the same root. It tests the
file with `crowdsec -t` and, on failure, removes the file and only the levels it made, deepest
first, each while it is still the directory it made and empty: a level something else made in the
meantime, or put back in one's place, is left. Then it reloads. A write refused after the job
installed the collection says the collection stays installed. An engine's jobs run one at a time (`StartExclusive` on
`crowdsec.` and `suricata.`): a second one answers 409 `engine_busy` naming what holds it. A
release (`DELETE /security/crowdsec/decisions/{id}`, destructive) audits the decision's value,
scope, origin and scenario whatever came of it (read from the list first, on a 10-second deadline of
its own so a slow list leaves the release its time; one not found there is audited by its number), and answers 409 `decision_gone` where the decision
is gone: every cscli from 1.4.6 to 1.8.3 refuses such an id with "doesn't exist" and exit 1
(captured in `testdata/crowdsec-v*-delete-gone.txt`).

## Suricata: setup after installing

Where things are is read from Suricata itself, not assumed to be Debian's: `suricata --dump-config`
for the rule directory, the rule files and the eve-log, and `systemctl show -p ExecStart -p
EnvironmentFiles -p Environment` for the command line with its environment files expanded as
systemd does (a regular file opened without waiting, so a FIFO or device is never opened, nor a file
of `/proc`, `/sys` or another filesystem the kernel makes up as it is read, nor one on FUSE (`fstatfs`;
the host's root is mounted with its `/proc` under it, and `/proc/kmsg` calls itself regular while a
read takes the kernel's messages), never opened again by name where `/proc/self/fd` cannot be, its links
resolved only as the host resolves them and never through this process's own, under the host's root
(`/host`), and under the dashboard's own only where `/host` is not there, then opened one level at a
time without following a link (`openHostResolved`: on a stock install accounts other than root can put
a link in a level's place, Ubuntu's `/var/log` being the syslog group's and Rocky 9's `/etc/suricata`
and `/var/lib/suricata` the suricata account's), read up to 1 MiB and parsed by
env-file.c's rules: quotes that span lines, escapes, a backslash joining lines, a comment ending at its
newline as since systemd 254, and a name that is not one, `export NAME` included, passed over; checked
against systemd 252 and 259 running a unit; a file with an assignment, a line holding `=`, whose name or
value is not valid UTF-8 is refused whole as systemd refuses it, comments and lines without `=` not
checked: without `-` the unit does not start, with `-` (`ignore_errors=yes`) it starts with nothing
from that file, so none of its variables is read and the view's `refused` names the file and which
of the two), a file's value over the unit's `Environment=` (`OPTIONS` in `/etc/sysconfig/suricata` on the RHEL family and Fedora,
`SURICATA_OPTIONS` on openSUSE). Debian's paths are the fallback where Suricata cannot answer.
`testdata/suricata-<distro>-*` holds each distribution's own output.

The view carries the setup evidence: the newest `stats` event in the eve.json tail (kernel packets,
kernel drops, decoder packets, uptime — absent where there is none), where the interface is
written (suricata.yaml or the environment variable) with the host's interfaces as the choice and
any configured one that is missing or down, the loaded rule files with their counts and age, the
enabled `suricata-update` sources (the directory opened only as one and listed to at most 4,096
entries: on the RHEL family `/var/lib/suricata` is the suricata account's), `unloaded` when suricata-update's output is newer than every
loaded file and is not one of them, and every NFQUEUE rule (`iptables-save`, `ip6tables-save`,
`nft -j list ruleset`) with whether it bypasses when nothing reads the queue. The mode is read from
the service's command line first: Debian ships `LISTENMODE=nfqueue` beside a unit that runs
`--af-packet` and never reads that file, so the defaults file decides only where the command line
does not say. eve.json is read as a bounded tail, with the end of `eve.json.1` after a rotation (it, the defaults
file, the configuration where Suricata cannot answer, logrotate's entries and CrowdSec's yaml are each
opened as a regular file without waiting and read up to a bound). The route resolves eve.json's links
once and checks that resolved path against the log roots, and hands back the path it checked
(`eveLogPath`, `logsx.AllowResolved`): checking and then resolving again let a link swapped in between
lead the read outside them. eve.json and `eve.json.1` are then opened with no level of the path
followed if it is a link, since a link there now was put there since and only eve.json was checked:
the suricata account owns `/var/log/suricata` on the RHEL family, and on Ubuntu the syslog account's
group can swap `/var/log/suricata` itself. A folder on the way that is a link (in the container, also
a host folder linked out of `/var/log`) is named as one, with `default-log-dir` as what to change.
logrotate's entries are read inside the host's root, a link
among them followed as on the host. A path the engines look for (`hostPath`: the sources, the
configuration's age, the rotation entries, Set-up's check that the configuration is there) is the
host's while `/host` is mounted, its links followed as on the host, never the container's file of the
same name;
up to 200 alerts are listed and every distinct signature in the part read is counted.
`GET /security/suricata/rules/{sid}` (admin) finds a rule in the loaded files that resolve, links
followed as the host would (an absolute link from the host's root, `..` never above it:
`hostresolve.go`), to a regular file inside the rule directory or the configuration's directory (it returns
a line of what it opens, opened without following a link put in its place since), one pass over each file with the `sid:` checked before any parse (a line over 64 KiB is
passed over, not the end of the file, and what is held of it stops growing at that bound), and
returns its text,
message, rev, classtype and references (https links for url, cve and bugtraq), 404
`rule_not_found` where no loaded file holds it. A missing Suricata gets an `install` hint for the
distribution.

Three admin jobs, each a fixed argv: `POST /security/suricata/interface` rewrites the interface
where the service has it — the first non-default af-packet `interface:` line in suricata.yaml
(every other line kept), or the word after `-i`, `--af-packet=` or `--pcap=` in the environment
file's variable, written where the host's links lead (read and written at the same resolved path, so a
link stays a link and the file it leads to is the one changed, said in the job's log, with its mode,
owner and group kept, set on the open temporary file and never by its name, which on Rocky 9 sits in
the suricata account's `/etc/suricata`; written only while it holds what the request read, else nothing is written and
the job says it changed, and put back only while it holds what the job wrote, so an edit made during
the test or the restart is left) — tests suricata.yaml with `suricata -T`, reads back where Suricata will capture
(the command line with its environment, else `--dump-config`) and puts the file back where that is
not the new interface, still names the old one beside it, or reads back nothing, restores the file on failure, and restarts a running Suricata, believed
after a settle, restoring the previous interface and restarting again if it does not come back
(for an environment file the restart is the test). It is refused while systemd refuses the unit's
environment file without `-` (the restart, and the put-back's, would be refused, leaving Suricata
stopped), in inline mode, where
the unit's own command line names the interface, for a capture other than af-packet, for an
interface that is not up, and for the interface it already captures on. `POST /security/suricata/rules/update` runs `suricata-update -o <dir>` into the
directory suricata.yaml loads its rules from (Ubuntu 22.04 loads `/etc/suricata/rules`, not
suricata-update's default) and reloads a running Suricata; `POST /security/suricata/start` runs
`systemctl enable --now suricata` and checks it stayed up. Inline queue rules are read and never
changed: a queue without bypass drops what it queues while Suricata is not reading, the dashboard's
own traffic included if it is queued.

## The access boundary

`netsec.DescribeBoundary` (pure; `GET /security/boundary`, readable by every role) reads five checks
from evidence the API gathers concurrently: **ingress** (Caddy holds the configured port and no
other dashboard socket answers on a routable address — the listener walk with owners), **allowlist**
(this request's address is inside the running allowlist; a loopback request names the SSH session
carrying it), **tailnet** (an allowlist with an entry inside the tailnet has a tailscale interface up; an entry
wider than the tailnet, such as `0.0.0.0/0`, does not make a host without Tailscale broken, and the
sentence names the real device), **ssh** (a socket listens on sshd's port, or sshd itself listens on
a port of its own from a `ListenAddress host:port` line, for a tunnel; a host with no SSH server is
`unknown` and says so rather than calling its ports unread) and **previews** (every served port in
21000–21999, and in the tailnet shares' 22000–22999, maps to a loopback upstream and is not funnelled,
from `ServedTailnetPorts`; shared ports are counted apart in its sentence). Each is
`held`, `broken` or `unknown` — unread evidence is never held.

`BoundaryImpacts` judges a proposal (`ban`, `firewall.rule`, `firewall.policy`, `ssh`) against it:
a ban or a deny covering this session's address or tunnel peer on the dashboard's or sshd's port
`cuts`; one overlapping an allowlisted network other than loopback or `0.0.0.0/0`, or the tailnet
previews and shared container ports are served to (on a port of either range), `affects`; a deny of UDP 41641 from everywhere sends tailnet peers through
DERP; an inbound deny default leaves the dashboard and sshd to their rules; an SSH port move,
`AllowTcpForwarding no|remote` (a cut from a tunnel session) and `AllowUsers` affect who can open a
tunnel. `GET /security/boundary/check` answers it for the forms; `api.boundaryGate` enforces it on
the fail2ban ban, CrowdSec decision and SSH routes. A pending network change (any route that takes
`X-JD-Network-Apply: pending`, and a pending SSH apply) has the boundary read before it is applied;
the verification returns the boundary now beside that picture (`CompareBoundaries`, `lost` for a
boundary that held and does not), and the confirmation notice lists it and words its button
"Confirm anyway" when one was lost. The before-picture is held in memory for ten minutes; after a
backend restart the verification says it has none. Firewall, gateway and other Network forms can
ask the check route; wiring their own forms to it belongs with those owners.

The boundary's evidence comes from the host (`sshd -T`, `systemctl is-active` on sshd's socket unit,
`ss` for the tunnel peer, `tailscale status` and `tailscale serve status`, every account's key files),
so a handler test that reads it, `/exposure` or the SSH configuration, or posts a change the boundary
judges, takes `boundaryHostForTest` (`internal/api/boundary_host_test.go`): a stand-in sshd over a
configuration tree of its own, or none (`netsec.UseBoundaryHostForTest`, which panics outside a test
binary), no Tailscale address, and a `PATH` of its own so no tool is found by name.
`TestTheBoundaryReadsTheStandInSSHD` fails if the boundary reads this machine's sshd instead. A
test that posts a destructive route or reads every security route takes `bareHostForTest`
(`netsec.UseBareHostForTest`), which wraps the boundary's stand-in with no sshd and adds an empty
host for the login reads, CrowdSec's and Suricata's files (`hostRoots`), fail2ban's configuration
and its log, and no tool; it restores in reverse order, so a stand-in nested inside it goes back to
the bare host's values (`TestTheBareHostReadsNoFileOfThisMachineAndRestoresInOrder`). `netsec`'s own
tests start with no `/host` root (its `TestMain`), since the engines look there first and a machine
that mounts one, such as the dashboard's container, would otherwise be read; a test that needs a host
root sets `hostRoots` itself.

## Packages: six managers, one interface

`internal/updates` was apt-only, so every RPM, Alpine and Arch host reported *no package manager* —
which renders as "nothing to update" rather than "never checked", leaving the historical posture audit's patch
check silently dead on half the servers this runs on. It is a `manager` interface now (apt, dnf, yum,
zypper, pacman, apk), each a listing command parsed by a pure function plus an upgrade argv. Four
details were each confirmed by running the tool in a container of its distribution:

- **`dnf check-update` exits 100 when there is something to do.** Treating non-zero as failure is exactly
  backwards; it is read as a *code*, because guessing from the output's shape passed a real failure
  through as an empty package list.
- **dnf5 takes `--security` only after the subcommand**, so `dnf -y --security upgrade` failed on every
  Fedora from 41. Command first, which dnf4 also accepts.
- **zypper reserves 100–106 for informational exits** — one stale repo is not a failure, and returning
  early on those reported an error and no packages.
- **Alpine and Arch publish no advisory data**: `SupportsSecurityOnly` false, `SecurityFiltering` tells
  the UI "cannot tell", and `guardSecurityOnly` refuses a narrowed upgrade rather than quietly applying
  everything.
- **APT security-only upgrades pin exact installed package versions from security candidates.** The
  service simulates that explicit `install --only-upgrade --no-remove` command before returning it.
  A solver proposal that adds/removes packages, changes an unselected package or selects a different
  version is refused. `apt-get -t <security-suite> upgrade` is not used: a preferred suite does not
  restrict the upgrade set to security fixes. With no eligible candidates the request is refused, never
  broadened to a full upgrade.
- **apt's listings stand for as long as what they are worked out from does** (`state_apt.go`). Simulating an
  upgrade reads the whole package index, a second or more of a core, for Overview, Proxy, Security and
  Packages alike. `aptManager.State` hashes the package database, the fetched indexes, the sources, the pins
  and apt's configuration by inode, size and time; while it is the same the listing already had is given,
  ten minutes at most, and an install, `apt-get update`, a hold or an edited source is seen by the next
  read. A list that lacks something, because `dpkg-query` broke off or `apt-mark` did not answer
  (`errIncomplete`), is shown and stands for its short time to live only. dnf, zypper, pacman and apk have
  no such state and keep theirs. An upgrade plan always asks the manager itself.

**Package commands survive the dashboard and repair what an earlier run left.** Install, upgrade and
removal (and certbot's install) go through `api.runPackageCommand`, which runs them with
`jobs.RunDetached` as host systemd units: a docker-ce upgrade restarts Docker, which used to kill the
backend container and, with it, the dpkg it had started — the host was then stuck on "dpkg was
interrupted, you must manually run 'dpkg --configure -a'" for every later apt command. When
`updates.DpkgInterrupted` sees apt's own sign of that state (a numbered entry in
`/var/lib/dpkg/updates`, read through `hostexec.HostPath`) while neither `lock-frontend` nor `lock` is
held, the command is wrapped by `FinishingDpkgFirst` in a constant script that runs
`dpkg --force-confold --configure -a` and then execs the command, in one unit so the Docker restart the
repair usually causes cannot separate the two. Every mutating apt-get also carries
`-o DPkg::Lock::Timeout=600`, so one started while unattended-upgrades holds the lock waits instead of
refusing.

**A hub's upgrade is the page's.** The hub link's `packages.upgrade` (hub-link-protocol.md 7.9.1,
`api/hub_patch.go`) starts the same `updates.apply` job from the same `packageUpgradeSpec` and
`packageUpgradeRun`, with `hub:<hub name>` as `StartedBy`, so the page lists it as one a person started. It is
refused while a job that changes packages runs (`updates.apply`, `packages.install`, `packages.remove`,
`certbot.install`; `packageJobKinds`), and the page's own jobs are not held back by a hub's. The reboot the hub
may ask for after it is `hostpower` (`systemctl reboot` on the host), not this package's, and it is refused while
one of those jobs runs, whoever started it. While a hub's `host.reboot` job runs, the page's upgrade, install
and removal (and certbot's install) are refused the other way, `409 hub_reboot_pending`
(`refuseWhileHubReboots` in `api/hub_patch.go`), since the shutdown would cut them off halfway.

Reboot detection: Debian's flag file, then `needs-restarting -r`, then "cannot tell". **Exactly exit 1**
means yes — every other non-zero is the tool failing, and reading those as yes puts a permanent reboot
warning on a host that never asked for one. After a successful upgrade the job calls
`RebootRequired` directly, avoiding another package simulation.

`manager` embeds `catalogue` (`ListInstalled`, `Search`, `Info`, `Files`, `InstallCommand`,
`RemoveCommand`) — embedded rather than optional because all six can do all of it, and a compiler error
beats a page that renders empty.

- **The installed set comes from the local database, never the front end** (dpkg, `rpm -qa`). Asking dnf
  needs a metadata cache present to answer a question about this disk.
- The inventory, package detail and Updates share the pending upgrade list. Unless a complete apt
  list has known, unchanged inputs, the installed inventory stands for up to 30 seconds and pending
  upgrades for up to ten seconds. Both limits run from the start of the manager read. `lastChecked`
  records that time, or the latest check of apt's inputs when it confirms a complete list still
  applies. Upgrade planning goes to the manager directly.
  For each list, concurrent misses share one read and each caller gets an independent slice with
  every architecture. A caller that saw different apt inputs waits for the outstanding read to
  finish, then checks again before accepting a list. Canceling a waiter leaves the manager read
  its own two-minute deadline.
  Package jobs invalidate both lists at start and completion, including failure or cancellation,
  and suppress cache fills while any job is active. A generation check rejects reads begun before
  invalidation. Without a known state, external changes appear after expiry. Failed reads are
  retried on the next request.
- **"Installed on purpose" is a different question on each** and is what makes two thousand rows
  readable: `apt-mark showmanual`, `dnf repoquery --userinstalled`, pacman's `Install Reason`, Alpine's
  `/etc/apk/world`. zypper has no supported query, so `Explicit` stays false and the filter is hidden.
- **Ranking happens here** (`rankResults`: exact, prefix, contained, summary-only), identically for all
  six, so results do not reorder when the operator moves from Fedora to Debian. `apt-cache search git`
  otherwise puts `git` around row four hundred. The cap applies *after* ranking, and on apt before the
  `apt-cache policy` call — one subprocess rather than sixty.
- **A thin name-only search widens to descriptions.** Matching names is why `nginx` returns nginx and not
  the four hundred packages mentioning it; it is also why "web server" returned nothing, since no package
  is called that. Somebody who knows the name types the name; somebody who does not types what the
  software does. That widened bucket needs its own tie-break (ordering on name length put `nd` and `h2o`
  above nginx), so it ranks by how many typed words the summary carries.
- **The index has an age and it is on screen.** Every read answers from the on-disk database (a search
  that refreshed first would take a minute per keystroke), so the page is only as current as the last
  `apt update` — and on a server nobody logs into, that timer is the first thing to stop. `IndexAge`
  reads the manager's own cache, skipping lock files (touched by operations that fetched nothing);
  `RefreshCommand` fixes it. pacman returns false: a refresh without an upgrade is what turns the next
  `pacman -S` into a partial upgrade.
- **Names are validated before they are arguments** — not for quoting (nothing goes through a shell) but
  because every one of these tools reads a leading dash as a flag and several accept a path to a package
  *file* in the same position.
- `protectedReason` guards removal and is deliberately narrow, in the spirit of `guardSSHLockout`: the
  package manager, init, libc, the shell, sshd, docker, a kernel, plus dpkg's own `Essential`. Everything
  else goes through ordinary confirmation — a guard that second-guesses every risky removal is one nobody
  can work with.

`usage.go` answers "it is installed, now what", the part nothing else in this class has: a version and a
dependency list do not tell you `postgresql-client-16` gave you `psql`. The file list is read into
commands on the path, manual pages, systemd units, /etc entries and the README, and the primary man page
is *rendered*. **Nothing here executes the package's own binaries** — `foo --help` would run an arbitrary
host binary as root on a route needing only `read`. Three details, each a bug found by running it: a
command is a file whose **parent** is a bin directory (`/usr/bin` is in every file list; a binary in
`/usr/lib/postgresql/16/bin` is on nobody's path); a page is recognised by a `manN` **component**, not
`/man/man` (translated pages live under `de/man1`); and the page to render is **ranked**, or coreutils
shows TEST(1) and openssh-client shows scp. `stripOverstrike` undoes nroff bold in four lines rather than
shelling to `col -b`, which lives in a package minimal images leave out.

## Truthful empty blocks and package outcomes

The merged intrusion block list's empty wording states that no blocks were returned in this view;
it does not infer that every engine blocks nobody. Engine availability and community decisions remain
separate evidence. The allowlist editor's IPv4 loopback helper performs prefix membership, so a CIDR
such as `127.0.0.0/8` correctly covers `127.0.0.1` without accepting unrelated prefixes.

Package installation outcomes are tracked by accepted package/job identity, independently of the
currently viewed console and retained across tab changes. A failed or canceled attempt can be retried;
a terminal job poll wins over stale running console status, and old attempts cannot overwrite the latest one.
Completion re-reads catalogue installed flags, installed searches and inventory/update readings.
Upgrade confirmations describe the native manager: ordinary APT holds back dependency additions and
removals, security-only APT retains its simulated exact candidate contract, dnf/yum and zypper may add
or replace dependencies, pacman may also remove replacements, and apk may add/replace dependencies.
The UI does not promise that affected services cannot restart. No live package upgrade is needed for
these regressions: unit outcome tests and browser fixtures cover retries, refreshes and six managers.
