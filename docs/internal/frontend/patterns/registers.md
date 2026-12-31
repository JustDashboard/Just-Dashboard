# Registers

Each page declares one register, reading or flow, through `Page` (`data-register`), and
`design-system.spec.ts` checks that every page declares one and only a flow page has a foreground.

## The rule

- **Reading** (the default): the reader arrives to find out what is true. Readings on the page,
  not boxes on the page. Its recipes are
  [`reading-page`](../recipes/reading-page.md), [`list-page`](../recipes/list-page.md),
  [`detail-page`](../recipes/detail-page.md) and
  [`settings-page`](../recipes/settings-page.md). A workbench is a layout of this register, one
  surface held to the window ([`workbench`](../recipes/workbench.md)), not a third register.
- **Flow** (`<Page register="flow">`): a sequence with an outcome at the end. The `h1` is the
  question, a spine says how far through, one group holds the step (`FlowPanel`) and one command
  advances. Its recipe is [`flow-page`](../recipes/flow-page.md).
- **The test is what the reader came to do, not what the page contains.** A page with a form on it
  is not a flow page: settings are a reading of a configuration that happens to be editable. If
  you cannot name the sequence and its outcome in one sentence, the page is a reading page.
- **A page picks a register; a section does not.** Making a project is a flow and reading one is
  not.
- **The face of a choice is not the flow register's property.** A row or a card you take has a fill of
  its own that steps up under the pointer on any page (`ChoiceRow`, `ChoiceCard`).

The table of which page is in which register, and the reasoning, are in §16 below, as
`design-system.md` held it.

## 16. Two registers

Everything above §15 describes a page that **reports**. The Overview, the metrics page, the Docker
lists, Security, the proxy tables, Processes, the audit log: the reader arrives to find out what is
true, and the system is tuned for exactly that. It removes decoration and hands back three loud
things in exchange — a 24px figure, a tone on a reading, a `Status` dot — and every one of them
requires the page to have numbers on it.

A page where the reader is **deciding** has almost none, and spends what it has at the wrong rung.
The 2026-09-20 pass on `/deploy/new` applied §15 and produced a screen on which the 24px step fired
exactly once — the two-word title — against fourteen times on the Overview; both buttons were
`variant="outline"`, so the only brand ink on the page was a 14px icon on the active tab; and
twenty-two repository rows lacked the hover cue that `Row` used at the time, so a
page of click targets looked like a read-only listing. The complaint that arrived — "no life,
doesn't look good" — was right.

**But not because the page had no readings.** It had four: the draft count, the App's repositories,
the identity count, and "N of M repositories". Every one was rendered at `text-hint` inside a
`PanelHeader`'s actions. §15 pass 2 names counts explicitly, and `deploy/credentials-page.tsx` — the
same section, also a page you configure rather than read — ran its page heading straight into a
`StatGrid` of `StatTile`s. So the first half of the failure was §15 pass 2 skipped, not §15 being
inapplicable; the HEAD commit that ran the pass audited itself against passes 3, 7 and 9 and never
mentioned 2.

What the second half needed is what this register adds. A flow page keeps §15 pass 2 wherever it has
a genuine set of headline figures — being in register B is not an exemption from readings — and adds
the things a sequence needs that no amount of correctly-applied §15 would have produced: a question,
a spine, a foreground, and a command.

So there are two registers, and a page declares which it is in.

```tsx
<Page register="flow">   // the reader is deciding
<Page>                   // the reader is reading — the default, and most of the product
```

It is stamped on the page element as `data-register` rather than inferred, so which register a page
is in is one grep, a page cannot be half in each by accident, and a browser test can assert that only
the flow pages carry the flow affordances.

### Which register a page is in

The test is what the reader came to do, not what the page contains. A page with a form on it is not a
flow page; Settings is a reading of a project's configuration that happens to be editable. A flow
page is one where there is a **sequence with an outcome at the end**, and the screen's job is to get
the reader through it.

