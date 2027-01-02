# Security & backups

A verdict on how exposed the host is, with backup coverage and restore checks for its data.

<a href="../readme/security.png"><img src="../readme/security.png" alt="The security overview: what needs attention with the button that fixes it, each layer of protection as a table row, and the access boundary"></a>

<p align="center"><sub><b>Security</b> — exposure, SSH, logins and who is attacking</sub></p>

## Security

- [Offline master key rotation](../guides/administration.md#rotate-the-master-key) with a dry run, a checked recovery copy and preservation of enrolled passkeys
- Review dashboard access, SSH, logins and attacks as each check finishes. If the findings take longer, the summary above the checks flags critical findings and names the leading access problem. Open it for the full list and remedies.
- On **SSH** or **Intrusion → fail2ban**, select a count under **Last 24 hours** to open the matching log entries. On SSH, select the same count again to clear the filter. A dash means the count is unavailable. A zero means the log recorded no matches.
- **Intrusion → Blocked now** combines blocks from fail2ban, CrowdSec and Suricata where they run. With more than eight entries, search by address or jail and use **Held by** above the list to filter by source. Active filters stay visible as the list shrinks, including on phones. Choose **All** to clear the source filter.
- In a blocked address’s row, select a name under **Held by** to see why that source blocked the address and when its block expires. Release actions stay in the row’s menu.
- Inspect a CrowdSec decision by selecting its source or scenario. Check the address and decision ID before choosing **Release**. The bouncers show whether the decisions are enforced.
- Suricata set up from the page on Debian, Ubuntu, the RHEL family, Fedora and openSUSE: the interface it captures, its rules and their age, and alerts grouped by signature. Select a signature to narrow the events, an event to see its full details, or a rule ID for the rule text.

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/security-intrusion.png"><img src="../readme/security-intrusion.png" alt="Intrusion prevention: the three engines as cards, each with what it holds as a figure, and every blocked address with who holds it, why and until when"></a>
<p align="center"><b>Intrusion</b><br><sub>What is blocked, by which engine, and why</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/security-ssh.png"><img src="../readme/security-ssh.png" alt="The SSH page: what is wrong, the last day's logins and attempts as coloured figures, and how a login gets in as a table"></a>
<p align="center"><b>SSH</b><br><sub>Who knocks, how they get in, and what is allowed</sub></p>
</td>
</tr>
</table>

## Backups

Administrators can open **Dashboard settings → Recovery** to check the dashboard's own backup, scheduled
coverage, restore tests, remote destinations and key export. A current archive must match the job's
remote destination for that check to pass. Check rclone accounts and missing or changed SFTP keys
manually. The suggested dashboard backup can count with its required exclusions when the archive
records the database snapshots. Keep `pre-update/` excluded so old recovery copies stay out of
new backups after key rotation. The most urgent server problems lead to the affected job or host
alerts. Unavailable readings are **Unknown**, with any earlier alerts marked as last known.

- **New backup** asks what to back up, where the copies go and when it runs. Pick a volume, stack, deployment or database to include its folders, native dump and any containers to pause. On a phone, the count beside **Continue** includes each resource once, plus any folders and dumps you add separately
- The job list shows the destination and the next run, or the interval for a paused schedule. Open a job for the full schedule and archive totals. On a phone, **Storage** shows the schedule or import origin alongside the destination, including any folder within a bucket
- In **Edit**, each changed section shows its **Saved** values alongside your draft. If another save conflicts with yours, **Saved when opened** identifies the original values. Choose **Compare with the saved job** to review the latest version before deciding which to keep
- Open a backup job to inspect its latest run, even while the dashboard is checking coverage. On a computer, use **Older runs** and **Newer runs** to move through the history in groups of three or five. On a phone, tap a run to see its details and use **Back to runs** to return. A running backup shows elapsed time until its numbered log arrives. The archive can show success while the job finishes an automatic restore check or removes old archives. **Run now** becomes available again when the job finishes.
- You can filter long logs by text or errors, copy the full log, browse a successful run’s archive or start a restore. In the archive filter, press Escape to clear the text without losing the files you selected.
- Restore checks and cleanup can add messages after the archive finishes. If the log stops updating, the page keeps the last copy, shows when it was read and offers **Retry backup log**.
- Scheduled backups to disk, S3, Backblaze B2, an SFTP server or Google Drive, OneDrive, Dropbox, WebDAV and the other services rclone speaks, encrypted on the way out, and native database dumps
- **Coverage** shows which resources have a current scheduled backup and which of those archives passed a restore test. **Needs attention** includes manual-only and paused jobs, missing or filtered copies, failed restore checks, and failed, unloaded or overdue schedules
- Docker volumes are backed up from where their files are (a bind volume from the folder it binds). Volumes on a network share or in memory are listed separately and left out of the count
- What the Files page has deleted stays out: no backup copies its Trash
- Backups skip Unix sockets inside folders and log their paths. You can leave dashboard terminals open during a backup
- Overview warns if the dashboard cannot load a backup schedule. It checks again automatically, and a paused job stays paused even if the check fails
- A destination can be tried before the job is saved, and a new job can write where another already does without typing its keys again
- A job is checked when it is saved: a folder the dashboard's container does not share with the server, a destination inside what is backed up, an exclusion that would leave nothing out, a schedule that never comes round, half a pair of storage keys and a database connection with no database are all refused with what to do instead
- After a restart, the dashboard [recovers containers a backup paused](../guides/administration.md#when-a-backup-pauses-containers). A failed resume appears in the run log and is retried automatically. An uncertain pause needs your review
- The dashboard's own containers are never paused, and forgetting a database connection takes it off the backups that dump it
- To import, choose a **Destination** by path or bucket and job, or enter another destination. In **Archives**, select one archive or all eligible archives of a job. In **Review**, decide whether to keep local copies before importing. For local backups, choose a different folder for copies to protect the originals
- Single-file and in-place restore, on this server or a fresh one: import what a destination holds and restore it there, its Docker volumes made again
- Backup partners through a [Just Hub](../guides/linking-and-usage.md#connecting-to-just-hub): two of your servers keep each other's backups over the tailnet, each in an SFTP-only account the other cannot leave, always encrypted so the keeper cannot read them; with app moves also on, the hub can move an app to the server keeping its backups, data and all: the backup key goes encrypted over the partner link itself, so the hub never holds it

A completed backup and an isolated application recovery test are different results.
Moves remain supervised. See [recovery checks](../guides/linking-and-usage.md#connecting-to-just-hub).

<a href="../readme/backups.png"><img src="../readme/backups.png" alt="Backups: how the jobs stand, every job, and what on the server no job covers"></a>

<p align="center"><sub><b>Backups</b> — what is covered, and what is not</sub></p>

The dashboard's own security model is in [SECURITY.md](../../SECURITY.md).

---

<p align="center"><a href="proxy-tls.md">← Proxy & TLS</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="server-accounts.md">Server & accounts →</a></p>
