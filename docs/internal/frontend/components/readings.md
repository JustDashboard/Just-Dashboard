# Readings

A reading in words, a figure that moves, a rank, a share and a chart (D4, D10).

**Members:** `ReadingLine`, `ReadingLines`, `ReadingMark`, `ReadingLevel`, `NoReading` (`reading-line.tsx`);
`StatTile`, `StatGrid`, `StatButton`, `TileBand` (`stat-tile.tsx`); `Meter`, `utilisationTone`
(`meter.tsx`);
`RankList`, `RankSkeleton`, `SplitBar` (`rank-list.tsx`); `Sparkline`, `TileTrend`
(`sparkline.tsx`); `LiveFigure`, `LiveBytes`, `LandedFigures`, `HUE`, `CoreBars`, `SeriesKey`,
`StreamState` (`live-figure.tsx`); `ChartPanel` (`chart-panel.tsx`) and `components/metrics/`.

## Which one

| You are saying | Use | Not |
| --- | --- | --- |
| One reading the page is opened for, in words | `ReadingLine` with a `ReadingMark` | a `StatTile` row |
| A run of figures read across as a table, only the Security day counts | `StatGrid` of `StatTile`s | tiles on any other page |
| A figure whose press narrows what is under it | `StatButton` | a tile wrapped in a button by hand |
| How full something is, 0 to 100 | `Meter` | a hand-drawn track and fill |
| What one whole is made of | `SplitBar` (with `legend` when nothing else names the parts) | four widths in a hand-built `flex` |
| What a band between the identity line and the table used to say | a section head's count, the identity line's facts, a card's columns or a `ReadingLine`; a band's press is a chip or a menu in the list's toolbar | a band of bars (`BarReading` was removed in #722) |
| The heaviest few, ranked | `RankList` (a `SplitBar` over it for the proportion) | `BarList`, bars that grow row to row |
| A reading's last hour | `TileTrend`; in a table cell `Sparkline` | a chart in a tile |
| A figure fed by a socket | `LiveFigure` / `LiveBytes` | a number re-rendered every frame |
| A measure over time to read values off | `ChartPanel` / `MetricChart` | a sparkline with an axis |

A latency is said in words ("19 in 20 inside 412ms"), never as p95 (standard, T6 not adopted).

## ReadingLine and ReadingMark

**Purpose.** One reading as a sentence on a mark: what a row of `StatTile`s becomes when the figure
is better said than shown ("21.4 requests a minute" under "Traffic").

**Anatomy.** `mark` (a `ReadingMark`), `name` as an eyebrow, the reading in words, one line of
`hint`, and `trend` (a `TileTrend`) at the end from `sm`. `ReadingLines` runs them two to a row from
`xl`, out by the lines' inset so the marks stand on the page's edge.

**Use when** a page reports a handful of measures and the reader wants the words. **Not** for a
part of a whole (`SplitBar`) or a ranked set (`RankList`).

**Props.** `href` makes the line a link and `label` names where it goes; `onPress` makes it a
button laid over the line (a lens narrowing the log) and `label` is what the press does; neither
and it is a reading with no hover and no tab stop. `action` ends the line on the verb that answers
it, a small outline `Button` (*Schedule* beside "None of the 6 is backed up on a schedule"), shown
on every width; it is then the line's one press, so `href` and `onPress` are not read beside it, and
it takes the trend's place when there is no trend. `ReadingMark({ tone, hue, glyph | children })`
draws the measure's glyph on its own hue (`HUE.cpu`) and switches to the warning or danger tile
once the reading is past a line; `success` is not a reading's worry and draws as the hue.

