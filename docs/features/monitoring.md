# Overview & monitoring

See what the server is doing right now, what it did this week, and what is about to run out.

<a href="../readme/overview.png"><img src="../readme/overview.png" alt="The server overview: the machine, shortcuts to what a visit starts, live resources and the deployed projects"></a>

<p align="center"><sub><b>Overview</b> — the machine, its readings, and a shortcut to what you came to start</sub></p>

## The whole machine at a glance

- Follow live CPU, memory, load, network and disk I/O on Overview and see how much storage is free. Select a reading to open the charts in **Metrics**.
- Shortcuts to a new project, a new terminal, a new drawing and the files, with the open shells, the drawings edited last, the databases and every backup job one press away
- A [warning about backup schedules](../guides/administration.md#when-overview-warns-about-backup-schedules) when the dashboard cannot load them or one needs correcting
- Notable moments, top processes and the day's activity at a glance
- Rename the server from its own line: the new name is set on the machine itself and kept across restarts, and its Tailscale name stays as it was, so the dashboard's address keeps working
- A row for each part of the server (Docker, the proxy's certificates, how the panel is reached, package updates, system services, Git) that says how it stands in one sentence and opens it

## Operations

Open **Dashboard settings → Operations** to follow running jobs and deployments, check the latest local run of
each backup job and review dashboard maintenance. Filter by status or search for a name. Open a job
to reconnect to its output, or follow a run to its own page. Each source keeps its own history.

## A map of the server

- Every system the server runs — each deployment, Compose stack, PM2 app and this dashboard — as its own diagram of what it is made of and wired to, where the server knows they are
- Each system has a frame. Move it, resize it from any edge or change its colour and shape.
  When zoomed out, select a system in the sidebar and use **⋯** in the inspector to fold or customise the frame.
- Nothing is drawn over anything: a system put down on another, or a box on another, lands beside it, and a frame that grows makes the one beside it move over
- Arranged however you like, remembered against your account, and the map says when it is saved
- On a phone, tap a box and choose **Zoom to node** to read it. **Fit** brings its system back into view. Open **Systems** or **Inspector** from the row under the title. **Map** or browser Back returns to your selection at the same zoom and position.

<a href="../readme/map.png"><img src="../readme/map.png" alt="The server map with a project selected, its containers, domains and databases wired together"></a>

<p align="center"><sub><b>Map</b> — everything the server runs, and what it is wired to</sub></p>

## History, alerts and forecasts

- Metrics with seven days of history the backend records itself, and CSV export
- On a server with a graphics card, its utilisation, memory, temperature and power, a week of its history and the processes on it (NVIDIA, AMD, and Intel by name); nothing changes on a server without one
- Alerts when the CPU or memory stays high, a disk fills, a container goes down, a backup fails or a deployment's image has a fixable vulnerability a newer base would bring
- [Server heartbeat](../guides/administration.md#hear-when-the-server-goes-offline) so a monitor on another machine can alert you on Telegram or Slack when this server stops checking in
- Every disk and every network share (NFS, SMB, sshfs, rclone) with its free space, its history and the same alerts
- A capacity forecast: when each disk fills at the rate it has been growing, and whose volumes grow fastest

## Processes and logs

- Processes, PM2 apps, systemd services and scheduled jobs, each with its verbs
- Who was using the machine, then as now: the heaviest workloads by CPU, memory, disk or network over the last hour, day or week, and the workloads at any moment you pin
- How much each process and each workload sends and receives, counted from its open TCP connections, with a container measured at its own network
- Open a process to see what supervises it, what it started and listens on, its threads, open files, limits, environment and the signals it handles. If it still holds deleted files open, **Show the files** takes you to them. Opening a folder and returning keeps the selected file filter and descriptor.
- Signals that say what they will do to that process before they are sent, sent to its children too when asked, plus its priority, its out-of-memory bias and its supervisor's restart and stop
- Open a systemd service to see what starts it and what it needs, its processes and ports, its journal and runs, its unit file and drop-ins, its environment and how exposed it is.
- Every verb on a service says what it does first: start, stop, restart, reload, freeze, enable, mask, signals sent through systemd, and its memory, processor and task limits
- In Services or PM2, choose **Restart** or **Stop** from a row’s menu and confirm the named unit or worker. Open a PM2 application to see its daemon, boot hook, workers, ports, resource use, logs and environment, or act on the whole cluster.
- Open a scheduled job for its next start, later runs and week ahead. A cron job shows its time zone beside the expression. For timers with a random delay, only the next start time is confirmed.
- One log viewer for files, containers, stacks, PM2 and the journal, with insights
- A server with no systemd, Docker or PM2 says so in one sentence with the next step, on Services, Scheduled, the logs and the map
- **Stream** shows **Live** once the source responds. If the source ends, the viewer shows any lines held during a pause and offers **Reconnect**. It retries a dropped connection automatically.
- On a phone, switch between **Log** and **Sources** under the title. Tap the source name for details or **Filters** to narrow the log.
- Open a request or database statement to inspect it beside the list. On a phone, tap **Back** or use the phone’s Back gesture where supported to return to the same row and scroll position. In **Runs**, tap the count of identical runs to choose one and read its journal.
- Every service shows its own logs on its own page

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/metrics.png"><img src="../readme/metrics.png" alt="Metrics with live readings, notable moments and top processes"></a>
<p align="center"><b>Metrics</b><br><sub>A week of history, recorded by the server</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/logs.png"><img src="../readme/logs.png" alt="The log viewer reading a PostgreSQL log with a deadlock called out"></a>
<p align="center"><b>Logs</b><br><sub>Every source in one viewer, with insights</sub></p>
</td>
</tr>
</table>

<a href="../readme/processes.png"><img src="../readme/processes.png" alt="The next 24 hours of scheduled work as an hour-by-hour chart, with what runs next listed under it"></a>

<p align="center"><sub><b>Scheduled jobs</b> — the next 24 hours of cron and timers hour by hour, and what runs next in plain words</sub></p>

---

<p align="center"><a href="everywhere.md">← Everywhere</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="deployments.md">Deployments →</a></p>
