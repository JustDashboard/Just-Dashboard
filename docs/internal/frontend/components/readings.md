# Readings

A reading in words, a figure that moves, a rank, a share and a chart (D4, D10).

**Members** include the following components and helpers.

- `ReadingLine`, `ReadingLines`, `ReadingMark`, `ReadingLevel` and `NoReading` (`reading-line.tsx`).
- `DayCounts` and `DayCountsWaiting` (`security/day-counts.tsx`).
- `Meter` and `utilisationTone` (`meter.tsx`).
- `RankList`, `RankSkeleton` and `SplitBar` (`rank-list.tsx`).
- `LiveFigure`, `LiveBytes`, `LandedFigures`, `HUE`, `CoreBars`, `SeriesKey` and `StreamState`
  (`live-figure.tsx`).
- `ChartPanel` (`chart-panel.tsx`) and `components/metrics/`.

## Which one

| You are saying | Use | Not |
| --- | --- | --- |
| One reading the page is opened for, in words | `ReadingLine` with a `ReadingMark` | a grid of figures |
| The last 24 hours on SSH and fail2ban | `DayCounts`, one group of four labels and figures you can press | a card, or an edge, round each figure |
| A reading inside a log that filters its lines | `LensReadingLine` | a second control beside the reading |
| How full something is, 0 to 100 | `Meter` | a hand-drawn track and fill |
| What one whole is made of | `SplitBar` (with `legend` when nothing else names the parts) | four widths in a hand-built `flex` |
| What a band between the identity line and the table used to say | a section head's count, the identity line's facts, a card's columns or a `ReadingLine`; a band's press is a chip or a menu in the list's toolbar | a band of bars (`BarReading` was removed in #722) |
| The heaviest few, ranked | `RankList` (a `SplitBar` over it for the proportion) | `BarList`, bars that grow row to row |
| A figure fed by a socket | `LiveFigure` / `LiveBytes` | a number re-rendered every frame |
| A measure over time | a dedicated `ChartPanel` / `MetricChart` | a line or area chart in a row, cell or reading |

A latency is said in words ("19 in 20 inside 412ms"), never as p95 (standard, T6 not adopted).

## ReadingLine and ReadingMark

**Purpose.** Pair a mark with a short reading in words, such as “21.4 requests a minute”
under “Traffic”.

