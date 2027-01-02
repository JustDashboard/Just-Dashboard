# Databases

A control center for every database on the server, even the ones nothing has connected to yet.

<a href="../readme/databases.png"><img src="../readme/databases.png" alt="Databases, with whether each is backed up on a schedule and watched by an alert, and every database as a card"></a>

<p align="center"><sub><b>Databases</b> — every engine on the server, each as itself</sub></p>

## Every engine

- PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, ClickHouse, Oracle, MongoDB, Redis
- Open a saved connection from the unfiltered list while health checks run or if they fail. Filters that depend on live results wait for those checks.
- Sort the cards by problems, name, size, sessions or oldest backup. Group them by location, engine or environment, or choose **None** for one list.
- Use a card’s **⋯ → Connect…** to see connection examples with the password hidden. An administrator signed in directly can copy the connection URL from the menu. Dashboard records that read in the audit log. For SQLite the menu copies the file path.
- Each time you open **Connect**, the password starts hidden. Switching between a direct connection and its pooler hides it again.
- Under **Found on this server**, scan again or connect the servers that are ready. When both methods are offered, you can switch between **Make an account** and **I know a password** before connecting. Your draft stays in the form.
- Before granting access on this host, check the account and privileges shown. If the account already exists, the server may reset its password.
- Key browser and console for Redis, documents and pipelines for MongoDB
  (server-side JavaScript is blocked, and reading server parameters, logs, operations or sessions
  through the console requires an administrator)
- Accounts, grants and a live map. Select a database in the sidebar and use **⋯** in the
  inspector to fold or customise its frame. On a phone, open **Databases** or **Inspector**
  and use Back to return to the same selection and zoom.
- **Settings → General → Protection** blocks changes to data and schema through the dashboard for
  every role. You can still take dumps. Use a read-only database account to enforce the restriction
  in the engine.
- In **Access**, the explicit grant count excludes ownership and defaults for future objects. Review the account, affected objects and SQL before you apply changes.
- You can move between views of a SQL or Redis account without losing edits. If you follow
  a link, use **Search** or switch databases with unsaved account or **Settings** changes,
  choose **Keep editing** to stay or **Discard and go on** to leave. Back and Forward can
  ask the same question where your browser supports it.
- In **Settings → Parameters**, administrators can review the running value and, where the engine supplies it safely, the value saved for restart. Unsaved edits stay separate. After **Save**, **Put back**, an address change or a change to the libraries loaded at startup, **Restart** waits for fresh readings from the saved server. Changing the address also holds **Restart** in the actions menu. If the server or the values change during review, open **Restart** again.
- If someone changes the address again before your save is confirmed, **Settings** shows
  the address now on file. Check the server and choose **Use current address** to make its
  power actions available again. Starting, stopping or restarting it takes a separate action.
  On **General**, changing just the password then keeps the new address and its options.
  If you already have unsaved address edits for the previous server, they stay visible.
  **Discard** clears the page’s unsaved changes so you can edit the new address.
- **Start**, **Stop** and **Restart** check the server you selected. If a new container takes
  its name, review the new server before trying again.
- If the server stops answering while you edit parameters, your changes stay on the page.
  Wait for the same server to answer again or choose **Discard**. An open extension dialog
  also keeps your choice while it waits. During a PostgreSQL restart, the setup dialog
  keeps the current step and any error visible until you can continue.
- PostgreSQL major-version upgrades with a way back
- A PgBouncer connection pooler in front of PostgreSQL, started, stopped and removed with its database
- A new database answers on this server only. Publishing one says when what crosses the network is not encrypted, the string for another machine asks for TLS once the server speaks it, and new PostgreSQL servers log who connects. A published container port is not filtered by the host firewall: limit it to listed addresses instead
- Import from another server, kept current by logical replication on PostgreSQL until you cut over.
  If a source check fails, use **Check again** even if you switch to **Copy it once**. The check
  keeps your latest choice when available. Once all tables are ready and replication is active,
  you can cut over even if other databases on the same server keep the lag above zero.
  Stop writes to the source database before confirming **Cut over**. The dashboard waits up to
  15 minutes for the target to reach the position recorded at cutover. If the wait times out,
  replication stays in place and you can try again.
- Alerts when a database goes down, fills its disk, runs low on connections, lags or misses a backup. **Recent alerts** shows delivery failures and their errors.
- In **⋯ → Metrics export**, choose how long to keep database activity. The dashboard checks the
  current window before saving. It asks before deleting older readings, including when a new
  window resumes pruning. If the window changes during confirmation, review the new terms first.
- The Databases page shows which databases have backup schedules and alerts. A card with a manual dump and no schedule shows both the dump age and **no schedule**. You can schedule nightly backups or turn on alerts for the remaining databases.

## Working in the data

- Table editor with staged, reviewed edits and a SQL editor with plans and stored programs (DELIMITER, GO and PL/SQL scripts)
- If you leave a SQL table with staged edits or change which rows it shows, **Review them**
  opens the changes. **Keep editing** returns to the same rows. **Open as query** asks
  before leaving staged edits, even on a table without a primary key.
