# Processes, terminal, and GitHub

## Processes

The live frontend can pause scheduled inventory reads and holds row order while a process has focus,
using PID plus creation time as identity. Keyboard inspection and place restoration use the shared
[workspace controller](../frontend/patterns/keyboard-and-place.md); explicit refresh and changed filters
still read while paused. Signal and priority route guards remain the contracts below.

A server without systemd answers every systemd route `503 not_installed` (`mapProcsError`): a missing
`systemctl`, and equally a `systemctl` that is there on a machine whose init is something else (a
container), which used to be a `502 command_failed` in systemctl's words. A command that ran out of
its time is `504 timeout` (`procs.run` keeps the deadline in the error's chain); only a command that
ran and failed is `502 command_failed`.

`internal/procs/table.go` is a live inventory rather than a thin `ps` rendering. The kernel's cgroup
membership identifies systemd services, containers and login sessions; an empty command line with
`PF_KTHREAD` among the task flags in `/proc/<pid>/stat` identifies a kernel thread (an empty command line
alone is also a zombie's, or a process's caught mid-exit, which stay `unmanaged`; a table whose `stat`
cannot be read keeps the old reading); PM2's own PID list is overlaid by the handler because a PM2 child
otherwise inherits its daemon's systemd cgroup. The handler names a container owner by the container's
name (`managerLabel`, from `ListRunning` kept for ten seconds, without inspecting each container).
If Docker does not answer, the last known names remain available and an unknown id stays an id. **Names are not used to guess ownership** — the same executable started by a
service and by a shell has a different remedy. Unknowns stay `unmanaged`, which is information rather than
a failed detection. `ManagerOf` is the same reading under a given process table, which the ports
listing uses with `HOST_PROC`; `Systemd.Sockets` is `systemctl list-sockets --all --show-types
--output=json`, each socket unit's addresses and the service it starts, which names a
socket-activated service's port.

- Process disk counters are cumulative in `/proc`, so `Table` keeps one small, mutex-protected previous
  sample per PID and returns rates. Linux reuses PIDs, so a different creation time starts a new
  measurement window. Changing the procfs root also clears the samples and their history, even if a
  PID and its creation time coincide in both trees.
  The table's scans and the detail route share that sample, on their own clocks, so a read less than a
  second after the last (`minRateWindow`) reports the last full window's rates and keeps its start
  rather than measuring a few milliseconds of scheduler rounding. Every measured window also appends a
  point — CPU, resident memory, read and write rates, and network rates when measured — to the process's history, at most one every two
  seconds and the last ninety; the detail route returns it as `history`, so a sheet opens on a shape.
  `reader` (`reader.go`) uses the same procfs as gopsutil's PID list and process detail. It looks for
  a nonempty `HOST_PROC` first in gopsutil's context, then in the environment, defaulting to `/proc`.
  The scan reads network namespaces and interface counters from that same tree. The reader opens
  each of a process's files once (`stat`, `status`, `cmdline`, `io`, `cgroup`), with the boot time,
  the host's memory and the account names read once per scan. Asking gopsutil for each field
  reopened its file every time, and every field from `stat` read the whole system's `/proc/stat`
  too. That cost 16,000 file reads for one look at 860 processes. Status
  words, names and start times are what gopsutil would say, which `reader_test.go` compares.
- `/processes/inventory` also returns `groups`: workloads keyed by `GroupKey` — a systemd unit, a PM2
  application or a container, or `name:<program>` for a session's or an unmanaged process, the program
  being the first word of the name because Chrome and Node rewrite theirs to the whole argv — each with
  its count, summed CPU and disk rates, its heaviest PID, and memory as each process's private pages
  plus the largest shared figure among them, so twenty Postgres backends do not count their shared
  buffers twenty times. The heaviest eight by CPU, eight by memory, eight by disk (only those
  reading any) and eight by network (only those measured and moving anything) are returned, over the
  whole snapshot like the facets, with `totals` (key `total:`) summing every workload the same way, so
  a picture of the heaviest can draw the rest as what the total leaves; its network is the measured
  workloads summed, absent only when none was measured. `group=<key>` filters the rows to one.
  `sort=network` orders the rows by bytes received plus sent per second; see
  [Network rates per process](#network-rates-per-process). `procs.Workloads` returns every group of a
  snapshot for the workload recorder (below).
- **Who a row belongs to is one function**, `labelProcesses` in `handlers_procs.go`: the PM2 mark and
  the container's name. The inventory, a process's detail and the workload recorder's sampler all call
  it, so a workload recorded overnight is keyed and named as the live table keys and names it.
- Concurrent inventory readers can share a scan in progress only for the same procfs root. Each gets
  its own row slice for sorting and PM2 enrichment. Canceling one reader leaves the others running.
  The last reader's departure cancels collection and the next refresh starts a fresh scan.
- Search, user/state/manager filters and sorting all run **before** the response limit. The response says
  matched, available and truncated separately and carries facets from the complete snapshot — cutting
  first made the old promise that filtering could reach the rest of the table false. That richer response
  is `/processes/inventory`; `/processes/` keeps its original array shape for API clients.
- Automatic focus is a frontend decision over the live host snapshot: blocked work, iowait or I/O pressure
  selects process disk rate; low available memory or memory pressure selects RSS; otherwise CPU. The page
  says which and why, and an operator's explicit focus/refresh/row-count choice is kept in `useViewState`.
- A signal or priority request carries the process's create timestamp. The server re-reads the PID and
  returns `process_replaced` if it now names something else, so a row left on screen cannot act on a reused
  PID. Signals remain destructive and confirmed; changing `nice` is reversible, audited, and
  `system.admin`. PID 1 and the dashboard's own process remain refused in the backend. A signal to a
  kernel thread is refused as `409 kernel_thread` and a signal or priority to a zombie as
  `409 process_zombie` naming its parent (`procs.Controllable`): the kernel ignores the first and the
  second has already exited, and both used to answer a Kill with success.
- The live detail (`GET /processes/{pid}`, polled every two seconds by the process page) carries identity,
  cwd/executable, resource counters and controls and never the environment. `Detail` also reads what the
  process listens on and how many connections it holds (`sockets` in `detail.go`, from gopsutil's
  per-process connection list) and its soft `NOFILE` limit, so an open-file count is a warning rather
  than a number; a snapshot leaves those empty because reading every process's sockets on each poll
  costs more than the table. `GET /processes/{pid}/tree` returns the parent chain (outermost first)
  and direct children from one pass over the table, because the remedy for a runaway worker is
  usually its supervisor; each link's CPU is the sampler's last measured window for that process
  (`cpuReady` false where there is none), not gopsutil's average over the process's whole life.
  Signals are `POST /processes/{pid}/signal`; the route accepts SIGTERM, SIGKILL, SIGSTOP/SIGCONT,
  SIGHUP, SIGINT, SIGQUIT, SIGUSR1/SIGUSR2, SIGWINCH and SIGTTIN/SIGTTOU (the last four are what Go
  and Java stack dumps, nginx's graceful worker stop and gunicorn's worker count use), and the page
  offers them as words with a sentence each and none of them to a kernel thread or a zombie, whose
  menu opens its parent instead. With `"tree": true` the signal goes to the process and then to every
  descendant read before the first signal (`SignalTree` in `control.go`): the process first, so a
  supervisor told to stop does not start new workers in place of the ones being ended; kernel threads,
  zombies and any child whose start time changed since the tree was read (a reused PID) are passed
  over; a tree holding the dashboard's own process is refused whole as
  `409 own_tree`; the answer and the audit record list every PID reached. The process page polls the
  live detail every two seconds and stops, keeping the last reading, when the PID answers 404 or its
  creation time changes.
- `GET /processes/{pid}/inspect` (`inspect.go`) is the process page's slower read, every eight seconds:
  argv, the executable and whether it was replaced on disk since the process started, its root and wait
  channel, the PID inside its own namespace; real/effective/saved user and group by name, its groups,
  terminal, session and process group; the scheduler policy, nice, allowed CPUs, processor time (its
  own and reaped children's), block-I/O wait, context switches and faults; memory from `status` and
  `smaps_rollup` (anonymous, file-backed, shared, swap, peak, PSS and USS) with the OOM score and bias;
  `/proc/<pid>/io`; effective capabilities, the bounding set, no_new_privs, seccomp and the LSM label;
  the caught, ignored, blocked and pending signal masks by name, which is how the page says whether a
  hang-up reloads a daemon or ends it; which namespaces differ from PID 1's; the unified cgroup path
  and its `memory.max`, `cpu.max` and `pids.max` where readable; every rlimit; every descriptor counted
  by kind with the first 500 listed (deleted files flagged); the shared libraries mapped, replaced ones
  first; the non-listening sockets (the first 200); its threads by processor time (the first 200); and
  its environment. **The environment carries credentials, so the route masks credential-shaped values
  (`dockerx.RedactEnv`, the container rule) for anybody without `system.admin`, and always for the
  dashboard's own process**, whose environment holds the master key. Below `system.admin` its `argv`
  is read by the container's command rule (`dockerx.MaskCommandWords`).
- **A command line is withheld below `system.admin` as a container's is.** `--password x`,
  `PGPASSWORD=x`, `redis-cli -a x` and a URL's password become `dockerx.RedactedEnvValue`
  (`dockerx.MaskCommandText`, rules in [Docker](docker-files-logs.md)). This covers the process list
  and inventory, a process's detail, the ancestors and children of its tree, and a port owner's
  command line on `GET /ports` and its history. A process's `name` is read the same way: the reader
  takes it from argv[0] when the kernel's 15-character name is cut short, so a process that rewrote
  its title (`setproctitle`, Node's `process.title`) carries its arguments in it. The inventory
  withholds before `?q=` is matched, so a search cannot test a guess at a password. The rule is
  linear in a line's length, so an argv any local user writes cannot slow the list. PM2's list carries no arguments, only the script's path. Every block carries `ready` false
  where the account cannot read it, and every list is a list. `InspectAt` reads under any root, so
  `inspect_test.go` runs it over a directory laid out as `/proc`.
- `PUT /processes/{pid}/oom` sets the out-of-memory killer's bias (−1000…1000) by writing
  `/proc/<pid>/oom_score_adj`, a path built from the PID alone. It is `system.admin`, guarded by the
  create timestamp like a priority change, refused for PID 1, the dashboard itself, kernel threads and
  zombies, and audited as `process.oom` with the previous bias. PM2 can gracefully reload and
  `pm2 save` persists the current list for an existing startup hook; it does not install or rewrite that
  platform-specific hook. The systemd sheet reads effective runtime properties beside the journal and
  links to the unit file; static units do not get an enable/disable control they cannot use. Its
  journal is the unit's `journal:<unit>` source on the `/logs` routes, read through the unit's lens
  with the manager's own lines through the `systemd` lens, and its **Runs** view
  (`lib/unit-runs.ts`) is one `/logs/search` over a week of that journal asking for the manager's lines
  alone (`lens=systemd`, `f=program:systemd` and the lifecycle events), grouped by `invocation` —
  a run's start only from `starting` or `started`, lines the browser still drops when another unit or
  another program wrote them (a user manager's journal holds every user unit's), a crash loop at three
  scheduled restarts in ten minutes. systemd-coredump's report is left out: it carries its own unit and
  invocation and would read as a run, and the manager's `code=dumped` exit already says the run
  dumped core. sshd's unit is refused to anyone but `system.admin` by the log routes (see
  [Logs](docker-files-logs.md#logs)), and the sheet says so rather than opening a socket.
- `GET /pm2/` also carries `daemons`: per account, when `~/.pm2/dump.pm2` was last written, the
  application names it holds (`savedApps`, each once, read only when the file's time or size changes
  and capped at 16 MiB; `null` when there is no list or it cannot be parsed, `[]` for an empty one —
  only the names leave the server, because the dump also holds every application's environment), and
  whether a `pm2-<user>.service` boot hook exists (a stat under the host's `/etc` and `/lib`); the page
  states all three, because a daemon with three online applications and no saved list restores
  nothing, and one saved before the last start restores everything but that. The
  per-process verbs grew `reset` (restart counters, `service.control`) and `flush` (truncates the log
  files, destructive); `POST /pm2/{name}/scale` (`{instances}`) runs `pm2 scale <name> <n>` and
  refuses a fork-mode application; `POST /pm2/daemons/{user}/{start|reload}` and, destructive,
  `/{restart|stop}` run the verb with `all` against one account's daemon. Flush is addressed by name
  because every PM2 release matches a flush target by name and cluster instances share their files;
  everything else is addressed by numeric id as before. `POST /pm2/start` (`PM2StartRequest`) runs
  `pm2 start` with one argv element per field — script, `--name`, `--cwd`, `--interpreter`, `-i`,
  `--watch`, `--max-memory-restart`, then `--` and the arguments — and hands an ecosystem file
  (`*.config.js`, `*.json`, `*.yml`) to PM2 whole with at most `--only <name>`. It requires
  `system.admin`: it runs an operator-named file as a host account, which is code execution rather
  than service control. Paths must be absolute, the interpreter a known runtime or an absolute path,
  and every value is validated before it becomes an argument (`pm2StartArgs`, tested without a daemon).
- PM2 discovery uses host `/etc/passwd` accounts and their mounted homes. Numeric version ordering
  selects the newest nvm installation. `hostexec.CommandOnHostAsUser` enters the host namespaces,
  then uses `setpriv` to switch UID/GID and supplementary groups before loading the account's PM2
  executable. No dashboard environment is inherited, privilege escalation is disabled, and command
  output is bounded. The host must provide `/usr/bin/setpriv`; failure never falls back to root.
- Each PM2 row carries trusted `daemonId` (the Linux username) and numeric `id`. Controls pass
  `?user=<daemonId>&id=<id>`; ambiguous name-only calls are refused. Controls refresh the process list,
  verify the name/account/id tuple, and invoke PM2 with the numeric id. `pm2 save` visits each account.
  A process's logs are the unified source `pm2:<daemon>/<id>/<name>` (account and name path-escaped) on
  the `/logs` routes, read through the `pm2` lens behind PM2's own timestamp prefix. `PM2Process.logTimes`
  says whether PM2 stamps each line (`--time` or `log_date_format`): without it a line carries only
  whatever time the application printed, so the sheet offers its "around the last start" window only
  when it is true.
- PM2 log filenames cannot grant access outside `JD_LOG_ROOTS`. An administrator must explicitly
  configure custom log directories; the source list and stream errors explain this requirement. Unified
  log source ids carry account, numeric id and name, while unique legacy name-only ids remain accepted.
- **The per-feature log routes are gone.** `GET /systemd/{name}/journal`, `/systemd/{name}/journal/stream`
  and `/pm2/{name}/logs/stream` had no caller once the sheets embedded the service logs, and they read
  a unit's journal and a process's files around what the `/logs` routes decide — the auth-data gate
  among it. `procs.JournalCommand`, their tail form, went with them; `JournalCommandOpts` builds every
  journalctl run, with `Identifiers` (`-t`, repeated) for a `journal-id:` source, `Kernel` for `-k` and
  `Reverse` for a search that must reach the newest end first.
- **`ParseJournalLine` reads what the manager recorded about a unit**, not only who wrote the line. The
  manager's "Started …" and "Failed with result 'exit-code'" come from PID 1 (`_SYSTEMD_UNIT` is
  `init.scope`), so it keeps `UNIT`/`USER_UNIT`, `_COMM`, `MESSAGE_ID`, `UNIT_RESULT`, `EXIT_CODE`,
  `EXIT_STATUS` and the cursor, and takes the invocation of the unit a manager line names
  (`INVOCATION_ID`, then `USER_INVOCATION_ID`) over the writer's own: a user manager is
  `user@1000.service`, one run, under which every run of every user unit would otherwise fold into one.
- **No systemd is not a failed command.** `Systemd.Available` needs systemctl and a running manager
  (`/run/systemd/system`, `procs.SystemdRunDir`). Without one the two lists answer `available: false`
  and every other route answers 503 `systemd_not_running` with a reason, having run nothing
  ([runtime boundaries](../architecture/runtime-boundaries.md#server-modules-degradation)).
- `GET /systemd/?view=summary` returns `available` and just `name` and `activeState` per unit. It
  accepts the same `state` filter. The Overview gets its counts from `Systemd.List` without
  `systemctl show`, a manager query or a new sample of CPU usage.
- `GET /systemd/` carries each unit's live readings and the manager (`Systemd.Inventory`, additive:
  `units` keeps its shape). One `systemctl show -p … --` over every loaded unit reads its type, main
  PID, cgroup memory (page cache included) and tasks, automatic restarts (`NRestarts`), result and
  how its main process last ended (`ExecMainCode`/`ExecMainStatus` as `exitCode`/`exitStatus`), when
  it became active and when it last changed state (`changedAt`), and its unit file, so a list row
  offers Open unit file. CPU is `CPUUsageNSec` turned into a share of one core over the window
  since the unit's last reading, on the process sampler's rules: a window shorter than a second
  reports the last whole one, a new `InvocationID` or a counter that went backwards starts a new
  window, `ratesReady` is false until some unit has two readings, and each window appends a point to
  the unit's history, at most one every two seconds and the last ninety. `GET /systemd/{name}`
  (`Systemd.Detail`) measures the same way and returns that `history`. An inactive unit's last read
  is reused for a minute while it stays inactive; a unit that is not loaded is listed but not
  asked about. The manager is `Version` and `SystemState` (`running`, `degraded`…) with the boot
  time from the host's uptime — not `FinishTimestamp`, which a job that never finishes holds open.
  `list-unit-files` costs systemd itself most of a second on a host with two hundred units, during
  which it answers nobody else, so its states (`unit_files.go`, services and timers in one reading
  that both pages share) stand for at most ten minutes while the entries in systemd's `UnitPath`
  keep their inode, size, time and mode. The check includes `.conf` files in drop-in directories and
  resolves their links under the host's root. Editing `[Install]` in place or enabling or masking a
  unit in a shell shows at the next read. If a folder or drop-in cannot be checked, the states stand
  for thirty seconds. Enable, disable and daemon-reload run here always drop them, including any
  reading in progress. Concurrent callers wait for a single listing as long as their requests allow,
  then check the files again. They share a failure too, so a hung systemd only has to time out once.
  If `show` fails, the list still loads without figures.
- systemd grew `reset-failed` (`service.control`) and `POST /systemd/daemon-reload` (`system.admin`),
  and `GET /systemd/timers` joins `list-timers --all` (schedule) with `list-units --type=timer` (state)
  and the unit files' states above (startup) on the unit name, and reads every timer's
  `Description`, `TimersCalendar`, `TimersMonotonic` and `RandomizedDelayUSec` with one
  `systemctl show` over all of them, so the Scheduled page can say when each fires without a read
  per timer (`description`, `calendar`, `monotonic` — spelled `OnBootSec=` as the unit file does,
  where systemd 255 writes `OnBootUSec=` — and `randomDelay`; a `show` that fails leaves them
  empty). `next` and `last` are read as
  microsecond timestamps; `left` and `passed` are ignored because across systemd versions they have
  been a string, a duration and — on some 257 builds — a copy of `next`. Timer control reuses the
  unit routes, and "run now" is `start` on the service the timer activates. The unit's page offers
  reload only when `systemctl show` reports `CanReload=yes`.
- **A unit's environment is masked below `system.admin`.** `GET /systemd/{name}` rewrites the
  `Environment` property for anybody without `system.admin`: each entry `dockerx.IsSecretEnv`
  matches (a credential-shaped name, or a URL's password in the value) has its value replaced with
  `dockerx.RedactedEnvValue`, the rule a container's and a process's environment use. `procs.SplitEnvironment` reads systemd's format
  (space-separated, an entry with a space, quote or control character double-quoted with C-style
  escapes) and `JoinEnvironment` writes it back the same way, so the masked property still parses;
  a list with nothing to hide is returned byte for byte. `ExecStart` and the other `Exec*`
  properties, and a mount's `What`, `Options` (a CIFS `password=`) and `LogExtraFields`, are read by
  the container's command rule (`dockerx.MaskCommandText`); every `SetCredential*` value is
  withheld whole.
- The service page (`/processes/services/{unit}`, "Service" in the assistant's change links) reads
  three more things, all `read`:
  - `GET /systemd/{name}/files` (`Systemd.Files`) is `{files: [{path, dropIn, content, size,
    truncated, error?}], needDaemonReload}`: the `FragmentPath` and every `DropInPaths` entry from one
    `systemctl show`, each read straight from the host through `hostexec.HostPath("/")` with
    `openat2(RESOLVE_IN_ROOT | RESOLVE_NO_MAGICLINKS)`, so an absolute link (`systemctl link`) is
    followed in the host's tree, not the container's, and nothing can lead to `/proc/self` (before
    Linux 5.6, `os.Root`, which refuses any link out of the root). A fragment linked to `/dev/null`
    answers `error: "masked: linked to /dev/null"`; anything that is not a regular file once opened
    is refused (a directory, a device, a FIFO — the open is non-blocking, so one cannot hold it);
    each file is capped at 256 KiB (`truncated`, `size` the real size). A file that cannot be read
    carries its `error` beside the others. Below `system.admin`, `procs.MaskUnitFileSecrets` masks `Environment=` lines by the same
    rule (whitespace around `=`, quoting and backslash continuations as systemd reads them; a
    continued line that had something hidden is written as one line and the lines it continued onto
    left blank, so line numbers still match the host's) and hides every `SetCredential=` value,
    which is a credential in plain text whatever its name, and reads `ExecStart=` and the other
    `Exec*=`, `What=`, `Options=` and `LogExtraFields=` lines by the container's command rule,
    continuations as one line; `EnvironmentFile=`, `PassEnvironment=` and `LoadCredential=` name
    files and variables and are left alone. A file with nothing to hide is unchanged; one that had
    something hidden reports the withheld text's `size`, since the real one would say how long
    the hidden value is.
  - `GET /systemd/{name}/security` (`Systemd.Security`) is `{available, score?, verdict?, checks:
    [{name, field, description, set, exposure}], reason?}`: `systemd-analyze security --json=short`
    for the checks (`set` and `exposure` null where systemd gives null; most exposing first, nulls
    last) and the text form's `Overall exposure level for …: 9.6 UNSAFE` line for `score` and
    `verdict`. Both run through `hostexec.CommandOnHost` with `SYSTEMD_IGNORE_CHROOT=1`, 15 s each.
    A unit systemd will not assess — not a service, not found, no `systemd-analyze`, a systemd
    older than 250 (no `--json`), a timeout — answers 200 with `available: false` and a sentence in
    `reason`, never an error; the text form failing only loses the score.
  - `GET /systemd/{name}/related` (`Systemd.Related`) is `{units: [{name, description, loadState,
    activeState, subState, unitFileState, relations}]}`: every unit the 23 dependency properties
    (`Requires` … `JoinsNamespaceOf`, reverse ones included) name, once, without the unit itself and
    without any name `ValidateName` refuses (escaped device names among them), at most 300, read in
    one `systemctl show -p Id,Description,LoadState,ActiveState,SubState,UnitFileState -- …`.
    `relations` is the properties that named it; an alias is answered as the unit it points at.
- **The service page's controls** reach `systemctl` as argv of validated parts, are audited, and
  answer the command's result (`{exitCode, stdout, stderr, command}`) as the other unit actions do:
  - `POST /systemd/{name}/kill` (`{signal, whom}`, destructive) runs `systemctl kill --signal=<SIG>
    --kill-who=<main|all> -- <name>`; the signal must pass `procs.AllowedSignal`, the process
    table's list, and `whom` defaults to `all`. `--kill-who=` rather than `--kill-whom=`: 252 added
    the second spelling and still takes the first, which is all older releases know. Audited
    `systemd.kill` with the signal, whom and exit code.
  - `POST /systemd/{name}/mask` (`system.admin` and destructive: nothing starts the unit again until
    it is unmasked) and `/unmask` (`system.admin`) are `Control` actions and forget the cached
    unit-file states as enable and disable do. `POST /systemd/{name}/freeze` (destructive: a frozen
    unit serves nothing) and `/thaw` (`service.control`) use the cgroup freezer. All four are audited
    `systemd.<action>` by `unitAction`.
  - `PUT /systemd/{name}/limits` (`{memoryMax?, cpuQuota?, tasksMax?, persistent}`, `system.admin`)
    runs `systemctl set-property [--runtime] -- <name> MemoryMax=… CPUQuota=… TasksMax=…` with only
    the fields given; `UnitLimits.Assignments` validates them first (bytes or `infinity`, a
    percentage or `""` to clear, a count or `infinity`) and at least one is required. Without
    `persistent` the limits last until the next boot. Audited `systemd.set-property` with the fields
    given, `persistent` and the exit code.
- User cron inventory and edits run the host's `crontab` through `hostexec.CommandOnHost`. The inventory
  asks it only about accounts with a file in one of cron's spool folders (`crontabUsers`), and about every
  account that can sign in where no spool can be read.
  Below `system.admin`, `GET /cron/user/{user}` and `/cron/system` withhold credentials
  (`procs.MaskCrontab`): a variable as a container's environment is, each job's command line as a
  container's command is, and the raw text line for line, comments included (`#PGPASSWORD=…`, a
  commented-out job) and every line the parser did not reach (after one over 64 KiB). The revision
  becomes the withheld text's hash, since the real one would check a guess; saving needs
  `system.admin`, so nothing withheld is written back, and `PUT /cron/user/{user}` refuses a
  crontab holding the placeholder (`dockerx.HoldsMask`) all the same. The server map's scheduled
  items (`GET /map`, any reader) carry a cron job's command withheld the same way before it is cut
  to its first 57 characters, at a character's boundary.
  Per-job enable, disable, edit, add and remove are edits to the crontab's text made in the browser
  (`lib/crontab.ts`: only the job's own line and the comment the parser attached to it change) and
  written back through the same wholesale `PUT`, so the row controls and the text editor are two
  views of one file. Schedules are described and their next runs computed in `lib/cron.ts`, using
  the host zone or each preceding `CRON_TZ` assignment. Dates and axes use the browser zone; unavailable
  host metadata is explicitly an estimate, and unsupported named zones have no forecast. There is no "run now" for a cron line: a crontab command is a
  shell string, and running it would mean a request-built `sh -c`, which invariant 4 forbids. Writes use
  stdin (`crontab -u <user> -`), so a container-only temporary file or spool cannot receive a host job.
  What cron ran is read from its own log on the Scheduled page, through the `cron` lens: the daemon's
  unit journal (`cron`, `crond` or `cronie`), else a cron file, else the journal's `CRON`/`crond` lines
  (`journal-id:`), chosen from `GET /logs/sources` and asked again when that read fails; a job's sheet
  reads the same log narrowed to its command (`command:` is a field of the cron lens). A timer's
  sheet reads `GET /systemd/{timer}` for its `TimersCalendar`, `TimersMonotonic` and
  `RandomizedDelayUSec`, and `GET /systemd/{service}` for the command, result and monotonic run
  times of the service it fires, beside that service's runs; no route was added for either.

## The terminal

`internal/term` runs direct PTYs. Three properties are load-bearing:

**Every window is a direct PTY.** There is no multiplexer; browser splits arrange independent windows.
A dashboard session is a workspace grouping independent PTYs as windows; each window keeps native terminal
capability negotiation. Each new PTY must be held on the host rather than by this
process, so it outlives the dashboard (below). Closing a session ends all of its windows, while closing
one window leaves its siblings running. Opening a shell as another host account requires an
administrator session. Attaching to such a shell or opening another window in that workspace
checks the same permission against the account running the shell.

**`su -l` cannot open a shell in a chosen directory**, because login *is* chdir-to-home; tmux's `-c` is
not enough, since su walks straight back out. `loginArgv(shell, keepCWD)` moves the chdir off su onto the
shell: `su -s <shell> <user> -- -l` switches user without `-l`, and the `-l` after `--` reaches the shell
and still reads the profile. The other half is `hostexec.CommandOnHostInDir`. With the bundled startup,
the shell su runs is the account's own POSIX login shell, so the profile read is the one ssh reads, and
its bootstrap execs the window's shell (`JD_TERMINAL_SHELL` or the account's) for the interactive half.

**A login that is refused is reported, never dropped** (`refusal.go`). Creating a window succeeds once the
holder has started su, and it is su that then turns the login away: an expired account, a shell that is
not installed, a profile that exits. The window was gone by the next listing with nothing said, so **Open
session** looked dead. The `refusedWithin` interval starts once the holder has started the PTY,
after directory checks and holder launch. A window whose shell ends in that interval with no input is
kept as `Manager.Refused` with at most six lines and 600 bytes of output. `GET /terminal/` carries it
as `refused` only for the user and session or key that opened the window. Opening another window with
that credential clears it. An older window ending late cannot replace it. The entry expires after
five minutes. Closing a window or typing `exit` never counts. A chosen account still requires
`requireChosenAccount` at listing time. The notice stays inside the fullscreen workbench. A synchronous
check would miss a refusal that su holds back for a second or for login.defs' `FAIL_DELAY`.

The defaults also avoid a login that cannot open. With `JD_TERMINAL_USER` empty, the lowest regular
account passes over one PAM turns away (`linuxusers.ClosedAccounts`: expired, which is what **Disable** on
the Users page makes it, or a password past its grace) for the next regular one. When every regular
account is closed the lowest is kept. Selection treats the day the maximum age plus grace is reached
as potentially refused, even for long maximum ages. Older PAM versions can still allow that final
day. The SSH administrator guard checks both cases. A named account is never substituted. The
manager checks the default account at boot and another chosen account when opening its window.
A missing absolute `JD_TERMINAL_SHELL` gives way to the account's own shell, then `/bin/bash` or
`/bin/sh` (`useInstalledShell`). An empty shell field on the default account follows the same
search. A replacement for a missing passwd shell reaches su explicitly,
including without prompt setup. A login-denial shell (`nologin`, `false`, `sync`) is never replaced.

**A requested directory is validated on the host, never with `os.Stat`.** The dashboard process sees the
container's filesystem, in which only `/home`, `/opt`, `/srv`, `/root`, `/etc` and a few others are the
host's, while the shell starts in the host's mount namespace. A local stat was wrong in both directions:
a host-only path such as `/var/www` was reported as missing and the new window silently fell back to
home, and a container-only path such as `/usr/lib/postgresql` passed and then made `nsenter` fail, killing
the new PTY on arrival. `hostDir` runs `test -d` through `hostexec.CommandOnHost`, which crosses when
containerised and runs locally otherwise. A new window inherits the directory of the window the operator
was looking at, falling back to the workspace's first window and then home; because every step is
validated, a stale directory can only send the new window home, never kill it.

`POST /terminal/{workspace}/windows` accepts `sourceWindowId` to read the focused window's live
directory on the server, after validating that the window belongs to the same workspace. This takes
precedence over the optional legacy `cwd` field, avoiding stale directory metadata after `cd`.
Direct directory lookup starts with the PTY's foreground process group and unwraps only known login
wrappers. A shell's background job in another directory cannot change the prompt's reported directory;
a busy foreground program or a nested account shell still reports its own directory.
Foreground process liveness comes from its cwd symlink, rather than its command line: an empty argv
during exec, or a deliberate empty argv[0], does not redirect lookup back to the parent shell.
The optional `agent` is a closed vocabulary: `codex` launches `codex --yolo`, and `claude` launches
`claude --dangerously-skip-permissions`, always in a newly held PTY. (The terminal page asks for this
only when the focused terminal is holding a program; at a prompt it types the command into that
shell instead.) Unknown agents and foreign or
missing source windows return HTTP 400 without opening anything. An unavailable source directory
returns HTTP 503 for an agent launch instead of silently running the tool somewhere else.

Automatic agent launch uses the bundled bash or zsh startup and refuses other shells or unavailable
startup files with HTTP 400 (`terminal_agent_shell_unavailable`). The fixed login bootstrap receives
the agent and directory as positional arguments; it carries them into the interactive startup as
one-shot variables, which are unset before loading the account's native rc. After that rc establishes
the account's PATH, the startup restores the requested directory (an rc may have changed it) and runs
the exact approved command. A missing tool prints the native shell error and leaves the shell usable;
an agent that exits also returns to that shell. Nested shells never inherit the launch variables, so
they do not restart the agent. The create audit records the source window, agent and starting directory.

The shell tests cover both agents in bash and zsh, a zsh window for a bash account whose PATH is in
`~/.profile`, `~/.local/bin` with no profile, native interactive PATH, quoted directory names,
an rc that changes directory, a nonzero agent exit, a missing tool and removal of the launch variables
before native configuration runs. Their cleanup requests a native shell exit and drains PTY output,
including asynchronous editor helpers, before removing temporary HOME directories.
PTY tests keep a background job in a different directory while
checking the foreground prompt and new window, and also check a busy foreground program's directory,
an empty argv and a pipeline whose leader has exited. The directory, account and login refusal fixtures
(`ownedHeldManager`) and the API fixture (`terminalServer`, `terminalHolders`) close their windows and
wait for each detached holder before removing temporary HOME directories. A holder exits only after
it has reaped its shell. Bash can write `.bash_history` into `$HOME` as it exits, which once raced
with `t.TempDir` cleanup ("directory not empty"). Waiting also exposed the lost hangup above, when
a holder kept running after the test ended.
API tests exercise live `cd` in a sibling source window, launch with a background job elsewhere, reject
unknown agents and foreign source windows, and refuse an agent in a deleted source directory.
For optional browser proof against real PTYs, set `JD_TERMINAL_BROWSER_EVIDENCE_DIR` to a temporary
directory and run `go test ./internal/api -run '^TestTerminalBrowserEvidenceServer$' -count=1 -v
-timeout=20m` from `backend/`. This test-only server listens on `127.0.0.1:43128`, accepts browser
origins on loopback ports 43117–43131, and writes `ready.json` with its initial workspace, working
directory and stop-file path. Its isolated HOME and PATH provide stub Codex/Claude commands and
`jd-resize-tui`, which renders the kernel PTY dimensions and responds to SIGWINCH and keyboard input.
Create the recorded stop file to close the fixture; it otherwise expires after fifteen minutes.
`JD_TERMINAL_BROWSER_REAL_AGENTS=1` uses installed agent binaries with the same isolated HOME and no
copied authentication. This harness is skipped by normal local verification.

**Session organisation is intentionally lightweight.** `GET /terminal/` groups live `Session` values by
`WorkspaceID`; naming, folder membership and pinning are copied across the workspace's windows in memory
(and to each window's holder). Folders remain the dashboard's ordered record (`handlers_terminal_folders.go`,
settings key `terminal.folders`), while membership stays on each workspace. The terminal page no longer
offers folders, renaming or pinning — a session is opened and closed — but the routes remain. There is
no session/window colour model.
Renaming a folder moves every matching workspace in one request. Window routes use opaque PTY ids and
support create, rename, reorder and close. Selecting a window is client state, remembered per browser:
the page keeps each visited window's emulator and socket alive while hidden, preserving the complete
terminal stream, and tells the server which window it is showing with a `focus` control frame — the
socket itself stays open while a window is hidden, so attaching says nothing about what is on screen.
A new browser attachment still receives only the bounded best-effort history, not an independent screen
snapshot. Unnamed sessions and windows are "Terminal", numbered from 2 when that is taken (`freeName`);
`SessionMeta.Named` and the window's `named` record whether the operator chose the name, because a chosen
name is shown as given while a default gives way to what the window is doing.

### Sessions outlive the dashboard

A PTY ends when the last descriptor on its master closes, and the dashboard used to hold every one: each
restart — an upgrade, a settings change, a rebuild, a crash — closed them all, and the kernel's hangup
killed the shell and whatever ran in it, an agent included. The shells were never inside the container
(su hands each to logind, which gives it a session scope of its own); the descriptor was the whole
problem. So `internal/ptyhold` holds it instead. `term.HoldSessions` (called by module setup after
`SetupShell`) copies `jd-terminal-holder` from beside the dashboard binary into `<JD_DATA_DIR>/terminal/`
(root-only, 0700; an identical copy is left alone, because every running holder pins the file it was
started from), checks the host can run it there, and from then on `Create` starts each window as
`systemd-run --unit jd-terminal-<id> --collect --property KillMode=process -- <holder> <socket>` through
`hostexec`. The holder listens on `<id>.sock`, receives the login argv, directory, size and environment
over the socket (never on its command line, which any host account can read), starts the shell on a PTY,
and answers with the master itself over `SCM_RIGHTS`. Input, resizes and `TIOCGPGRP` therefore go
straight to the kernel as before; only output passes through the holder, which is the one reader, keeps
reading while nobody is attached (so a program never blocks on a full terminal) and keeps the last
128 KiB. The environment is built, not inherited — `PATH`, the account's identity, `LANG` and the
terminal variables — so the dashboard's own environment, secrets included, never reaches a held shell.

The holder also keeps an opaque record for the dashboard (`heldMeta`: workspace, window name and order,
title, owner, shell, account, created). At boot `adopt` attaches to every socket in the directory,
restores each window from its record, seeds the scrollback with what the holder kept — read as part of
the handshake, so the first browser to attach already gets it — and resumes reading; a socket nobody
answers (a holder killed outright, a host reboot) is removed. `Shutdown` only lets go. Closing a window
sends a hangup and drops the dashboard's copy of the master, the holder closes its own and the kernel
hangs the terminal up; a shell still there after three seconds is killed, then the holder tells the
dashboard and exits, and the unit is collected. The dashboard keeps the link open until that exit
arrives, and its read loop closes it then (`Session.hangup`, bounded by `ptyhold.hangupAnswer`): `Kill`
used to close the link in the same breath as the hangup, and a shell still printing when its window is
closed — a prompt arriving just behind the last command, a build in full flow — has output on the link
the dashboard has not read yet; closing a unixpacket socket with data unread on it resets the holder's
end before it reads what is still queued, the hangup included, so the shell and its holder lived on,
unlisted, until the host rebooted (`TestKillEndsAHeldShellThatIsStillPrinting`). `KillMode=process` makes the unit ending the holder
ending: anything the operator deliberately left running (`nohup`, `disown`) survives as it would an ssh
session closing. Terminals have no idle timeout, and the periodic clipboard cleanup never detaches or
kills a session — work can run or wait for input with nobody watching. Protocol: SOCK_SEQPACKET,
one packet per message whose first byte is its kind, versioned by
`ptyhold.Version`, which a newer dashboard must keep speaking to the holders already running.

Where holding is impossible — not root, a host without systemd, a data directory the host does not see at
the same path, a path too long for a socket — `HoldSessions` records the reason and new direct PTYs are
refused with HTTP 503 (`terminal_persistence_unavailable`). There is no process-owned fallback. The
listing's `persistent` reports readiness to create new held terminals; `persistenceError` supplies the
reason, which the page displays. Existing holders are adopted before checking systemd or installing the
new holder binary, so a failure preparing new terminals still leaves running windows accessible.
Adoption skips windows already attached to avoid duplicate readers if setup is retried. Legacy tmux
callers remain supported internally, but the terminal API never creates a tmux session. A server that
reboots ends every running terminal.

`TestHeldWindowsSurviveManagerProcessExit` starts two windows in a separate manager process, exercises
clean shutdown and abrupt process termination, verifies their work completes with no manager or browser
attached, then adopts the same PIDs and workspace/window ids. It also advances clipboard maintenance
beyond the former idle timeout and verifies both terminals remain usable. The API tests use real isolated
holder processes, and verify that losing the ability to start holders refuses new sessions/windows
without ending existing work. The process-exit and last-browser tests, and
`TestHeldSessionOutlivesTheManager`, release their work only after the manager or browser has gone,
so completion cannot race ahead of the disconnect being tested.
With `JD_TERMINAL_SYSTEMD_LIVE=1`, the same process-exit test starts real host systemd units through
`HoldSessions` and replaces the installed holder executable while its existing processes are running.
Build `cmd/terminal-holder` as `jd-terminal-holder` beside a compiled `internal/term` test binary and
run that binary as root with the variable set. It owns temporary state and units only; it never
restarts the installed dashboard. `TestHolderSetupFailureStillAdoptsRunningWindows` also runs as root
and proves that a failed holder installation preserves access to existing windows.

**What a window is doing is read off the PTY, not asked of the shell** (`activity.go`). Two facts, both
available without touching the account's shell configuration. The title is parsed out of the byte stream
by the read loop as OSC 0/2 — BEL- or ST-terminated, across chunk boundaries, capped at 512 bytes, other
OSC kinds skipped. Whether anything is running is `TIOCGPGRP` on the PTY master: the process group holding
the terminal is the shell's own at a prompt and the job's while one runs, which is the fact job control is
built on, and Linux answers it for a master precisely so a terminal program can ask. The group's leader is
read from `/proc` and judged — a shell with nothing to run (no script, no `-c`) is a prompt, anything
else is a program, and wrappers such as `sudo -i` are looked through to their innermost descendant so a
root shell at a prompt is idle. When the leader has already exited (`cat big | less`) the job is whichever
of the shell's children still carries the group. The program's name is what the operator typed:
interpreters (`node`, `python3`, `bash -c`) and wrappers (`sudo`, `timeout`) are looked through, a script
loses its path and extension, and a tool run from `node_modules` answers with its package, so
`node /usr/local/bin/claude` is "claude". A title counts only while the group that set it still holds the
terminal, which lets a program that names itself win, one that does not fall back to its process name, and
the prompt's directory title return the moment the job ends — the bundled prompts set that title (`\W`,
`%1~`). A group that holds the terminal with no live process left in it is the instant between a job
ending and its shell taking the terminal back; that reading is a transition, not an idle prompt with no
title, and what was last published stands until the shell is back.

Holding the terminal is not working, and the difference is what the marks are for. A job is announced
(`busy`) only once it has lasted a second (`holdOff`): `ls` holds the terminal for milliseconds, and a
tab that switched its name for every one of those would flicker all day. `working` is true only while
something is actually happening — output has kept arriving for a second (`sustain`), with no pause in
it longer than a second (`runGap`) until it counts, and the last of it is less than 2.5 s old
(`quietAfter`); or the job has used at least 5% of a core over two ticks running (its leader, its reaped
children and its live descendants, from `/proc/<pid>/stat`). The run is measured from its first output
to its last, not to now: measured to now, a single redraw from an agent at its prompt — on a focus
change or a resize — counted as a second and a half of work, and one reading over the threshold (a
garbage collection, a status-line script) as a tick of it, so an idle Claude Code flickered between
idle and working all day. Output within 150 ms of a
keystroke (`echoWindow`) is its echo, or an editor redrawing its input line, and does not count. An
editor or an agent waiting at its prompt is therefore busy and not working; an agent streaming an
answer, a build or a test run is working, and a compiler that prints nothing is caught by its CPU.
`finishedAt` stamps the end of a stretch of work and is kept until work starts again; the terminal page
no longer draws it. The read loop observes at most every 100 ms during output and once more
350 ms after it stops, because the echo of the Enter that starts a command arrives before the shell has
handed over the terminal; while a job is in the foreground, or output has just gone quiet, a 500 ms tick
keeps looking, so a silent job's CPU and the end of a run are noticed without output; the listing and
window endpoints observe on request. Every change reaches attached browsers as a `state` control frame
(`{title, busy, process, working, finishedAt}`), sent once after the replay and then on change, over a
per-subscriber event channel beside the output channel so the byte stream is never interleaved with it.
The sends never block and are made under the session's lock, the lock under which `Close`, `Unsubscribe`
and a stalled `broadcast` close that channel, so a window closed while its read loop is announcing a
change cannot send on a channel that was just closed; made after the lock was released, that was a panic
in the read loop and a race report against any API test that closed a window with a browser attached
(`TestActivityDeliveryIsOrderedAgainstClose`).
`GET /terminal/` carries `named`, `busy` and `working` (any window), `finishedAt` (the latest) and
`current` (the window last focused, else the newest) per workspace; `GET /terminal/{id}/windows` carries
`named`, `title`, `busy`, `process`, `working` and `finishedAt` per window.

The create request carries a provisional size because the emulator does not exist yet. The
attach WebSocket carries xterm's measured `rows`/`cols` in its query. The handler subscribes first, then
applies that size: `TIOCSWINSZ` may produce an application redraw synchronously, and subscribing after
it would lose the first bytes of the only screen a new browser needs. Every later `ResizeObserver` fit
sends only a changed cell size. Reconnect uses `SynchronizeSize` to reapply the size even when the cached
fields agree; ordinary resize frames are de-duplicated. The recorded size changes only after `pty.Setsize`
succeeds. A reattach also has to make the program repaint, because what the browser was just sent is raw
history rather than a screen. The kernel signals `SIGWINCH` only for a size that differs, Node (under Claude
Code) emits `resize` only for a size unlike the last it read, and ratatui (Codex) redraws only changed cells
for an unchanged area, so when the kernel already has the requested size `SynchronizeSize` sets it one
column narrower and restores it after `repaintHold` (120 ms) — unless a resize replaced the size meanwhile.
The program sees two real size changes and repaints after the replay. Terminal capability variables replace inherited entries rather than being appended — duplicate
names are legal in `execve`, and appending could leave an inherited `TERM=dumb` as the value libc returns.

Legacy tmux compatibility tests use a private `TMUX_TMPDIR` and clear inherited `TMUX`. Socket-directory
setup failures stop the suite before any tmux command or cleanup can reach the operator's server.
The private server uses an empty config and stays alive until package cleanup, avoiding tmux's
last-session exit racing the next test's connection.
Startup-timeout failures include bounded PTY output to distinguish launch failures from slow discovery.

A legacy tmux session's options (its title, folder, favourite and colour, its `default-command`, and
the display options) are written in order (`optionWrites`, `manager.go`). `Create` writes its
options in the background and retries for about two seconds while tmux starts, and `Reattach` writes
its display options the same way. `SetMeta` writes a change and hands any write that failed to the
same retry: for about two seconds on a session this process holds, and for one try on one it does
not, where the change still answers that it could not confirm it was stored. Every write and every
retry sets the value last asked for, and waits its turn, which it holds across the
`tmux set-option`. A retry still waiting, or a first write slow to reach tmux, therefore cannot put
an older title back over a rename; tmux is what a restart reads, so the old name would otherwise
have come back. Recording a change never waits on a write in flight, and a write waits for its turn
only as long as its caller's context allows. The retry is also what lands a change whose writes gave
up behind an older change's, which could otherwise leave tmux on parts of both, such as the older
title and the newer folder, or on the older change whole. It is best effort: each write in a try has
up to ten seconds to get its turn and run, and the retry ends after eight tries, or sooner once this
process does not hold the session. `SetMeta` changes the listing's copy in the step that records the
values, so two changes at once cannot leave the listing on one and tmux on the other; an empty title
is an older exception, which the listing ignores and tmux clears. No route reaches these writes
today: the terminal API neither creates nor reattaches tmux sessions, and its renames go to held
windows. The tests in `organise_test.go` that hold the order put a gate in front of tmux
(`gateTmux`) to hold, refuse once and log a write.

**A line can be run to its end, with nobody at the keyboard.** The assistant's `run_command`
(`term.Manager.RunCommand`, `command.go`) is the terminal's way of running one line rather than a window: the
same account and shell (`JD_TERMINAL_USER`, `JD_TERMINAL_SHELL` or the account's), `<shell> -l -c <line>`, through
`su -s <shell> -l -c <line> <user>` when the account is not the process's own, in the account's home on the host
(`hostexec.CommandOnHostInDir`). It is refused while the terminal is turned off. Its environment is built, never
inherited — this process's carries the dashboard's secrets — and says there is nobody to ask (`TERM=dumb`,
`DEBIAN_FRONTEND=noninteractive`, pagers off); standard input is empty, so a prompt reads end of file. It runs
as its own process group (`hostexec.RunGroup`), so a deadline stops everything it started, and keeps the last
64 KiB of what it wrote, output and errors as they came. The API checks the terminal capability for every line
(`api/handlers_assistant_command.go`); [the deployment assistant](../deployments/operator.md#the-tools) says the
rest. For what runs long or asks something, the assistant has a window of its own instead — an ordinary window,
created for the person and named `assistant-<chat id>`, that it types into and reads (`Session.Write`,
`Session.Subscribe`) and whose foreground job (`Session.Foreground`, the same kernel answer the activity line
reads) says when what it typed has finished; see [the terminal](../deployments/operator.md#the-terminal).
A line run to its end is a child of the dashboard's process, in its container, so it stops when Docker restarts
that container — which upgrading Docker's own packages does — while a window is held outside it; so
`run_command` types a line that changes packages or restarts Docker, or a `sudo` that may ask for a password,
into the window instead wherever windows are held.

## GitHub sign-in

This is the sign-in of the *host account* that owns a checkout, which git uses to push and pull on the
Local Git page. The GitHub page (`/github`) signs in differently, through its own App and per dashboard
account, and never stores a credential git can use: see [`github-page.md`](github-page.md).

`internal/ghx` exists because the honest answer to "why did my push ask for a password" used to be an ssh
session. It has since grown into the GitHub half of the git page — sign-in, pull requests listed, viewed,
reviewed, merged and checked out, check runs, issues, comments and Actions logs — and the reader the
deploy pages use for the repository a project deploys.

- **Everything is per repository.** gh stores its token under the home of whichever account runs it and
  writes a credential helper into that account's git config; gitx already runs git as the account that
  *owns the checkout* (`hostexec.AsOwner`), so ghx runs gh the same way. Sign in as root, push as
  `deploy`, and the push is anonymous again. The routes about a checkout take `?path=`, and it is not
  decoration: it names whose credential answers. `/repos`, `/branches` and `/avatar` take none, and the
  sign-in routes accept an empty one, which means the dashboard's own account — the one every root-owned
  checkout uses. **Where the answer decides what this server builds, the checkout is not consulted.**
  The deploy pages' reads (`api.pullRequests`) and the preview reconciler go to the GitHub App's
  installation where the App is installed on the repository, else to the dashboard's own login (`dir ""`),
  never to a checkout matched by remote: a host account owning a checkout under `JD_GIT_ROOTS` would
  otherwise supply the head commit the dashboard builds and runs. The Git page keeps reading as the
  checkout's owner for display and for that owner's own actions; its merge, once it succeeds, reconciles
  the repository's previews through the trusted identity (`reconcileCheckoutMerge`) and drops the deploy
  pages' caches, and signing the dashboard's own account in or out (`/auth/device/{id}`, `/auth/token`,
  `/auth/logout` with no path) drops their cached "not signed in" answer (`ForgetLogin`).
  The one place a login crosses accounts is the install checkout's handover: when selfupdate gives a
  root-owned checkout to the owner of its directory, the checkout loses root's login with root's
  ownership, so `CarryLogin` signs that owner in with the dashboard's own token through
  `LoginWithToken` (helper and identity included). It runs only at the handover, and only for an owner
  with no login of their own; one who signs out afterwards stays signed out. It grants nothing new for
  the reason the handover does not: that owner can already replace what the next upgrade builds as root.
- **gh is in the image, not borrowed from the host** — the host's copy runs as the host's root in the
  host's namespaces, and the account that pushes would see neither token nor helper. From this image both
  land in the same account's home, bind-mounted. `gh auth setup-git` writes the helper as its own
  absolute path (`/usr/bin/gh`, the image's copy), which the Terminal page and ssh — both host shells —
  cannot run, so `setupGit` rewrites it to `!gh auth git-credential` and each side runs the gh on its
  own PATH against the same token. gh's blank entry in front of it stays, so a generic helper such as
  `store` never answers for GitHub first. A helper still pinned to a path reads as not configured, which
  is what offers "Use this account for git" once to installs signed in before the rewrite. The host's gh
  is included in Full and Custom with git or github (`jd_install_host_tools`, GitHub's own repository on Debian and Ubuntu), at
  `/usr/bin/gh`, which is on every PATH, interactive or not. An install upgraded without re-running the
  installer and with no gh of its own cannot push over HTTPS from a shell; the Git page is unaffected.
- **gh without an account is `409 github_login_required`** on the Git page's routes (`ghError`), the
  code a deployment's pull requests already use, with gh's hint in `error.raw`. It was a
  `400 bad_request` whose message was "please run: gh auth login". A sign-in that gh turns down stays
  the request's refusal.
- **The login is the CLI's own device flow, performed here.** `gh auth login` is a series of prompts and a
  web request has nobody to answer one, so `device.go` runs the OAuth device flow against the GitHub
  CLI's public client id — which is what makes the token indistinguishable from one gh minted, and what
  the operator sees on the authorisation screen — then hands it to `gh auth login --with-token`. The
  device code stays server-side and the token never reaches the browser; the page holds an opaque flow id.
  The polling interval is enforced from the flow's own clock, because GitHub's remedy for polling too fast
  is to slow the whole flow. `LoginWithToken` is three steps that are one operation (store, `gh auth
  setup-git` and its rewrite, write a committer identity if missing) — any two without the third is a state nobody can
  see: a token with no helper pushes anonymously, a helper with no identity fails at the commit.
- **An account's picture is read here, not by the browser.** `GET /git/github/avatar?account=` reads
  a GitHub account's picture on the page's behalf, for the same reason `/deploy/{id}/favicon` reads a
  deployed site's icon: the dashboard document's policy is `img-src 'self' data: blob:`, so
  every GitHub avatar the product drew — the Git tab's two identity rows, the App card's
  installations, the git tools' account button — was blocked before it was fetched and fell back to
  initials. Widening the policy would instead have the operator's browser announce each view of those
  pages to GitHub. Since the 2026-09-24 deployment pass `ForgeFace` (`git/marks.tsx`) draws through it
  as well: a pull request's author on a preview approval — a login read from the provider's webhook
  payload, not one of the operator's own accounts — and the repository owners on `/deploy/new`. The
  login rule and the fixed address below are what make a login from a payload safe to ask about, and
  any forge but GitHub is drawn as initials without a request. The address is fixed (`github.com/<login>.png`, which needs no token) and the login
  is matched against GitHub's own rule for one before it is built, so nothing the browser sends
  chooses a host; redirects are followed only within github.com and githubusercontent.com over HTTPS,
  three at most. It reads at most 512 KB within five seconds, accepts only an image, and remembers
  each account for an hour (an absence for ten minutes) in a map bounded at 32 entries. The picture is
  served with `nosniff`, a sandboxing CSP and private caching; `404 avatar_unavailable` means the page
  keeps the initials. A host with no route to GitHub loses the pictures and nothing else.
- **What a pull request embeds is read here too.** `GET /git/github/media?url=` serves the images and
  videos in a description or comment through this server, for the avatar's reason: the page policy stays
  `img-src 'self'`, so a comment cannot make the operator's browser fetch from anywhere. It differs from
  the avatar route in that the browser names the address, so `isForgeMedia` is the boundary: HTTPS with
  no credentials and no port, on `*.githubusercontent.com` or GitHub's upload and repository-file paths
  on `github.com`. `markdown.ts` holds the same rule so a refused address is never requested, but only
  the server's decides. Redirects stay on GitHub and its `github-production-*` S3 buckets, no credential
  is sent, and only `image/*` or `video/*` comes back, inert (`nosniff`, a sandboxing CSP). A file is at
  most 25 MB, four reads run at once, and the cache is 64 MB, emptied when full, an hour per file and five
  minutes per absence. Because nothing is sent signed in, a private repository's file answers
  `404 media_unavailable` and the page keeps the link.
- **A commit's face comes from GitHub's own matching.** `GET /git/github/authors?path=` maps the emails on
  the default branch's last 100 commits to accounts, once per workspace visit. Git only records a name
  and an email; GitHub has already resolved them, and an email does not change between commits. GitHub's
  web-flow address and bots are left out. `AuthorMark` reads the map from context and, without one,
  still reads a login out of a `users.noreply.github.com` address; otherwise it draws initials.
- **`gh auth status` is parsed, because it has no `--json` and never will.** It is written for a person,
  so the wording is the contract; `parseAuthStatus` matches both wordings gh has shipped and `ghx_test.go`
  pins them. Every field is optional, so a rewording costs a scope list rather than the page.
- **Pull requests are the thing git has no verb for.** `CreatePull` shells to `gh pr create` and the
  handler pushes the branch first, since gh refuses an unseen branch and its remedy is an interactive
  prompt. That is also why `gitx.Push` sets the upstream itself rather than repeating git's advice.
  In the branch list `pushRemote` names the current branch's destination. Git supplies the
  effective push remote for a tracked branch, including a personal fork override. An untracked
  branch or one with a missing upstream uses the explicit destination from `gitx.Push`.
  Before that push the handler checks the checkout is still on the requested branch and
  `CheckPullSource` validates the request. The head and base can share a name only across
  repositories. In that case the request carries `headOwner` separately. The checkout's own
  GitHub session must confirm that login, the parent repository and permission to push to
  the fork before gh receives `--head owner:branch`. The branch rules still apply to each ref.
  The dialog includes a `review` with the repository URL, local comparison base and both commit
  IDs. The handler compares the URL with gh's answer and checks the selected remote's fetch
  URL and single effective push URL against the verified source repository. For a fetched
  comparison it also checks the base remote's fetch URL against the verified target, then
  reads exactly `refs/remotes/<remote>/<base>`. Only the same repository's default branch
  can use a local `refs/heads/<base>` instead. Its upstream, if set, must name the same
  target branch and repository. These checks use Git's original addresses.
  Only display copies have URL credentials masked, so an `@` in
  a path or query cannot change the host. A remote can use different transports for the same
  repository. A fork and parent need separate remotes because pushing updates matching
  remote-tracking refs, including the parent tip the dialog would compare on a retry.
  The handler rechecks both local tips and a nonempty commit range before pushing. A fork
  always requires the destination check. For these requests
  the checkout lock covers validation and publication. `gitx.PushPullBranch` sends one
  local commit to the same branch name on that remote. Configured push refspecs, matching
  branches, automatic tag following and recursive submodule pushes cannot widen that
  choice. The 255-byte limit applies to the branch before adding `refs/heads/` or the
  tracking ref's prefix. A live upstream stays in place, including one on the parent.
  On first publication Git sets tracking when possible. A single-branch clone, common
  with `--depth`, can lack a fetch mapping for a new branch. The handler keeps the
  fetch rules, still asks gh to create the request and reports `trackingWarning` if
  tracking failed. The `github.pull.create` audit distinguishes `pushed` from `ok`
  and records the reviewed source and target repositories, branches, commit IDs and
  tracking outcome without transport credentials. The audit middleware appends a
  fixed failure message. Git and gh diagnostics stay in the response explanation with
  credentials removed from URLs. `CreatePull` passes the verified base to
  `gh pr create --repo host/owner/name` and checks the returned URL for that repository
  and a positive pull number. `TestPullCreationRetainsTheVerifiedBaseAcrossPublication`
  changes the CLI default between those steps, including for a fork of `acme/.github`.
  A provider refusal after a push says the branch was published.
  `TestGitPullCreationCanRetryAfterPublication` covers
  both retries with Git over loopback and a stand-in CLI. Older same-repository callers
  can still send only the branch names. These checks do not fetch remote branches.
  `ListPulls` takes a state (open, closed, merged, all) and folds each request's review decision and
  status-check rollup into one word each — one failing check outranks any number of passes, one pending
  outranks passes — so the row can say "checks failed" without a second call; it also carries the head
  commit (`headSha`), the head repository and whether it is a fork (`isCrossRepository`), labels,
  `updatedAt` and `merged`. `ViewPull` adds what GitHub computes lazily (mergeable, additions, deletions,
  changed files, body). For a checkout, `gh repo view` resolves the owner's GitHub CLI default, which
  can be the parent of the fork at `origin`. List and detail reads pin `--repo host/owner/name` and
  verify the repository and number in each returned pull URL. A merge or checkout requires the
  reviewed `repository` (the HTTPS URL), `base` and `headSha`. The server compares these with a fresh
  repository and pull reading, returning `409 pull_request_changed` if they differ. Only the server's
  reading supplies the destination to `gh pr merge` or `gh pr checkout`. Merges also check that the
  request is still open, out of draft and free of known conflicts. GitHub enforces
  `--match-head-commit <sha>` during the merge. The base branch check happens just before the command.
  Merge, squash and rebase support optional `--delete-branch`. `ListRuns` reads `gh run list` for a
  branch. The deploy pages and the reconciler use `ListPullsIn` and `ViewPullIn` with
  `--repo owner/name` and `dir ""` for the dashboard's own account. The list refuses an unknown
  state. `MergePullIn` uses that account for a fresh `gh pr view` and the merge, both with
  `--repo github.com/owner/name` from the project's configured source. It checks the reviewed URL,
  request number, base and full head before merging, including when a GitHub App read the list.
  `PullChecks` reads a
  commit's check runs and its combined status (`gh api repos/o/r/commits/<sha>/check-runs` and
  `…/status`, a hundred each) and folds both into one list in the check run's vocabulary — a status
  context becomes `completed/success`, `completed/failure` or `in_progress/pending`, a third-party
  `details_url` is kept only when it is http(s) — and refuses a malformed sha or repository before gh
  runs. `ListIssues` runs `gh issue list --repo --state --limit --json`; `CommentIssue` posts
  `{"body"}` on gh's stdin to `gh api repos/o/r/issues/<n>/comments --method POST --input -`, which takes
  a pull request's number as readily as an issue's, so a body is never an argument. On the page:
  `GET /pulls/{number}/checks?path=&repository=&head=` (the full head sha is required, so a listing's checks never
  describe an older commit), `GET /issues?path=&state=&limit=` (open by default) and, under
  `service.control`, `POST /pulls/{number}/comment?path=` (`{repository, body}`, text trimmed, at most 60000 bytes,
  audited `github.pull.comment` with the number and never the text). Merging, checking out and
  commenting sit under `service.control` like every other recoverable git write, and each is audited
  with the request number. The list page reads `GET /git/pull-requests` once a minute: every checkout
  under the roots that is on github.com, each read as its owner, at most four gh at a time inside a
  20-second budget and cached 60 s per path. The cache keeps the resolved repository alongside its
  pulls. Only a github.com repository can join to projects, and each preview belongs to a pull
  number within that repository. A successful merge reconciles that same verified repository.
  `gitConfigured` answers "would a commit and push from this page be this account's" with one dot, and
  knows an **ssh** remote never consults a credential helper.
- **Reviews stay on the viewed revision.** `/pulls/{number}/files` pages through changed-file patches,
  checking the requested `repository`, `base` and `head` and verifying the base and head commits around
  each read. Missing binary/large patches and GitHub's 3,000-file
  ceiling are explicit. `/conversation` combines issue comments, review summaries and inline comments
  in pages. Conversation, checks and plain comments verify the expected repository URL.
  `/review` requires `service.control`, a closed review event, and the same reviewed target as a merge.
  The server verifies that target and sends `commit_id` through `gh api --input -`. Comment text is never an
  argument or audit field. Enterprise API calls derive their hostname from the authenticated repo URL.
- **Runs open inside the preview.** `/runs/{id}` returns jobs and steps; `/runs/{id}/log` verifies the
  selected job/step belongs to that run and reads normal or failed logs through `gh run view`. Step
  selection uses gh's tab-separated step labels. Missing labels, unavailable/expired logs and responses
  over 8 MiB produce an explanation and retain the link to GitHub. All gh output is capped at 8 MiB.
- **GitLab and Gitea** use the separate `forgex` REST adapter and encrypted per-checkout account setup,
  described in [`git-workspace-expansion.md`](git-workspace-expansion.md#provider-accounts).

## Measured process readings

CPU is a delta of user+system CPU seconds over measured wall time (100% = one core), rather than a
lifetime average. Both CPU and I/O counters are keyed by PID and creation time, with explicit
readiness; new, replaced or unreadable counters cannot masquerade as a measured idle process. CPU
counter resets also start a new interval instead of reporting an idle process. Details share the
sampler under its mutex, while concurrent full snapshots share the expensive read and receive
independent rows. The network reading and the interface baselines keep locks of their own: a socket
reading finishes on its own goroutine, its rates are computed once when it lands, and neither lock is
taken while the sampler's is held.

Resident, virtual, shared and swapped bytes come from `status` (`VmRSS`, `VmSize`, `RssFile` with
`RssShmem`, `VmSwap`; `statm` for the shared part before Linux 4.5). Nice is the field of `stat`, on the
−20…19 scale the priority route takes, not `getpriority(2)`'s raw value, which is 20 minus it.

## Network rates per process

Linux keeps no per-process byte counter, so `procs/network.go` reads the one it keeps per TCP socket.
`ss -H -n -t -i -e -p -O` (TCP only: UDP carries no byte counter, and its lines would only spend the output cap) runs inside the host's network namespace, pinned by descriptor through
`nsenter` and `hostexec.CommandOnHost` (fixed argv, two-second deadline, 8 MiB output cap), and each
connection's `bytes_acked` and `bytes_received` are differenced against the previous reading. Sent is
acknowledged bytes rather than `bytes_sent`, which counts every retransmission again. The line grammar
is `internal/sockstat`, shared with the opt-in socket history; nothing here depends on that feature or
changes it. Asked for TCP alone, `ss` prints no Netid column, so each line starts at the state and is
read with `sockstat.ParseTCPLine` (the socket history asks for TCP and UDP and reads `ParseLine`).
Output that has lines but none that reads as a socket is `unavailable` with a reason, never a host with
no connections, which would read every process as a measured zero. A fault in reading the output
(`takeOrFault`, under `safego.Try`) ends that reading, not the dashboard: it is `unavailable` with the
reason and answers every scan for fifty seconds (`netFaultPause`), since the same output would most
likely stop the next read too, and the read after it starts the rates over. The fault is recorded
under the task "process network reading", so `GET /dashboard/health` and the Overview warn of it for
half an hour. A socket bound to a device has the
device after the address, `[fe80::1]%eth0:22` for IPv6 (an IPv6 link-local connection, Tailscale's
sockets, a VRF's) and `192.0.2.1%eth0:22` for IPv4; `sockstat.Endpoint` reads both, so such a
connection is counted, and the socket history no longer calls it malformed.

- **What a line may say.** A process names itself (up to fifteen bytes, quotes, commas, spaces,
  newlines and text like `bytes_acked:9` included), and a user names the cgroups of their delegated
  subtree, whose path `ss` prints on each socket. So the holders are read only from the field `ss`
  prints right after the peer's address, entry by entry (`sockstat.cutOwners`), and cut out before the
  rest is tokenised; the inode and cookie are the first `ss` prints, before the cgroup path. TCP_INFO
  (the counters, and `rtt:` and the like that say it is there) is read only after the last shutdown
  mark (`<->`, `<--`, `-->`, `---`), which `ss -e` prints after the cgroup path on every socket that
  has one, so a path can neither spell a counter `ss` left out because it was zero nor mark one
  unreadable. A name with a newline cuts its row in two inside the holders' field; `sockstat.TCPRows`
  joins such a row back (only a cut inside a name, and only while the name is shorter than the
  kernel's fifteen bytes), so a process cannot hide its connections behind its name. Any other field
  that does not read as holders names nobody, and nothing after it on that line is read. The socket
  history reads line by line, so there such a row names nobody and its rest counts as malformed. A counter `ss` printed that does not parse
  is neither zero nor a figure: its holders are not measured in that reading or the next, which has
  nothing to difference it against.

- **Identity and readiness.** A connection is its namespace, cookie, inode and both endpoints, so inode
  and PID reuse never difference one socket against another. The first reading, a reading after a gap
  of more than thirty seconds, and the reading after a failed or capped one are `pending`: nothing is
  measured. A connection absent from the previous complete reading was opened during the window (`ss`
  lists every connection but listeners, closed and TIME-WAIT sockets), so its whole counter is that
  window's. A counter that went backwards makes its holders not measured rather than idle. A row is
  measured (`netReady`) only when the reading is, the process is in the namespace it read, and the
  process started at least a second before it ended — a start time is the boot time in whole seconds
  plus ticks, and a PID reused after the reading must not take another process's bytes or read idle.
- **Attribution.** A connection held by one process counts on its row. One held by several (a
  listener's forked workers, an inherited descriptor) counts on no row, and for their workload when
  every holder is in the same `GroupKey`, decided in `Select` after the PM2 overlay; one held across
  workloads counts for nobody. A workload's figure can therefore exceed the sum of its rows, which is
  correct. `netCoverage.shared` and `.unattributed` count both cases.
- **A process that exits mid-scan** (its `/proc` entry gone before its namespace was read) costs only
  its own share. The reading is the one place its namespace still shows: `ss` names holders in the
  host's namespace only, so one the reading names as a holder (alone, sharing, or with a counter it
  could not difference) was there and is a host row by the same rules as any other. One the reading
  does not name is not measured on its row and is left out of its workload's decision, rather than
  making the whole workload unmeasured for one race. The residue: such a process alone in a private namespace, with a workload otherwise in the
  host's, would have made that workload unmeasured (split across namespaces); it no longer does, and
  what it moved there is not counted. A process whose namespace cannot be read for any other reason
  still makes its workload unmeasured.
- **Other namespaces.** A process in another network namespace (`netNamespace: "separate"`, usually a
  container's own network) is not measured on its row. A workload alone in one such namespace is
  measured at its interfaces (`netSource: "interfaces"`): `/proc/<pid>/net/dev` read through the
  namespace's oldest process, loopback left out as Docker leaves it out — the counters Docker's stats
  report, read without a daemon call per container per poll. That figure counts every protocol. A
  namespace two workloads share, or a workload split across namespaces, is not measured; the
  baseline is keyed by the oldest process's PID and start time too, so a restarted container starts
  again. Host-network containers are ordinary host sockets.
- **Limits.** TCP only: UDP and QUIC keep no per-socket byte counter. A connection that opens and
  closes between two readings is missed, and the bytes one moves after the last reading before it
  closes are lost, so a server of many short connections reads low. Loopback connections count at
  both ends.
- **The recorder's window.** The bound is the table's, not the package's: the pages' table differences
  readings at most thirty seconds apart and never waits for one, so minutes-old bytes are never called
  "now"; the metrics recorder's table (`MeasureNetworkOver(WorkloadInterval)`) differences readings up
  to two minutes apart and waits for its own read (bounded by its two-second deadline), because its
  question is what moved during the minute; a faulted reading's pause ends before its next tick, so it
  reads again each minute. Its interface baselines take the same bound.
- **Cost.** One reading answers every reader for three seconds (`netReuse`; one a fault stopped,
  fifty), so the table's two-second poll takes a new one every other poll; concurrent scans and an open
  sheet's detail share it. A scan starts the read beside its `/proc` walk and collects it afterwards
  without waiting: a read still running leaves the scan the last one if it is under ten seconds old
  (a faulted one, under ten seconds past its pause), and otherwise network is not measured. On the
  development host (≈480 processes, ≈100 connections) one reading costs ≈150 ms wall and ≈180 ms CPU
  in `ss`, which walks every process's descriptors.
- **Wire.** Rows carry `netRecvRate`, `netSendRate` (bytes per second, omitted unless measured),
  `netReady` and `netNamespace`; groups carry the same rates with `netReady` and `netSource`; the
  detail carries the row fields and its `history` points `netRecv`/`netSend`/`netReady`; the
  inventory's `netCoverage` has `status` (`measured`, `pending`, `unavailable`), `reason`,
  `protocols`, `at`, `windowSeconds`, `sockets`, `shared`, `unattributed` and `readMillis`. A missing
  `ss`, a timeout, a capped output, an unreadable namespace or an `ss` too old to print byte counters
  is `unavailable` with its reason, never zero.

## Cron edit and forecast contract

Crontab reads carry a SHA-256 `revision`, a host `timeZone` where `/etc/localtime` or `/etc/timezone`
identifies it, and each job's effective zone. `CRON_TZ` applies to subsequent jobs, including disabled
lines; quoted values and whitespace around `=` are accepted, and an empty value restores the host
zone. Native implementations that do not support `CRON_TZ`, POSIX zone expressions that the browser
cannot interpret, and copied localtime files without a discoverable zone remain operational limits.
An unsupported reported zone is labelled forecast unavailable rather than never. Forecasts describe
schedule matches; the native daemon's missed/repeated-time behavior can differ around DST.

The native five-field grammar rejects extra slash/range separators, empty list members, field bounds,
signed or oversized steps and steps after single numbers. Leading-star day fields intersect their
sets, while two non-star day fields use cron's either-day rule. App-owned deployment/backup
schedules retain the Go scheduler's number-step expansion and star-step day rules through separate
parser semantics; the stricter native rules apply only to the host crontab editor. Zoned window
forecasts are generated in a bounded batch. Command-only editing of `15 * * * *` retains `15`; a nonzero hourly minute opens
as Custom rather than a preset that would move it to `:00`.

`PUT /cron/user/{user}` accepts optional `expectedRevision` for older clients. Dashboard edits always
send the captured revision; the per-account content guard reads the host crontab again and refuses a
changed revision with `409 content_conflict`. Add stays disabled until the existing tab is loaded.
Builder fields and their original raw/revision stay together in memory per account across SPA visits,
are cleared on Close/sign-out, and never write full commands/environment into Web Storage. A refused
save keeps the draft and displays the reason. Text edits capture their revision when opened. External
native writers do not share the dashboard's lock and can race after the final comparison; this is an
optimistic edit guard, not atomic coordination with every host process.

`cron_test.go`, `cron.test.js`, `schedule.test.js` and `processes-ui.spec.ts` cover syntax, time-zone
positions, stale and simultaneous saves, forecast semantics and preservation of the hourly minute.
