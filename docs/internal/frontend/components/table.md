# Table

A table for readings read down their columns, one line per row. Where it is a block of a page it stands
in a group. Where it is the page it stands on the window with no box round it (D7).

**Members:** `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `SortHead`,
`SortButton`, `sortState`, `TableRow`, `TableCell`, `TableCaption`, `stickyTableHeader`, `ROW_NAME`,
`SECONDARY_COLUMN` (`components/ui/table.tsx`); `TABLE_BLEED`
(`components/row-list.tsx`); `RowLink` (`components/row-link.tsx`).

## Purpose

A table is for things compared on three or more readings, read down a column: which process holds
the memory, which volume is largest and unbacked, which statement takes the runtime. A row may open
its thing's page, and the table is still a table of readings with a destination on its name
(Processes, Packages, Services, Volumes). It is not for a list of things you open and do not
compare: that is a `ChoiceList` of cards ([`card-row.md`](card-row.md), D5). A few things each with
a name and a state is a `RowList` ([`list-row.md`](list-row.md)).

## Anatomy

```
 Name ▾          State        CPU      Memory   [ verbs ]     ← TableHead / SortHead, h-10, 12px muted
 ───────────────────────────────────────────────────────────
 [mark] web      ● Running    12%      180 MB   ⋯             ← TableRow, a hairline under it
        image    for 6d                                       ← the name cell's second line
```

A table is opaque, always. Its rows slide under its head, so the head is opaque too.

- **The head is text only.** The names of the columns are 12px, medium and muted, written as a sentence
  is. There is one hairline under them and no tinted strip.
- **Rows are parted by a hairline that starts at the words**, not at the edge. The last row has none.
- **The chosen row is a rounded fill set in from the edges**, not a block across the group.
- **A name reads as text.** A container, a volume, a host, a port or a version is in the interface face.
  A hash, a key or a statement is in the code face
  ([`../foundations/type.md`](../foundations/type.md#code-and-names)).

- The cells are one step denser than body text (`text-xs`) and their figures tabular (`.numeric`)
  by default. The first column takes the row's name, as a `RowLink` or a link, under a mark.
- A column of verbs, a mark or a spacer has no visible title. It still has a name:
  `<TableHead label="Actions" />` draws it for a screen reader only.
- Inside a plain `Panel`, `TABLE_BLEED` on the table's `containerClassName` (or a flush
  `PanelBody`) lines the first column's words up with the section title. Never type the `-mx-4`.
- A table inside a section that also holds its toolbar and its states stays on the section's ground.
  `FIT_COLUMN` (`database/ops/performance-parts.tsx`) takes the padding off its outer cells, so no
  hairline runs past the title's.
- A sticky head and the fade at a scrolling edge take the ground they stand on from `--panel-ground`.
  Never name the colour, or the head shows as a band on another ground.
- A capped table (`containerClassName="max-h-…"`) keeps its head with `stickyTableHeader`.

## Use when, and when not

| Use a table when | Use instead |
| --- | --- |
| Many things compared on three or more readings | |
| Rows that open a page and are read down their columns | |
| Things you open and do not compare | `ChoiceList` of `ChoiceRow` cards |
| A few things with a name and a state | `RowList` |
| Label and value pairs about one thing | `DetailList` ([`values-facts.md`](values-facts.md)) |

## Props

| Part | Prop | Does |
| --- | --- | --- |
| `Table` | `containerClassName` | On the scroll container: a height cap, `TABLE_BLEED`. A container that scrolls and holds nothing focusable becomes a named region and a tab stop, so its rows can be reached. |
| `TableHead` | `label` | The column's name for a screen reader where it has no visible title. Drawn only without children. |
| `TableHead`, `TableCell` | `secondary` | Not drawn below `sm` (`SECONDARY_COLUMN`). Put it on the head and every cell of the column. |
| `TableRow` | `onActivate` | The whole row is the pointer's target for its primary action. A press on a control inside the row is left to that control. Enter and Space work on a row that is a stop itself. |
| `SortHead` | `label`, `active`, `descending`, `onSort` | A head that orders the rows: `aria-sort` on the `th` (`none` on the columns not in use), the words a `type="button"` with the focus ring, one chevron on the column in use. |
| `SortHead` | `align` | `"right"` for a column of figures: the chevron goes before the words, so the words keep the figures' edge. |
| `SortHead` | `after`, `secondary`, `className` | Something beside the button and not in it (an `Explain`); the phone rule; the `th`'s width. |
| `SortButton`, `sortState` | as `SortHead` | The head's button alone, and the `aria-sort` word for the head it sits in, for a list laid out as a grid and read as a table (`role="columnheader"`). One button, so a grid's heads are not a sixth hand copy of it. |
| `surfacePress` | `event`, `onActivate` | The [shared press rule](card-row.md#the-press) in `lib/choice-press.ts` leaves selected text, nested controls, menu separators and dialog contents alone. `TableRow` runs it before `onActivate`. Use the same rule in a custom row. |

```tsx
const by = (column: SortKey) => ({
  active: sort.key === column,
  descending: sort.dir === "desc",
  onSort: () => onSort(column),
})