**States.** Every state is one height: the third line holds its place with no hint, and a reading
that has not landed is `NoReading` ("No reading yet", "Not running") in the reading's own place.
The reading and its detail are each held to one line of their own type (`h-[1.375em]`, since
0.9.22): an address in the mono face sat on its own baseline and grew a line a pixel, so what a row
holds is cut at its end rather than making the line taller. Anything set inline in a row (the
Overview's core bars) is held to the words' height. A reading with no line across its window yet
(a host that has just started sampling, a limit with no history) puts `ReadingLevel` where the
trend goes: a named `Meter` at the trend's height, what a tile's `meter` was, so the line keeps
its place when the trend lands.

**Phone.** The trend hides below `sm`. Keep the three rows for linked and interactive
readings. On a group of read-only measurements, `<ReadingLines reflow>` can give the values
more space when enlarged type leaves less than `16rem` for the group. The mark and name
share one line. The reading and its detail can wrap across the full width below. Reserve
`9rem` per reading from the first frame. Metrics and Traffic use this for both waiting
and populated readings.

**Accessibility.** The link's or button's name is `label`; the mark and the trend are decoration
(the trend carries its own `label` as an image). A named link is laid over the line as the button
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
  trend={<TileTrend values={values} label="Sessions over the last hour" />}
>
  12 open of 100
</ReadingLine>
```

Inside a log's own pane, a log lens's readings are `LensReadingLine`s
(`components/logs/lens-reading-line.tsx`, run by `LensReadings` above a `ServiceLogs` that asks
for its readings): a `ReadingLine` whose press narrows the log to the lines it counts. A page that
opens on a lens's counts as its headline draws them as tiles instead (the Security day counts,
below).

## StatTile, StatGrid and StatButton

**Purpose.** A headline figure in a set read across as a table: a small name over a 24px figure,
then a meter or a trend, then at most one hint. `StatGrid` runs them with a hairline between and
nothing around them.

**Use when** the page is the one sanctioned headline set left, the Security day counts
(`security/day-counts.tsx`, `DayCounts`, 13 Dec 2026, #717), the `stat-grid` lint rule's one home
beside `stat-tile.tsx` itself. Every other set became reading lines or sentences on 14 Dec 2026
(#724): Metrics' five readings, a container's Resources, a Docker network's Traffic (lines led by
their key dot and words, no glyph mark, as the network page's own decision of 10 Dec 2026 keeps
it), a process's readings, a project's Runtime, a log's Insights, a run's Railpack step, a cron
job's and a timer's page and a service's exposure (*No row of tiles on a reading page* in the
standard). The Docker overview's tiles went earlier, to facts on its identity line (2026-10-08).
The day counts are sshd's and fail2ban's last 24 hours, a plain
section, its title over four `StatButton`s in a `StatGrid` with no frame round them
(D6), each figure in its count's hue over the day's trend and each a press that opens the log
narrowed to its lines. A count of nothing is a plain 0 with no hue and no trend, and a quiet day
keeps its four tiles at the height they have when they count something: they are the figures the
page is opened for, and nothing happening is one of their answers. While the log is found they
wait as the same tiles, a dash over an empty band (`DayCountsWaiting`). They were a table whose
figures were body text, and the operator asked for the important things larger.

A figure whose press narrows what is under it is a `StatButton` on the Security day counts; a
log's Insights narrows its errors and warnings from reading lines with a pressed toggle over each
(`PressedLine` in `logs/insights.tsx`, the way `LensReadingLine` does). Where the page draws the press's state, the pressed tile pressed
again lets the narrowing go: sshd passes `DayCounts` the count its Log's own filter is narrowed to,
so a tile is drawn pressed only where the Log took it, and fail2ban's tiles are plain presses. A log
pane's own lens readings are `LensReadingLine`s (above), and Docker's Events counts its four
outcomes as chips in its containers table's head, not tiles.

**Not** on a project's Overview or the host's (the operator's rule: a logo, a sentence, one
picture), and not as a row of tiles on any other page (D4, *No row of tiles on a reading page*).
A new set is an exception the standard names first. A tile that is a destination is a `Link` around a `StatTile`;
`StatLink`, which drew that, went in 0.9.0.

**Props.** `label`, `value`, `trailing` (a unit or a delta beside the figure), `meter` (0–100) or
`trend`, `tone` (colours the figure, never a mark beside it), `hint`. `meterLabel` names the bar
when `label` is a node (a series key beside the word) or the bar measures something the label does
not say: Metrics' Disk I/O figure is a rate, and its bar is "Disk busy". A tile's bar without a name
is decoration, hidden from a screen reader. `StatGrid dense` sets two to a row on a phone; `framed`
restores a box. `StatButton` adds `pressed` and the revealed funnel. Its `label` starts with the
words the tile shows, then says what a press does (label in name). `over` lays an empty press over
the tile instead of wrapping it, and hides the tile behind it. The Logs insights use it because a
`StatTile`'s parts are blocks with no space between them, so a wrapping press's words run together
("Errors2") and no name can contain them.

**Example.** `app/(dashboard)/metrics/page.tsx`.

## Meter

**Purpose.** A bar for a figure between 0 and 100, coloured by the same `utilisationTone` that
colours the figure above it.

**Props.** `value` (clamped), `tone` or `color` (a measure's hue, for a bar that says which reading
it is rather than how worried to be), `size` (`thin` under a figure in a tile, `default` in a row,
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
  is `picked`; pressing it again is the caller's to clear.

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
line up and end on the block head's right edge. Rows are 32px high. On touch screens a row
with a link or button takes 44px. **Not** `BarList`: bars of
different lengths are white slabs with figures floating beside them (the `bar-list` lint rule).
A proportion that wants a picture is a `SplitBar` over the list, a row's `swatch` its legend.
`RankSkeleton` waits at the list's own height. Pass `pressable={false}` for a read-only list.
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

## Sparkline and TileTrend

`Sparkline` is one SVG path the width of a table cell, with no axis and no tooltip: it answers "did
anything happen here". `TileTrend` is the one shape of a reading's last hour, the slot's full width
and 36px. A steady series is a level line with no area; under two points nothing is drawn. The
rules are below (§10).

**Enforced by** `sparkline.test.js`.

## LiveFigure and its kin

`LiveFigure` glides to each socket frame's value, counting up once when it lands; `LiveBytes` is
the same on the bytes ladder. The unit stays outside the count, so a change of unit swaps the
figure without counting, and **the space before a unit is a no-break space in the unit's own
span**: as a plain text node it became an anonymous item of a flex parent and lost its space ("Held
by 31.4GB"). `LandedFigures` marks figures that have already landed (a line that swaps which part it
shows). `HUE` is each measure's colour wherever it is drawn; `SeriesKey` the key before a reading's
name, a round dot in its series colour; `CoreBars` every core's share; `StreamState` whether the socket is live.

**Enforced by** `live-figure.test.js`.

## Related

[Wiring pictures](wiring.md) (a reading in a node's hint), [Status and tags](status-tag.md) (a
state is a `Status`, never a tinted figure), [Facts lines](values-facts.md) (a fact on the identity
line), [`../patterns/readings-in-words.md`](../patterns/readings-in-words.md),
[`../patterns/page-holds-still.md`](../patterns/page-holds-still.md).

## Rules carried over from design-system.md

The sections below are the rules that were in `design-system.md` §10, kept verbatim but for what
0.9.0 changed.

## 10. Charts

`components/metrics/` is a third design-system file in all but name. Every chart goes through it
rather than assembling its own recharts tree — adding a measurement should mean naming a series.

- The x-axis is **numeric over time**, never a category axis of pre-formatted labels: a category axis
  spaces every bucket equally, which lies whenever the record has a hole in it.
- A series with no numbers anywhere in the window is **dropped rather than drawn flat at zero**.
- **A measure some days have and others do not is a mark on each day that has one**, on the
  window's own days, never a line through the days that do. Deployment history's release time per
  day was a sparkline over the days something shipped: four releases a week apart drew as one
  slope, with no date and no scale to read it against. It is a bar on its day now, a tick on a
  day nothing succeeded, the window's median ruled across and the top of the scale named.
- **Live and recorded data are never spliced into one line** — the cadences differ by two orders of
  magnitude. Where a page offers both, Live is a range of its own beside the recorded ones: a
  project's Runtime draws the container's stats socket over its last five minutes
  (`useContainerLive`, which keeps the window per container so the Overview's minutes are already
  on it), and 1h–7d from the record, in the same panels. Live is drawn as five-second buckets,
  each a mean inside the envelope of its frames' peak (`bucketLive`): a frame a second drew a
  saw-tooth beside recorded ranges that drew a mean and its peaks, and the operator read the two
  as two kinds of chart. Bucketing within one source is not splicing, and the one-second spike
  survives as its bucket's peak.
- **An axis ends on a round figure and ticks at its quarters.** Fitted to the data, recharts split a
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
  labels and clipped them. `ChartContainer` waits for the actual frame size before drawing the
  first SVG. A guessed size scales the first measurement and can leave the widest labels clipped
  until a resize. `proxy-traffic.spec.ts` checks the first load and refresh at both widths.
- A chart's `height` is a **floor**, not a fixed size. Panels in a row stretch to the tallest of
  them, and a fixed plot puts the surplus between the chart and its legend as a band of nothing.
- **A chart is a frame and a plot, and only the plot is recharts.** The frame (`MetricChart`) is in
  the page from the first render at the chart's height, with the keyboard, the pinned reading and
  the crosshair. The plot is drawn when the reader comes within 600px of it (`useNearViewport`),
  stays drawn once it is, holds the frame it last drew while it is out of reach
  (`metrics/plot-held.ts`), and is memoised with its legend, so a panel re-rendered for the live
  figure in its head does not reconcile a tree whose rows are the same array. A page therefore
  hands a chart **one array per reading, not one per render**: rows built in the render body redraw
  every chart on every frame of the socket. Opening Metrics drew eleven recharts trees in one
  blocked stretch and redrew them every two seconds; it now draws the first screen's.
- **A stack is solid blocks unless it says otherwise.** `stacked` draws each series as a block of its
  colour, where the block is the quantity read (Metrics' CPU breakdown). `stackStyle="edge"` draws a
  line along each layer's top over a faint tint instead, for a stack that sits above other content
  and should not be the loudest thing on the page (Processes' workloads). Recharts stacks areas in
  the order they **first mounted**, not the order they are written, so a stack whose layers arrive
  later passes every slot from its first render (`STACK_SLOTS` in `procs/activity-picture.tsx`)
  rather than remounting: a `MetricChart` releases the pinned moment when it unmounts.
- **A scale fitted a little above a limit splits into unround steps** (143 / 286 / 429 MB), so
  `yTicks` on `MetricChart` and `ChartPanel` names the ticks. A container's memory chart is scaled to
  its limit and ticks at the limit's quarters, so the top tick names the limit — on Docker's
  container page and on a project's Runtime alike, since both take `useContainerScales`.
- **A series' hue is the measurement's, not the chart's position.** The five readings' hues come from
  one map (`HUE` in `components/live-figure.tsx`) — processor `--chart-1`, memory `--chart-2`,
  load `--chart-3`, network `--chart-5`, disks `--chart-4` — and Metrics draws every line of a
  measurement in it, so Pressure's CPU, memory and I/O lines are the three tiles' colours; a chart's
  second line takes the hue furthest from its first (out `--chart-2` against in, write `--chart-3`
  against read). A project's Runtime and a container's Usage tab take the same map and the same
  second lines, with processes in load's hue, because the operator asked that a container's
  metrics read the same as the host's: its network is the line the host's network is.
- **A reading's last hour in a deployment page's `StatTile` or an Overview reading line is `TileTrend`**
  (`sparkline.tsx`), the one shape for it: its slot's full width, 36px tall, rising once (§11 *arrived*). Nothing is drawn
  below two points, which is not yet a shape. **A series that never moves is a level line with no
  area under it**: at its level against a fixed `max`, through the middle on a scale of its own
  (where it has no level to sit at), on the floor when it is nothing at all. Until 0.9.0 a steady
  series drew nothing, which on an idle server left three of the database home's four activity
  lines with an empty slot, and against `max` it drew the area under the line, so a cache steady at
  99% was a grey block pinned to the top of the slot. Its colour is a series colour, never a status
  one: a failing share is `--chart-3`, because `--destructive` on a line says the line itself is an
  error (§3).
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
than assembling its own recharts tree, which is how the old Overview page ended up with three tooltip
formats and no way to compare a moment across four charts. Adding a measurement should mean naming a
series.

- `metric-chart.tsx` — `MetricChart` + the `Series` descriptor. The x-axis is **numeric over time**, not a
  category axis of pre-formatted labels: a category axis spaces every bucket equally, which lies whenever
  the record has a hole in it. It owns the shared crosshair, drag-to-zoom, event markers, thresholds and
  the one tooltip listing every series at the hovered instant. Click or Enter/Space pins a shared
  instant; Left/Right and Home/End inspect samples, Escape releases it, and pinned overlays show
  each chart's values without pointer movement changing the instant. The Metrics page adds sample
  controls and a journal History link for the surrounding two-minute window.
  The component is the chart's frame, in the page at its height from the first render; the recharts
  tree is `Plot` inside it, drawn once the chart is within 600px of the view, memoised, and held
  still while out of reach (`plot-held.ts`), so a page of charts pays for the ones on screen.
- `chart-panel.tsx` — the header/chart/legend shape and the empty state. A series with no numbers anywhere
  in the window is **dropped rather than drawn flat at zero**, which is what makes a kernel without PSI
  say so instead of reporting three healthy zeroes.
- `ChartPanel` keeps its title as a heading even when `titleHidden` is set. Only hide it when
  a nearby selector visibly names the chart, as on a phone with several traffic devices.
- `series-legend.tsx` — Min, Mean, Max and Now. Max reads the peak column where available so a
  spike survives averaging. For a recorded interval, pass `lastLabel="Last average"` to
  `ChartPanel`, as the interface and container traffic charts do. This names the final reading
  without changing the calculation. While a chart has a cursor, the last column becomes
  *At cursor* and shows the value at that instant. The legend tightens its gaps in a narrow
  column. When the series or enlarged text needs more room, the history scrolls with the latest
  reading pinned on the right. Only an overflowing legend takes a keyboard stop.
- `components/sparkline.tsx` (shared since 0.9.0) — a bare SVG path for a table cell, not recharts:
  forty containers would otherwise mount forty responsive containers and resize observers. It also
  exports `TileTrend`, the one shape a reading's last hour takes in a `StatTile`'s `trend` slot or at
  a `ReadingLine`'s end: the slot's full width, 36px, rising once. It draws nothing below two points;
  a steady series is a level line with no area. Its colour is a series colour, never a status one,
  so a failing share is `--chart-3`.
- `range-picker.tsx` — the window control (pan and zoom-out appear only once a window has been
  dragged).

`lib/metrics/crosshair.ts` holds the hovered instant **outside React**, for the reason the live buffer is:
a pointer crossing a chart fires continuously, and a context above the router would re-render the terminal
and the log tail on every mousemove. The value is a **timestamp**, not a row index — charts on a page do
not share a row array.

**A date is printed through a format built once**, on an axis and everywhere else. `toLocaleString`,
`toLocaleDateString` and `toLocaleTimeString` build a fresh `Intl.DateTimeFormat` on every call that
carries options (about 75 µs, against 2 µs to ask one that exists), and recharts asks for a label for
every candidate tick of every render: on Metrics that construction was the largest single cost of the
page while nobody touched it. `dateFormatter(options)` in `lib/format.ts` builds the format on first
use and keeps it, rebuilding only when the zone's offset moves under an open tab; the shapes several
modules print are exported beside it (`clockAt`, `minuteAt`, `dayAt`, `weekdayAt`, `dayMinuteAt`), and
`timestamp`, `clock`, `clockMinute`, `calendarDate` and `minuteSpan` go through the same. A shape one
module prints is declared at the top of that module. `eslint.config.mjs` refuses
`toLocale…String(undefined, { … })` on a date (`no-restricted-syntax`); a named locale with a zone
known only when it is drawn (a schedule's next run, read in the schedule's own zone) is left alone.
