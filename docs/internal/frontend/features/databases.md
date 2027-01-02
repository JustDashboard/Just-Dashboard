# Features: Databases

The route areas of `/databases`: what each page is responsible for, then, under **Implementation**,
the files that own it and the specs that check it.

## `/databases`

Routes: `/databases`, `/databases/map`, `/databases/new`, `/databases/[id]` (+ `/assistant`,
`/data`, `/query`, `/search`, `/schema`, `/diagram`, `/generate`, `/performance`,
`/performance/statements/[key]`, `/performance/tables/[name]`, `/performance/sessions/[pid]`, `/logs`,
`/access`, `/access/[account]`, `/backups`, `/alerts`, `/import`, `/settings`, `/settings/network`,
`/settings/resources`, `/settings/pooling`, `/settings/parameters`, `/settings/extensions`,
`/settings/version`, `/settings/danger`)

On the connections list, enlarged text can put each selector on its own line. The card gives
the name, status and actions separate space and lets the warning and its action wrap.
It shares the [card press and live edge](../components/card-row.md#fleet-cards) with projects.
Protection, backup and recovery actions stay in `fleet/fleet-card.tsx`.

On a direct visit the section reads the saved connections and driver catalogue while
`shell/database-context.tsx` requests the summary for the exact positive numeric ID. A summary
alone never opens a page. The saved row supplies the connection and its protection setting.
The provider waits for the catalogue and summary to settle before mounting the engine's views,
and offers Retry if the summary has a different ID or driver.

Every page under `/databases/[id]` opens on the database's header, as a project's pages open on the
project's (`shell/database-header.tsx`, drawn by `shell/database-shell.tsx`): the engine's mark, the
name as the switcher, whether it answers, one line of facts, *Open data* as its one command, Connect
and the verb menu. The query rail and empty account and query results use the current
engine's mark. The restore picker uses the same logo inline so a long destination can wrap.
On a phone the header commands share the name's row. From `sm` up they sit
below the facts when the header has less than 42rem of space and at the end of the header
otherwise. At a 768px window the sidebar is in a drawer, leaving room for the commands at
the end (`database-shell.spec.ts`). The reading header and the page beneath it share a 1640px
outer limit and 20px side insets (32px from `md`). The header starts 24px below the top.
On Assistant and Search the page has the primary action, so *Open data* keeps its place
with an outline. On phones the state keeps the environment and protection labels ahead of
the engine version. The latency stays on the desk. An unsupported release leads the facts
with *End of life*, with its date on the connection page and in the wider header.

The exceptions are decided in `shell/header-rule.ts`. Data, Query, Schema and the Diagram carry that
line in their own frame. A statement, table, session or account keeps a compact copy of the header
over its own identity line, with the state beside the name, the Open command, Connect and the menu.
Import opens on its own question. A missing page names the database and links to its Home.

`DatabaseVerbs` in `shell/database-verbs.tsx` owns the connection actions and confirmation.
The workbench passes its trigger and page actions first. The header and strip use the same
menu with the same account permissions.

Performance across all engines, MongoDB Access (Users and Roles), and the account, statement,
session and table detail pages use `ViewTabs pageViews`. The view list stands beside the content
when the desktop has room for both. A View picker replaces it on narrower pages. A single view
needs neither control. The address keeps the same `?view=` or `?tab=` and account edits in another
view remain staged. Settings forms are centred in the available space.

With unsaved edits, the SQL table editor, SQL and Redis accounts and each database
Settings page ask before leaving through an ordinary link, dashboard Search or
**Switch database**. [Back and Forward](../patterns/keyboard-and-place.md#drafts-and-navigation-failures)
can ask where the browser supports it. Commands such as **Open as query** go through
`goto` in `shell/database-context.tsx` and ask before leaving the editor, including on
tables without a primary key. The account owns the question across its views.
Each Settings page uses `SaveBarProvider guard="page"` in `ops/settings-frame.tsx`.
If the address selects another table or different rows, the editor keeps showing the
rows with staged changes until the reader decides. *Keep editing* restores the selection.
*Review them* opens the staged changes (`data/index.tsx`).

While the fleet is first being read, the unfiltered control center holds its final vertical shape
with the protection block's loading lines, a disabled filter bar and full-height saved connection
cards marked *Checking…* (D11). If the first check fails, the retry notice sits above the saved
links with *Health unavailable*. When the cards arrive, keyboard focus follows the same connection
by ID. A return visit can reuse the last fleet reading for up to five minutes while it refreshes
(`fleet/read.ts`). The control center draws each saved database as a card with search, Sort
(*Problems first*, *Name*, *Largest*, *Most active*, *Oldest backup*), Group (*Where it runs*,
*Engine*, *Environment* when labelled, or *None*) and engine filter chips when the fleet has
enough databases or repeated engines to warrant them (the table it could be laid across as, and
its picture of what the databases feed, went in 0.8.6). The card menu offers work pages for
answering databases and **Connect…** for saved connections that can be opened. The dialog
(`fleet/connect-dialog.tsx`) and **Connect** in the database header share `connect/connect-details.tsx`.
Both open a full screen on a phone. **Switch database** keeps the current connection and
table when it is dismissed or the same connection is chosen. Choosing a different connection
checks for staged edits before leaving, just as a link does.
Each opening starts masked. Only the example format is remembered. Only an administrator can
request a password. A late reply cannot reveal or copy a password after closing, changing the
login or switching between the direct endpoint and a pooler.
**Copy connection URL** reads the audited host string and applies `engine.url` just as Connect
does, including conversion from MySQL driver syntax. A browser without clipboard support skips
the secret read. SQLite offers its file path directly to every reader. Cards share the
backup-job poll with the protection block so a database with a manual dump and no scheduled job
says *last dump … · no schedule* in amber rather than contradicting the banner above. When no
database is connected yet but discovery found servers on this machine, the empty state leads with
connecting the ready ones. *Scan again* and *Connect N ready* live in *Found on this server*,
which folds to three rows per shelf when the fleet above is populated. The bulk command names
the eligible servers. Both ways into `connect/found-connect.tsx` show the host, login, privileges
and possible password reset before access is granted on the host.

On a phone, the fleet's **Sort** and **Group** selectors share a 44px row below the search.
They show the selected values and keep their accessible names. The same toolbar is disabled
during the first fleet check (`tests/browser/database-control-center.spec.ts`).

The map (`/databases/map`) is the server map's canvas with one diagram for each database
— what reads it, the database, the container it runs in, the volume that keeps it and the backups
that take it — its rail by engine, its arrangement kept per account under its own name,
`?database=<id>` opening on one ([server map](../../server-map.md#the-databases-map);
`lib/database-systems.ts`, unit-tested). At an editable width, select a database in the rail to
reach its frame actions in the inspector's **⋯** menu. Both maps use the same pane bar when
the work area has less than 56rem for three columns or the screen is below `lg`. A short
default database frame sits in the middle of the height left below notices. An addressed
or remembered system keeps its own opening view. Opening the list or Inspector adds
one history entry (`?pane=list` or `?pane=inspector`). Switching between them
replaces it. Back or *Map* returns to the same selection, position and zoom. On a direct link
to a pane, *Map* closes it in place (`map/pane-navigation.ts`, `tests/browser/map-panes.spec.ts`).

The control center opens on the databases' line (*Databases* and its verdict) with
*Add a database* as its one command; a card reads what it holds and who is connected as figures,
what uses it as their marks, and what needs a hand at its foot; and the `⋯` menu at the line's
end opens a Metrics export dialog (the
Prometheus URL, a metrics-only API key, a scrape config and how long activity is kept) and an MCP
server dialog (`fleet/mcp-server-dialog.tsx`: the MCP endpoint, the account's MCP keys with what
each reaches, a key made for chosen databases each to read or change — protected ones and non-SQL
engines listed with why — and for the deployments to read or deploy, every deployment or the ones
ticked (the deploy key dialog's `DeploymentChoice`) and whether it is offered every deployment route
as a tool (on for a new key, off for one made before the generated tools), shown once with Claude
Code's, Cursor's and VS Code's configuration, what a key reaches edited without a new secret, and
revoking; `tests/browser/database-mcp-server.spec.ts`). The MCP and metrics dialogs keep the key's
scope and endpoint with its one-time `CredentialValue`. `useDiscardGuard` asks before abandoning
the key and keeps manual copying available.

Metrics export requests the current retention each time it opens. `fleet/metrics-retention.ts`
checks it again when a window is selected and on confirmation. A shorter window or a replacement
for an invalid setting (zero days, when the recorder skips pruning) needs confirmation. A changed
window needs a new review. A failed read or a choice that is no longer offered cannot authorize
the PUT. The GET and PUT are separate, so a change between them can still race the write
(`tests/browser/database-metrics-export.spec.ts`).

Each database has engine-specific inventory and Home readings,
data/query/schema tools (Schema also writes, edits and drops functions, procedures and triggers on
the engines that have them, with the exact statement shown and the destructive capability the Query
tab asks for the same CREATE), generators, performance, logs, access, backups and settings.
Generate's *Seed data* card (`generate/seed.tsx`, gated on `seed`) says first what it does — made-up
test rows inserted beside the ones already there, amber on a connection labelled production — then
plans them for every table or the ones ticked — a tab per table in the order they are inserted with
its rows now and after, its first rows under two-line column heads naming each column with its type
and the generator filling it (changed there; a choice for a column the table has since lost is set
aside, said once and left on screen until the next change), and the statement a row is inserted with — and inserts
them behind `SqlReview` for a role that may change data on an unprotected connection; the preview is
every role's, and what was written, refused or left out is said table by table with a link to each
table's Data. Add a database (`/databases/new`) gives the engine catalogue the full width until
an engine is chosen. Its settings open beside the catalogue on a wide screen and come into
focus on a phone (`connect/start.tsx`, `connect/connect-form.tsx`). The creation form, also
used on `/deploy/new?source=database`, shows that access defaults to this server only.
Connect and Import share the engine's server fields, TLS choices and focused refusal in
`connect/server-fields.tsx` and `connect/connection-refusal.tsx`. SQLite's file instructions use
the allowed root supplied by the server when it is known.

Home shows what the database runs as and where it is reachable from. Its Backups line gives
the dump count and total size, the newest dump's age and size, and *Back up now*. The directory
and tool are on Backups. *Read by* lists each deployment, container or machine linked or seen
connected, worst link first (`home/readers.tsx`). Its association wraps below the name when space
is tight. `HomeSections` in `home/layout.tsx` keeps the order of facts, readers, activity, live
server log, rankings and inventory across SQL, key–value and document engines. Each engine
supplies the sections it supports. An unavailable log has one way to open Logs. Below 16rem on a phone each figure can wrap beneath its label.
Each reading opens Performance, which keeps the full charts even for a stopped server.
It opens on who is connected
right now (`ops/performance-now.tsx`: the four things a session can be doing, each counted and a
way to the sessions in it, over each client as its program's logo) over the
recorded activity charts; Redis and MongoDB charts open on the recorder's last hour. Where
PostgreSQL never loaded pg_stat_statements, *Turn on statement statistics* (Performance →
Statements, and Home's busiest statements) is one dialog of three asked-for steps — the library
added to what the server loads at start, the restart, the extension — and a PostgreSQL server made
on `/databases/new` counts its statements from its first start, with slow-statement plans
(auto_explain) as an option. An empty Queries view names the selected window and keeps the
time filters and log availability visible. When the pane has less than 24rem, the time
window moves below the statement order. Both use `ChipStrip` so a longer option can scroll
without hiding the other group. Queries in both this page and the host Logs page use the
request reader's inspector. A statement stays selected by event across a change of order.
**Back to Queries** returns from History to the same statement, log source and window, even
when History opened the primary server log from another source. On SQL engines an operator
with `service.control` can use **Open in Query** to hand the statement to the editor's draft
tabs. The SQL stays out of the address. A full set of tabs leaves the inspector open.
Logs' Queries view (`ops/queries-view.tsx`) says when
the server records no slow statements — Postgres's `log_min_duration_statement` off, MySQL's slow log off or
kept only in a file — with the statement that changes it to copy, and for an administrator a *Turn
on* that sets the same parameters through `PUT /databases/{id}/settings` (Postgres's reload
included) and reads the log again; a Postgres role that is not a superuser is told so rather than
offered a change it would be refused. Performance's Statement history view
(`ops/performance-history.tsx`) lists each statement's share of recorded time and its mean cost
over the selected window. Wider tables also give total time. A sortable heading orders the rows.
Open a statement for its History charts of time spent, calls, time per call (how long half,
19 in 20 and 99 in 100 took, where the engine keeps run times) and rows. Access
opens on the accounts with counted filters, one card to an account and one height in every state.
On a phone, SQL Access puts *New account* beside *Accounts* and *Filter by name* on its own
line above the filters. Give session counts the start of the full-width facts row below the name
so a long administrator label leaves the count visible. **An account
is a page of its own** (`/databases/[id]/access/[account]`, `ops/account-page.tsx` and
`account-frame.tsx`; the sheet's `?account=` address redirects there). The account uses
`DetailPage` (`components/detail-page.tsx`). Back returns to the engine's Access list,
keeping the selected SQL or Redis filter (`?show=`). The SQL search stays in the browser tab.
The SQL role list has its own failure notice and retry. Reading it again preserves staged grants.
The account's identity line shows its mark, name, session state, tags and grants, with a new
password as its command and the drop in the `⋯` menu. When the connection uses that account,
the Settings link opens in a new tab so the new password stays available to copy.
On a phone, roles scroll within
the line of facts by touch or keyboard. Its view is in `?tab=`. A SQL
account has Grants (memberships and the privilege matrix, staged and reviewed as the server's
statements), Sessions (Performance's sessions narrowed to it, each a link to its own page) and
Settings (its attributes on one save bar, sending only what changed); a key–value user has Rule
(the rule as the server holds it, and its commands, keys and channels) and Settings (the form that
rewrites it); a document user has just its roles. The name is one segment of the path,
written once and read back from the path (`ops/account-address.ts`), and a MySQL host or a document
user's database is `?host=`. Changing the host can leave a MySQL account even when
the name stays the same. The account guard checks the host as well as the path.
A reader who may not change an account sees its attributes
as words. The Grants count includes each object with an explicit grant once, excluding
ownership and defaults for future objects.
Narrow matrices keep every level in a selector, with the full account and scope in SQL review.
If the preview omits the statement list or sends unreadable entries, the review shows the
error and keeps Apply disabled. Cancel returns to the staged changes so the operator can retry.
On a phone **Grants by level** fills the screen. Within Columns, the table choice stays beside
its field.

Backups opens
on two lines (`ops/backups-lines.tsx`: the schedule with the way to change it, and the directory
with what it holds and how recent the newest dump is) over the dumps table. Each matching job
has **Edit schedule**, including paused jobs. **Schedule** waits for a successful read with no
matching job. A failed read offers a retry. Restore first asks where the dump will go, then asks
for confirmation with the destination named. For a PostgreSQL server the dashboard
runs, point-in-time recovery shows the moments it can be recovered to, how archiving is going, its
base backups and restore points, setup with the command line the server restarts with, a recovery
into a new server planned before it starts, and the recovered copies kept beside the server or
switched in for it. Setup and recovery share `ops/use-pitr-plan.ts`. Only a preview for the
current inputs can be submitted. Shortening retention warns when older backups may be removed.

Import is a flow page (§16) for the engines that can restore under another name:
it asks where the database is now (the source's address as fields or a pasted string, kept in the
tab and never drawn back), says what stands in the way of a replication before its command, and then
follows the import by the state the server keeps — each table's copy, how far behind the target is,
the cutover behind a statement that the writes have stopped, or a streamed copy's progress — with
the earlier imports as `ChoiceRow`s beside it. After a failed source check the plan keeps
**Check again** available and Start disabled even if switching to a one-time copy removes
the replication blockers. A recheck keeps the mode selected when the answer arrives if the
source still offers it. The heading, step, command and open review share
the readiness check in `import/model.ts`. Cutover needs a fresh reading of a replicating import
with every table ready, an enabled subscription applying changes and an active slot with a
confirmed position. Only zero bytes behind reads as caught up (`settled`). Positive lag offers
a final catch-up because other databases can advance the live WAL position. The operator
confirms writes have stopped and the server waits up to 15 minutes for one fixed position.
Backups' Copy dialog can send a copy to another saved connection of the same engine.

Alerts opens on the rules
as cards of one height, with when this server last read the database and the channels they tell on
the head's line (`ops/alerts-rows.tsx`: the kind's tile, the rule's name over its condition, and
where it stands in a column of its own with the reading against its line as a small mark; the status
opens what the server read, the card opens the rule's form). On a phone the status opens
the reading on its own screen. Closing it returns focus to that rule's status.
*Recent alerts* shows each rule,
whether it fired or resolved, when and how many channels were reached, are pending or failed.
Names and conditions wrap beside the status. Failed deliveries show the error inline.
For other messages the details button opens the full text. An administrator adds a rule for
this database or every database from a sheet of the
kinds its engine can be watched for (server down, disk, connections, replication, a backup failed or
missed), with its line, how long it must hold, a cooldown and whether its recovery is told, and
sends a test from the rule's menu. The [alert editor](../components/alerts.md) supplies the
kind cards, channel switches and footer. Database scope and validation live in
`ops/alerts-form.tsx` and `ops/alerts-model.ts`. Settings is a group of pages in the rail, as a project's are
(`shell/settings-pages.ts`), each a centred column with one save bar, headed by a
strip of what the server has stored and not yet read (a parameter or a library waiting for a
restart, each named as the way to where it is changed, with Restart for the role that
may interrupt the server; `ops/settings-pending.tsx`; unsaved edits join the strip while it is drawn
and never make it arrive). Each parameter row separates running and configured values. Restart
review names every waiting parameter, shows its configured value when available and leaves
unsaved drafts out. Configured values stay out of the remembered list. The value in a row
and in review uses [PostgreSQL's octal and hexadecimal integer notation](https://www.postgresql.org/docs/current/config-setting.html)
before converting a bare number to a size or duration. Save and Put back pause the poll for
the reload, and the strip awaits a successful read from that revision. Saving an address
clears the remembered list. A new list row and summary must match the address returned by the
write before the strip reads that server's parameters, even after leaving Settings. If another
edit supersedes the write, Settings shows the new address and offers **Use current address**
only when both fresh reads agree. Accepting it clears this tab's hold and starts a new reading
of the parameters. It sends no power command.
The connection shell shares that address check with the actions menu. A change to the target
closes a pending restart question. The menu, Settings, guided setup and fleet all use
`home/restart.ts` to read the summary again at restart confirmation. Start, stop and restart
send the original full container ID or service name as `expectedTarget`, including on a fleet
card. The power handler compares the identity with its own placement.
The restart check waits for pending edits to that connection, and a session change cancels it.
Returning to Settings waits for fresh parameter and extension readings before offering their actions.
An extension change requires both a new catalogue and a new parameter list before restart.
A failed read offers **Try again**. A change to what the dialog is reviewing closes it.
If the summary or a parameter disappears, Settings keeps the edits, the navigation guard and
**Discard**. A draft can resume only after the original server and the edited parameters are
verified again. A save stops before its next write if that verification is lost. An extension
dialog also retains the choice while preventing changes to another server. While the same
PostgreSQL server is down, the preload wizard keeps its last step and any restart error on
screen. A new catalogue and parameter list must arrive before the next command is available.
A different target closes that wizard.
If you type a parameter back to its starting value, the field keeps that text until you
leave it. Save counts and sends only the other edits. Once focus leaves the field, it shows
the latest server value, including any change another administrator made while you typed.

General shows the saved endpoint or SQLite file as a copyable fact, the account, whether the
server answers and the database it opens. Editing the host, port, account, password, database
or whole string produces a separate preview. The sealed string is read only once a field
changes, every option it carries is kept and Save dials the new string before writing it
(`ops/settings-address.tsx`). The editor binds its draft and cached string to the public
address returned by Save. Accepting a different address on General resets a clean editor
without reading the sealed string until the next edit. A dirty editor keeps its fields and
holds Test and Save until the original address returns or the reader discards the draft.
A late read or dial cannot carry a save across that change. The labels beside the address
keep their own edits. This page also has a single Protection switch.
Protection applies to every dashboard role and allows dumps. Enforcing read-only access in
the engine requires a read-only account.

Network shows who can reach the port, as facts read down the way in — this machine's programs,
the outside, everyone a list
refuses, what the firewall does, the container that publishes it, where the server listens — amber
for a port only a password guards, and the four answers a container the dashboard owns takes — this
server, one of this machine's tailnet, VPN or local-network addresses, a list of allowed addresses
the gateway table keeps it to, anywhere — as segments with the chosen one's value under them, saved
by the bar and asked for first, the two that take a value with what the server says it will run,
the gateway's rules among it. Help for *Reachable from* explains when *One address* is unavailable.
The page shows whether the server speaks TLS with a certificate from the dashboard's
own authority, said in three facts (whether this dashboard checks the certificate, how long it has
left, what the port accepts), plain text allowed or refused as a field of
the same bar, with the CA download, a client connection string and the renewal. The client
heading reflects the returned address, including a loopback address on a published port
(`tests/browser/database-reach.spec.ts`, `database-tls.spec.ts`).

The other settings pages include Resources (its container's memory
and processor limits beside their peaks, the machine and the engine's own buffer, changed in place
or — to lift one — by replacing the container after asking), Pooling (PostgreSQL's PgBouncer: its
settings, its figures as four facts — the pooler and where it listens, its clients and the work
they send, the server connections it holds, how long a client waits for one — where it is
reached, and one row per pool. *Pools* keeps the total query count even after the last pool
closes. Connect shows the pooled string beside the direct one),
Parameters (every one under the engine's headings, changed in its row — a yes/no and a closed set
as their words, the rest a field — several at once by the one Save, one request each, with what ran
shown afterwards; `ops/settings-parameters-edit.ts`), Extensions or Modules (each drawn as the
product it belongs to, with Update as its button and Disable behind its menu,
a SQL engine's extensions grouped by category with search and category before the status counts, and on
PostgreSQL enabled with a version, a schema and CASCADE, updated along a shipped path, disabled
after listing what depends on it, and — for one whose library has to be loaded at start — load,
restart and create in one dialog using `ops/setup-sequence.tsx`, `ops/extension-preload.tsx`), Version (an administrator's, for a
PostgreSQL server Databases started, with the current version under *Runs now* alongside its
image, container and volume, the target under *Newer release*, the four steps of an upgrade ticked
once behind and marked while taken, a check of the newer one listed line by line, the upgrade
followed as a job, and the old server kept until it is finished or reverted) and Danger zone.
If the upgrade options cannot be read, Version still shows the current release when known.
A new target or check clears the old readiness result. Only a completed check for that target
with no blockers allows the upgrade. Revert opens with Cancel focused.
Home's *Databases on this server* block lists what else the server holds. A page the
engine lacks is not listed, and an address from the one-page Settings (`#danger`, `?q=`) is sent on
to the page that holds it, `#databases` to Home. Every connection has an Assistant beside its Home
(`database/assistant.tsx`, the deployment's page through the shared
`assistant/agent/subject-page.tsx`), for a role with `service.control`: a chat about this connection
on `POST /databases/{id}/assistant`, filling the window under the header with the connection's chats
and what the open one did in the rail, suggestions in the engine's own words (keys and commands on
Redis), and saved chats opened by `?chat=`. Query offers the same session to roles with
`service.control` on engines that support the assistant. The chat opens beside the editor where
it fits and over it otherwise (`query/query-assistant.tsx`). An administrator can set it up there.
Toggles attach the tab's statement, last result (a small text table), error and plan. The request
sends selected items as `attached` and the chat shows their labels as tags. A statement in an
answer can open in a tab or go at the cursor. The reader can ask about a failed statement or a
plan where it appears (`query/attachments.ts`, unit-tested). Both surfaces explain why nothing
about a protected connection goes to the assistant. On a short screen the explanation scrolls
so that *Open settings* stays reachable. Engine capabilities decide which operations
appear. Protected connections keep their
write restrictions. A PostgreSQL table's Schema view has a *Row security* reading (`rowSecurity`):
the switches and policies with a template for each common shape and the server's statement before
every change, and a *Try it as a role* test that runs one SELECT as another role in a transaction
that is rolled back; an account's grants on Access list Functions and Columns beside Tables. The
Query page's Plan view keeps the tree and its children in place when a step opens. Its
popover gives the full target, conditions, costs, row counts and any measured time. Switching
between plan order and slowest first keeps the same step selected. Escape or the close button
returns focus to it. The view carries two index tools the reader presses for (`query/index-advice.tsx`,
`index-advice-model.ts`, the Advisor's opposite: asked for, never shown unasked): **What if?** on a
PostgreSQL plan, which proposes indexes for the plan's filters, joins and sorts, tries one as a
hypothetical index (HypoPG) and shows the cost before and after, and offers the real `CREATE INDEX
CONCURRENTLY` through the schema change dialog, and **Missing indexes** on SQL Server, over its
`sys.dm_db_missing_index_*` views. Automatic Home findings and the Advisor route/API were removed in
0.7.5

A statement, a table and a session each open as a page of their own under Performance
(`/databases/[id]/performance/statements/[key]`, `/tables/[name]`, `/sessions/[pid]`), on the
shared `DetailPage` (`components/detail-page.tsx`, framed by `ops/performance-detail.tsx`). The
identity and actions span the page above the selected view (`?tab=`). A change of Performance
view (`?view=`) writes its history entry immediately. Opening a table, statement or session at
once still leaves the list it came from one Back away. Back and Forward restore the filter
from that history entry, even across two visits to the same view. Back returns to Statements
with its sort, or to Statement history when the History view is open. Tables
keeps the schema if it still exists and Sessions keeps the selected state. Each list remembers
its search for the tab. Tables also remembers the sort column and direction and Sessions whether the idle
group was open (`ops/performance-lists.ts`). A statement
(`ops/performance-statement.tsx`) has Figures as `ReadingLine`s of current costs, Text, Plan
and History. It is the one place the Statements view, Statement history and
the top statements on Logs open. When History supplies the text before the live statement list
answers, Figures shows its own loading, failure and retry states. A failed refresh labels the
previous figures with their age. A table (`ops/performance-table.tsx`) has its size as one strip,
its rows and how it is read, and its housekeeping and maintenance. A session
(`ops/performance-session.tsx`) reads the session list at the list's cadence, has its statement,
its timing and who it waits on or holds up. When available, *Cancel statement* and *Terminate
session* are in the session's `⋯` menu. Each confirmation names the session. An ended session stays
as last seen with its stop actions removed. During a refresh the last answer may still be visible,
but a stop waits for a current reading. Before sending a stop, `beforePerformanceWrite` checks the
saved connection, engine capabilities and active session again. Cancellation also checks the
statement, including the lock list when stopping a blocker. A conflicting lock owner or
statement, or a ClickHouse query whose elapsed time went backwards, needs a new review.
The engine receives the session identifier,
so the final read and the stop are separate operations. Maintenance rechecks the table or index,
connection protection and the actions the server still offers. A run in progress keeps its Stop
control through the refresh. The maintenance list has no interval, so a failed refresh offers
**Try again** even when an older list remains visible.

The address is one path segment with no percent sign
(`ops/performance-address.ts`, unit-tested): what would be escaped is written with `~`, and a dot
inside a name is escaped so the dot left is the one between schema and name. A statement's key is
the engine's id with the row's `variant` after a `~` where the engine gives one
(`statementKeys` in `ops/performance-figures.ts`), so a page keeps its row whatever order a read
lists them in; the id alone (History's links) is that id's statement, its rows summed where it has
several. The addresses that
opened the sheets these were (`?statement=`, `?object=`, `?session=`) are sent on to the pages. No
list of Performance draws a bar per row: a share is a figure in its own column, and what a view's
footnote said is a fact on its title line (`ops/performance-words.tsx`).

The SQL Sessions count comes from the current list. A failed read leaves it uncounted
and the list marks any retained data as stale. The session chart labels the last recorded
sample separately. **Longest statement** links to its session. The label and duration share
one target clear of the state filters, and the link back keeps the selected filter.
A connection that exposes both commands has two independent touch targets
for cancelling the statement and ending the session. The statement statistics dialog shows
the preload, restart and extension steps in order (`ops/setup-sequence.tsx`). Only the current
step carries the SQL or interruption warning for the next action.

Redis and MongoDB database readings switch to one row per database when their column gets
narrow (`ops/performance-readings.tsx`). Open the row for the other measurements, or use
*Open* to reach that database in Data. Redis client rows include the address, last command
and connection state. The compact list keeps the actions beside each client through
landscape phone widths. In the table, long addresses, names and commands wrap before
they can push the actions out of view. The current client has no Disconnect action.
While Clients is open its count is the list's. Command rows show the selected ranking
and failures, with an unreported count distinct from zero. Closing a detail returns to
that reading in the same order. Wide panels keep their comparison columns.

In MongoDB Slow operations, **Profiler database** opens a full screen on a phone.
Choosing a database updates `?db=` and reads its profiler settings and operations.
Opening a recorded operation shows its command, plan and costs beside the row on a wide
screen or on a **Slow operation** screen on a phone.
The target of an individual MongoDB command stays a field in the command form.

The Tables view fits columns to its available width (`ops/performance-storage.ts`). With the
sidebar in a drawer, a 1152px window gives the table more room than a 1280px window with
the sidebar open. Below 560px of table space each table becomes a list item.
`tests/browser/database-performance.spec.ts` checks the column order, the maintenance menu
and the “never analysed” label when its column disappears.

Data, Query, Schema and Diagram use the full width and height of the sheet. `SectionFrame`
(`components/database/kit/section.tsx`) gives the workbenches in `HEADED` (`shell/header-rule.ts`)
`Page fill="workspace"`, so a wide editor, grid or diagram can use the space beyond the 1640px
reading measure. Database Assistant and Logs keep the database header and its gutters.
`tests/browser/database-shell.spec.ts` checks the workbenches at 1920px, including Redis Data
and MongoDB Query.

MongoDB Aggregations (Pipeline and Command), MongoDB Schema (Analysis, Indexes and Validation)
and Redis Console (Console, Pub/Sub and Monitor) use `pageViews="workbench"`. Their View picker
stays in the toolbar even on a wide screen, preserving the space for the collection browser,
command reference and editor. Local controls such as open SQL statements, result sets and table
structure still belong to the individual tool. In SQL Schema, a table's tabs become a single
View picker when the pane is narrower than `sm`. Both use the same `?view=` and stay under one
tabs root so resizing preserves an open form's draft (`schema/table-view.tsx`,
`tests/browser/database-schema.spec.ts`). The pane bar names a view **View** and the object
header distinguishes a materialized view. The name can wrap above the actions.

The Schema row menu holds **Drop…** for columns, removable indexes, keys, constraints
and policies. A constraint's supporting index has no such action. The foreign key
confirmation lists both qualified tables, their ordered columns and the reference
actions. In **Keys & constraints**, **Add foreign key** stays in the strip and **Add
constraint** moves to the menu when both are available. Policy templates wrap so Tab
can reach every name. **Allow NULL** is positive throughout. Add translates its inverse
to `notNull` when making the request, Edit sends `nullable` only if the value changed,
and a primary key in New table cannot allow NULL.

MongoDB opens the same collection form from Data, Query and Schema. Drafts stay with
the active database and kind. Switching to a view keeps the chosen source and pipeline
independent of validation, collation and expiry options from the other kinds.

In Redis Console, **Stop** cancels a Monitor or Pub/Sub feed even while it is opening.
If the server closes the feed before its first frame, the view reports the failure and
leaves the start button available. Cancelling the feed yourself returns to idle.
Monitor describes data exposure and server cost before each start. In compact Pub/Sub,
listening folds the publisher while preserving its fields. The log follows the newest
message through a resize unless the reader has scrolled up. Opening the command
reference keeps the prompt, transcript position and numbered database.
Command suggestions use the space above the prompt. Their own list scrolls to follow the
arrow keys even in landscape. Tab completes the selection. `database-redis.spec.ts` checks
the active option stays visible after the suggestions outgrow the available height.

On short touch screens Data and Schema keep actions beside the database when the header
has 28rem or the screen reaches `sm`. From `sm` up, if enlarged text leaves less than
36rem in the workbench, the header, rail controls and grid use tighter spacing. The
engine details fit beside the database name and state where space allows. Environment
and protection labels keep their own line. SQL Data keeps the table tabs and filter
controls at least 44px tall. Icon buttons keep their accessible names and column
menus stay clear of the first row.
When the columns fit side by side and the pane bar disappears, the workbench itself
keeps the last rail and grid controls above the home indicator. Diagram handles that
inset inside its canvas.
In Schema, short touch screens put the table comment, figures and size breakdown in
**Details**. The reading fills the screen and scrolls independently of the columns.
Closing it returns focus to **Details** without moving the list. On wider, taller screens
the figures stay inline. The reading can scroll with its controls if a warning or the
keyboard takes space. In SQL Data,
Query results and MongoDB Documents, the compact `DataGrid` reserves at least 108px
on touch screens and grows to fit the column header and two rows as text enlarges.
Its header has 44px for each menu plus the bottom rule,
36px in all with a mouse at normal size. At larger text sizes the grid raises its row
and header heights as needed for the text. It uses those same heights for paging,
autoscroll and revealing the selected cell. The touch layout leaves at least 96px per
column so sorting and opening its menu stay separate without rewriting a saved width. Resizing with a pointer or keyboard
stops at that minimum. The initial width and **Fit to content** both leave room for the key
marks, type tag and menu. The grid measures the actual header fonts, including when a
font finishes loading. Enlargement can temporarily raise a saved width without changing
the saved value. A drag lands at the nearest edge of the columns on screen.
Scroll the pane to reach the pager or staged changes. The same gesture reaches the footer
beneath row cards on a narrow phone. Each card and its loading state use 3.25rem so two
lines stay separate at larger text sizes. The table views scroll horizontally inside the
object header. Below 18rem a long object name scrolls independently. Below 16rem it can
use the full row above the tabs. In a narrow workbench the switcher and status stack,
import and export keep their accessible names on icon buttons, and long command groups
scroll horizontally. Refreshing or revisiting a page of row cards keeps its scroll position.
A new page starts at its first row. Changing the filters, sort order or page size resets
these positions when the new rows arrive. Below 18rem the SQL commands and result tabs
use tighter spacing. The tabs scroll horizontally beside **Export**.

**Export** in Data and Query shares `RowExportMenu` in `data/export-menu.tsx`. It lists the
engine's formats and lets the reader set the row limit before choosing one. Data keeps the
filters, order and optional choice of visible columns. Query explains that the server runs
the read again. On a phone the export, run options, column settings, saved pipelines and
earlier queries each use a full screen. Columns uses a single scroll area even when the
list includes a search field.

In SQL Data, **Peek at** reads the row a foreign key points to. **Choose** searches the
referenced table and stages the key of the selected row. Each opens a full screen on
a phone. Back returns to the field without changing the key.

The four workbenches share one head
(`components/database/workbench/chrome.tsx`) — with one rail kit (`workbench/rail.tsx`: `RailHead`,
`RailFind`, `RailGroupHead`, `RailRow`, `RailSkeleton`, `RailNoMatch`), one side column
(`WorkbenchSide`, 256px opening width on every workbench), one open-object strip (`ObjectHead`),
and one container picker and mark (`kit/container-picker.tsx`, `kit/marks.tsx`; a menu, and past a
dozen containers a combobox whose find box has the keyboard as it opens): the database's identity and the open thing's verbs in
the frame's own bar, the glyph-only controls as words in its one menu, and on a phone one pane under
a switcher — Tables, Rows and Details on Data, where tapping anywhere on a row opens
Details (`data/row-cards.tsx`), and Editor, Results, Saved and, when available, Assistant on Query, where Run's menu holds the
row limit and the head's menu Format and Save. A schema's and a table's figures are one line of
facts, a table's Statistics are sentences, and the Diagram is zoomed and fitted from the maps' bar
at the foot of its canvas (no minimap). On a short touch screen the Diagram controls scroll
horizontally and include *Export the diagram*, leaving the height for the canvas.
On a phone, diagram options, export, hidden tables and a table's actions fill the screen.
**Colour** replaces the actions with a single choice list. Back returns to the colour row
and closing the actions returns focus to the table's button.
When Tables, Saved, Assistant, Objects, Keys or Collections fills the work area, only
the visible pane and the frame controls accept focus. The editor, grid or key underneath
keeps its draft and scroll position. At intermediate widths Assistant can cover both
the editor and its rail. Once the columns fit side by side, each is accessible again.

The inspector's colour buttons wrap on touch screens so each has 44px. The swatch stays
small and the button names the colour and carries its selected state.
The diagram tries the complete graph, its connected tables and one neighbourhood in order.
If none is readable it centres one table and offers the first visible relationship by its
two names. The relation inspector identifies both columns, the direction and the constraint.
Choose either endpoint to centre it at the current scale or *Show relation on diagram* to fit
the pair. Closing the inspector leaves the viewport in place. *Fit* always shows every visible
table. A selected table also has an unscaled menu beside its name. *Remove note* is separate
from the Cancel and Save controls.
An empty Diagram names the schema and offers *Show every
schema* when filtered. A table the Diagram's inspector reads moves by the four Move
buttons in its foot as well as by a drag or the arrows, for a pointer that cannot drag (`MoveBar`;
not on a phone, nor while the layout is locked).

On touch screens, grouped database rails reserve 44px for each header action, group toggle
and object. A row's action menu has its own space at the end. The tabs in the object header
line up with the taller rail header and wrap below the object at widths below `@xl`.
Data switches to cards below 480px of frame width. The rails need enough room for the
work itself at the current text size, 480px normally or 960px at 200%. Below that floor
the rail opens over the work. Hiding the row or declining to leave with edits staged
returns focus to the selected row card or grid. Query's tabs, Close, New tab, Run, Explain and the
menus beside them have separate 44px targets, including on tablets.
In the Query rail, expanding columns, inserting a name and opening rows in a tab each have
their own target. Saved, History, Schema and Snippets wrap to two rows in a narrow rail.
The assistant uses the width left after the visible rail and editor. Its controls
have separate touch targets. Saved SQL statements and MongoDB pipelines use the same
name field, with each tool responsible for collisions and overwrite rules. MongoDB
keeps Save and Run in separate groups, with the result limit above all three views.
The rail row and its loading state share `RAIL_ROW`. Redis uses the matching
`RAIL_ROW_PX` to position the visible slice of a long key list. The row height is 44px on a
touch screen and, with a mouse, 28px or 36px below `sm`.

In Access, privileges on touch screens have a 36px face and 8px between lines for a 44px
target. Parameters keeps each group heading 44px high. Schema allows the same room for
Show more and the extension controls. When a table's actions wrap under the tabs, their
44px targets stay clear of the tabs and the table header. In Settings and Connect, the
Environment field and its four suggestions have separate touch targets even when the
suggestions wrap. In the database list, scan notes and Scan again have separate press targets.

In Settings, long sets of choices scroll within their field. Below 16rem, connection,
network, pooler and version details show values below their labels. Pending changes and
parameter names can wrap. Extensions and Modules put names and descriptions below the
mark and actions.

SQL Data and MongoDB Documents share the pager's 44px touch arrows. The SQL page field
reserves space for the widest known page number. Without a total it grows as the reader types.
The total can wrap below the field while the arrows stay on either side. On a short screen the Documents pane
scrolls the query bar, missing-field note and pager together. The rows scroll within the table.

After a Schema dialog closes, `schema/focus.ts` watches for the opener to disappear during
a refresh. If that happens, focus moves to the selected tab or the object tree in the same
workbench. A press, a key, another control taking focus or a change of database ends that
watch. In particular, closing a later row menu with Escape returns to its Actions button.
`focus.test.js` checks these sequences between timer ticks. `database-schema.spec.ts` checks
the handoff after dropping a foreign key and opening the menu of a different index.

In Schema, Edit and the row menu
each have their own target. Table columns and routine parameters use `ReorderActions` in
`schema/row-actions.tsx`. Move up, Move down and Remove each have 44px of room on touch
screens. The same actions stay 24px wide for a mouse.

In SQL Data a condition and a sort key use the same `ConditionChip` in `data/filter-bar.tsx`.
The label edits the condition or reverses the sort, and the adjacent remove button has its own
44px touch target. The scrolling toolbar includes the header padding so the scroll edge cannot
clip taps. `database-data.spec.ts` checks both halves at phone and tablet widths.

In MongoDB Schema each type name is a button that filters Documents. The matching segment of
the distribution bar is a label for that button. Even when a type occupies one pixel of the
bar, its name remains a full touch target and there is one tab stop for the pair. The same
filter can be built from missing fields and sample values. Where a button shows a percentage,
its accessible name includes it so a spoken command can use the visible label
(`database-mongo.spec.ts`). The same spec checks that a read-only pipeline preserves its
stages when saved as a view. A separate case checks that a pipeline with `$out` disables
view creation.

In the MongoDB command reference and the Redis Pub/Sub channel list a touch row has the full
44px for its own press. It fills the command prompt or the channel field. Running the command
or publishing the message is a separate action.

MongoDB **Aggregations → Command** shows the reference alongside the prompt from `lg`.
Below `lg`, **Command reference** opens a `SidePanel` that fills a phone. On touch screens
the reference row leaves room for the View picker above it. Each control receives its own
44px press area. Rotation preserves the search. Back keeps the draft and returns focus
to the trigger. Choosing a command focuses the prompt. A reader can search without a prompt
or Run action. These cases live in `tests/browser/database-mongo.spec.ts`.

In SQL Query the touch resize grip sits in the command strip, clear of Run. A mouse can
still drag the divider between editor and results. A touch window under 30rem tall
(`useShortTouch`) gets the pane bar even when wide enough for side columns. The statement tabs
and Run stay in Editor, leaving space for rows in Results. A running query shows Stop there
when the engine supports cancellation. In a compact grid the button for finding rows and
choosing columns sits beside the row count. A complete single result shows that count once,
in the grid. The toolbar shows the duration from `sm` up.

On short touch screens from `sm` up, a workbench narrower than 36rem also tightens the
statement tabs and command strip. Results can shrink below its usual 8rem minimum to fit
the pane. Its grid still reserves at least 108px for the column header and rows.

With one pane visible, Run and Explain open Results. Opening a statement or inserting text
from the rail or Assistant reveals Editor, keeping the results for each tab. If the tab limit
prevents an opening, the current pane stays open. Switching layouts preserves open tabs and
saved column widths. `database-query.spec.ts` covers these transitions on a rotated phone and
a short tablet window.

When a reader picks a table or collection, the sidebar immediately links to that object
(`sidebarHref`, `openRailRow` in `database-context.tsx`). Reads, writes and the remembered place
stay with the visible object until the navigation completes. A modified click still opens
the ordinary link. `database-mongo.spec.ts` holds the new schema open request while the reader
switches to Documents.

SQL JSON, Redis JSON, MongoDB documents and Redis member tables use `TreeActions` from
`components/database/tree-controls.tsx`. Each tree or table checks the pointer once. A coarse
pointer or a device without hover gets one labelled `VerbMenu` per row. A mouse gets the same
commands as inline `IconAction` buttons. `TreeDisclosure` expands a branch independently of its
menu. The menu is non-modal so an inline editor keeps focus when it opens. Redis member rows
reserve space for Save and Discard, including when the value wraps below the name. Copy path
and Copy value work on read-only documents. Engine capabilities and permissions determine which
edits are available. MongoDB edits remain staged until Update. Enter on Cancel leaves the
editor without staging a change.

RedisJSON **Text** keeps the twelve most recently edited paths per connection in tab
memory (`redis/keys/json-editor.tsx`). The logical database, key bytes and path identify
each draft. Back and opening the key again restore the most recent draft for that key.
Reading another path leaves the first draft available. Each draft keeps the reading it
started from (`redis/keys/json-drafts.ts`). If the value at that path changes, including
after a write to a parent or child, the button and keyboard shortcut both wait for
**Revert** or **Keep draft** under the current value. This compares readings in the editor
and cannot detect a concurrent change after the last read. Revert or a successful save clears
only that draft. A later edit continues from the value its own write saved. **Tree** and **Text**
share one write at a time per key. A Tree edit belongs to the reading that opened it, since
appending rewrites the array. Every write attempt retires the reading for both editors, even when
the reply is lost. Both wait for a successful read of the same logical database, key and path.
Unconfirmed Text edits survive. Tree shows the failed input under **Your change** and restores
it only when reopening the same action on an unchanged reading. Reopening the key waits for
the write to finish before reading its value. A reader without write access sees only the
stored value. Reload, sign-out or an account switch drops the drafts. Draft text stays
out of the address and Web Storage.

Redis hash, set and sorted set editors use `redis/keys/use-member-editor.ts` for the
current page, filter and draft. Sets and sorted sets also share `set-members.tsx`.
Each Redis type owns its commands. A field or member’s original bytes identify its
inline draft, so scrolling a row out of the virtual window preserves the edit. The
editor clears that draft after a successful write or removal.
An empty hash field name needs the same replacement approval as any other name.
If a bounded scan cannot check the whole hash, saving requires approval for a possible
replacement. Dismissal preserves a draft and Cancel clears it. An exclusive range
bound such as `(10` is valid in a filter. A member score accepts a number or infinity.

Backups gives **Manage backup schedule** its own 44px touch target beside the schedule.
Below 16rem on a phone the link moves to a line beneath the schedule. The dumps table
switches to cards below 700px of available width. At ordinary text sizes the four loading
cards and the loaded dumps share two lines, with the filename and actions above the age,
size, origin and contents. Below 16rem the filename and details can wrap and the actions
take their own line. The filename and actions take at least 32px with a mouse and 44px on touch.
The details take at least 20px even without an origin tag. `database-operate.spec.ts` checks
that recovery stays in place.
Long names keep their suffix. The name opens the full filename and note, who took the dump,
the tool and duration. On a phone **Backup details** fills the screen. Viewers can open
it from the filename too. *Download* stays visible for roles with `service.control`. The `⋯`
menu offers *Restore* and *Delete* when permitted. Protected connections
allow dumps but hide *Restore* and *Copy database*. *Restore a dump* shows the
source above a single-choice grid of destinations when there is a choice. Restoring over existing
data shows the affected database and the safety dump switch, on by default. A new destination
asks for a name or number instead. *Back up now* is the one
command on the title line; *Upload a dump* and *Copy database* are in the menu beside it. Where a
server's log is not archived, point-in-time recovery says so in one sentence, with where the log
could be kept (a directory on this server, S3 or Backblaze B2), and *Set up point-in-time
recovery*, or the server's reason where it cannot be set up. Setup and recovery use
`TaskDialog stableHeight` so the server's preview can arrive without moving a choice under
the pointer. On phones the body scrolls between the task title and the command.

In Import, the *Encryption* choices use field-size segments so the help button and the first
choice have separate touch targets (`import/source.tsx`, `database-import.spec.ts`).
Import's plan names the source beside its logo with what it holds as one line.
The copy step shows replication in three rows
(`import/replication-facts.tsx`, words in the unit-tested `import/model.ts`): the source with how
far behind the target is, the subscription and whether it applies what it receives, and the
database here with how many tables are in. Every row stands from the first moment, so the step
keeps its height when a subscription appears.

Generate shows the target project's mark (`generate/options.ts`, `logoKeys`), falling back to
the language's mark. A tag names the language when it differs from the project's name. The
empty state shows the mark, "Nothing written yet" and the Generate button. The target
list stands beside the output only from `xl` with at least 56rem of usable space.
Below that, the generator count expands the choices separately from the table picker.
In Seed data, a column with several groups of generators gets a full screen on a phone.
Back returns to its heading without changing the generator.
Each choice keeps its label as the grid drops from three columns to one.

Generate, Seed data and SQL Search share `TablePicker` (`generate/table-picker.tsx`). An empty
selection means every table. The last checked table stays disabled until another is checked,
including when the database has only one table. Filtering changes the list alone. *Only this
one* or *Only these N* selects the matches, and *Every one* restores the full scope.
SQL Search keeps the scan and row limits in *Search limits* beside the table picker.
Editing the draft leaves the applied query in the address. **Clear** or Escape in a filled
field clears both. With less than 16rem available the submit button moves below the field.
In narrow results the table name wraps beside its count and *Every match* moves below them.
The summary counts the rows shown and the tables it could not read, with their names in a popover.
A truncated search says *Partial results* for a broad scan or *More matches available* when
only the displayed rows of selected tables were capped. Each table's *Every match* opens the
full results. Narrowing the results to one table only changes what is shown. Back from
*Every match* or a row restores that choice, scroll position and link focus. The last answer
and completed key lookups stay in memory for that connection so Back needs no second scan.
A new answer starts with every matching table visible.

**Implementation:** `components/database/`; backend in
[`../backend/databases.md`](../../backend/databases.md) Adding a database can limit its container from
the start.