Pair a `mark` (a `ReadingMark`) with the measure's `name`, its current value and unit as
`children`, and an optional `hint`. Give the time window in words when it matters. Put
history in a [chart](#charts) of its own. `ReadingLines` draws two columns from `xl` and
offsets the lines' inset so their marks align with the page's edge. A set of readings is one group on
one ground, not a run of boxes.

Use a `ReadingLine` for a measure the reader wants in words, a `SplitBar` for the parts of
one whole and a `RankList` for a ranked set.

- `href` makes the line a link. `onPress` makes it a button and requires a `label`.
  With neither prop the reading has no hover or tab stop.
- For a toggle, pass `pressed` with `onPress`. The line's button exposes `aria-pressed`.
  The selected line keeps its accent fill under the pointer. In forced colours an inset
  outline shows selection separately from the button's outer focus ring. Omit `pressed`
  for an action.
- `action` puts a verb such as **Schedule** at the end at every width. It becomes the line's
  only press. Leave out `href` and `onPress`.
- `meter` takes a `ReadingLevel` when a value has a meaningful limit, such as open files
  against a process's limit. Give it a percentage (0–100), a `label` and an optional `tone`.
  Keep the figure and its context in the words even when the meter is visible.
- `ReadingMark` takes a `glyph` or `children` on the measure's `hue` (for example, `HUE.cpu`).
  A warning or danger `tone` takes precedence. Success keeps the measure's hue.

**States.** `readingLineHeight` sets the usual minimum height. The reading and hint each
have a line of `1.375em`, with the hint's space held even when it is empty. Keep inline
content such as the Overview's core bars within the text height. Give an unavailable value
a reason in `NoReading` (“No reading yet”, “Not running”).

Use `wrap` for a complete value or hint that needs several lines. The value and hint then
grow beyond their usual minimum without clipping a link's focus ring. Where each entry
has a separate link, as in the database backup schedules, leave a full touch target in
the row for each link. A single command for the entire reading belongs in `action`.

**Phone.** The meter hides below `sm`, and wherever the line is narrower than 20rem. Use `<ReadingLines reflow>` when enlarged type leaves
less than `16rem` for the group and the operator needs the full value. The mark and name
share one line. The reading, its detail and any separate action can each wrap across the
full width below. Reserve at least `9rem` per reading from the first frame. Overview, Metrics, Traffic,
DNS, database activity and site routes use this layout.

**Host readings.** Inside `ReadingLines`, `HostReadings` renders CPU, memory, load, network and
disk I/O from the caller's current `snapshot`. Pass `href` for the five independently named links
on Overview or `comparisons` for the detail added by Metrics. An absent source says *Not reported*.
Keep the history window, filesystem selection and graphics cards in their respective pages.
Use the individual reading components for data with a different denominator, such as a container
limit. The Overview and Metrics browser specs cover the first sample, later ticks and enlarged text.

**Accessibility.** The mark is decorative. A meter has its own name. Use `label` to say
where the link goes or what the button does. A named link is laid over the line as the button
is, never wrapped round it: round the reading and its detail it held words "CPU on Metrics" does
not, which fails label in name (WCAG 2.5.3) however they are hidden, since axe reads the visible
words and ignores `aria-hidden`. The reading and its detail are the link's description, and the
eyebrow is `aria-hidden` under a named link or button whose label says its words (`nameSays` in
`lib/label-words.ts`); a label that leaves them out, or an eyebrow drawn by a component, keeps it
readable rather than lose it. The `label` starts with the eyebrow's words ("Traffic on Logs" over
"Traffic"): the press is empty, so axe no longer checks it. A link with no `label` wraps the line,
and its words are its name. `onPress` takes a `label` by type, since the laid-over button holds
no words; a caller the type does not reach is named by the eyebrow and the reading
(`aria-labelledby`), never by none. **Enforced by** `reading-line.test.js`.

**Example.** `components/procs/pm2-app-overview.tsx` (`AppReadings`), the database home's
activity lines (`database/home/activity-lines.tsx`), and with `action` the control center's lines of
what protects the databases (`database/fleet/fleet-protection.tsx`).

```tsx
<ReadingLine
  href={performance}
  label="Sessions on Performance"
  mark={<ReadingMark hue={HUE.cpu} glyph={Users} tone={worry} />}
  name="Sessions"
  hint="2 active · 0 waiting on a lock"
  meter={<ReadingLevel value={12} label="Session limit used" tone={worry} />}
>
  12 open of 100
</ReadingLine>
```

`LensReadingLine` (`components/logs/lens-reading-line.tsx`) and the errors and warnings in
Log Insights use the same toggle. Press once to see matching lines and again to clear the
filter. `logs-lens.spec.ts` and `forced-colours.spec.ts` check the pointer and keyboard states.

## DayCounts and DayCountsWaiting

