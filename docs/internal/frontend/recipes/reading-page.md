# Reading page

A page that reports: the reader arrives to find out what is true. Reference: a project's Overview,
`/deploy/[id]`.

**Reference:** `components/deploy/project-shell.tsx` (the header every page of a project opens on)
and `project-overview.tsx`. The shot is [`docs/readme/deployment.png`](../../../readme/deployment.png).
Its siblings are the host Overview, the proxy overview, the Network overview, Security, Backups and
a database's Home.

**Components:** `Page`, `PageContext`, `PageState` (`components/page.tsx`); `IdentityHeader`,
`IdentityVerbs` and `Fact` ([`../components/page-header.md`](../components/page-header.md));
`ReadingLine`, `RankList`, `ChartPanel`
([`../components/readings.md`](../components/readings.md)); `Panel`
with `PanelHeader` ([`../components/section-head.md`](../components/section-head.md)); `ChoiceList`
and `RowList` for what the sections hold.

## The regions, in order

1. **The back line**, only where the page sits under a list: the way back at the start, the walk
   and the shortcuts' `?` at the end (`PageContext back`, `actions`).
2. **The identity line**: the thing's mark, its name, its state as a dot and a word, one line of
   live facts, then one blue command and a `⋯` ([`../patterns/identity-line.md`](../patterns/identity-line.md)).
3. **What needs a look**, when something does: one-line notices under the line (`NoticeLines`), or
   a `Notice`. Nothing is drawn when all is well.
4. **Its facts**, not a picture of them: what is connected to what is a sentence, a list or a
   table where it is read ([`../patterns/facts-first.md`](../patterns/facts-first.md)). The project
   Overview's chain is the one diagram a reading page keeps (the standard's *No illustrations*).