<TableHeader className={stickyTableHeader}>
  <TableRow>
    <SortHead label="Container" {...by("name")} />
    <SortHead label="CPU" {...by("cpu")} align="right" className="w-32" />
    <TableHead secondary className="w-36">Ports</TableHead>
    <TableHead label="Actions" className="w-28" />
  </TableRow>
</TableHeader>
```

## States

- **Loading.** The table's own shape with bones in its cells, or the page's skeleton for the
  section, so nothing under it moves when the rows land (D11).
- **Empty.** `EmptyNote` in the section for a filter that matches nothing; `EmptyState` when the
  table is the page's subject ([`states.md`](states.md)).
- **Selected.** `data-state="selected"` on the row, drawn as the chosen fill with rounded ends; `aria-current` where the
  row is the page being shown, as the compose table's own container is. A row chosen by its box
  says so by the box (`aria-checked`) and the fill, not `aria-selected`, which ARIA gives only to
  a grid's rows: in a table a reader drops it or says "not selected" on every row. A mixed box
  over the rows (some chosen) is filled and draws a minus (`Checkbox`).
- **Hover and an open menu.** The faint fill of a hovered row, and it stays while the row's `⋯` menu is open
  (`has-aria-expanded:bg-row-hover`), so the row the menu acts on is still marked.
- **Never open.** A row is one line, one height in every state. Nothing expands under it
  ([`../patterns/rows-never-grow.md`](../patterns/rows-never-grow.md)).

## The phone

`SortButton` reserves at least 44px in each direction on touch screens, including the button
inside `SortHead` and the grid headers in Docker. A short heading such as **Size** keeps that
space when the chevron moves to another column. Keep **Select all** in its own column so tapping
the edge of a heading never selects the rows.

Give an action inside a row its own 44px target when the rest of the row does something else.
In Docker Events, the name opens a container and the row filters the feed. The name uses
`hit-area` with truncation on the text inside it so the link keeps its edges. In an image's
Containers table the project link can be a single letter. Its minimum width keeps a short
name as easy to press as a long one.

A table has one phone answer, chosen by what its rows are (MOB-11):

1. **A table of readings** keeps its table and drops the columns a phone can do without:
   `secondary` on the head and every cell, so what is left is the name, its state and one value.
   It never scrolls sideways for its main reading.
2. **A table whose rows open something** becomes rows below `sm`: the name over one line of its
   state and one or two readings, the way the containers list draws its phone rows. The section
   around it becomes one group with 26px corners that holds the rows, 20px from the edges of the
   screen. Audit's trail and a
   container's compose neighbours are the references.
3. Which shape is drawn is chosen once with `useBreakpoint`, never as a hidden twin (§12 below).

## Accessibility

- **A row is not a second, nameless stop.** `onActivate` is the pointer's convenience. The keyboard
  reaches a row by its name control, marked `{...ROW_NAME}` (the `data-workspace-primary` a
  `Workspace` already puts the keyboard back on). A row holding one is no tab stop itself. A row
  that holds none stays a stop so it can be reached, and should get a name control, or at least an
  `aria-label`. Before 0.9.0 every activatable row was a stop beside its own name button: two
  presses of Tab a row, the first reading every cell as one name (A11Y-10). `RowLink` passes
  `ROW_NAME` and any other attribute on to its button; until 0.9.1 it dropped them, and the
  Docker containers table stayed two stops a row (spec `docker-ui.spec.ts`, *a container's row
  is one Tab stop*).
- **Every header cell has a name**: a visible title, or `label` (axe `empty-table-header`).
- **A sortable head says its order**: `aria-sort` on the `th`, and its words are a real button with
  the focus ring. There is one `SortHead`; it replaced five copies, one of which said nothing to a
  screen reader (DBO-07, A11Y-19). A grid read as a table puts `SortButton` in its
  `role="columnheader"` with `sortState` on it, rather than writing a sixth.
- **A heading that holds to the top does not hide what the keyboard reaches.** Under a sticky
  heading, a row's controls carry a scroll margin of the heading's height (`scroll-mt-10` under the
  containers list's 36px), so a name reached going up (↑, Shift+Tab, its first letters) stops
  below the heading rather than under it (WCAG 2.4.11).
- **A group's head row is one cell across the columns** (`aria-colspan` of the columns there are
  at that width), so a reader does not file the group's name under the first column's heading.
- **A box column presses its box anywhere in its cell** (a `<label>` round the box, out over the
  row's padding): a 16px box in a 56px row, missed by a few pixels, opened the row instead.
- A name control takes the focus ring (`focus-ring`) and `rounded-sm`, so the ring has corners.

## Example

```tsx
<Table className="table-fixed" containerClassName={cn("max-h-[calc(100svh-22rem)]", TABLE_BLEED)}>
  <TableHeader className={stickyTableHeader}>
    <TableRow>
      <TableHead>Timer</TableHead>
      <TableHead secondary className="w-36">Next run</TableHead>
      <TableHead label="Actions" className="w-24" />
    </TableRow>
  </TableHeader>
  <TableBody>
    {timers.map((timer) => (
      <TableRow key={timer.unit} onActivate={() => open(timer)}>
        <TableCell>
          <button type="button" {...ROW_NAME} onClick={() => open(timer)}
            className="truncate rounded-sm text-body font-medium focus-ring hover:underline">
            {timer.name}
          </button>
        </TableCell>
        <TableCell secondary><RunAt at={timer.next} /></TableCell>
        <TableCell><VerbActions dim verbs={verbs(timer)} /></TableCell>
      </TableRow>
    ))}
  </TableBody>
