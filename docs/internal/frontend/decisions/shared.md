# Decisions: Across the product

Why these pages look as they do. The stories were told in `design-system.md` §14 and §15 until 0.9.0
and are moved here verbatim, under a heading per page. They are history: a rule they state is in
[`../standard.md`](../standard.md) or the page it links to, and where a story and the standard
disagree, the standard wins.

## Names that no longer exist

Reference pages do not use these. They appear in the stories here and in the other files of this
folder, because that is when they existed.

| Name | What it was | Gone |
| --- | --- | --- |
| `StatusBadge` (removed), `ui/badge.tsx` (removed), `card.tsx` (removed) | the badge and the card primitives | the September 2026 unification pass |
| `SectionNav` (removed), `TabLink` (removed) | route-level tab strips | 0.6.7, when the rail began to drill into sections |
| `hooks/use-theme.tsx` (removed), `/appearance` (removed) | the light theme and its switch | when the product became one mode |
| `lib/docker-templates.ts` (removed), `create-container.tsx` (removed) | Docker's own create flow | 2026-09-12 and 2026-09-15; `/deploy/new` creates |
| `AccountCard` (removed) | System users' account card | 0.8.2, when the list became a table again and an account a page |
| `TopBar` (removed), `components/top-bar.tsx` (removed) | a top bar nothing rendered | 0.9.0, with the file moves |
| `command-search/keycaps.tsx` (removed) | the palette's copy of the shortcut renderer and key class | The palette, its preview and Remote Desktop use `components/keycaps.tsx` so keyboard hints agree with the launcher and help. |
| `StatLink` (removed) | a stat tile that was also a link | 0.9.0, when a `Link` around a `StatTile` took its place |
| `StatTile` (removed in 0.10.4), `StatGrid` (removed in 0.10.4), `StatButton` (removed in 0.10.4), `TileBand` (removed in 0.10.4) | a figure, a grid of figures, a shortcut to the log and the space for a trend | 0.10.4, when SSH and fail2ban adopted counted filters |
| `TileTrend` (removed in 0.10.4), `Sparkline` (removed in 0.10.4), `MinuteStrip` (removed in 0.10.4) | small plots embedded in readings and the unused deployment traffic strip | 0.10.4, when rows kept the figure and history stayed in full charts |
| `HostIdentity` (removed), `HostFact` (removed), `FactDot` (removed) | the identity line's old name, a fact with its product's glyph, and the dot between facts drawn as an item of its own | 0.9.1, with no caller left; `IdentityHeader`, `Fact` with `product`, and `FactLine` |
| `ShareBar` (removed) | a bar with the rows it shared out under it | after 0.8.5, for `BarReading` (§10) |
| `StandingBar` (removed) | a bar of standings with rows under it | after 0.8.5, for `BarReading` |
| `BarReading` (removed), `bar-reading-model.ts` (removed), `software-band.tsx` (removed), `pm2-band.tsx` (removed), `service-band.tsx` (removed) | a band's block: a head, one bar of parts, a readout line and a strip of marks, and the last bands drawn with it (Packages, PM2, Services, Metrics' memory, Network's traffic, IPAM and connection table) | 14 Dec 2026 (#722), after the operator's 30 Nov call to take it out of the product; a section head's count, the identity line's facts, a `ReadingLine` or a `RankList` |
| `container-table.tsx` (removed) | the Docker overview's table of every container | 0.8.7 |
| `stack-table.tsx` (removed) | a stack's containers as rows under it | 0.8.7, for a stack's own page |
| `posture-strip.tsx` (removed) | Security's strip of seven posture checks | 0.7.5, with the automatic findings |
| `SettingPicture` (removed), `LinkPicture` (removed), `ConnectPicture` (removed), `HubPicture` (removed), `AccessPicture` (removed), `SessionMap` (removed), `KeyMap` (removed), `SignInPath` (removed), `JobMap` (removed), `EnginePicture` (removed), `HomePicture` (removed), `ConsumerMark` (removed), `WiringLegend` (removed), `ReplicationPicture` (removed), `NowPicture` (removed), `DumpsPicture` (removed), `ArchivePathPicture` (removed), `GitHubAppPicture` (removed), `RuntimeMap` (removed), `AutomationWiring` (removed), `StrategyPicture` (removed), `ServerPicture` (removed), `WiringPicture` (removed), `NewAccountPicture` (removed), `RootPicture` (removed), `AccountWireMark` (removed), `GroupWireMark` (removed) | the wiring pictures pages opened on outside Network, Proxy and Alerts: a settings section's marks, the account's sessions and keys, a backup job, a database's readers and operations, the deploy section pages and settings, the first-run answer, a process's neighbours, the ways to root | 14 Dec 2026 (issue #721), when the operator took every diagram out but a project's Overview chain and the sign-in art; words, rows, facts and `Neighbours` say what they drew |
| `WireFlow` (removed), `WireLane` (removed), `WireLaneTitle` (removed), `WireMarks` (removed), `MoreTile` (removed) | the parts every hub-shaped and hand-laid wiring picture was drawn with, and their phone form | 0.9.22, once the Network and Proxy pages lost their pictures (#749) and nothing drew one; the project Overview's chain is laid with `WireNode`, `WireMark` and `AnimatedBeam` alone |
| `WireLink` (removed), `WireLabel` (removed), `UpdateWire` (removed) | a mark that was a link and a caption along a line, for the pictures that went; and the update notice's and dialog's line with a pulse between the installed and the newest version | 0.9.22 (#746): nothing called the first two, and the two versions are said in words, "0.9.21 to 0.9.22" |
| `CommandDialog` (removed in 0.10.4), `CommandShortcut` (removed in 0.10.4), `SidebarInput` (removed in 0.10.4), `SidebarSeparator` (removed in 0.10.4), `SidebarGroupAction` (removed in 0.10.4), `SidebarMenuAction` (removed in 0.10.4), `SidebarMenuBadge` (removed in 0.10.4), `SidebarMenuSkeleton` (removed in 0.10.4), `SidebarMenuSub` (removed in 0.10.4), `SidebarMenuSubItem` (removed in 0.10.4), `SidebarMenuSubButton` (removed in 0.10.4), `tabsListVariants` (removed in 0.10.4) | parts of the base controls that no page drew | 0.10.4, with the glass controls and the floating sidebar. `PaletteModal` and `Keycaps` do the first two, and every switcher has one track |

## Plain panels by default (28 Dec 2026)

Every panel that needs an edge now asks for `framed`. The inventory included conditional
frames around tables and responsive layouts, focus attributes spread onto database panels
and pointer and focus handlers on Timers. These props stay with the same section. Chart
panels always drew a plain section, including their empty state. Removing the forwarding
prop leaves the plot's remount on first data intact. Header, well and loading options
belong to their own components.

## Which unused component exports to keep (28 Dec 2026)

The route inventory at `f9c32b5d06cb` found 43 exports without a path from a known entry.
That alone cannot settle a retirement. We checked named imports and aliases, re-exports,
component values, namespace and dynamic imports, examples, tests and the [catalogue](../components/README.md).
The frontend is a private app with no package export map. The catalogue is still a contract
for the people who build its pages.

### Feature exports removed

These seven renderers had no consumer, catalogue entry or external contract. Names below
are scoped to the module under `components/`. The `retired-name` rule checks that module,
so a live name in another feature stays available.

| Export | Module | What still does the work |
| --- | --- | --- |
| `DestinationGlyph` (removed) | `backups/marks.tsx` | The job card, editor and detail use the destination product on a fact. The destination type, grouping and job and resource marks stay. |
| `PortLink` (removed) | `docker/shared.tsx` | The exposure controls own the port scope, link destination, title, local and remote loopback handling and sharing. The inventory press handler stays. |
| `ListBody` (removed) | `github/repo/shared.tsx` | Repository views handle their loading, empty, retained and retry states beside their own rows. The Redis key rail has a different, local list body. |
| `LineList` (removed) | `security/line-list.tsx` | Jail and block views use tables. Config keeps its own list of what uninstall keeps and removes. |
| `LineRow` (removed) | `security/line-list.tsx` | The table row class still lays out the address and menu at large text sizes. No page uses the former list grid. |
| `LineCell` (removed) | `security/line-list.tsx` | The table gutter and the single-address renderer still handle narrow rows. The grid's private width rules, including its unused exported class `WIDE_GONE`, went with the last cell. |
| `ProcessList` (removed) | `security/marks.tsx` | The peer-program renderer had no caller. The process model, the backend tests for it and the live jail and address marks are separate. |

### Shared and base exports kept

The 25 names below remain available. Eleven more were kept on this list until 0.10.4, when the glass
controls and the floating sidebar were built and nothing drew them (*Names that no longer exist*). The base families let a caller compose a trigger,
content, a slot or an indicator without reaching into the underlying library. Retiring one
requires a separate review and the [shared retirement steps](../contributing-a-component.md#how-it-is-retired).

| Export | Module | Contract kept |
| --- | --- | --- |
| `AddressLine` | `address.tsx` | Show several device addresses, prefer global ones, fall back to local ones and count the rest. Security renders a single address or range separately. |
| `Command` | `icons.tsx` | The Icons catalogue names this glyph explicitly. It shares art with Terminal but has its own public name. The command palette's root is a different component. |
| `LandedFigures` | `live-figure.tsx` | The readings guide documents this provider for swapping figures without counting up from zero again. |
| `AvatarBadge` | `ui/avatar.tsx` | Place a badge on a single avatar. |
| `AvatarGroup` | `ui/avatar.tsx` | Arrange overlapping avatars as a group. |
| `AvatarGroupCount` | `ui/avatar.tsx` | Size the remaining count with the group. |
| `ChartTooltip` | `ui/chart.tsx` | Expose the chart library's tooltip root. |
| `ChartTooltipContent` | `ui/chart.tsx` | Read the series configuration to format labels, values and indicators. |
| `ChartLegend` | `ui/chart.tsx` | Expose the library's legend placement and payload. |
| `ChartLegendContent` | `ui/chart.tsx` | Draw configured series labels and marks from that payload. |
| `ContextMenuGroup` | `ui/context-menu.tsx` | Group related context actions. |
| `ContextMenuPortal` | `ui/context-menu.tsx` | Choose a portal container for context content. |
| `ContextMenuRadioGroup` | `ui/context-menu.tsx` | Own the selected value for mutually exclusive choices. |
| `ContextMenuCheckboxItem` | `ui/context-menu.tsx` | Toggle an independent item with its indicator. The menu wording test recognises this slot. |
| `ContextMenuRadioItem` | `ui/context-menu.tsx` | Render one choice and its selection indicator. The menu wording test recognises it too. |
| `DialogTrigger` | `ui/dialog.tsx` | Give the primitive a focus-return target. State-opened dialogs handle focus separately. |
| `DialogFooter` | `ui/dialog.tsx` | Stack actions on a phone and support the optional close action. |
| `DropdownMenuPortal` | `ui/dropdown-menu.tsx` | Mount dropdown content in a chosen container. |
| `DropdownMenuGroup` | `ui/dropdown-menu.tsx` | Keep a group of dropdown actions together. |
| `Separator` | `ui/separator.tsx` | Draw a hairline with the right orientation for a screen reader. |
| `SheetTrigger` | `ui/sheet.tsx` | Open the sheet from a trigger that can receive focus again. |
| `SheetClose` | `ui/sheet.tsx` | Let a sheet action close its own primitive. |
| `SheetFooter` | `ui/sheet.tsx` | Place actions at the foot of the sheet. |
| `TableFooter` | `ui/table.tsx` | Keep semantic footer rows for totals. |
| `TableCaption` | `ui/table.tsx` | Give the table a native caption. |

## Attention sections removed (0.7.5)

Since 0.7.5, automatic Attention/Needs attention sections, recommendation comparisons, Advisor and
navigation attention marks have been removed. Historical layout examples
below describe the earlier pages; their attention blocks are no longer part of those page passes.
Requested diagnostic reports and operational validation remain.

## The last rows of tiles (14 Dec 2026, #724)

Issue #724 found pages still carrying rows of `StatTile`s after §15 pass 2 said a reading page
had none. The Security day counts, approved on 13 Dec 2026 (#717), were the one exception
at the time.

- **Metrics.** The five readings are `ReadingLine`s in the Overview's words and hues ("38.0% busy",
  "12 GB free", "0.42, 0.11 a core", "1.2 MB/s in", the disks' rate with how busy they are), each
  with the window on screen at its end, a `ReadingLevel` meter where there is no trend yet, and on
  a recorded range the delta against the window before at the end of its detail. A server with a
  GPU adds a sixth line (`GraphicsReading`). The project Runtime's five, which the operator asked to
  read as Metrics does, moved with it.
- **A container's Overview.** Its four readings are the lines its Usage tab already drew (#696 took
  that tab's five tiles out); #696's Overview kept tiles without the operator asking for them.
- **A Docker network's Traffic.** In and out are lines led by their key dot and word, not a glyph
  mark: the network page's own decision of 10 Dec 2026 took its glyph-marked reading lines out with
  its picture. The address count is a line with its meter at the end.
- **A process's Overview.** CPU, memory, disk, network and open files are lines; GPU memory leads
  the Memory line's detail, and Open files ends on its meter against the limit.
- **A log's Insights.** The summary became reading lines. Errors and warnings kept their
  filters. Laying the button over the reading in `PressedLine` (removed in 0.10.4) also
  fixed the two label-in-name failures reported by axe.
- **A run's Railpack step** is one sentence: the release pinned by digest, the provider and where it
  came from, the packages resolved, the plan written or refused.
- **A cron job's and a timer's pages** say Next run, This week, Last run and Took as lines.
- **A service's Limits and security** says its exposure, what would lower it, what is in place and
  who it runs as in two sentences over the settings list.

## Readings, shortcuts and fields (0.10.4)

SSH and fail2ban were the last pages with a grid of figures. Each count opens the lines
behind it, so it now sits on a `FilterChip` as a `ChipCount`. This retired the Security
exception to the `stat-grid` lint check. The chips lost their edges on 31 Dec 2026, since four
boxed counts in a grid still read as tiles ([Security](proxy-security.md)).

Log Insights and `LensReadingLine` now pass `pressed` to `ReadingLine`. One button names
the filter and reports its state. Hover used to cover the selection, and forced colours
removed its fill. A selected reading keeps its fill under the pointer and has an inset
outline in forced colours, leaving the outer ring for keyboard focus.

The operator also asked to remove tiny line and area charts inside rows. Earlier stories
record when pages added them. A `ReadingLine` now keeps its value, unit and detail, with a
`meter` for a measured share where useful. The `trend` prop is gone. Full charts, event
timelines and capacity meters remain. A reading can still need history to report a peak,
a comparison or the last recorded value.

`Input`, `InputGroup` and `Textarea` share `fieldSurface`, including the stronger hover edge.

## Liquid Glass (31 Dec 2026, 0.10.4)

The owner asked for "a truly premium, modern liquid glass look and feel" and approved it from pictures of
a desktop page and a phone page. The decisions are in [`../standard.md`](../standard.md), and what the
material is made of is in [`../foundations/surfaces.md`](../foundations/surfaces.md). What it ended:

- **The inset sheet.** Pages stood on a sheet with a border and a corner inside a darker window. The
  window is one ground now and the sidebar floats over it.
- **Edges round groups.** Panels, tables and cards told themselves apart by a hairline. They are opaque
  fills now. A card you take used to light its whole edge under the pointer and now steps its fill up.
- **The tinted head and foot** of a pane, a dialog and a table.
- **Mono for names.** Hosts, paths, ports and versions were set in the code font. Only code is now.
- **Capitals and small type.** Labels were small capitals, and hints 12px. Labels are sentence case, and
  every text size went up to Apple's.
- **Two bars on a phone.** The strip at the top became the page's title. The bar that swaps a page's panes
  moved under it, because the foot belongs to the product's tab bar.