5. **Readings in words**: `ReadingLines`, or a section head's count and a card's columns
   ([`../patterns/readings-in-words.md`](../patterns/readings-in-words.md)). No row of tiles, and
   no band (the standard's *BarReading is gone*).
6. **Sections**, each a title with space below it ([`../patterns/sections.md`](../patterns/sections.md)):
   lists of things you open as cards, a table only for readings, a chart with its summary line.
7. **A log at the page's foot**, where the thing has one (`EmbeddedLog` in a `LogSection`).

## Skeleton

```tsx
export default function ThingPage() {
  const thing = usePoll(readThing, 5000)
  if (thing.error && !thing.data) {
    return <PageState title="Thing" error={thing.error} onRetry={thing.refresh} />
  }
  const data = thing.data
  return (
    <Page rise>
      <PageContext title="Thing" />
      <IdentityHeader
        label="About thing"
        loading={!data}
        mark="nginx"
        title={data?.name}
        state={data ? <Status tone={toneOf(data)} label={wordOf(data)} /> : true}
        facts={data && <ThingFacts thing={data} />}
        {...(data ? IdentityVerbs({ verbs: verbsOf(data), name: data.name }) : { command: true })}
      />
      <ReadingLines>
        <ReadingLine mark={<ReadingMark hue={HUE.net} glyph={Globe} />} name="Traffic">
          {data ? `${rate(data)} requests a minute` : <NoReading />}
        </ReadingLine>
      </ReadingLines>
      <Panel>
        <PanelHeader title="Sites" count={data?.sites.length} link={{ href: "/proxy/sites", label: "All sites" }} />
        <PanelBody>{data ? <SiteCards sites={data.sites} /> : <ChoiceListSkeleton rows={3} />}</PanelBody>
      </Panel>
    </Page>
  )
}
```

`Page` declares the reading register by default. A page that offers refresh, row movement or a
search wraps itself in a `Workspace` ([`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md)).

## The four states

| State | What the page draws |
| --- | --- |
| Loading | Its final shape: the identity line as `IdentityHeader loading` with what is already known, each reading as `NoReading`, each list as its skeleton. Nothing moves when the reads land ([`../patterns/page-holds-still.md`](../patterns/page-holds-still.md)). |
| Empty | Each section says so in its own body (`EmptyState` with what it would hold and the verb that fills it, or `EmptyNote` in a small block). The page's frame does not change. |
| Unavailable | The thing the page is about is not there (Docker, a proxy engine, a module): `MissingThing size="page"` under the identity line, drawn as the thing with the next step. A page only an administrator opens is `NeedsAdmin`. |
| Failed | A first read that fails is `PageState` with the error and Try again. A later read that fails keeps the last reading: `Stale` beside the block, or one `StaleNotice` for the page. One block's failure is its own `ErrorState`, in its place. |

## The phone

One column, the same order. The identity line is one row and one line of facts, its command an
icon.
`ReadingLines` is one column. Cards keep one line of state, and a table drops its secondary columns.
A log at the foot is a card per source into the Logs page. Nothing scrolls sideways.

## Checklist

- [ ] The page opens on an identity line, not a text title, and then its facts. No diagram (the
      project Overview's chain is the one kept).
- [ ] The identity line follows its rules: one row and one line of facts on a phone, with danger
      and warning facts first; the command an icon on a phone; no destructive verb in blue;
      `?` at the line's end, or on the back line where there is a back link.
- [ ] No row of tiles opens the page. Every figure is a fact, a reading line, a rank or a
      chart.
- [ ] Latency is in words, and every value goes through its one helper.
- [ ] Every section title has clear space below it. Related things share one group, and no group
      stands inside another.
- [ ] Things you open are `ChoiceRow`s, one height in every state. Nothing expands under a row.
- [ ] No sentence under a title. A verb is one word.
- [ ] Loading, empty, unavailable and failed are designed, and the page holds still through all
      four.
- [ ] One blue command on the page. Everything else is grey, and nothing but the sidebar and bars is glass.
- [ ] One `h1`, sections as `h2`, every control named ([`../patterns/accessibility.md`](../patterns/accessibility.md)).
- [ ] At 390 on a touch device: one column, no sideways scroll, press boxes of 44px.

## The spec to add

A browser spec against fixtures, with these checks:

1. The identity line is found by its name ("About …") and says the thing's name, its state and its
   command.
2. The page draws neither `[data-slot=wire-flow]` nor `[data-slot=stat-tile]`. Check that the facts
   and readings appear in words.
3. A landmark below the first block sits at the same `top` before and after the reads land, at
   1440 and at 390.
4. A failed second read leaves the first reading on screen with *Not updating*.
5. At 390 the document is no wider than the window.

`tests/browser/deploy-project.spec.ts`, `deploy-header.spec.ts` and `docker-overview.spec.ts` are
the models. `design-system.spec.ts` runs over every page for the shared rules.

## 15. Redesigning a page

What "redesign this page with the design system" means, in the order to do it. The passes were settled
on the host Overview in 0.6.7. Since 0.9.0 the reference is a project's Overview (`/deploy/[id]`)
and the yardstick is [`../standard.md`](../standard.md), which wins wherever a pass below disagrees:
open the reference beside the page being redesigned and make the second one read like the first.

**The look in one sentence: calm opaque groups on near-black, with glass only on what floats.** Type and
space do the hierarchy. There is one blue command. Motion shows a change and never an arrival. "Modern
and clean" here means *fewer edges*, never more decoration. No gradients, no glow, no shadow in the page,
no glass in the page, no illustrations and no badges.

**What the 0.8.7 run settled.** The run that brought every page to the deploy pages' look closed
questions these passes had left open. Each is written once, where the list points, and a page
redesigned now starts from them:

- **A page opens on an identity line in the project's layout**: `IdentityHeader` with a `state`, one
  `command` and a `menu` from `IdentityVerbs` (§14, *Any page can open as a project does*).
- **Keep figures in words.** Put them on the identity line, in a `ReadingLine` or in a list of
  counts (§16, *A project's Overview reads in sentences*, and pass 2 below).
- **No page opens on a picture** (13 Dec 2026, issue #721): it opens on its identity and its
  facts, and what a wiring picture drew is said in words, a list or a table
  ([`../patterns/facts-first.md`](../patterns/facts-first.md)).
- **An item has its own [detail page](detail-page.md).** Give it a way back, the identity
  line with its command and the views in `?tab=`. Use `DetailPage` to give the item the full width.
  Keep small add or edit forms in sheets and redirect older detail links to the page.
- **Settings are one centred column** under one save bar, with a `PendingStrip` for what is stored
  and not in force; the same bar serves a setting on a reading page and a column beside a rail
  ([`settings-page.md`](settings-page.md)).
- **A thing that is not there has one screen**, `components/missing-thing.tsx`
  ([`../components/states.md`](../components/states.md#a-thing-that-is-not-there-has-one-screen)).
  The proxy's `EngineSetup` is that screen (`MissingThing size="page"` with the install as its
  step, the certbot option and the job console); a new page takes `MissingThing`.
- **On a phone a page of several panels is one pane at a time** under a switcher below its title
  (`components/phone-panes.tsx`; the pages on it are listed in `patterns/keyboard-and-place.md`).
- **A workbench runs to the window's edges and draws no frame**
  ([`../foundations/surfaces.md`](../foundations/surfaces.md)).
- **Every page of one database opens on the database's header**, with the exceptions decided in
  `shell/header-rule.ts`
  ([`../decisions/databases.md`](../decisions/databases.md#every-page-of-one-database-opens-on-the-databases-header)).

The passes, in order. Each one is a diff you can review on its own.

1. **Group what belongs together.** One group holds one set of related things: a table, a list, a
   section's readings, a settings section. It is a step of fill with no edge and no shadow (§7). Pass
   `framed` to a `Panel` that is a group. A block that is a sentence or a run of cards is a title with
   space below it and no group. Take out every border, every line under a title and every group inside
   a group. Code and output inside a group stand on the darker `Well` fill.
2. **Figures are readings.** Put a current fact on the identity line (*9 containers running,
   2 stopped*). Give each measure a `ReadingLine` with its value in words. Link to the full
   chart where the operator can inspect history. Before moving a figure, name its new home and
   explain in the page's doc comment how it still answers the same question.

   A short list of counts can use a `RowList`. On SSH and fail2ban, `DayCounts` is one
   group of four labels and figures with no edge round any of them. Keep all four visible. Let
   labels and values wrap when necessary. Pressing a count opens the matching log lines. On SSH,
   pressing the selected count again opens the whole log.

   Where each page's figures went, page by page, is in [`../decisions/`](../decisions/README.md).

3. **Lists are rows, and a row you *take* is not a row you read.** `RowList`/`Row` for things with
   a title and a second line, `FindingList` for verdicts, a table for columns. Never a grid of
   cards standing in for rows. A scroll container that holds plain rows pads by the rows' bleed
   (`-mx-3 px-3`), or it grows a sideways scrollbar.

   **Then ask of every list on the page whether its rows are destinations.** A row that carries an
   `href` — a project to enter, a site to open, a stack to look inside — is a choice, and
   §16 (*A choice is not register B's property*) gives it a `ChoiceList` of `ChoiceRow`s. A row that is a
   *reading* keeps its hairlines and its wash, and a table of readings is never touched.

4. **No decorative glyphs.** Headers, sections and modals carry no icon (§14). The glyphs that
   stay are wayfinding, such as a sidebar entry, and the ones that *are* the message: a `Status`, a
   `Notice`, an `EmptyState`, a verb on a button.
5. **Type on the ladder.** The page's name takes `text-page`, a section head `text-title`, the name of a
   card you pick `text-sm`, body text `text-body`, hints and table cells `text-hint` and the smallest
   labels `text-micro` ([type](../foundations/type.md)). Labels are sentence case. Monospace is for code and its
   output only. Names, hosts, paths and numbers use the interface font. Remove invented sizes.
6. **Colour by role.** Blue is the page's one command, where you are, and focus. Links are text colour.
   Amber, red and green arrive only attached to a reading: a figure's `tone`, a `Status` dot and word, a
   `Notice`. Hover is a lighter fill, and so is what is chosen, never both and never movement.
7. **Motion says something changed** (§11). A chosen segment, a switch and a menu move. Nothing moves
   because a page loaded or a reading updated.
8. **Show the data.** No sentence under a title (§5). Use a `Tag`, a `Status`, a reading's detail
   or a `Notice`. Give a hostname, kernel or platform its own row.

   A finding's consequence is measured data, so `FindingList` shows it below the problem's title
   before the evidence disclosure. Expanding shows the full evidence once rather than repeating
   the same text in the header and body. Its action stays visible beside the disclosure button,
   never nested inside it. Titles wrap; narrow panels put the action below the text using the
   container's width, including paired panels on a desktop. Attention lists retain critical and
   warning findings, with the first offered remedy using the command face (`emphasize`); diagnostic
   reports keep secondary actions. Routine preferences stay in their owning configuration or
   inventory. Findings rise when they arrive, and a poll never claims to be a live socket reading.
   Name the action and land on the actual resource or control; a review never silently executes a
   fix. Viewers get inspection or explicit administrator guidance, and async actions show progress
   and prevent repeat submission.
9. **Alignment.** Keep the same inset on every row. Line up the figures and keep the rows in
   place while readings arrive.
10. **Verify.** `scripts/test-changed.sh` (it runs `tests/browser/design-system.spec.ts` for any
    UI change), then a screenshot at 1280 and 1720 wide against a mocked
    API in the pattern `mockShell` uses, and look at it: a scrollbar where none belongs, a label a
    line lower than its neighbours, a figure at the wrong size, are things the checks do not catch.

### Where the page's name and its controls go

A reading page keeps its name in an `h1` through `PageContext`. Beside the sidebar it is for a screen
reader only, because the sidebar shows the location. On a phone it is the title. A linked parent remains as a compact way back (`back`), while pages
without one begin directly with their content. Put a control beside the data it changes: list commands in
their section header or filter bar, workbench commands in the workbench's head, and empty-list commands
in the empty state. Metrics keeps export in the machine identity line and puts the range and pause
controls beside Resources. Proxy service verbs sit with the engine facts. A detail page's verbs are on its identity line
(one command, the rest behind `⋯`), never beside the way back. The deployment fleet puts its related
pages and create command with the list filters; an empty fleet has its create command in the empty
state.