SSH Overview and fail2ban show four counts under **Last 24 hours** as one group: a sentence-case
label with its figure right after it, four times over. Each is a
[`FilterChip`](tabs-chips-segments.md#filterchip-chipstrip-and-chipcount) with a `ChipCount`, drawn
without the chip's edge. An edge round each made four boxes of one reading, louder than the tables
under them. The underline on the figure says it can be pressed, and hover washes the whole count.
Show zero when nothing happened and a dash when no reading is available. Use the chip's `title`
for the hint. The accessible name gives the label, count and action.

All four stay visible, on one, two or four columns of a set width as the space allows, so a figure
landing moves no other. The group is at most 42rem wide, and its words keep the page's left edge
while the wash reaches 8px past them. The count can wrap below its label at enlarged text sizes.
Each is at least 44px high under a finger. `DayCountsWaiting` holds the same four places at the
same size, without an edge.

Pass `pressed={activeId ?? null}` on SSH. A check, the chosen fill and `aria-pressed` identify the
active filter. Its count inherits the label's ink, under forced colours too.
A second press shows every log line again. On fail2ban, omit `pressed` so each chip opens
the matching log lines as an action. `onPick` receives the reading in both cases.

**Checked by** `security-ssh.spec.ts`, `security-intrusion.spec.ts` and `forced-colours.spec.ts`.

## Meter

**Purpose.** A bar for a figure between 0 and 100, coloured by the same `utilisationTone` that
colours the figure above it.

**Props.** `value` (clamped), `tone` or `color` (a measure's hue, for a bar that says which reading
it is rather than how worried to be), `size` (`thin` under a figure, `default` in a row,
`cell` a 32px bar beside a figure in a table cell, used directly by Processes, Services and stack services),
`mark` (a threshold line, in the muted ink), and one of `label` or `decorative`: the type asks
for a name unless the bar is decorative.

**Accessibility.** `role="meter"` with its value and `label`; `decorative` hides it from a screen
reader where the figure beside it already says the reading (a table cell). A meter is exposed only
with a name: one that arrives with an empty `label` is hidden too, and says so on the console while
developing, because a `role="meter"` with no name is read as a bare number.

## SplitBar

**Purpose.** One whole as one strip of coloured parts, the block's width whatever the figures, so
only the join between the parts moves when the window changes.

**Anatomy.** An 8px track (`size="sm"` 4px, for a table cell), the parts in the order given with
the one 2px gap between them (`gap={false}` for a bar too small to show it), and the track only
where no part is. A part above zero is never narrower than `minShare` (1% by default), taken back
out of the others, so the one key type of a hundred still shows.

**Props.** `parts: { key, count, color, label?, figure?, note?, mark?, pickLabel? }[]`, `label` (the
bar's accessible name), `total` (scale against a larger whole: an interface against the busiest,
the track showing past it), `legend`:

- `none` (the default): the bar alone, for a bar a `RankList` or a sentence names;
- `static`: under it, each part's dot (or its own `mark`), name, figure and a quieter `note`;
- `pick`: each entry a button that narrows the page to the part (`onPick`), `aria-pressed` while it
  is `picked`; pressing it again is the caller's to clear. The entry is named by the words it shows,
  and `pickLabel` says after them what a press does ("show only hash keys").

**Use when** the reading is parts of one whole: a table's bytes, a database's keys by type, traffic
by country, in and out. **Not** for a list of the heaviest few (`RankList`). The four bars that were drawn by hand beside it (the schema's `Composition`, the
home's `TypeBar`, Redis's `TypeComposition` with `legend="pick"`, a table's `Split`) are callers
of it now, and the metrics page's own bar against the busiest is `ScaledPair`, the shared bar
with `total`.

**Example.**

```tsx
<SplitBar
  label="Keys by type: string 600, hash 399"
  legend="pick"
  picked={type}
  onPick={(key) => setType(key === type ? undefined : key)}
  parts={shares.map((share) => ({
    key: share.type,
    count: share.weight,
    color: kindOf(share.type).color,
    mark: <KindMark type={share.type} className="size-3" />,
    label: kindLabel(share.type),
    figure: share.figure,
    note: sharePercent(share.weight / whole),
  }))}
/>
```

**Enforced by** `rank-list.test.js` (widths, floor, the legend's two forms) and the specs that
read `[data-slot=split-bar]`.

## RankList

**Purpose.** A ranked list that is read: a name, a figure and the name's share in columns that
line up and end on the block head's right edge. Rows are normally 32px high. On touch screens
a row with a link or button takes 44px. When the list has less than 16rem, the name gets
its own line with figures aligned below and a touch target of at least 44px for a link or
button. **Not** `BarList`: bars of
different lengths are white slabs with figures floating beside them (the `bar-list` lint rule).
A proportion that wants a picture is a `SplitBar` over the list, a row's `swatch` its legend.
`RankSkeleton` waits at the list's own height. Pass `pressable={false}` for a read-only list.
By default a short `hint` gives way to the name. When it carries a fact the reader needs,
pass `wrapHint` to both `RankList` and `RankSkeleton`. The hint gets its own line below
the name, wraps as needed and keeps the figures aligned. The skeleton reserves that second line.
A row's `share` (0 to 1) is printed by
`sharePercent` from `lib/format.ts` ("<1%", "42%", ">99%"), the one way the product says a share;
the `percent` this file used to export is a deprecated name for it.

A row with `href` or `onClick` is pressed by its name. With a `title` ("Open caddy, process
3301") the title is the press's name, and the link or button is laid over the name and the hint
(`data-slot="rank-press"`) rather than wrapped round them, so the name holds no words it does not
say (WCAG 2.5.3, label in name). The row's name under the press is `aria-hidden` where the title
says every word of it (`nameSays` in `lib/label-words.ts`), and read after it otherwise; the hint
is always read after it, since no title says it. A name drawn by a component (`<PatternText>`,
`<RequestPath>`, `<Address>`) has words that are not known until it runs, so it stays readable
unless the row gives `shows`, the exact words the component draws (a log pattern, a request path). The title starts with or holds the row's name
("Build failed, show the failed deployments", "Show every 404 Not found"), never one name for
every row. The press covers the words, so a tip of their own (a command line, a whole pattern)
is out of the pointer's reach: the row's `tip` is shown where it must say more than the title. It
stands on the box round the press, and the press then has no title, so the pointer over the press
shows it while a screen reader does not hear it as the press's description (the name and the hint
a second time). `nameSays` compares whole words in the order shown, the words of each element
together (a name and its PID in two spans are two runs, each found in the title, in order), and
keeps the signs that change
a figure ("45%", "×3", "-12", "1.5", "/api"), so "45%" under a title saying "45 MB" stays readable;
a node of symbols alone ("—") is never hidden. Without a `title` the press wraps them and they are its name.

A row whose press toggles something under the list (Traffic's program and who it talks to) gives
`pressed`: the press says it with `aria-pressed` and the row keeps the accent wash, as `SplitBar`'s
picked legend entry does. A row with `href` never takes it.

Give a link or button a stable `workspaceItem` when its `Workspace` should restore focus to
that row on return. Traffic uses the container name so a change in rank keeps focus on the
same container. The key belongs to the interactive element, including a titled row's overlay.

**Enforced by** `rank-list.test.js` (the share column, the laid-over press) and `format.test.js` (`sharePercent`).

## LiveFigure and its kin

`LiveFigure` glides to each socket frame's value, counting up once when it lands; `LiveBytes` is
the same on the bytes ladder. The unit stays outside the count, so a change of unit swaps the
figure without counting, and **the space before a unit is a no-break space in the unit's own
span**: as a plain text node it became an anonymous item of a flex parent and lost its space ("Held
by 31.4GB"). `LandedFigures` marks figures that have already landed (a line that swaps which part it
shows). `HUE` is each measure's colour wherever it is drawn; `SeriesKey` the key before a reading's
name, a round dot in its series colour; `CoreBars` every core's share; `StreamState` whether the socket is live.
Its `connectedLabel` defaults to **Live**. The server identity uses **Online** for the machine.
Both show the same connecting and reconnecting states, and the dot breathes only while connected.

**Enforced by** `live-figure.test.js`.

## Related

[Wiring pictures](wiring.md) (a reading in a node's hint), [Status and tags](status-tag.md) (a
state is a `Status`, never a tinted figure), [Facts lines](values-facts.md) (a fact on the identity
line), [`../patterns/readings-in-words.md`](../patterns/readings-in-words.md),
[`../patterns/page-holds-still.md`](../patterns/page-holds-still.md).

## Rules carried over from design-system.md

The following rules cover the charts in §10 and how they relate to the readings on a page.

## 10. Charts

Keep line and area charts in their own panels. A reading, row or table cell gives the value
and enough context to understand it. Link to the chart when the reader needs the history.
A meter can show a share of a known limit. Use `components/metrics/` for the chart itself.

- The x-axis is **numeric over time**, never a category axis of pre-formatted labels: a category axis
  spaces every bucket equally, which lies whenever the record has a hole in it.
- A series with no numbers anywhere in the window is **dropped rather than drawn flat at zero**.
- **Keep missing days in the scale.** Deployment history used to join only the days something
  shipped. Four releases a week apart drew as one slope. Release time per day now shows a
  bar on each day with a measurement and a tick when nothing succeeded. A rule marks the
  window's median. Name the top of the scale.
- **Live and recorded data are never spliced into one line** — the cadences differ by two orders of
  magnitude. Where a page offers both, Live is a range of its own beside the recorded ones: a
  project's Runtime draws the container's stats socket over its last five minutes
  (`useContainerLive`, which keeps the window per container so the Overview's minutes are already
  on it), and 1h–7d from the record, in the same panels. Live is drawn as five-second buckets,
  each a mean inside the envelope of its frames' peak (`bucketLive`): a frame a second drew a
  saw-tooth beside recorded ranges that drew a mean and its peaks, and the operator read the two
  as two kinds of chart. Bucketing within one source is not splicing, and the one-second spike
  survives as its bucket's peak.
- **An axis ends on a round figure and ticks at its quarters.** Fitted to the data, the axis split a
  3.1 MB/s peak into 781.3 KB/s steps, and a container idling at 0.2% drew five ticks that all read
  "0%". A container's charts take `byteScale` and `cpuScale` (`lib/container-usage.ts`): byte
  tops whose quarters print as whole figures, a processor axis of at least 1% that grows by the
  hundred past one core, headroom so a peak never sits on the top rule. A percentage tick keeps the
  decimals it needs and drops the zeros it does not ("0.25%", "50%").
- The hovered instant lives outside React, as a timestamp rather than a row index.
- **One formatter decides how a series prints**, and it is `seriesFormat` in `metric-chart.tsx`. The
  axis gutter, the tooltip and the legend each used to carry their own
  `unit === "%" ? \`${v}${unit}\` : format(v)` fallback, which concatenates the raw double: every
  percentage chart without an explicit `format` reported "91.25299841560013%" beside a mean that
  *was* rounded. A percentage gets one decimal — not zero, because pressure and steal live between 0
  and 5, and not variable-by-magnitude, because a column whose precision changes per row cannot be
  read down.
- An **area fill is a vertical ramp**, not a flat wash. At a constant opacity the ink is heaviest
  along the axis — furthest from the line the reader is following — and two overlapping areas mix
  into a third colour belonging to neither series. Stacked series keep a solid fill: there the block
  *is* the quantity.
- **A column of charts read against each other takes one gutter.** The y-axis gutter fits its labels,
  which puts a chart's plot wherever its widest label ends; `axisWidth` on `ChartPanel` fixes it
  instead, so the four charts of a statement's history (a statement's page under Performance, its
  History view) start their plots on one line. Fitted there, the gutter came out narrower than its
  labels and clipped them. `MetricPlot` waits for the actual frame size before drawing the
  first SVG: a guessed size is a second drawing, and can leave the widest labels clipped
  until a resize. `proxy-traffic.spec.ts` checks the first load and refresh at both widths.
- A chart's `height` is a **floor**, not a fixed size. Panels in a row stretch to the tallest of
  them, and a fixed plot puts the surplus between the chart and its legend as a band of nothing.
- **A chart is a frame and a plot.** The frame (`MetricChart`) is in the page from the first render
  at the chart's height, with the keyboard, the pinned reading and what the readout says. The plot
  (`MetricPlot`) is drawn when the reader comes within 600px of it (`useNearViewport`),
  stays drawn once it is, holds the frame it last drew while it is out of reach
  (`metrics/plot-held.ts`), and is memoised with its legend, so a panel re-rendered for the live
  figure in its head does not redraw a plot whose rows are the same array. A page therefore
  hands a chart **one array per reading, not one per render**: rows built in the render body redraw
  every chart on every frame of the socket. Opening Metrics drew eleven charts in one blocked
  stretch and redrew them every two seconds; it now draws the first screen's.
- **A plot is written in one pass, by this dashboard.** `MetricPlot` works out where everything
  stands from the box and the rows (`lib/metrics/plot-scale.ts` for the scales and the labels that
  have room, `plot-path.ts` for the curves, `plot-text.ts` for how wide a label prints) and then
  writes a dozen SVG elements. It never asks the page to lay itself out to find a width, and what
  follows the pointer is state of the face alone, so moving it redraws no curve. It replaced a chart
  library that took 90 KB of the page and several passes with a layout measurement per label for
  each of them, and it stands on the same pixels: the scale's round steps, the labels' places and
  the curve are the ones the library drew, which `plot-scale.test.js` and `plot-path.test.js` hold.
- **A stack is solid blocks unless it says otherwise.** `stacked` draws each series as a block of its
  colour, where the block is the quantity read (Metrics' CPU breakdown). `stackStyle="edge"` draws a
  line along each layer's top over a faint tint instead, for a stack that sits above other content
  and should not be the loudest thing on the page (Processes' workloads). Series stack in the order
  they are written. A stack whose layers arrive later passes every slot from its first render
  (`STACK_SLOTS` in `procs/activity-picture.tsx`), so a layer takes its own place when it comes.
- **A scale fitted a little above a limit splits into unround steps** (143 / 286 / 429 MB), so
  `yTicks` on `MetricChart` and `ChartPanel` names the ticks. A container's memory chart is scaled to
  its limit and ticks at the limit's quarters, so the top tick names the limit — on Docker's
  container page and on a project's Runtime alike, since both take `useContainerScales`.
- **A series' hue is the measurement's, not the chart's position.** The five readings' hues come from
  one map (`HUE` in `components/live-figure.tsx`) — processor `--chart-1`, memory `--chart-2`,
  load `--chart-3`, network `--chart-5`, disks `--chart-4` — and Metrics draws every line of a
  measurement in it. Pressure's CPU, memory and I/O lines use their measures' colours. A second
  line takes the hue furthest from the first (out `--chart-2` against in, write `--chart-3`
  against read). A project's Runtime and a container's Usage tab take the same map and the same
  second lines, with processes in load's hue, because the operator asked that a container's
  metrics read the same as the host's: its network is the line the host's network is.
- **A part of a tree is one bar of two inks.** A measured plan step's time on the Query page
  (`query/plan-view.tsx`) is drawn against the whole plan's: the step's own share in the time
  series' colour and, behind it at a third of that ink, the share of the step with everything under
  it. One bar says what the step took and what its branch took, and only the solid inks down the
  plan add up to the whole. The figure beside it is the step's own, which is what "slowest first"
  orders by.

### No band

There is no band between a page's identity line and its table. The bands over the Docker,
Processes, Packages, Proxy, Metrics, Network and Database pages were each a block of
`BarReading`s: a bar of the five heaviest things, a readout line and a strip of marks. The operator
took the component out of the product (30 Nov 2026; the last bands went in #722, 14 Dec 2026),
because each band said again what the line, the list's columns and its chips already said. What a
band said goes where the reading belongs:

- **A total** is a fact on the identity line (Packages' installed size, PM2's memory, Services'
  changes in the last day) or a section head's count.
- **The heaviest few** are the list's columns and its sort, or a `RankList` with its share column
  where there is no list to sort (Network › Traffic's programs and containers).
- **A press that narrowed the list** is a chip that counts and narrows (Docker › Events' outcomes),
  or a menu in the list's toolbar when there are many choices (Packages' Software, Volumes' Holder).
- **A split of one whole** is said in words, as `ReadingLine`s (Metrics' memory) or a line of
  exact counts (Network › IPAM's pools).

The order that holds a ranked list still between polls is `settleOrder` in
`lib/settle-order.ts`: a part must pass the one above it by 25% before they change places.

## Charts

`components/metrics/` is a third design-system file in all but name: every chart goes through it rather
than assembling its own, which is how the old Overview page ended up with three tooltip
formats and no way to compare a moment across four charts. Adding a measurement should mean naming a
series.

- `metric-chart.tsx` — `MetricChart` + the `Series` descriptor. The x-axis is **numeric over time**, not a
  category axis of pre-formatted labels: a category axis spaces every bucket equally, which lies whenever
  the record has a hole in it. It owns the shared crosshair, drag-to-zoom, event markers, thresholds and
  the one tooltip listing every series at the hovered instant. Click or Enter/Space pins a shared
  instant; Left/Right and Home/End inspect samples, Escape releases it, and pinned overlays show
  each chart's values without pointer movement changing the instant. The Metrics page adds sample
  controls and a journal History link for the surrounding two-minute window.
  The component is the chart's frame, in the page at its height from the first render; the drawing
  is `MetricPlot` (`metric-plot.tsx`) inside it, drawn once the chart is within 600px of the view,
  memoised, and held still while out of reach (`plot-held.ts`), so a page of charts pays for the
  ones on screen.
- `chart-panel.tsx` — the header/chart/legend shape and the empty state. A series with no numbers anywhere
  in the window is **dropped rather than drawn flat at zero**, which is what makes a kernel without PSI
  say so instead of reporting three healthy zeroes.
- `ChartPanel` is a plain section. Its empty message stays on the same ground as the
  plot. The chart body remounts when the first readings land and stays mounted on a
  refresh. `ChartPlaceholder` still accepts `plain` when used on its own.
- `ChartPanel` keeps its title as a heading even when `titleHidden` is set. Only hide it when
  a nearby selector visibly names the chart, as on a phone with several traffic devices.
- `series-legend.tsx` — Min, Mean, Max and Now. Max reads the peak column where available so a
  spike survives averaging. For a recorded interval, pass `lastLabel="Last average"` to
  `ChartPanel`, as the interface and container traffic charts do. This names the final reading
  without changing the calculation. While a chart has a cursor, the last column becomes
  *At cursor* and shows the value at that instant. The legend tightens its gaps in a narrow
  column. When the series or enlarged text needs more room, the history scrolls with the latest
  reading pinned on the right. Only an overflowing legend takes a keyboard stop.
- `range-picker.tsx` — the window control (pan and zoom-out appear only once a window has been
  dragged).

`lib/metrics/crosshair.ts` holds the hovered instant **outside React**, for the reason the live buffer is:
a pointer crossing a chart fires continuously, and a context above the router would re-render the terminal
and the log tail on every mousemove. The value is a **timestamp**, not a row index — charts on a page do
not share a row array.

**A date is printed through a format built once**, on an axis and everywhere else. `toLocaleString`,
`toLocaleDateString` and `toLocaleTimeString` build a fresh `Intl.DateTimeFormat` on every call that
carries options (about 75 µs, against 2 µs to ask one that exists), and a chart asks for a label for
every candidate tick of every drawing: on Metrics that construction was the largest single cost of the
page while nobody touched it. `dateFormatter(options)` in `lib/format.ts` builds the format on first
use and keeps it, rebuilding only when the zone's offset moves under an open tab; the shapes several
modules print are exported beside it (`clockAt`, `minuteAt`, `dayAt`, `weekdayAt`, `dayMinuteAt`), and
`timestamp`, `clock`, `clockMinute`, `calendarDate` and `minuteSpan` go through the same. A shape one
module prints is declared at the top of that module. `eslint.config.mjs` refuses
`toLocale…String(undefined, { … })` on a date (`no-restricted-syntax`); a named locale with a zone
known only when it is drawn (a schedule's next run, read in the schedule's own zone) is left alone.