- On a phone, **Run** and **Explain** open **Results**. Tap **Editor** to return to your statement, even after turning the phone sideways. Opening a saved query brings the editor back and keeps earlier results in their own tabs.
- Select a plan step to read its estimates and any measured times. In the database log, **Open in Query** brings a statement into the editor as a draft, without running it.
- On a touchscreen, use **⋯** beside a document field or Redis member for its available actions. In a JSON or MongoDB document you can copy a field's path or value from there. MongoDB stages field edits until you choose **Update**.
- In MongoDB **Aggregations → Command**, open **Command reference** on a phone to search the available commands. **Back** keeps your draft. Choosing a command replaces the draft and returns you to the prompt without running it. With read-only access you can search the reference without a prompt.
- In Redis **Console**, suggestions scroll above the prompt independently of the transcript. Use the arrow keys to choose a suggestion and **Tab** to complete it without running the command.
- RedisJSON **Text** keeps up to 12 recent drafts per connection in this tab. Return to a key or read the same path to resume editing. **Revert** drops just that draft. If the value changed, open **Current value in Redis** to compare it with your draft. **Keep draft** lets you continue editing. Saving replaces the value at that path. Both editors wait for a fresh reading after every save attempt, even if the reply was lost. **Tree** shows the last failed input under **Your change**. Reopening the same action on an unchanged value restores that input. Save before reloading the page or signing out.
- Set up the optional assistant once with your own key (Anthropic, OpenAI, Gemini, OpenRouter and others) or a local model. Each connection has an **Assistant** page for questions about its data, performance, permissions and backups. In SQL Query, the same chat opens beside the editor or from **Assistant** on the phone's pane bar. A statement, result, error or plan goes with a question only when you attach it. A protected connection is never sent to the assistant.
- In **Generate**, **Seed data** and **Search**, select another table before clearing the last one. **Every one** selects all tables again.
- In **Schema**, use **Allow NULL** to permit missing values in a column. Open a row’s **⋯** menu to drop an index, key or policy. Review both tables and their columns before dropping a foreign key.
- On a phone the **Diagram** opens on a readable table. Tap its relationship to inspect both ends, then **Locate** to move to either table. **Fit** shows the whole diagram.
- In **Performance**, the current sessions count and the last chart sample can differ. On a narrow screen, open a Redis client, command or database to read the remaining details.
- Before stopping a session or cancelling its statement, **Performance** checks the server and session again. If the target changed, open it again to review the current details. You can still stop a maintenance run while its table refreshes.
- **Generate** can write code or preview seed data. Related tables get their seed rows in dependency order, parents first.

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/database-assistant.png"><img src="../readme/database-assistant.png" alt="The SQL editor with the assistant beside it: the statement and its result attached, and an answer whose statement opens in a tab or is inserted"></a>
<p align="center"><b>The assistant</b><br><sub>Its own page, and beside the SQL editor with what you attach</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/database-explain.png"><img src="../readme/database-explain.png" alt="A measured plan with a hash join and a sequential scan flagged as misjudged"></a>
<p align="center"><b>Measured plans</b><br><sub>Where the time went, and what the planner misjudged</sub></p>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/database-rls.png"><img src="../readme/database-rls.png" alt="A table's row-level security policies, tried as a role"></a>
<p align="center"><b>Row-level security</b><br><sub>Write the policies, then try them as a role</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/database-seed.png"><img src="../readme/database-seed.png" alt="The Generate page previewing believable rows for a table"></a>
<p align="center"><b>Seed data</b><br><sub>Believable rows, written parents first</sub></p>
</td>
</tr>
</table>

## Recovery

- **Home** shows the dump count, total size and age of the newest dump. On **Backups**, select a
  filename for details. Where permitted, the row offers **Download** and its **⋯** menu offers
  **Restore** and **Delete**.
- On **Backups**, **Edit schedule** opens the exact job, including a paused one. **Schedule** is available when there is no job.
- With point-in-time recovery for PostgreSQL, WAL-G archives the write-ahead log. Review the recovery plan for the latest available point, a named restore point or a time in your browser's time zone. Shortening retention can remove older backups after the next base backup.

## AI clients

- Save the API key before closing the MCP or metrics dialog. The key is shown once. The dialog keeps the endpoint and instructions beside it and asks before you discard it.
- An MCP server for AI clients such as Claude Code, Cursor and VS Code: keys that reach only the databases you choose, read-only unless you allow changes, never a protected one, and the deployments only if you allow it — every one or the ones you pick — through 124 tools in all, 111 tools generated from the deployment API; every call audited

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/database-pitr.png"><img src="../readme/database-pitr.png" alt="Point-in-time recovery for PostgreSQL with its dumps, recoverable window and archive"></a>
<p align="center"><b>Point-in-time recovery</b><br><sub>Any second, not only the last dump</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/database-mcp.png"><img src="../readme/database-mcp.png" alt="The MCP server dialog with its endpoint and a key"></a>
<p align="center"><b>MCP server</b><br><sub>The databases you choose, for your AI clients</sub></p>
</td>
</tr>
</table>

---

<p align="center"><a href="vms.md">← Virtual machines</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="workspace.md">Workspace →</a></p>