</Table>
```

## What enforces it

- `src/components/ui/table.test.js`: `SortHead` puts `aria-sort` on the `th` and draws a
  `type="button"` with the focus ring and one chevron; `TableHead label` and `secondary`; a row
  that opens something starts as a stop until its name is found.
- The axe probe in the captures (`empty-table-header`), and the browser specs of the pages that
  draw these tables (`audit-ui`, `container-page`, `processes-ui`, `packages-ui`,
  `database-performance`, `files-ui`).
- `tests/browser/row-name-stop.ts` (`expectRowIsOneStop`): a row whose name is its control is one
  Tab stop, and Tab goes from the name straight to the row's next control. The Processes, PM2,
  Services and stack services tables run it (`processes-ui`, `services-ui`, `stack-detail`); each
  marks its `RowLink` with `ROW_NAME`.

## Related

[`list-row.md`](list-row.md) for `RowList`, `RowLink` and `TABLE_BLEED`; [`card-row.md`](card-row.md)
for things you open; [`surfaces.md`](surfaces.md) for when a section takes a frame;
[`search-toolbar.md`](search-toolbar.md) for the toolbar over a table.

## 12. A table is a layout, not a contract

A wide table narrows by dropping columns, and that is the right answer until it is not. Past roughly
half of them the reader is no longer looking at a table — they are looking at the remains of one: a
wide first cell, a wedge of empty space, and two stubs where seven columns used to be.

**When more than half the columns would go, change the layout.** Preserve the readings
that tell the operator whether a resource is healthy. A name can open a resource page
while the row still belongs in a table. Use a table when the operator needs to compare
one column down the list.

**Set the breakpoint by the space the table needs.** The rail takes 256px from a 1024px
window. At that width the actions for Containers used to fall beyond the right edge.
In `components/docker/container-list.tsx`, below `xl` the name and owner or image lead,
followed by state, CPU, memory and ports. From `sm` the row also shows network rates.
From `xl` a single grid template aligns the headings and cells as a table. CPU history
returns and the Network column joins at `2xl`. A sticky heading names each reading.
The sortable headings use `SortButton`. The window is the frame, and a row's hover reaches
12px past its words. Render one layout with `useBreakpoint` so assistive
technology and tests find each reading once.

System users took the same argument in 0.7.0:
every account opened its keys, so the eight-column table became cards,
their groups, last sign-in, keys and state beside the name from `lg` and beneath it below. It became
a table again in 0.8.2 at the operator's request, when an account came to open a whole page rather
than a sheet: the readings on a card had no names on them, a key count beside an arrow and a padlock
that read as a state rather than a verb, and the four questions the page exists for are each asked
of a column. In 0.8.7 the rows are cards once more (`ChoiceRow`) and keep what the table was for:
each reading has a column of its own from `xl` (how it gets in, how far it reaches, when it last
did), a fixed width so they line up down the list, and narrower each takes a line of its own under
the name, so every account is one height at every width. The audit
log is the counter-example on the next page of the same section: an entry opens nothing, so its
trail stays a table. The volumes were cards from 2026-09-23 and became a table again on 2026-10-08
at the operator's request: a volume's card said "1 container" and not which, so the question every
volume is opened with took a click, and "which is largest, unmounted or not backed up" is asked of a
column. A row that opens a page but is read down its columns is a table of readings with a
destination on its name, as Processes, Packages and Services are, and it kept its frame (§2) until
0.9.22, when the table became the page as the Containers list is (`docker/volume-list.tsx`: one
column template, no frame, its heading held to the window's top, a phone's rows drawn down).
Images also switched from cards to a table on 2026-10-08. Size, age, use and update
status are easier to compare in columns. The name opens the image page.
`docker/image-list.tsx` uses the same wide layout and sticky heading as Containers.

The networks list left the cards on 2026-10-08, at the operator's request, by the argument the
containers made: eleven networks are compared down their columns — which is busy, which has nothing
on it, which subnet each holds — far more often than one is opened, and the cards were eleven grey
copies of one line. In `components/docker/network-table.tsx` the name links to
`/docker/networks/[name]`. The fixed columns from `xl` give the subnet, members, traffic and
actions separate space. Container counts and the empty or unread state start at the column edge.
Product marks follow the counts. Below `xl` the menu holds the actions. A partial running count
stays visible in the smaller layout when all member states are known. Below `sm` the subnet, count and
rates move together under the name. Empty and unread counts are distinct. The skeleton uses
the same row boxes at each width.

**The deployment section's rows took the same rule, and it moved the breakpoint twice more.** A run
(`deploy/run-row.tsx`), a runtime service and a channel set their readings beside the name in fixed
measures where there is room and under it where there is not, chosen once with a media query — and
the width they need is measured inside the project's shell, not the window: at 1280 the content
column beside the project's navigation is about 968px, which left a service's name 150px beside
five readings, so the wide shape of the Overview's runs-beside-previews starts at `2xl`, as does
the build console's rail of stages beside the transcript. Inside a settings page the column is
narrower still, because the fields are held to 48rem however wide the window is, so there the
window is the wrong thing to ask at all: `hooks/use-column-width.ts` measures the column a list
is drawn in, before its first paint, and the variables and linked databases (from 600px), the
storage page's mounts (from 480px) and Automation's webhooks, schedules, approvals and previews
(from 560px) choose beside-or-under from that — still once, still drawn once.

**Wide, a card is one line** — the Notifications channel card is the reference. The mark, the
name over one truncating line of its secondary facts joined with " · ", and at its far end the state
word and the outcome strip, the strip in a fixed `w-27.5` column so that down a list the strips are
one column and the states end on one edge, then the verbs on the card's middle. A
second band under the name — a strip, a preview address, a run's trigger — left the card two or
three lines tall with the verbs level with the name over an empty corner, and 0.7.1 took it off
every deployment card that had one: webhooks, schedules, approvals and previews; linked databases,
the gate evidence, the live mounts and a variable's linked database; a backup job (`JobCard`, which
measures its own width because it is drawn on /backups as well); a runtime service (one line from
1280, its ports from 1536), a domain (from 1024), a mount and a dependency; the fleet's list rows
(from `lg`, in columns two lines tall so the row keeps the height of its name and source line with
both lines spent, traffic joining at `xl`), the runs in flight (from `sm`) and the archive (from `sm`).
Narrow, each keeps one short second line, as the channel card does on a phone; a fact that fitted
neither line and is not needed to recognise or judge the card went to the page or sheet it opens.
An isolation note on a preview keeps its line, because it is the thing to do. A row that
only reflows rather than rearranging, a domain or a mount editor, uses a container query
(`@container`, `@min-[40rem]` for a domain and `@min-[36rem]` for a mount) and draws nothing twice
by construction.

**A comparison switches to compact rows when the columns no longer fit.** Where the same
cells can reflow, use a named container query, as the process inspection tables do. Where
the controls move between a table and a list, `useComparisonTable(minRem)` returns a ref
callback and a boolean. Put the ref on the stable pane around both layouts. Give it the sum
of the fixed columns and enough space for the subject, in rem. The callback measures when
the pane appears, including after a permission check, and reads the root font size when the
pane resizes. Until then the compact layout is safe. Only mount one set of links, sort controls
and actions so keyboard and assistive technology users have one destination per row.

In `components/procs/services.tsx`, `const [measure, fits] = useComparisonTable(57)` keeps
the name and commands readable even on a wide monitor with enlarged text. The phone still
gets the compact view. Use `useColumnWidth` for a width in pixels. The enlarged-text cases
in `processes-ui.spec.ts` and `system-users.spec.ts` check the name and menu rectangles.

**A variable is read down its columns, and a value is revealed in place.** At the operator's request
in 0.8.5 an environment's and a shared variable's card is `ChoiceRow columns`, one 44px line from
600px: the name, the value, then an edge of one width on every row, with a state in the value's
column so it cannot move the columns. Reveal swaps the mask for `RevealedValue` in the same cell, one
line that scrolls sideways however long the value is. It was a framed band under the row, which
pushed the rest of the list down for the length of a look. Nothing hangs under the row at any width:
a shared variable's readers open from its *Read by N*. Below 330px of list width, *Copy reference*
uses the row menu where one exists. A reader without that menu keeps the direct button.
On a phone the row is its name over its value, where a variable reaches being on the filter chips and in its editor. A band left empty room
under the mark. Reveal and copy are inline in both states,
when a variable was set is on the face and in its editor, and no strip of the variables' products
stands under the section's title: each row wears its own mark, and one logo there read as a stray
icon.

A row drawn this way is a **click target, not a control**. `role="button"` on the wrapper is the
obvious way to make a whole card pressable and is wrong: an ARIA button takes its accessible name
from its contents, so a screen reader announces the entire row — readings, ports, and the label of
the menu button nested inside it — as one control's name. The row's title is a real `<button>`; the
surrounding click handler is a convenience for the pointer that skips any press landing on a control
of its own, exactly as `TableRow`'s `onActivate` does.

**A title column caps its width, and the title binds itself to that cap.** `truncate` on the title
is not enough on its own: a `<button>` is inline-block, so it sizes to its text and a process whose
name is the whole of a headless Chrome's argv paints across Owner, State and CPU rather than
ellipsing. `RowLink` carries `max-w-full min-w-0` for that reason — the first binds it to the
`max-w-[Nrem] min-w-0` wrapper every title cell is built from, the second lets it shrink where the
title is laid out with flex beside a tag. Anything else that sizes to its content in a capped cell
needs the same pair.

**A stack's services went back to a table on 2026-10-08, and the argument above is why.** Each
service on `/docker/stacks/<name>` opens its container, so it had been a card in a
`ChoiceList`. But a stack is six things read against each other — which one is restarting, which
one holds the memory — and six cards put each reading in a different place and offered nothing to
read down. The services share one table in a group (`docker/stack-services-table.tsx`) with columns
for state, current CPU use, memory and ports. A memory bar compares use with a configured
limit, turning amber at 85%. Without a limit it compares use with the heaviest service.
The service name takes the remaining space beside the compose verbs in `DimActions`.
The network column went with the Overview in 0.9.22. The row still opens its container through
`onActivate` and the name's `RowLink`. A table of readings answers the pointer with the row's faint
fill (§16). `useColumnWidth` measures what is left after navigation.
At `SERVICE_TABLE_REM` (48rem) the readings fit across with room for the service name. At 64rem the
table gains the ports column. The Ports table below always gives each binding in full. Below
48rem the state and figures run under the name and the row's verbs.