| Page | Register | Why |
| --- | --- | --- |
| Host Overview, metrics, Docker, Security, Network, proxy, Processes, System, Backups, Packages, audit, Git, files, terminal | Reading | The reader arrives to find out what is true. |
| Virtual machines, a provider and a guest | Reading | Find a guest, inspect what is running or review its setup and snapshots. The connected console is a workbench. |
| New VM (`/vms/new`) | Flow | Choose a provider and source, configure the guest and review what creation will do. |
| Deployments list, a project's overview, runtime, deployments, requests | Reading | A project that exists is a thing you read. |
| A project's Logs (`/deploy/[id]/logs`) | Reading, as a workbench | The reader works the record for minutes: narrows it, follows it live, opens one request after another. One surface held to the window's edges (`<Page fill="workspace">` from the project shell, which draws no header there), opening on `WorkbenchHeader` with the way back to the Overview and the four views as its tools; Requests is the rows alone, the window's figures are one sentence over Insights' chart, and a request opens in an inspector beside the rows (27 and 28 Nov 2026, at the operator's request: "just focus on the logs", no stat cards). |
| A stack project's Stack page (`/deploy/[id]/stack`) | Reading | The reader arrives to open the stack's apps and see how far setup got. The server's sentence and state lead, with five separate facts (installed, healthy, connected, able to fetch, able to play). *Repair* on the title line runs setup again where available. Failed checks come first among the next steps. Each app has its purpose, address and *Open*, with the shared login beside or below the list. *Show*, *Copy* and *Change password* stay with that login. Setup shows outstanding checks by stage and counts the completed ones. *Details* brings those back into the checklist. |
| A stack's media sources (`/deploy/[id]/stack/sources`) | Reading | The reader arrives to find out what the stack searches and to add or remove a source: the sources it has, then the catalogue, searched and filtered by Public or Private. A source opens on the page's own address (`?definition=`) as its fields and Add, with the outcome said in words, the catalogue beside it as a rail from `xl` and one pane on a phone. One form and one verb is an edit of a reading, not a sequence with a spine. |
| `/deploy/new` — the source chooser | **Flow** | Step one of three, and the screen is asking a question. |
| Databases — the control center, a database's home, Search, Generate, Performance, Access, Backups, Alerts, Settings | Reading | The reader arrives to find out what is true of a server and of everything on it. |
| `/databases/[id]/import` — bring a database over from another server | **Flow** | A sequence with an outcome: which server it is on now, how it should come over, and — for a replication — when to cut over, ending in a database here. The spine is taken from the import the server keeps, so a reload, or the next day, finds it where it was. |
| A database's Data, Query, Schema, Diagram and Logs | Reading, as a workbench | The reader works rather than scrolls, so the page is one surface held to the window with no frame of its own (`<Page fill>` through `SectionFrame`, which takes the fact from the engine registry). A workbench is a layout of this register (§2), not a third one: same grounds, same type ladder, no flow panel. |
| The server map (`/map`), and the databases map (`/databases/map`) on the same canvas with one diagram for each database | Reading, as a workbench | The reader arrives to find out what each thing the server runs is made of and wired to. One surface held to the window (`<Page fill="workspace">`), the rail of systems, a canvas and its inspector side by side with hairlines between them, the way a database's Diagram is. Each system is its own diagram in a hairlined frame on a ground a step up from the canvas's, and its boxes are the product's own vocabulary — a `ProductLogo` tile, the name, a `Status` dot and word, a quiet label for the kind — given, at the operator's request in 0.8.2, a workflow editor's wiring and an outline per kind: the deployment is the large card, where traffic arrives is rounded on its left like a trigger, a database is a cylinder, a volume a disk, a web container wears a browser's bar, a proxy is cut to a gateway's point, and what hangs under a box (its checkout, its logs, a certificate) is a round sub-node on a dashed line from a labelled port. No shadow, glow or gradient comes with them: the outline is a border and a step of ground, a state is a `rule-*` edge and the dot, and the chosen box's lines are blue with the pulse travelling them where both ends are up. *Open* is the inspector's command. On a phone the map opens on the canvas. The [bar under the title](keyboard-and-place.md#phone-panes) switches between the list (Systems or Databases), Map and Inspector. Picking a box with a destination puts *Open* on the canvas. On wider screens the inspector toggle and full screen float over the canvas on glass. There is no toolbar or minimap. A server with nothing to draw offers *Deploy a project*. |
| `/backups/import` and `/proxy/new` (including a copy) | **Flow** | Choose a destination and copies, or a site address and routing, then review before committing. |
| `/deploy/[id]/deployments/compare` | Reading | The environment and both releases are already chosen. Read their differences. |
| `/dashboard/migration` — Server migration | **Flow** | Choose an existing service, plan recovery, manage it in its own tool and verify it on return. |
| `/backups/new` — a new backup | **Flow** | Three questions with an outcome: what to back up, where the copies go, when it runs, ending in the one command that creates the job. Each is one focused surface with a default that works, and the column beside it says what the answers add up to. A job's settings (`/backups/[job]/edit`) are a reading page: a settings column under the save bar. |
| `/databases/new` — add a database | **Flow** | A question with an outcome: which database, started here or connected, ending in the one command that does it. The section's other flow page is Import. |
| Any page with a run of *choices* on it | either | The register is about the page and the choice is about the thing. A reading page with a picker on it, such as the generators on a database's Generate page, draws that picker as choices and changes in no other way. |
| `/deploy/new` — Configure | **Flow** | Step two of three, ending in the one command that creates the project. Each of its four screens is the run page's rail and inspector before the run: the plan read down a rail beside the one focused surface holding the step's fields. |
| A run in progress (`/deploy/[id]/runs/[run]`) | Reading | You are *watching*, not deciding. The page opens on the project header's shape saying what the run is, its verbs — Cancel, Retry, Redeploy, Visit, the release's menu — at the far end beside its state, and nothing above it: the sequence on `/deploy/new` ended when the project was created, so a first run is read the same way as the fortieth, with no spine claiming the screens before it. |
| Deploy settings, credentials, notifications, templates | Reading | Editable readings of state, not a sequence with an end. |
| Sign-in, first-run setup, `/welcome` — the first-run question | **Flow** | A sequence with an outcome: the account's sidebar. |
| Remote Desktop — the computers (`/remote-desktop`) | Reading | The reader arrives to find out which computers can be opened now. |
| `/system-users/new` — add an account | **Flow** | What it is for, then who it is and how they get in, ending in the one command that creates it. An account nobody can sign in to has to be asked for by name, which is the failure this replaced: a dialog that took a name and left the way in optional made an administrator nobody could ever sign in as. The form is the one focused surface and the column beside it draws what the answers add up to (the way in, the account, how far it reaches). An account's own page, the groups, a group's page and the defaults are reading pages. |
| A Remote Desktop session (`/remote-desktop/[id]`) | Reading, as a workbench | The terminal's columns held to the window around the live screen, but edge to edge: no measure, gutter or frame, since every pixel of those was taken from the screen. Every workbench is drawn this way. On a phone it is one pane at a time (Screen, Tools, Computers) under the shared bar; a stream's frame is the computer's own shape, so the space left round it is the workspace's ground rather than black bars; drawn by guacd (Control) or streamed by Sunshine (Stream); what a stream waits on (its bridge, Sunshine, the PIN) is said in the screen's place, with Sunshine's own mark. |
| `/remote-desktop/new` — add a computer | **Flow** | Which computer, is its remote desktop on, and the sign-in: ending in the one command that saves it and opens the screen. |

A section does not pick a register — a *page* does. The deployment section has pages in both, which
is correct: making a project is a flow and reading one is not.

### What register B adds

Each of these is bought against a specific failure, and each is the smallest thing that answers it.

- **The question is the `h1`.** A flow screen asks something, such as "What are you deploying?" or "How
  should it run?", and the question is at the page's own rank. No sentence stands under it. The step
  count lives in the label above the question or in the spine
  ([type](../foundations/type.md)).
- **A spine.** `FlowSteps` says which step this is, what is behind it and what is left, as segments of
  a rule with their names under them. `deploy/run-pipeline.tsx` draws the seven stages of a release the
  same way, so the screen where a project is planned and the screen where it is built agree about how
  "where we are" is drawn. **Never numbered circles.** Credentials draws the GitHub App's three setup
  steps as three equal segments, green and ticked when done, amber while the App waits to be installed
  and blue for the step that is next. The path disappears once an account installs the App.
- **One group that holds the step.** `FlowPanel` is the thing being decided now. It is a group like any
  other, with no edge and no shadow, and what makes it the subject is that it is the largest one, it
  comes first and it holds the command. **One a screen.** Two are no answer to "what do I do here".
- **One unmistakable advancing gesture.** Either the blue command, a `Button` with no variant in
  `FlowActions` at the foot of the step's group, or the choices themselves on a screen where *the choice
  is the advance*. A flow screen may never have a primary action in the grey `variant="outline"` while
  nothing else on the page is blue.

  **One, not two.** The Git and Docker tabs each pair a list with a fallback field — paste a
  URL, name a registry image — and the fallback carries a button. While the list has rows in it the
  rows are the advance, so that button is `outline`. A blue one there would be the only blue on the
  screen and it would point at the secondary path. When the list is *empty* there is nothing to choose,
  the fallback becomes the way forward, and it is blue. So the variant is a function of
  whether there is anything to pick —
  `variant={pickable.length > 0 ? "outline" : "default"}` — which is the rule stated in code rather
  than a colour chosen once and left to be wrong half the time.
- **A choice is something you pick.** `ChoiceCard` in a `ChoiceGrid` for the *kinds* of thing, such as
  the five sources, the templates and the databases. `ChoiceRow` in a `ChoiceList` for *instances* of
  one kind, such as twenty-two repositories or a page of image tags. A three-column grid of twenty-two
  short names is a wall. Both keep §12's shape: the title is a real `<button>` carrying the verb in its
  accessible name, and the press around it is a convenience for the pointer. Even when choosing
  advances the flow, the card or row draws no arrow (the standard's *No arrow on a card*).

### Fields, groups and choices

Keep the biggest surface close to the page. On `/deploy/new` and the backup chooser the
operator needs to see where to type, which options can be pressed and which one is chosen.

| What | Face |
| --- | --- |
| The page | the near-black ground |
| The group holding the step | `GROUP`'s fill, one step above the page |
| A choice inside it | a fill one step above the group, no edge |
| The choice made | the same fill, a blue edge and a tick |
| A field | `--field`, with its soft edge |

Keep the same fill and edge on a field wherever it appears. The values are in
[`tokens.md`](../foundations/tokens.md) and the order of the grounds in
[`surfaces.md`](../foundations/surfaces.md).

### A choice is not register B's property

The face of a choice belongs to **things you pick**, wherever they are: the deploy chooser, a database
engine on Add a database, a credential kind on a settings page. `ChoiceCard` carries it for every
caller, so no page has a better-looking version of a shared component.

It does **not** belong to a row you *read*. A reading page answers the pointer with `bg-row-hover` and
nothing else (§6). A fill of its own means *this is takeable*, and a table of forty readings where every
line has one is a page that means nothing by it.

- A list whose rows are **destinations or choices**, such as a run to open, a project to enter or an
  engine to start, is a `ChoiceList` of `ChoiceRow`s.
- A table of **readings**, such as the audit log, a metrics grid or a process table, keeps its hairlines,
  its density and its wash. A table of readings whose row also opens something stays a table. Containers,
  Live, PM2 and Services are read down their columns far more often than one of their rows is entered.
  The name is the button and the row takes Enter.
- The same things can be both. `/docker/containers` is a table of every container, and the Docker
  overview names five of them as `ChoiceRow`s, because five are entered rather than read down columns.
- A **figure** belongs in a `ReadingLine` or a sentence (§15 pass 2) in either register.
  Security's *Last 24 hours* pairs each `FilterChip` with a `ChipCount`.

The deployment section is the widest application of it, and it draws the line in both
directions on one page. Everything there that opens something is a `ChoiceRow`: a project, a run, a
credential or a channel that opens its sheet, a service that opens its container, a domain on
Runtime that opens the proxy site serving it, a webhook, a schedule, an approval or a preview, a
variable, a linked database. So is every run of choices inside a sheet or a dialog: a provider,
a channel's service, an alert's measure, a schedule's action, the commits a version can be deployed
from, whether a database is created or an existing one used, the saved connections to take.
Automation's traffic alerts are `ChoiceRow`s too. An administrator can open the rule to edit it.
Where a rule names its own channels, the count opens the list of enabled recipients even for a
reader with read-only access. From 640px of available width, a `Meter` marks the threshold beside
the last reading for error rate and latency. A rule waiting for its first reading and a rule
watching for silence have no meter.

### A project's Overview reads in sentences

At the operator's request in 0.8.5 the Overview carries no `StatTile`: "I don't like them", "clean text
and easy to understand", and sections added later that "feel like they don't belong". The top of that
page already says everything in the wiring's words, so what follows it now takes the wiring's shape, and
a new block on this page takes it too:

- **A block opens on a `WireNode`:** a real mark (`WireMark tone="logo"` and a `ProductGlyph`, with the
  block's state as the `StatusDot` in its corner, as Runtime's node has it), then the reading as a sentence
  and its detail. What the runtime is on Right-size, Trivy on Vulnerabilities, Docker on Availability and
  the source's forge on Delivery: each mark is where the block's evidence comes from.
- **Then its one coloured picture:** each limit's gauge at the end of its reading line, the
  severities' bar, the ribbon of days, the releases per day. The hues are the existing ones (§3, §10), and the reading it replaces is said in the
  words beside it, so nothing is colour alone.
- **The live readings are lines,** `ReadingLine` in `components/reading-line.tsx`, drawn for this page by
  `deploy/live-readings.tsx`: a measurement's glyph on its own tint (`WireMark hue`, the `HUE` map's
  colours), a name, a reading in words ("0.1% of one core") and a detail. Each line opens the
  page with the fuller readings or charts. Its height holds steady while loading. This is shared
  (0.8.7): `ReadingLines` lays a run of them in two columns, `NoReading` holds a reading's place until it
  arrives, and a line without an `href` is a reading that opens nothing. It is what a tile row becomes on
  a page being brought to this one's shape.

- **A block that shows only in one state takes the shape too.** The release watch and the sleeping
  block were missed in 0.8.5 because each is drawn only while a release is on watch or the environment
  is asleep, and stayed two rows of four tiles until 0.8.6. The watch opens on the proxy that wrote the
  record (Caddy, or nginx where the readings carry no durations) with *Release #12 fails 0.4% of its
  requests; 19 in 20 finish inside 180ms*, the judgement and the countdown under it, and its picture is
  the release before and the release now as two `ReadingLine`s, each the release's number as its mark,
  the share failed, how many it answered and how fast, and at its end one strip of the same length,
  what it answered and what it failed. A release that has answered nothing says *No requests* in the
  line's place and draws no strip: two empty tracks across the block read as a picture that had not
  loaded (0.9.1). The sleeping block opens on Docker's mark with *Asleep
  by design for 42 min*, and its picture is the last seven days as one strip with each stretch asleep on
  it. Their verbs stay in the head: *Keep release #N* and *Roll back instantly*, *Wake now*. The watch's
  lines and the sleeping block's strip keep one height and one place whether there is a reading or not
  (`deploy-rollback-watch.spec.ts` and `deploy-sleep.spec.ts` measure both at 1280 and 390).

On 14 Dec 2026 (#724) Metrics, containers, networks, processes, Runtime and a log's Insights
took the Overview's lead and replaced their tiles with reading lines. The Security pages kept
their daily tiles until 0.10.4, when SSH and fail2ban replaced them with four counted filters.

### What register B does not get

The bans hold here too. No glass on the step's group, no glow, no gradient ground, no movement under the
pointer, no shadow, no pill, no badge, no type or corner off the scale, and no colour that is not a
token. §2 §4 §8 §9 §13 §14 hold in both registers. The one piece of glass a flow page may add is its
foot. Below `xl`, under a long list, `StickyFlowFooter` floats as a glass bar while there is more to
scroll ([`flow-page.md`](../recipes/flow-page.md)).

**Arrival's ground is plain, as Just Hub's is.** Sign-in, `/welcome`, the shell's splash between them
and the standalone not-found and error screens are the only full-bleed screens in the product, and
they stand on the window's own near-black ground, so nothing changes colour between signing in and the
first page. What they hold is one group. The one decorative gradient they keep is the sign-in card's
picture half (`.auth-art`), a single soft pool of light (11%) behind the server the orbit leaves from.
The operator asked for clean black here. No page in either register takes a wash, and nothing on these
screens takes a glow, a gradient fill or a pattern beyond that one pool.

The update notice above the account row stands on the sidebar's glass, so it is a flat fill with no edge,
after success as well. A green check carries the result beside the installed version. A failed update
uses the failure mark on the same fill. The hub notice beside it (`hub-link/hub-notice.tsx`) uses the
same container and carries the source above the hub’s own words. A triangle or crossed circle signals a warning
or critical notice. Only its arrival moves.
