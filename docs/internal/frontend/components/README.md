# Components

The catalogue: every shared export, so a page can find what to use in five minutes. Shared means
`components/*.tsx`, `components/ui/`, `components/wire/`, `components/settings/`,
`components/shell/` and `hooks/`; a component of one area (`components/docker/`, …) is that area's
and is found from [`../features/`](../features/). A few exports outside those folders have rows
too: the ones another area is meant to reuse (`account/one-time-code.tsx`,
`onboarding/purpose-card.tsx`, `lib/password.ts`), and the area copies a shared export
replaced, as deprecated rows. Each family's own page carries the detail:
anatomy, when to use it and when not, props, states, the phone and accessibility.

How to read it:

- **One row per export**, except where several are the parts of one thing: a Radix primitive's
  parts, a model file's helpers, a component and its run (`RowList`, `Row`). Those share a row and
  every name in its first cell is an export. A file's exported types sit in the row of what they
  describe, marked *(type)*. The icons are listed under the table.
- **Status** is where the export stands. *keep*: use it. *deprecated (use X)*: still exported so
  its callers keep working, and deleted once they have moved; a new page takes X. *retired*: gone;
  the row says what does its job. *new (…)*: written ahead of the change that adds it, and the
  only status besides *retired* whose names need not be exports yet; it becomes *keep* when the
  change lands.
- `src/docs-catalogue.test.js` fails when a shared export has no row, when a row names something
  that is not an export, and when any page here names a component the code does not have. Its
  baseline (`src/docs-catalogue.baseline.json`) is empty and stays empty. It also fails when a page
  says a lint id is "coming" that `eslint-rules/` already defines, names one after "lint" that it
  does not, or when [`standard.md`](../standard.md)'s list of what the linter refuses misses one.

Looking for a shape rather than a name? Start from the families below, or from the recipe for the
page you are building ([`../recipes/`](../recipes/README.md)).

## Catalogue

| Export | Family | File | One line | Status |
| --- | --- | --- | --- | --- |
| `COMMAND_ROW` | [Page header](page-header.md) | `components/identity-header.tsx` | The class list of an identity line's command row on a phone, for a page that draws the line itself. | new |
| `IdentityHeader` | [Page header](page-header.md) | `components/identity-header.tsx` | The identity line: a mark, the title, its state and a line of facts, with a `loading` form that stands at the loaded shape. | keep |
| `platformName` | [Page header](page-header.md) | `components/identity-header.tsx` | The distribution as its own name spells it, for an identity line. | keep |
| `PageContext` | [Page header](page-header.md) | `components/page.tsx` | A page's accessible name, its way back (`back={{href, label}}`), the walk and the help, with no visual title; a thing's verbs are on its identity line. | keep |
| `BackLink`, `Back` (type) | [Page header](page-header.md) | `components/page.tsx` | The one way back to the list a page sits under ("← Containers"), drawn by `PageContext back`, `FlowHeader`, `DetailPage` and, outside them, on its own. | keep |
| `IdentityVerbs` | [Page header](page-header.md) | `components/identity-header.tsx` | Splits a thing's verbs into its identity line's one command (its `short` word where given) and the `⋯` menu after it: `{...IdentityVerbs({ verbs, name })}`. | keep |
| `NAMES_PAGE` | [Page header](page-header.md) | `components/names-page.ts` | What a line of a page's own that names the page is given (`<div {...NAMES_PAGE}>`), so that a phone does not draw the title over it. `IdentityHeader`, `WorkbenchHeader` and `MissingPage` have it. | keep |
| `DetailList`, `Detail` | [Facts lines](values-facts.md) | `components/detail-list.tsx` | Label and value pairs in a stacked list; `ruled` draws a rule between pairs, `labelWidth` sets the label column and `size` the type. | keep |
| `FactLine`, `Fact`, `facts`, `hasFacts` | [Facts lines](values-facts.md) | `components/fact-line.tsx` | A line of facts with the dot between them drawn once, in the faint ink; `facts` makes one from data, and `hasFacts` says whether children are written as facts. | keep |
| `FactsLine` | [Facts lines](values-facts.md) | `components/settings/facts-line.tsx` | A settings section's facts line, with the paragraph it used to print behind a mark. | keep |
| `SectionLink` | [Section head](section-head.md) | `components/section-link.tsx` | The way on to the page a block stands for, at the end of its head. | keep |
| `Section` | [Section head](section-head.md) | `components/section.tsx` | A titled group of blocks inside a page: the title and content. | keep |
| `Page`, `PAGE_FOOT` | [Surfaces](surfaces.md) | `components/page.tsx` | The frame every page renders into: one measure, gutter and rhythm; `fill` for a page whose content is the viewport. | keep |
| `FRAME_FOOT` | [Surfaces](surfaces.md) | `components/page.tsx` | The room a held page leaves for a phone's tab bar. | new (0.10.4, the shell) |
| `WORKBENCH_WAITING` | [Workbench](workbench.md) | `components/page.tsx` | A workbench page's loading state, as the class list of a `LoadingPanel plain`: the surface's ground with rows, no group against the window's edge. | keep |
| `InSection` | [Section head](section-head.md) | `components/panel.tsx` | Tells the heads inside it that they are one rank down. `Section` draws it; a page that builds a section by hand wraps its body in it. | new |
| `Panel`, `PanelHeader`, `PanelToolbar`, `PanelBody`, `PanelFooter` | [Surfaces](surfaces.md) | `components/panel.tsx` | A block of content under its title. `framed` makes it a group: a step of fill, no edge, its head inside. `PanelHeader` takes a `count`, a heading `level` and a `link` slot. | keep |
| `GROUP`, `InGroup`, `useGrouped`, `PANE_SUNKEN` | [Surfaces](surfaces.md) | `components/panel.tsx` | The class of a group, a way to tell what stands in one that it does, the hook that reads it, and the darker ground of a pane that holds code or output. | new (0.10.4, the groups) |
| `Pane`, `PaneHeader`, `PaneFooter` | [Surfaces](surfaces.md) | `components/panel.tsx` | A working region of a page (a rail, a tree, a console) with its own scrolling, one opaque group. Its head and foot are text and controls on the same fill. | keep |
| `PaneSection` | [Surfaces](surfaces.md) | `components/panel.tsx` | A section inside a pane under a small muted head, parted from the next by space. | keep |
| `Well` | [Surfaces](surfaces.md) | `components/panel.tsx` | A darker fill inside a group, for code, output or a value set apart. No edge. | keep |
| `Group` | [Surfaces](surfaces.md) | `components/panel.tsx` | A quiet fill round fields that belong together inside a body. | keep |
| `Separator` | [Surfaces](surfaces.md) | `components/ui/separator.tsx` | A hairline between two things. | keep |
| `SearchInput` | [Search and toolbar](search-toolbar.md) | `components/search-input.tsx` | The one filter box: 44px and its own line on a phone; with a deferred apply (`onApply`) and a clear. | keep |
| `SearchInputSkeleton` | [Search and toolbar](search-toolbar.md) | `components/search-input.tsx` | The search box's bone at the box's own size. | keep |
| `Toolbar` | [Search and toolbar](search-toolbar.md) | `components/toolbar.tsx` | A row of filters and actions standing on its own, outside a panel. | keep |
| `ListToolbar` | [Search and toolbar](search-toolbar.md) | `components/toolbar.tsx` | A list's search, sort, actions and chips in one order with one phone layout. | keep |
| `useDeferredSearch`, `receiveApplied` | [Search and toolbar](search-toolbar.md) | `hooks/use-deferred-search.ts` | Applies a typed search after a pause, without echoing the applied value back, and holds it while an input method composes; `receiveApplied` is the echo guard as a pure step. | keep |
| `FindingList`, `FindingAction` (type), `Finding` (type) | [List row](list-row.md) | `components/finding-list.tsx` | Results of a diagnostic tool: the problem, its consequence and the next step, the evidence in a popover off the title (rows never grow). | keep |
| `RowLink` | [List row](list-row.md) | `components/row-link.tsx` | A table cell's primary column as the row's way into its detail page. | keep |
| `RowList`, `Row` | [List row](list-row.md) | `components/row-list.tsx` | The list of rows you read: a mark, a title, a second line and the right edge, one height in every state. | keep |
| `rowChosen` | [List row](list-row.md) | `components/row-list.tsx` | The rounded fill of a chosen row in any list, and the quiet ink that reads on it. | new (0.10.4, the groups) |
| `Neighbours`, `NeighbourNode` (type), `NeighbourLane` (type) | [List row](list-row.md) | `components/neighbours.tsx` | What stands on either side of a thing, as two `RowList`s side by side under one `Section`: a process's supervisor and what it started, a package's needs and what it gives. Each row says what it is to the subject. | new (0.9.22) |
| `ROW_BLEED` | [List row](list-row.md) | `components/row-list.tsx` | The bleed a row takes inside a plain panel, for a list laid out by hand. | keep |
| `RowsSkeleton` | [List row](list-row.md) | `components/row-list.tsx` | Rows that have not arrived, at a `Row`'s own pitch, so a list is as tall loading as loaded. | keep |
| `TABLE_BLEED` | [List row](list-row.md) | `components/row-list.tsx` | The bleed a table takes inside a plain panel, so its first column starts on the panel title's edge. | keep |
| `useComparisonTable` | [Tables](table.md) | `hooks/use-comparison-table.ts` | Whether a mounted pane has enough room in rem for all comparison columns, including after text enlargement. | keep |
| `useColumnWidth`, `useColumnRoom`, `useTextScale` | [List row](list-row.md) | `hooks/use-column-width.ts` | Measure the available width, the width and text scale together, or just the text scale for a surface that measures its own width. | keep |
| `ChoiceList`, `ChoiceRow` | [Card row](card-row.md) | `components/choice-row.tsx` | The card row you take: a project to enter, a site to open. A fill of its own that steps up under the pointer, and no arrow (the standard's *No arrow on a card*). | keep |
| `PickSurface` | [Card row](card-row.md) | `components/pick-surface.tsx` | The one face of a thing you pick or open: its fill, its step up under the pointer and its blue edge when chosen. | new (0.10.4, the groups) |
| `GroupRule` | [Card row](card-row.md) | `components/choice-row.tsx` | What the next run of cards is and how many, as a rule over them. | keep |
| `ChoiceListSkeleton` | [Card row](card-row.md) | `components/choice-row.tsx` | Card rows that have not arrived, at the card's own box. | keep |
| `useChoicePress` | [Card row](card-row.md) | `components/choice-row.tsx` | A card skips inner controls and text selection and opens a new tab on a modified click. Rows use the same rule from `lib/choice-press.ts`. | keep |
| `CHOICE_ROW_BOX` | [Card row](card-row.md) | `components/choice-row.tsx` | A `ChoiceRow`'s box, shared with its skeleton so both are 58px. | keep |
| `ChoiceGrid`, `ChoiceField`, `ChoiceCard`, `ChoiceCardTitle`, `ChoiceCardHint`, `choiceStep` | [Choice card](choice-card.md) | `components/choice-card.tsx` | A block you pick one of, in a grid of choices; `choiceStep` is where a bare key moves a single choice. | keep |
| `ChoiceMark` | [Choice card](choice-card.md) | `components/choice-card.tsx` | The tick of the choice that was made. | new (0.10.4, the groups) |
| `ProductCard` | [Choice card](choice-card.md) | `components/choice-card.tsx` | One product as a picker of products draws it: its logo, name and a line. | keep |
| `PurposeCard`, `ExperimentalMark` | [Choice card](choice-card.md) | `components/onboarding/purpose-card.tsx` | One purpose the server is for, as a card pressed to take or leave it, and what an experimental one says on it. | keep |
| `FleetCardSurface` | [Card row](card-row.md#fleet-cards) | `components/fleet-card-surface.tsx` | The shared press and busy state of a project or database card. | keep |
| `OpenCard` | [Card row](card-row.md) | `components/open-card.tsx` | A shelf card with a link for a destination or a button for an action. | keep |
| `DetailPage`, `useDetailTab`, `DETAIL_VIEW_SCROLL` | [Rail](rail.md) | `components/detail-page.tsx` | One full-width item, its way back, workspace commands and addressable views. | keep |
| `BackLink` | [Page header](page-header.md) | `components/detail-page.tsx` | The re-export where a copy was drawn; `BackLink` from `components/page.tsx` is the one. | retired (0.9.0) |
| `Rail`, `RailColumn`, `RailRow`, `RailName`, `RailLine`, `RailAction`, `RailNote`, `RailGhosts` | [Rail](rail.md) | `components/rail.tsx` | A source catalogue beside its form, with accessible two-line rows also used for file history. | keep |
| `railRowClass`, `railInk` | [Rail](rail.md) | `components/rail.tsx` | A rail row's one 48px class, and a reading's tone as its ink, for a row drawn by hand. | keep |
| `DockerRail`, `DockerRailRow` | [Rail](rail.md) | `components/docker/item-rail.tsx` | The Docker item pages' rail; `Rail` and `RailRow` draw it. | retired (0.9.0) |
| `DetailShell`, `DetailRail`, `RailRow`, `steps` | [Rail](rail.md) | `components/network/traffic/detail-shell.tsx` | The network detail pages now use `DetailPage`. | retired (0.9.0) |
| `FilterChoices` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/filter-choices.tsx` | One filter at a time. The same choices appear as chips on a desk and a counted menu on a phone. | keep |
| `FilterChip`, `ChipStrip`, `ChipCount`, `CHIP_HELD` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/chips.tsx` | A filter, a strip of chips that scrolls on a phone, a count beside a label, and the look of a chip held by something else. | keep |
| `Segments`, `SegmentOption` (type), `SegmentsSize` (type) | [Tabs, chips, segments](tabs-chips-segments.md) | `components/segments.tsx` | One choice from a fixed set of short labels, usually two to five. | keep |
| `segmentDestination`, `segmentTabStop` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/segments-model.ts` | Choose the next enabled option and the group's single tab stop. | keep |
| `ViewControl` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/tabs.tsx` | The view face around a link or a control with its own keyboard handling. | keep |
| `ViewTabs`, `PageViewLinks`, `TabView` (type) | [Tabs, chips, segments](tabs-chips-segments.md) | `components/tabs.tsx` | In-page choices with counts and status, or links between routes. Both use a vertical list or view picker. | keep |
| `PageViewsWaiting`, `PageViewContext`, `usePageViewLayout` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/page-views.tsx` | The space for local views, measured on their container and reserved during loading. | keep |
| `DetailWorkspace`, `useDetailRefresh` | [Tabs, chips, segments](tabs-chips-segments.md#detailworkspace) | `components/detail-workspace.tsx` | A resource workspace with refresh shortcuts that follow the active detail. | keep |
| `DetailFrame`, `DetailHead`, `DETAIL_SCROLL`, `READING_SCROLL`, `READING`, `WORKBENCH_PANE`, `WORKBENCH_GROUP` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/detail-frame.tsx` | The shared resource header, scrolling panels, gutters and Focus for Docker, virtual machines and GitHub. An intrusion jail also uses the header. | keep |
| `CompactViews` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/tabs.tsx` | The account preference for a shorter list of tabs. |
| `ViewTabList` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/tabs.tsx` | The strip alone, inside a `Tabs` the caller holds, whose `TabsContent` are the panels. | keep |
| `useEdgeFade` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/tabs.tsx` | The strip's sideways scroll for any row of presses: the edge shaded where it runs on, a focused press scrolled clear. The Shell's keys use it. | keep |
| `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`, `LoneView` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/ui/tabs.tsx` | Radix tabs. `TabsList` is the capsule track with a sliding fill inside a form, and a page's views are `ViewTabs`. `LoneView` is how `ViewTabs` with `hideWhenSingle` tells its one panel that it is no tab panel. | keep (under `ViewTabs`) |
| `tabsListVariants` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/ui/tabs.tsx` | The track's class variants. Every switcher takes the one track now. | retired (0.10.4) |
| `trackClasses`, `useChosenFace` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/ui/chosen-face.tsx` | The one capsule track behind every switcher, and the lighter fill that slides to the chosen part. | new (0.10.4, the controls) |
| `ToggleGroup`, `ToggleGroupItem` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/ui/toggle-group.tsx` | Use `Segments` for a single choice. Independent toggles can share a group. | keep (multiple choices, `Segments` and documented exceptions) |
| `Toggle`, `toggleVariants` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/ui/toggle.tsx` | A Radix toggle; a single choice is a `Segments`. | keep |
| `WindowPicker` | [Tabs, chips, segments](tabs-chips-segments.md) | `components/window-picker.tsx` | The time window over a chart, on `Segments`. | keep |
| `useViewTab`, `pickView`, `viewSearch`, `ViewTabOptions` (type) | [Tabs, chips, segments](tabs-chips-segments.md) | `hooks/use-view-tab.ts` | The view a page shows, held in `?tab=`; `pickView` and `viewSearch` are its rules as pure steps. | keep |
| `Bone` | [States](states.md) | `components/bone.tsx` | A bone in a line of words that keeps the height the words will give it. | keep |
| `Spinner` | [States](states.md) | `components/loading.tsx` | A small turning mark for a wait too short for a skeleton. | keep |
| `LoadingRows`, `LoadingPanel` | [States](states.md) | `components/loading.tsx` | Skeleton rows for a list whose shape is not known yet, and a panel's skeleton at the panel's height. | keep |
| `SkeletonOf` | [States](states.md) | `components/loading.tsx` | The room of a form that is coming, taken from the form itself: laid out unseen and out of reach, with bones over it. | new (0.10.4, instant pages) |
| `Hold`, `HOLD_AT_MOST_MS` | [States](states.md) | `components/loading.tsx` | Keeps what is under a block off the page until the read above it answers, so nothing moves. | keep |
| `nearestPage`, `NearestPage` (type) | [States](states.md) | `components/missing-page-model.ts` | The not-found page's nearest page: the section's own page the address starts with, where the role reaches it. It carries the section's name, or the page's own where the landing page is a list with a name (`/deploy` is Projects). | keep |
| `MissingPage` | [States](states.md) | `components/missing-page.tsx` | An unknown path, shown whole, with links to the nearest page and the Overview. | keep |
| `noSystemd`, `moduleOff`, `missingFromError`, `absentFromError`, `unreadLine`, `saysDockerUnreachable`, `logKindMissing`, `SYSTEMD_RUN_DIR`, `SYSTEMD_MOUNT`, `MissingStep` (type), `Missing` (type), `MissingReason` (type), `SystemdReader` (type), `Refusal` (type), `MissingLineWords` (type) | [States](states.md) | `components/missing-thing-model.ts` | The words of every absence, so a missing systemd or a module switched off reads the same everywhere. | keep |
| `MissingThing`, `MissingScreen`, `MissingOrError`, `MissingLine`, `MissingGain` (type) | [States](states.md) | `components/missing-thing.tsx` | A thing that is not there, drawn as itself with the next step; whole, from a model, from an error, or as one line. | keep |
| `PageState` | [States](states.md) | `components/page.tsx` | A page that has not got its data yet, or cannot get it, in the shell's frame. | keep |
| `InstallHandoff`, `InstallFollowUp`, `HandoffPhases`, `usePackageKnown`, `PackageKnown` (type) | [States](states.md) | `components/install-handoff.tsx` | A section whose tool is not installed: what it would do, drawn through `MissingThing`, its install streaming under the button, and the phases after. | keep |
| `Stale`, `agoFrom` | [States](states.md) | `components/stale.tsx` | A reading that stopped updating: a mark beside it or a strip with Try again; `agoFrom` says how long ago. | keep |
| `ReadAgo` | [States](states.md) | `components/stale.tsx` | How long ago something was read, counted on by itself, with the moment for a screen reader. | new (0.10.4, instant pages) |
| `StaleNotice` | [States](states.md) | `components/stale.tsx` | The last good reading's age and a refresh, over a page whose read now fails. | keep |
| `StandaloneState`, `RenderFailure`, `RENDER_FAILURE_TITLE`, `RenderDiagnostic`, `RenderRetry` | [States](states.md) | `components/standalone-state.tsx` | A whole window without the shell, a render error drawn in it, and that error's title, message and retry for the page that keeps the shell. | keep |
| `EmptyState` | [States](states.md) | `components/state.tsx` | An empty list, drawn as what it would hold, with the next step. | keep |
| `EmptyNote` | [States](states.md) | `components/state.tsx` | "Nothing here" inside something already: a rail, a filtered body; takes an `action` and `dense`. | keep |
| `ErrorState` | [States](states.md) | `components/state.tsx` | A failed read, said calmly when it is an absence; `what` names the thing, `every` the cadence, and the retry shows it is pending. | keep |
| `ServerEvidence` | [States](states.md) | `components/server-evidence.tsx` | The server's own text behind a disclosure, with a bounded, keyboard-scrollable body. | keep |
| `Notice` | [States](states.md) | `components/state.tsx` | An inline fact with an optional explanation and action. | keep |
| `MessageMark` | [States](states.md) | `components/message-mark.tsx` | The shape and colour shared by notices, errors, inline results and toasts. | keep |
| `NeedsAdmin`, `needsVerb` | [States](states.md) | `components/state.tsx` | The closed door under a page's identity line for a page only an administrator opens. | keep |
| `Sweep`, `SWEEP_STILL` | [States](states.md) | `components/loading.tsx` | The one indeterminate bar: a third of a track sweeping across, and the one way it holds still. | keep |
| `Skeleton` | [States](states.md) | `components/ui/skeleton.tsx` | The one skeleton fill. | keep |
| `RunStrip`, `OutcomeStrip`, `OUTCOME_FILL`, `OutcomeTone` (type), `Outcome` (type) | [Status and tags](status-tag.md) | `components/outcome-strip.tsx` | The last few attempts at something as a square each in how it ended, oldest first. | keep |
| `StateMark`, `StateCorner` | [Status and tags](status-tag.md) | `components/product-logo.tsx` | A product's tile with its status dot in the corner, on one size ladder. | keep |
| `Status`, `DotTone` (type), `Verdict` (type) | [Status and tags](status-tag.md) | `components/status-dot.tsx` | The one live-state indicator: a coloured dot and its word. | keep |
| `VerdictButton` | [Status and tags](status-tag.md) | `components/verdict-button.tsx` | An identity line's status that opens the rows it counts. Pass `pressed` for a reversible filter. | keep |
| `PendingStatus` | [Status and tags](status-tag.md#pendingstatus) | `components/pending-status.tsx` | The current action while the row or header waits for its new state. | keep |
| `StatusDot`, `CornerSize` (type) | [Status and tags](status-tag.md) | `components/status-dot.tsx` | The dot alone, for a place that already says the state; `corner` sets it in a mark's corner. | keep |
| `StatusWords` | [Status and tags](status-tag.md) | `components/status-dot.tsx` | A state in words in a polite live region that is not drawn, for a header or a console whose state is not a `Status`. | keep |
| `toneFor`, `DOT_COLOR` | [Status and tags](status-tag.md) | `components/status-dot.tsx` | Maps docker, systemd and pm2 states onto one tone, and each tone's fill as a colour; re-exported from `tone.ts`. | keep |
| `Tag` | [Status and tags](status-tag.md) | `components/tag.tsx` | A fixed property of a row, in sentence case on a quiet fill; `hue` colours its words. | keep |
| `Tone` | [Status and tags](status-tag.md) | `components/tone.ts` | The four signal tones (default, success, warning, danger) a coloured state is said in. | keep |
| `DotTone` (type), `Verdict` (type), `OutcomeTone` (type), `toneFor`, `DOT_TONE`, `DOT_COLOR`, `TEXT_TONE`, `ICON_TONE`, `TONE_DOT`, `VERDICT_TONE`, `OUTCOME_FILL` | [Status and tags](status-tag.md) | `components/tone.ts` | Every state's dot, word, icon and outcome colour, and the maps between tones and states, in one file; `status-dot.tsx` and `outcome-strip.tsx` re-export theirs. | keep |
| `StateTile` | [Status and tags](status-tag.md) | `components/network/diagnostic-marks.tsx` | A network tile with its state in the corner; `StateMark` in `product-logo.tsx` is it. | retired (0.9.0) |
| `Ago` | [Values](values.md) | `components/ago.tsx` | A relative time that keeps itself current ("checked 4 min ago"). | keep |
| `ClientMark`, `BadgedLogo` | [Values](values.md) | `components/client-mark.tsx` | What signed a session in as the product it is, and a tile with a second product in its corner. | keep |
| `NetworkFact`, `NETWORK_GLYPH` | [Values](values.md) | `components/client-mark.tsx` | Where an address is (the tailnet drawn as Tailscale) and the address itself. | keep |
| `CodeBlock`, `CodeLines`, `gutterCh` | [Values](values.md) | `components/code.tsx` | Text kept as it was written, in a recessed block with its name, line count and copy; numbered lines in the faint gutter; and the gutter's width in `ch`, as wide as the last number. | keep |
| `CODE`, `ShellWords`, `shellWordHue`, `JsonCode` | [Values](values.md) | `components/code.tsx` | The one code palette (the `--tag-*` rung, none of the status hues), a command and a record coloured in it, and the hue of one word of a command. | keep |
| `DOCKERFILE_HUE`, `dockerfileLines`, `tokenDockerfile`, `DockerfilePieces` | [Values](values.md) | `components/code.tsx` | A Dockerfile as lines of pieces (the one tokeniser, which keeps a continued line in its instruction), and a line's pieces drawn in the code palette. | keep |
| `Digest` | [Values](values.md) | `components/code.tsx` | An image or content digest as twelve hex characters in mono, the whole of it on hover and a press away. | keep |
| `Cidr`, `cidrText`, `AddressLine` | [Values](values.md) | `components/address.tsx` | An address in CIDR form with its prefix in the port hue (a host route's prefix left off: /32 for IPv4, /128 for IPv6; an IPv6 /32 is a network and keeps it), the same words as text for a control's name (WCAG 2.5.3), and a device's addresses on one line, global ones first. | keep |
| `Cidr`, `AddressLine` | [Values](values.md) | `components/network/address.tsx` | The re-export from where they were written; they live in `components/address.tsx`. | retired (0.9.0) |
| `DiffView`, `DIFF_WASH` | [Values](values.md) | `components/diff-view.tsx` | A unified diff in git's colours, the one renderer for the git page, the terminal's companion and the editor's review; `lineNumbers` adds the two gutters, `selection` ticks lines to stage. `DIFF_WASH` is the faint wash behind an added or a removed line, for anything else that shows a change as a diff does (a release's changed settings). | keep |
| `FileIcon`, `FolderIcon`, `fileKind`, `folderKind`, `kindOfEntry`, `FileKind` (type) | [Values](values.md) | `components/file-icon.tsx` | A file or a folder drawn as what it is: the icon for one entry, a folder alone, and the kind a name reads as (the whole name, then the extension, then the extension under a backup suffix). | keep |
| `FolderColourProvider`, `useFolderColours`, `validFolderColour`, `FOLDER_COLOURS`, `FOLDER_COLOUR_NAMES`, `FolderColour` (type) | [Values](values.md) | `components/folder-colours.tsx` | The colours a folder can be labelled in and the labels a tree is drawn under, apart from the drawings because the shell reads them for every page. | keep |
| `useFolderColour`, `FolderSwatch`, `folderColourOf`, `defaultFolderColour` | [Values](values.md) | `components/file-icon.tsx` | The colour one folder takes (its own label, else the global choice, its kind, then blue), and the swatch a colour menu offers. | keep |
| `Markdown`, `MarkdownFiles`, `MarkdownResolve` (types) | [Values](values.md) | `components/markdown.tsx` | A description or a comment drawn as the Markdown it was written in, on this product's type ladder; `repoUrl` links `#123` and `@name` to the forge, `code` draws a fenced block the caller's way, `files` reads a file on this server, whose scheme-less references are the files beside it, and `resolve` makes a scheme-less reference a whole address as the text is read (asked only about what is drawn as a link or a picture, by which it is, never about code; a GitHub README's `readmeAddresses`). An HTML tag's attributes are read one at a time from the name on, as HTML reads a well-formed tag: `data-src` is no `src`, a quoted value needs no space after it and may hold a `>`, an unquoted one runs to a space, and `data-open` is no fold's `open`; a tag's name ends at a space, `/` or `>`, so `<img-card>` is no picture. A tag may cross a line end, and so may a quoted value after `=`, on its line or the next (a long `alt` wraps and is read as one line; an address loses its line ends, tabs and the indent or quote marks the block puts on a wrapped line, as a browser and Markdown read it), but never a blank line; a quote standing alone stays on its line, and a `<br>` never leaves its line. A tag holding a `<` (in a quoted value too) or a quote left open stays words, as does one with a quote inside an unquoted value (`title=it's`) unless another closes it on its line, so a run of tags, quotes or spaces that never close is read once; comments go in one pass. Its links open a new tab unless the caller passes `sameTab` (this tab, `rel="noopener noreferrer"`, no arrow out), which a GitHub repository's README and its pull request and issue bodies do since 0.9.22. | keep |
| `MediaImage`, `MediaGrid`, `MediaLightbox` | [Values](values.md) | `components/markdown-media.tsx` | A picture or video from a Markdown body, served through this server; pictures alone in a paragraph side by side; and the lightbox that steps through a body's pictures (those that load as pictures, the ones the page has not loaded yet asked for when it opens, never a recording). A picture left as its link follows `Markdown`'s `sameTab`. | keep |
| `CopyButton`, `CopyAction`, `CopyValue`, `CopyIdentifier` | [Values](values.md) | `components/copy.tsx` | Copying: a button that says Copied, an icon action that ticks, a value with its copy, a press on an identifier to copy its full value. | keep |
| `CredentialValue` | [Values](values.md) | `components/credential-value.tsx` | Selectable result, Copy and optional download action for credentials. | keep |
| `DiffCount` | [Values](values.md) | `components/diff-count.tsx` | Lines added and removed, in git's two colours. | keep |
| `InOut`, `RX`, `TX`, `formatRate`, `axisRate`, `inOutSeries` | [Values](values.md) | `components/in-out.tsx` | In and out as one pair in their two hues, and the rate formatters every network figure takes. | keep |
| `Keycaps`, `KeyHint`, `ShortcutList`, `SingleKeySwitch`, `KEYCAP`, `keyWays`, `useLauncherKeys`, `KeyPiece` (type), `ShortcutGroup` (type) | [Values](values.md) | `components/keycaps.tsx` | A shortcut as one cap per key, Ctrl or ⌘ by platform and hidden on touch unless `touch="show"`; an inline legend entry; a help sheet's list; the single-key switch; the cap's class, a written shortcut as what to draw, and the palette's own shortcut. | keep |
| `TextLink`, `INLINE_LINK`, `ONWARD_LINK` | [Section head](section-head.md) | `components/inline-link.tsx` | A link drawn as text: `inline`, underlined at rest in the sentence's ink, and `onward`, with its arrow (what `SectionLink` draws); the two classes are for a Radix `asChild` link that cannot be a `TextLink`. | keep |
| `LanguageMark` | [Values](values.md) | `components/language-icon.tsx` | A repository's language as its logo and its name. | keep |
| `Logo`, `LogoGlyph`, `LogoStacked`, `LogoMark` | [Values](values.md) | `components/logo.tsx` | The product's own lockups and mark, inline on `currentColor`. | keep |
| `DashboardMark` | [Values](values.md) | `components/logo.tsx` | The dashboard drawn as one thing among others: the mark on a product tile. | keep |
| `ProductLogo`, `ProductGlyph`, `ProductGlyphs`, `ProductLogos` | [Values](values.md) | `components/product-logo.tsx` | A product drawn as itself: on its tile, bare in a line, a row after words, an overlapping run. | keep |
| `Tile`, `TILE` | [Values](values.md) | `components/tile.tsx` | The one quiet square a logo or a glyph stands on, a step up from its ground. | new (0.10.4, the groups) |
| `TileBadge` | [Values](values.md) | `components/product-logo.tsx` | A second product in a tile's corner. | new (0.10.4, the groups) |
| `DockerGlyph`, `Pm2Glyph` | [Values](values.md#product-marks) | `components/product-logo.tsx` | Docker and PM2 artwork for a navigation entry or action that takes an icon component. | keep |
| `hasProductLogo` | [Values](values.md) | `components/product-logo.tsx` | Whether a product has a logo file, before choosing between it and a glyph. | keep |
| `imageProduct`, `containerProduct`, `imageProducts`, `containerProducts`, `productsByFrequency`, `processProduct`, `unitProduct`, `pm2Product`, `portProduct`, `programProduct`, `platformProduct`, `cpuProduct`, `virtualizationProduct`, `interfaceProduct`, `sensorProduct`, `hostProduct`, `gitProviderProduct`, `recipeProduct`, `packageManagerProduct`, `frameworkProduct`, `buildMethodProduct`, `channelProduct`, `webhookProduct`, `issuerProduct`, `variableProduct` | [Values](values.md) | `components/product-logo.tsx` | Which product a thing is (an image, a unit, a port, a channel, a certificate's issuer), by whatever names it. | keep |
| `ProjectMark`, `ProjectMarkOf`, `ProjectFavicon`, `projectFavicon`, `useProjectFavicon` | [Values](values.md) | `components/project-mark.tsx` | A deployed project drawn as its own website's icon, on a tile or bare. | keep |
| `Avatar`, `AvatarImage`, `AvatarFallback`, `AvatarBadge`, `AvatarGroup`, `AvatarGroupCount` | [Values](values.md) | `components/ui/avatar.tsx` | The avatar primitive under `UserAvatar`. | keep |
| `UserAvatar`, `InitialsMark`, `AvatarRun` | [Values](values.md) | `components/user-avatar.tsx` | An account's picture or silhouette, a person from a name alone, and a run of them. | keep |
| `displayNameOf`, `avatarSrc` | [Values](values.md) | `components/user-avatar.tsx` | The name an account shows as, and where its picture is served from. | keep |
| `useCopy` | [Values](values.md) | `hooks/use-copy.ts` | Copying with an inline tick for 1.6 s instead of a toast. | keep |
| `useDebounced` | [Values](values.md) | `hooks/use-debounced.ts` | A value that follows another after it has held still for a delay. | keep |
| `useElapsed` | [Values](values.md) | `hooks/use-elapsed.ts` | Milliseconds since a start, ticking, for a wait or a run's time. | keep |
| `useNow` | [Values](values.md) | `hooks/use-now.ts` | The one clock: the time, advancing every `intervalMs`, for a figure that is a distance from now. It draws its component on every beat, so a list or a page reads `useClock`. | keep |
| `useClock` | [Values](values.md) | `hooks/use-now.ts` | What a function makes of the time, drawn again only when the answer is another one. | keep |
| `ClockText` | [Values](values.md) | `components/clock-text.tsx` | Words that run with the time ("up 3d 4h"), drawn apart from the row or the page they stand in. | keep |
| `clockEvery`, `createClock`, `Clock` (type), `ClockPage` (type) | [Values](values.md) | `hooks/clock.ts` | One timer per pace for the whole page, still while the tab is hidden. | keep |
| `useShortcuts`, `useSingleKeyShortcuts`, `ShortcutMap` (type), `ShortcutHandler` (type) | [Keyboard and place](../patterns/keyboard-and-place.md) | `hooks/use-shortcuts.ts` | A page's keys written as the help prints them (`n`, `Shift+R`, `Ctrl/⌘+K`, `g s`), skipped while typing or while a dialog or menu has them; one-character keys wait for the single-key preference unless `scope` keeps them to focus inside a list. | keep |
| `isTypingTarget`, `keyOwnedElsewhere`, `isCharacterShortcut`, `isComposingKey`, `shortcutSteps`, `shortcutName`, `eventNames`, `TYPING_SELECTOR`, `OWNER_SELECTOR` | [Keyboard and place](../patterns/keyboard-and-place.md) | `lib/keys.ts` | The guards every key handler needs: whether a key is somebody typing, whether a dialog or menu owns the keyboard, whether a shortcut is one character, whether an input method is composing with the key, and a written shortcut as the names a key press answers to. | keep |
| `ConfirmDialog`, `useConfirm`, `confirmFailed`, `ConfirmRequest` (type), `Question` (type), `Confirm` (type) | [Overlays](overlays-confirm.md) | `components/confirm-dialog.tsx` | The one confirmation: a dialog driven from anywhere in a page. | keep |
| `Dock`, `DockRow` | [Overlays](overlays-confirm.md) | `components/dock-panel.tsx` | Return to a running session from the corner dock, or on a phone from the capsule above the tab bar. | keep |
| `SessionActions`, `readSessionHost`, `watchSessionHost`, `NAV_ORDER` | [Overlays](overlays-confirm.md) | `components/dock.tsx` | A running session's verbs with the element they are drawn into, and the tab bar's place under everything else in the bottom stack. | new (0.10.4, the shell) |
| `useStackOccupant`, `useBottomStack`, `stackOffsets`, `dockOffset`, `firstDock`, `STACK_EDGE`, `STACK_GAP`, `StackLayer` (type), `StackOccupant` (type) | [Overlays](overlays-confirm.md) | `components/dock.tsx` | The bottom stack: what floats at the window's foot, measured, so a tab bar, a save bar, a dock and a toast never cover one another. | keep |
| `Explain`, `ExplainEntry` (type), `ExplainProps` (type) | [Overlays](overlays-confirm.md) | `components/explain.tsx` | The one toggletip for an explanation: an ⓘ, a dotted term or a wrapped control. | keep |
| `ImageLightbox`, `LightboxImage` (type) | [Overlays](overlays-confirm.md) | `components/image-lightbox.tsx` | A picture as large as the window allows, over a dark ground. | keep |
| `Modal`, `PaletteModal`, `PaletteCancel`, `OverlaySize` (type) | [Overlays](overlays-confirm.md) | `components/modal.tsx` | Tasks and search. A sheet of glass over a dimmed page, and the whole screen on a phone. Dialogs and sheets share sizes. | keep |
| `ModalDescription` | [Overlays](overlays-confirm.md) | `components/modal.tsx` | An alert dialog's sentence, drawn in its body and read as its description. | keep |
| `StageModal`, `STAGE_CONTROL` | [Overlays](overlays-confirm.md) | `components/modal.tsx` | A viewer that takes the whole window on a dark ground (a picture), and a control in its strip. | keep |
| `DialogSubject` | [Overlays](overlays-confirm.md) | `components/modal.tsx` | What a dialog acts on, as a mark, a name and its facts. | keep |
| `PromptDialog`, `usePrompt`, `PromptOptions` (type), `PromptFact` (type) | [Overlays](overlays-confirm.md) | `components/prompt-dialog.tsx` | Asks for one value (a name) in a dialog, from a component or imperatively. | keep |
| `RailNotice`, `RAIL_NOTICE_LINK`, `RailNoticeTone` (type) | [Overlays](overlays-confirm.md) | `components/rail-notice.tsx` | A notice at the sidebar's foot: a flat fill on the glass, a 16px glyph in the tone's ink, a head line sharing its row with the dismiss and the lines under it. It folds to a tile on the collapsed sidebar. The second name is the class of its text-line links. | keep |
| `SidePanel`, `SidePanelFooter`, `useInSidePanel` | [Overlays](overlays-confirm.md) | `components/side-panel.tsx` | A short form in a sheet, its footer slot and the check for a sheet around a form. Use `size` for width and `onBack` to handle phone Back separately. | keep |
| `Command`, `CommandInput`, `CommandList`, `CommandEmpty`, `CommandGroup`, `CommandItem`, `CommandSeparator` | [Overlays](overlays-confirm.md) | `components/ui/command.tsx` | cmdk's command list, under the command palette. | keep |
| `CommandDialog`, `CommandShortcut` | [Overlays](overlays-confirm.md) | `components/ui/command.tsx` | A command list in a dialog, and its trailing shortcut. Nothing drew them; `PaletteModal` and `Keycaps` do. | retired (0.10.4) |
| `Dialog`, `DialogClose`, `DialogContent`, `DialogDescription`, `DialogFooter`, `DialogHeader`, `DialogOverlay`, `DialogPortal`, `DialogTitle`, `DialogTrigger` | [Overlays](overlays-confirm.md) | `components/ui/dialog.tsx` | Radix dialog, assembled only in `modal.tsx` (and `ui/command`); a page opens a `Modal`. | keep |
| `DialogBareContent` | [Overlays](overlays-confirm.md) | `components/ui/dialog.tsx` | The dialog's content with no face, for `StageModal`. | keep |
| `OverlayClose` | [Overlays](overlays-confirm.md#the-phone) | `components/ui/overlay-close.tsx` | The return control that dialogs and sheets share. | keep |
| `DestinationHeader` | [Overlays](overlays-confirm.md#the-phone) | `components/ui/destination-header.tsx` | A title and Back for full-screen lists of destinations and sections. | keep |
| `OVERLAY_FORM`, `OVERLAY_BODY`, `OVERLAY_FOOTER` | [Overlays](overlays-confirm.md) | `components/ui/overlay-styles.ts` | Common scroll behavior and command layout for dialogs and sheets. | keep |
| `OVERLAY_CLOSE`, `OVERLAY_GROUND` | [Overlays](overlays-confirm.md) | `components/ui/overlay-styles.ts` | One close button for dialogs, sheets and toasts, and the dimmed page behind dialogs and sheets. | keep |
| `OVERLAY_HEADER`, `overlaySurface` | [Overlays](overlays-confirm.md) | `components/ui/overlay-styles.ts` | The head dialogs and sheets share, and their surface: glass as a window, opaque as a whole phone screen. | new (0.10.4, the controls) |
| `HoverCard`, `HoverCardTrigger`, `HoverCardContent` | [Overlays](overlays-confirm.md) | `components/ui/hover-card.tsx` | A card shown on hover, for a preview a pointer asks for. | keep |
| `Popover`, `PopoverTrigger`, `PopoverContent`, `PopoverAnchor`, `PopoverHeader`, `PopoverTitle`, `PopoverDescription`, `keepMovedFocus`, `useOverlayOpening` | [Overlays](overlays-confirm.md) | `components/ui/popover.tsx` | A floating panel of glass that opens out of its button. Popovers and dropdowns share `useOverlayOpening` to renew the focus scope and `keepMovedFocus` to return focus only when it has nowhere else to be. | keep |
| `RowPopover` | [Overlays](overlays-confirm.md#rowpopover) | `components/row-popover.tsx` | A bounded sample or a step’s facts with a visible return to the row. | keep |
| `Sheet`, `SheetTrigger`, `SheetClose`, `SheetContent`, `SheetHeader`, `SheetFooter`, `SheetTitle`, `SheetDescription` | [Overlays](overlays-confirm.md) | `components/ui/sheet.tsx` | Radix sheet used by `SidePanel` and sidebar navigation. Navigation fills the phone screen. | keep |
| `Tooltip`, `TooltipTrigger`, `TooltipContent`, `TooltipProvider` | [Overlays](overlays-confirm.md) | `components/ui/tooltip.tsx` | A label for an icon-only control; an explanation is an `Explain`. | keep |
| `useFocusReturn`, `firstReachable`, `claimFocusReturn`, `focusReturnClaimed`, `focusHeading` | [Overlays](overlays-confirm.md) | `hooks/use-focus-return.ts` | Return focus to a surviving launcher, let a page choose the destination for one dialog, or focus a heading for one visit. | keep |
| `DiscardDialog`, `useDiscardGuard`, `useMoved`, `DIALOG_ACTION` | [Overlays](overlays-confirm.md) | `components/discard-guard.tsx` | Ask before discarding a draft or the only copy of a result. Keep the question and complete actions in the footer. `useMoved` is the `dirty` of a form that is mounted when its dialog opens. | keep |
| `usePhonePaneBack` | [Overlays](overlays-confirm.md) | `hooks/use-phone-pane-back.ts` | A phone Back step for a local detail only while its pane or return control is visible. | keep |
| `usePhoneOverlay`, `watchPhoneBack`, `isOverlayBack`, `holdTraversal`, `CONFIRMED_TRAVERSAL` | [Overlays](overlays-confirm.md) | `hooks/use-phone-overlay.ts` | Fit the overlay above the keyboard, give the top layer first chance at Back and let page guards resume a confirmed move. | keep |
| `menuOpener`, `openerOf` | [Overlays](overlays-confirm.md) | `hooks/use-focus-return.ts` | The one walk from a menu item back to the control that opened its menu, and the control a press came from. | keep |
| `useFocusTrail` | [Overlays](overlays-confirm.md) | `hooks/use-focus-return.ts` | A page's fallback for the keyboard when a dialog's opener went with what it did. | keep |
| `useRouteGuard`, `useUnloadGuard`, `guardHistory` | [Keyboard and place](../patterns/keyboard-and-place.md) | `hooks/use-route-guard.ts` | Ask before closing a page that holds unsaved edits and continue the exact move the reader accepted. | keep |
| `IconAction`, `RevealGroup` (type) | [Menus](menus.md) | `components/icon-action.tsx` | An icon-only control with a real tooltip label. | keep |
| `PlainActions`, `RowActions`, `DimActions`, `rowReveal`, `ROW_REVEAL`, `ROW_DIM` | [Menus](menus.md) | `components/icon-action.tsx` | Shared action spacing for always visible, revealed and dimmed controls in a row. | keep |
| `ContextMenu`, `ContextMenuTrigger`, `ContextMenuContent`, `ContextMenuItem`, `ContextMenuCheckboxItem`, `ContextMenuRadioItem`, `ContextMenuLabel`, `ContextMenuSeparator`, `ContextMenuShortcut`, `ContextMenuGroup`, `ContextMenuPortal`, `ContextMenuSub`, `ContextMenuSubContent`, `ContextMenuSubTrigger`, `ContextMenuRadioGroup` | [Menus](menus.md) | `components/ui/context-menu.tsx` | The right-click menu, drawn as the dropdown is. | keep |
| `DestinationPath` | [Menus](menus.md#the-phone) | `components/ui/dropdown-menu.tsx` | Remember the calling item and scroll position for each level of a full-screen menu. | keep |
| `DropdownMenuBranch` | [Menus](menus.md#the-phone) | `components/ui/dropdown-menu.tsx` | Open choices inside the same phone screen or beside a desktop menu. | keep |
| `DropdownMenu`, `DropdownMenuPortal`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuGroup`, `DropdownMenuLabel`, `DropdownMenuItem`, `DropdownMenuCheckboxItem`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`, `DropdownMenuSeparator`, `DropdownMenuShortcut`, `DropdownMenuSub`, `DropdownMenuSubTrigger`, `DropdownMenuSubContent` | [Menus](menus.md) | `components/ui/dropdown-menu.tsx` | The dropdown, drawn from `menu-styles`; a row's or a page's verbs are a `VerbMenu`. | keep |
| `MenuItemText` | [Menus](menus.md) | `components/ui/menu-item-text.tsx` | An option's name and its metadata in one text column. | keep |
| `menuSurfaceClasses`, `popoverSurfaceClasses`, `menuItemClasses`, `menuDangerClasses`, `menuLabelClasses`, `menuIndicatorClasses`, `menuShortcutClasses`, `menuSeparatorClasses` | [Menus](menus.md) | `components/ui/menu-styles.ts` | The glass surface, popover bounds, rows, labels, marks and dividers for pickers, menus and explanations. | keep |
| `menuFrameClasses`, `GLASS_TRACK`, `tipClasses` | [Menus](menus.md) | `components/ui/menu-styles.ts` | A menu's frame without its glass, the darker track a switcher takes on glass, and the solid face of a tip. | new (0.10.4, the controls) |
| `Select`, `SelectGroup`, `SelectItem`, `SelectLabel`, `SelectSeparator` | [Menus](menus.md) | `components/ui/select.tsx` | One field with its own trigger, selected value and menu. Children supply the choices and their groups. | keep |
| `VerbActions`, `VerbBar`, `VerbMenu`, `VerbActionsMode` (type) | [Menus](menus.md) | `components/verbs.tsx` | A row's icon verbs, a detail's verb bar, and the overflow menu where a verb is a word; `VerbActions` takes `mode` (`reveal`, `dim` or `plain`); its `reveal` and `dim` booleans are deprecated. | keep |
| `MenuVerb` (type), `VerbSpec` (type), `Verb` (type), `DANGER_AT_REST` | [Menus](menus.md) | `components/verbs.tsx` | A verb declared once for a menu, row or bar, and the ink a danger verb keeps at rest. | keep |
| `VerbItems`, `VerbItemList`, `VerbMenuParts` (type) | [Menus](menus.md) | `components/verbs.tsx` | One list of verbs drawn into a dropdown or a context menu, or with parts of the caller's. | keep |
| `hasMenuSections` | [Menus](menus.md) | `components/verbs.tsx` | Checks whether the remaining actions span more than one group, so `VerbMenu` can open a full screen on a phone. | keep |
| `FloatingBar`, `SaveKey`, `useFloatingBarHost`, `saveShortcut` | [Forms and settings](forms.md) | `components/floating-bar.tsx` | The floating bar a save or a pending change stands in, the keycap at its command's end, where it is drawn, and the save shortcut's words. | keep |
| `Field`, `FieldRow`, `useField`, `useFieldControl`, `FieldControl` (type) | [Forms and settings](forms.md) | `components/form.tsx` | A label, a control and one line under it; two or three on a line; what a control reads from its field. | keep |
| `FieldChecks`, `FieldCheck` | [Forms and settings](forms.md) | `components/form.tsx` | The rules a value has to meet, each marked as it is met and spoken as it changes. | keep |
| `FormSection`, `FormSections` | [Forms and settings](forms.md) | `components/form.tsx` | A titled part of a longer form, and a run of them held to the fields' width. | keep |
| `Disclosure` | [Forms and settings](forms.md) | `components/form.tsx` | A part of a form folded away until it is wanted. | keep |
| `HSTSFields` | [Forms and settings](forms.md#hsts) | `components/hsts-fields.tsx` | Controlled lifetime, coverage and preload confirmation for a site or deployment route. | keep |
| `HSTSValues` (type), `HSTS_MAX_AGES`, `HSTS_DEFAULT_MAX_AGE`, `HSTS_PRELOAD_MAX_AGE`, `withPreload` | [Forms and settings](forms.md#hsts) | `components/hsts-fields-model.ts` | Shared HSTS lifetimes and the dependent settings when preload is confirmed. | keep |
| `OptionList`, `OptionRow` | [Forms and settings](forms.md) | `components/form.tsx` | A switch with its sentence, in a run ruled apart. | keep |
| `FormFacts`, `FormFact` | [Forms and settings](forms.md) | `components/form.tsx` | What a form operates on, as data under its title. | keep |
| `Statement` | [Forms and settings](forms.md) | `components/form.tsx` | The statement a form will run, shown before it runs. | keep |
| `FormNote` | [Forms and settings](forms.md) | `components/form.tsx` | A short piece of guidance under a form, quieter than a `Notice`. | keep |
| `ListField`, `ListEntry` (type) | [Forms and settings](forms.md) | `components/list-field.tsx` | A field that holds a list of entries (addresses, headers), each checked as typed. | keep |
| `ScheduleBuilder`, `SchedulePreset` (type), `ScheduleFields` (type) | [Forms and settings](forms.md) | `components/schedule-builder.tsx` | A schedule as a sentence with the moments it fires under it. | keep |
| `scheduleFields`, `scheduleExpression`, `scheduleValid`, `schedulePreview`, `SCHEDULE_PRESETS`, `WEEKDAYS` | [Forms and settings](forms.md) | `components/schedule-builder.tsx` | A schedule's fields, its cron expression and its next firings, both ways. | keep |
| `SecretField` | [Forms and settings](forms.md) | `components/secret-field.tsx` | A password or token field with show, generate and copy. | keep |
| `generatePassword`, `PASSWORD_ALPHABET` | [Forms and settings](forms.md) | `lib/password.ts` | The one generator behind every Generate: thirty characters by default, from an alphabet with no look-alikes. | keep |
| `OneTimeCodeInput`, `RecoveryCodes`, `codeDigits` | [Forms and settings](forms.md) | `components/account/one-time-code.tsx` | The six-digit code from an authenticator, and the recovery codes two-factor hands out once; `codeDigits` keeps a pasted code's six digits. | keep |
| `DangerRow`, `DangerRows` | [Forms and settings](forms.md) | `components/settings/danger-row.tsx` | One destructive verb in a settings page's danger zone, with its sentence, and the run that parts them with hairlines. | keep |
| `PendingStrip`, `PendingItem` (type) | [Forms and settings](forms.md) | `components/settings/pending-strip.tsx` | What is saved and not in force yet, at the head of a settings column. | keep |
| `appliesLine`, `namesLine`, `pendingLine`, `SettingApplies` (type) | [Forms and settings](forms.md) | `components/settings/save-bar-words.ts` | The save bar's second line in words. | keep |
| `useFaultName`, `showFault` | [Forms and settings](forms.md) | `components/settings/save-bar-fault.ts` | The first field in a form that holds its save, by its label (`aria-invalid` or `data-fault`), and going to it. The save bar's own. | keep |
| `SaveBarProvider`, `SettingsExit`, `useSaveBarEntry`, `SettingApplies` (type) | [Forms and settings](forms.md) | `components/settings/save-bar.tsx` | The page's floating save bar and its forms. Use `SettingsExit` at the draft owner when the bar unmounts between views. `guardEdits` adds section names with separate commands to one leave question. `showBar={false}` keeps the guard and disables the bar and Save shortcut. In SSH Settings, `inline` keeps the bar at the foot of the form beneath the Jump to menu. `saveShortcut` in `floating-bar.tsx` supplies the shortcut text. | keep |
| `useSaveBarHost` | [Forms and settings](forms.md) | `components/settings/save-bar.tsx` | Where the save bar is drawn; `useFloatingBarHost` is. | retired (0.9.0) |
| `SettingsPage` | [Forms and settings](forms.md) | `components/settings/settings-page.tsx` | A deployment's settings page: its configuration read, what is saved but not live, and its forms, in the one settings column. | keep |
| `SettingForm`, `SettingSection`, `settingStatus` | [Forms and settings](forms.md) | `components/settings/setting-card.tsx` | One form of a settings page, one section, and where a section stands against what is live. | keep |
| `SettingUnread` | [Forms and settings](forms.md) | `components/settings/setting-card.tsx` | A section in the place of its form while the saved values are on their way, with the form's own height, or could not be read, so that defaults are never drawn as if they were saved. | new (0.10.4, instant pages) |
| `SettingsPage` | [Forms and settings](forms.md) | `components/settings/setting-card.tsx` | The settings page's old home, re-exported; `SettingsPage` from `settings/settings-page.tsx` is the one. | retired (0.9.0) |
| `SettingsColumn` | [Forms and settings](forms.md) | `components/settings/settings-column.tsx` | A form up to 48rem wide centred in its page or local view. | keep |
| `SwitchRows`, `SwitchRow` | [Forms and settings](forms.md) | `components/settings/settings-column.tsx` | A switch as a full-width row, in a run ruled apart. | keep |
| `EditedTag` | [Forms and settings](forms.md) | `components/settings/settings-column.tsx` | A section holding a change not applied yet, in git's modified colour. | keep |
| `NoticeLines`, `NoticeLine` | [Forms and settings](forms.md) | `components/settings/settings-column.tsx` | One-line notices under a page's identity line, ruled apart. | keep |
| `Accordion`, `AccordionItem`, `AccordionTrigger`, `AccordionContent` | [Forms and settings](forms.md) | `components/ui/accordion.tsx` | Folding sections; a form's fold is a `Disclosure`, and a finding's evidence a popover. | retired (0.9.0) |
| `Button`, `buttonVariants`, `hitAreaClasses` | [Forms and settings](forms.md) | `components/ui/button.tsx` | Button faces, sizes and pressed states, and the 24px press box (44px on touch) for a small control. | keep |
| `JoinedBar`, `JOINED_PART` | [Forms and settings](forms.md) | `components/joined-bar.tsx` | Controls that are one idea on one shared fill, such as fetch, pull and push, or a command and the menu of its variants. A hairline parts them. | new (0.10.4, the groups) |
| `Checkbox` | [Forms and settings](forms.md) | `components/ui/checkbox.tsx` | A 16px box with a 24px press box (44px under a finger). On, it is blue with a white mark. | keep |
| `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` | [Forms and settings](forms.md) | `components/ui/collapsible.tsx` | A part that folds away; the primitive under `Disclosure`. | keep |
| `InputGroup`, `InputGroupAddon`, `InputGroupButton`, `InputGroupInput`, `InputGroupText`, `InputGroupToggle` | [Forms and settings](forms.md) | `components/ui/input-group.tsx` | A field with things inside its edge: a unit, a prefix, a button. | keep |
| `Input` | [Forms and settings](forms.md) | `components/ui/input.tsx` | A text field, 44px on phones and under a finger, 36px with a mouse from `sm`. | keep |
| `fieldSurface` | [Forms and settings](forms.md#anatomy) | `components/ui/input.tsx` | The shared fill and edge of a text field, a group of inputs or an editable path. | keep |
| `Label` | [Forms and settings](forms.md) | `components/ui/label.tsx` | A field's label. | keep |
| `Slider` | [Forms and settings](forms.md) | `components/ui/slider.tsx` | A range slider. | keep |
| `Switch` | [Forms and settings](forms.md) | `components/ui/switch.tsx` | An on/off switch, 40 by 22, blue when on. In a form it sits in an `OptionRow` or `SwitchRow`. | keep |
| `Textarea` | [Forms and settings](forms.md) | `components/ui/textarea.tsx` | A multi-line text field. | keep |
| `settleOrder`, `sameOrder`, `OVERTAKE` | [Readings](readings.md) | `lib/settle-order.ts` | The order that holds between frames: a part moves up only once it clearly passes the one above. The Docker overview's cards hold their order by it. | keep |
| `ChartPanel`, `ChartPlaceholder` | [Readings](readings.md) | `components/chart-panel.tsx` | A plain chart section with its head, plot, legend and empty state. | keep |
| `LiveFigure`, `LiveBytes`, `LandedFigures` | [Readings](readings.md) | `components/live-figure.tsx` | A socket-fed figure that glides to each value, its unit kept beside it. | keep |
| `HUE` | [Readings](readings.md) | `components/live-figure.tsx` | Each measure's colour, wherever it is drawn. | keep |
| `CoreBars`, `SeriesKey`, `StreamState` | [Readings](readings.md) | `components/live-figure.tsx` | Every core's share, the key before a reading's name, and whether the socket is live. | keep |
| `utilisationTone` | [Readings](readings.md) | `components/meter.tsx` | The thresholds that colour a utilisation figure and its bar alike. | keep |
| `Meter` | [Readings](readings.md) | `components/meter.tsx` | A bar for a figure between 0 and 100, with a threshold mark; `color`, `size="cell"`, and a `label` unless `decorative`. | keep |
| `RankList`, `RankSkeleton`, `RankItem` (type), `SplitPart` (type) | [Readings](readings.md) | `components/rank-list.tsx` | A ranked list read in columns (a name, a figure, its share), and its rows waiting. | keep |
| `percent` | [Readings](readings.md) | `components/rank-list.tsx` | A share in whole percent; `sharePercent` from `lib/format.ts` is it. | retired (0.9.0) |
| `SplitBar`, `splitWidths` | [Readings](readings.md) | `components/rank-list.tsx` | One whole as one strip of coloured parts, with an optional legend that names or narrows. | keep |
| `ReadingLine`, `ReadingLines`, `readingLineHeight` | [Readings](readings.md) | `components/reading-line.tsx` | A mark, the current value in words and a hint, with an optional meter or action. The group uses two columns from `xl`. `readingLineHeight` sets the usual minimum height. | keep |
| `ReadingMark` | [Readings](readings.md) | `components/reading-line.tsx` | A reading's glyph on its measure's hue, or on the tone of what is wrong with it. | keep |
| `NoReading` | [Readings](readings.md) | `components/reading-line.tsx` | A reading that has not arrived, in the reading's own place and height. | keep |
| `ReadingLevel` | [Readings](readings.md) | `components/reading-line.tsx` | A named meter showing a value against a known limit, visible from `sm`. | keep |
| `MetricPlot`, `PlotMark` (type), `PlotThreshold` (type) | [Readings](readings.md) | `components/metrics/metric-plot.tsx` | The drawing inside a chart's frame: grid, labels, curves, thresholds, events and what follows the pointer, written in one pass; a page's chart is a `MetricChart` or `ChartPanel`. | keep |
| `SettingPicture` | [Wiring pictures](wiring.md) | `components/settings/setting-picture.tsx` | A settings section's picture of what its fields decide; a section opens on its facts line instead (issue #721). | retired (0.9.22) |
| `AnimatedBeam` | [Wiring pictures](wiring.md) | `components/ui/animated-beam.tsx` | A line between two marks with a pulse along it; still, dashed or toned by what it carries. | keep |
| `levelPath`, `Point` (type) | [Wiring pictures](wiring.md) | `components/ui/beam-path.ts` | The beam's arithmetic: a line that runs level from each end and bends only across a gap between them. | keep |
| `useMotionPaused`, `setMotionPaused`, `useReducedMotion`, `onReducedMotion` | [Motion](../foundations/motion.md) | `components/shell/motion-pause.ts` | Whether this browser paused the product's animations, and the switch for it (Pause animations, in the account menu); whether motion is reduced either way, followed while a component is on screen (in place of the motion library's hook, which reads once at mount). | keep |
| `reducedMotion`, `motionMs`, `scrollIntoViewRespectingMotion`, `scrollBehavior` | [Motion](../foundations/motion.md) | `lib/motion.ts` | What script asks before it moves anything: both answers to reduced motion, a canvas duration, the one way to scroll to a section, and the behaviour for any other scroll. | keep |
| `beamOf`, `staggerOf`, `fitColumn`, `isLit`, `PORT`, `flowTemplate`, `CELL`, `fitsRow`, `flowForm`, `perRow`, `columnStart`, `middleRows`, `levelDrops`, `nearerInRow`, `beyondInRow`, `carriedBeam`, `paintOrder`, `loadingRows`, `waitingLines`, `WireState` (type), `WireLine` (type), `BeamProps` (type), `WaitingHint` (type), `WaitingLine` (type) | [Wiring pictures](wiring.md) | `components/wire/wire-flow-model.ts` | WireFlow's arithmetic: what a line's state draws, what a column has room for, what stays lit, and the wide picture's form, rows and level. | retired (0.9.22) |
| `WireFlow`, `WireFlowNode` (type), `WireFlowWaiting` (type), `WireFlowColumn` (type), `WireFlowHub` (type), `WaitingHint` (type), `WireLine` (type), `WireState` (type) | [Wiring pictures](wiring.md) | `components/wire/wire-flow.tsx` | A picture of things wired through one hub, from data: columns, the hub, lines by state, loading and phone forms. | retired (0.9.22) |
| `WireLane`, `WireLaneTitle` | [Wiring pictures](wiring.md) | `components/wire/wire-lane.tsx` | One column of a hand-laid picture (its heading, count and list), and the heading alone. | retired (0.9.22) |
| `WireMarks`, `MoreTile`, `WireMarksTier` (type), `WireMarksRow` (type), `WireMarksHub` (type), `WireMarksNode` (type), `WireMarksWire` (type) | [Wiring pictures](wiring.md) | `components/wire/wire-marks.tsx` | A picture on a phone, the one form every picture takes below `lg`: rows of small marks, the hub between them at its own size, lines from centre to centre; and the count of what a row has no room for. | retired (0.9.22) |
| `MonoValue` | [Wiring pictures](wiring.md) | `components/wire/mono-value.tsx` | A path, an address or a unit's name that wraps only at its separators, never inside a word; copied whole. In `font-id`, the interface font. | keep |
| `monoBreaks` | [Wiring pictures](wiring.md) | `components/wire/mono-breaks.ts` | Where a mono value may break, as the pieces `MonoValue` draws a `<wbr>` between. | keep |
| `WireNode`, `WireMark`, `WireHost`, `WirePlaceholder` | [Wiring pictures](wiring.md) | `components/wire/wire.tsx` | Marks: a node, a filled mark, this server, a mark not there yet. | keep |
| `WireLink`, `WireLabel` | [Wiring pictures](wiring.md) | `components/wire/wire.tsx` | A linked mark and a caption on a line, for the pictures that went. | retired (0.9.22) |
| `UpdateWire` | [Wiring pictures](wiring.md) | `components/update/update-art.tsx` | The line with a pulse between the installed and the newest version; said in words now. | retired (0.9.22) |
| `CANVAS_MOVE`, `zoomKey`, `zoomAbout`, `useCanvasPinch` | [Workbench](workbench.md) | `components/canvas-move.ts` | How a canvas moves, Excalidraw's way: trackpad pans, pinch and keys zoom about a point. | keep |
| `CanvasZoom`, `CanvasZoomWord`, `FLOAT`, `CANVAS_GLASS` | [Workbench](workbench.md) | `components/canvas-zoom.tsx` | A canvas's zoom out, percent, in, Fit and Tidy, a word beside Fit, the ground of a control floating on a canvas, and the glass alone for a bar with a shape of its own. | keep |
| `CanvasViewControls` | [Workbench](workbench.md) | `components/canvas-zoom.tsx` | The inspector and full-screen controls shared by both maps and the database diagram. | keep |
| `MoveBar` | [Workbench](workbench.md) | `components/move-bar.tsx` | Four buttons that move what is chosen on a canvas a step a press, for a pointer that cannot drag (WCAG 2.5.7); with `verb="Size"` they size it (`data-verb`), and `can` holds a way that would change nothing. | keep |
| `ZoomBar`, `FLOAT` | [Workbench](workbench.md) | `components/database/diagram/chrome.tsx` | The ER diagram's own zoom bar and its ground; `CanvasZoom` and `FLOAT` from `canvas-zoom.tsx` draw them. | retired (0.9.0) |
| `loadEditorModule`, `loadMonaco`, `EditorLoading`, `EDITOR_THEME`, `defineEditorTheme` | [Workbench](workbench.md) | `components/monaco-runtime.tsx` | Load the local editor module and runtime on demand. Share one loading status and one theme for editing and comparisons. | keep |
| `CodeEditor`, `EditorCommands` (type) | [Workbench](workbench.md) | `components/code-editor.tsx` | Monaco, wired to the dashboard's palette and keys. | keep |
| `PaneBar`, `PaneBack`, `paneShown`, `PaneBreak` (type), `PaneStop` (type) | [Workbench](workbench.md) | `components/phone-panes.tsx` | One pane at a time on a phone: the switcher under the page's head, the way back, and which pane shows. | keep |
| `ResizeHandle` | [Workbench](workbench.md) | `components/resize-handle.tsx` | The grab strip between a side column and the work, by pointer or by keys. | keep |
| `WorkbenchHeader`, `WorkbenchBack` (type) | [Workbench](workbench.md) | `components/workbench-header.tsx` | A workbench's head: the way back (always an arrow), the mark, the name with its state, the tools, one command and the `⋯`. | keep |
| `XtermPane`, `XtermActions` (type) | [Workbench](workbench.md) | `components/xterm-pane.tsx` | An xterm.js terminal wired to a PTY over a socket. | keep |
| `useFullscreen`, `inertOthers` | [Workbench](workbench.md) | `hooks/use-fullscreen.ts` | Full screen or an immersive overlay with Escape and focus return. Keep the surface behind a full workspace out of the tab order. | keep |
| `useIsPhone`, `usePhoneScreen`, `useIsMobile`, `useMediaQuery` | [Phone layout](../foundations/layout-phone.md) | `hooks/use-mobile.ts` | Phone width, phone screens including landscape, whether the rail fits and any media query as state. | keep |
| `useRevealOnWheel` | [Workbench](workbench.md) | `hooks/use-reveal-on-wheel.ts` | The page moves first to bring a partly shown region on screen before the wheel scrolls it. | keep |
| `ConsoleView`, `ConsoleState` (type), `ConsoleLine` (type) | [Feedback](feedback.md) | `components/console-view.tsx` | A command's output as it runs, for a job or a compose run: the title, the state as a `Status` word spoken when it changes, Stop or Dismiss, and one `log` well that follows the newest line. | keep |
| `JobConsole`, `useJobConsole`, `RecentJobs` | [Feedback](feedback.md) | `components/job-console.tsx` | Watching an operation that outlives the page, drawn through `ConsoleView`, and the ones that ran recently. | keep |
| `OperationProgress`, `OperationReading` (type) | [Feedback](feedback.md) | `components/operation-progress.tsx` | A dialog's action in flight, as part of its footer. | keep |
| `RunPhases`, `phaseStates`, `RunPhase` (type) | [Feedback](feedback.md) | `components/run-phases.tsx` | Where a restart or an upgrade is, as a deployment's release path draws it. | keep |
| `RunTranscript` | [Feedback](feedback.md) | `components/run-transcript.tsx` | A restart's or an upgrade's transcript, read line by line. | keep |
| `TranscriptRow`, `useTranscriptDrip`, `dripRemaining`, `DRIP_LAG_MS` | [Feedback](feedback.md) | `components/transcript-line.tsx` | One line of a transcript (`gutter` takes `gutterCh` of the last number; `inBlock` inside a build console's block), and the drip that lets lines arrive readably, each within 300 ms. | keep |
| `jobLineToTranscript`, `streamKind` | [Feedback](feedback.md) | `components/transcript-line.tsx` | A console stream's line as a transcript line: status a heading, stderr a washed warning, the number the job's own sequence. | keep |
| `EmbeddedLog`, `logsPageHref`, `sourceSummary`, `EmbeddedLogProps` (type) | [Feedback](feedback.md) | `components/logs/embedded-log.tsx` | A service's log at a page's foot; on a phone a card per source that opens the Logs page on it, never a console inside the page. | keep |
| `LogSection` | [Feedback](feedback.md) | `components/logs/log-section.tsx` | A page-foot log's title and held skeleton. | keep |
| `ToolbarToggle`, `logSegment` | [Feedback](feedback.md) | `components/logs/toolbar-toggle.tsx` | Shared view switches and commands for log lines and HTTP requests. | keep |
| `LOG_PANE_SIZE`, `LogPaneSize` (type) | [Feedback](feedback.md) | `components/logs/service-logs.tsx` | The three heights of a service's log: section, sheet and fill. | keep |
| `Toaster` | [Feedback](feedback.md) | `components/ui/sonner.tsx` | The one place a toast is drawn; raise one with `notify` from `lib/toast.ts`. | keep |
| `toastTitle` | [Feedback](feedback.md) | `components/ui/toast-title.tsx` | Puts the status mark in the first line for `notify`. Callers only supply words. | keep |
| `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `TableRow`, `TableCell`, `TableCaption`, `stickyTableHeader`, `ROW_NAME`, `SECONDARY_COLUMN` | [Table](table.md) | `components/ui/table.tsx` | Tables, for readings only: a head of text with one hairline, inset hairlines between rows, a row wash and a head that can stay put. `ROW_NAME` marks a row's name control, so the row is no tab stop; `SECONDARY_COLUMN` (`secondary` on `TableHead` and `TableCell`) drops a column below `sm`. | keep |
| `SortHead` | [Table](table.md) | `components/ui/table.tsx` | A sortable column head with `aria-sort` and one chevron. | keep |
| `SortButton`, `sortState` | [Table](table.md) | `components/ui/table.tsx` | `SortHead`'s button and its `aria-sort` word, for a head that is not a `th` (a grid read as a table). | keep |
| `FlowHeader`, `FlowSteps`, `FlowPanel`, `FlowPanelHeader`, `FlowPanelBody`, `FlowActions`, `StickyFlowFooter` | [Flow pages](../recipes/flow-page.md) | `components/flow.tsx` | The question, the steps, the step's group and its actions. Below `xl` the foot of a long picker floats as glass while its choices scroll. | keep |
| `BlurFade` | [Motion](../foundations/motion.md) | `components/ui/blur-fade.tsx` | A block arriving by fading in from a blur, staggered by its place. | keep |
| `BorderBeam` | [Motion](../foundations/motion.md) | `components/ui/border-beam.tsx` | A light travelling round a card: work is happening inside it. | keep |
| `Confetti`, `ConfettiRef` (type) | [Motion](../foundations/motion.md) | `components/ui/confetti.tsx` | A burst of paper for a release that went live while it was watched, and the first run's landing. | keep |
| `NumberTicker` | [Motion](../foundations/motion.md) | `components/ui/number-ticker.tsx` | A figure that counts up to its value when it arrives. | keep |
| `TextShimmer` | [Motion](../foundations/motion.md) | `components/ui/text-shimmer.tsx` | Words with a light passing over them while something waits. | keep |
| `sidebarPin` | [Shell](../shell.md) | `components/shell/sidebar-pins.ts` | Resolves saved shortcuts against the navigation registry and numeric project or database paths. | keep |
| `AppSidebar` | [Shell](../shell.md) | `components/shell/app-sidebar.tsx` | The sidebar: groups, sections drilled into, and the account at its foot. | keep |
| `CommandPaletteProvider`, `useCommandPalette` | [Shell](../shell.md) | `components/shell/command-palette.tsx` | The command palette and the way to open it. | keep |
| `NavScopeProvider`, `useNavScope`, `useNavScopeValue`, `NavScopeEntry` (type), `NavScope` (type) | [Shell](../shell.md) | `components/shell/nav-scope.tsx` | A section handing the rail its own panel while it is mounted. | keep |
| `NAV`, `PERSONAL_NAV`, `ACCOUNT_SECTION`, `PROJECT_NAV`, `PROJECT_SETTINGS_NAV`, `APP_NAME`, `NavChild` (type), `NavItem` (type), `NavGroup` (type), `NavEntry` (type), `ProjectNavEntry` (type), `TabName` (type) | [Shell](../shell.md) | `components/shell/nav.ts` | The rail's entries, the account's pages and a project's, in their order. | keep |
| `groupedChildren`, `navMatches`, `navOwns`, `navCurrent`, `LIST_LANDINGS`, `shownFor`, `hideableSections`, `sectionEntry`, `sectionsFor`, `navLocation`, `tabTitle` | [Shell](../shell.md) | `components/shell/nav.ts` | Where a path sits in the rail, what the rail shows for it, and what the tab says. | keep |
| `useTabTitle`, `TabHeading`, `useTabName` | [Shell](../shell.md) | `components/shell/tab-title.tsx` | Names the browser tab from the page on screen. | keep |
| `Sidebar`, `SidebarContent`, `SidebarFooter`, `SidebarGroup`, `SidebarGroupContent`, `SidebarGroupLabel`, `SidebarHeader`, `SidebarInset`, `SidebarMenu`, `SidebarMenuButton`, `SidebarMenuItem`, `SidebarProvider`, `SidebarTrigger`, `useSidebar` | [Shell](../shell.md) | `components/ui/sidebar.tsx` | The primitive the sidebar is built on: a docked sheet of glass, a drawer on a tablet, a page on a phone. | keep |
| `SidebarGroupAction`, `SidebarInput`, `SidebarMenuAction`, `SidebarMenuBadge`, `SidebarMenuSkeleton`, `SidebarMenuSub`, `SidebarMenuSubButton`, `SidebarMenuSubItem`, `SidebarSeparator` | [Shell](../shell.md) | `components/ui/sidebar.tsx` | Parts of the primitive that no row of the sidebar drew. | retired (0.10.4) |
| `PhoneTab`, `phoneTabs`, `tabFor`, `wholeScreen` | [Shell](../shell.md#the-phones-tab-bar) | `components/shell/phone-tabs.ts` | Which tabs a phone shows for this account, which one is lit, and which pages take the whole screen. | new (0.10.4, the shell) |
| `PhoneHead`, `PhoneFoot` | [Shell](../shell.md#the-phones-tab-bar) | `components/shell/tab-bar.tsx` | A phone page's way back at the top, and the tab bar with the round search button at the foot. | new (0.10.4, the shell) |
| `WholeScreen`, `useWholeScreenHeld` | [Shell](../shell.md#the-phones-tab-bar) | `components/shell/whole-screen.tsx` | Mounted by something that needs the whole phone screen, and read by the shell to put the tab bar away. | new (0.10.4, the shell) |
| `rootSwitch` | [Shell](../shell.md) | `components/shell/root-switch.ts` | A reader's setting as an attribute on the page's root, kept per browser: *Pause animations*, *Reduce transparency* and *Floating sidebar*. | new (0.10.4, the shell) |
| `useSolidGlass` | [Shell](../shell.md) | `components/shell/solid-glass.ts` | Whether this browser draws glass as solid colour, and the switch for it. | new (0.10.4, the shell) |
| `useFloatingSidebar` | [Shell](../shell.md#how-the-sidebar-is-drawn) | `components/shell/flush-sidebar.ts` | Whether the sidebar and the side panels stand off the window's edge in this browser, and the switch for it. | new (0.10.4, the shell) |
| `pageTitle` | [Shell](../shell.md) | `components/shell/nav.ts` | The name of the page an address belongs to, for a phone's title. | new (0.10.4, the shell) |
| `useLatePart` | [Shell](../shell.md) | `hooks/use-late-part.ts` | A part of the shell whose code comes when it is first wanted; one that cannot be loaded is missing until it is asked for again, instead of taking the window with it. | new (0.10.4, the shell) |
| `useSoftKeyboard`, `keyboardUp` | [Shell](../shell.md) | `hooks/use-soft-keyboard.ts` | Whether a phone's keyboard is open, so what floats at the foot steps aside. | new (0.10.4, the shell) |
| `RememberedNotice`, `noticeOf` | [Data and reads](../patterns/data-flow.md#remembered-answers) | `components/shell/remembered-notice.tsx` | Says how old a page is once it has stood on what it remembers for three seconds, or at once when its request failed. Mounted once, by the shell. | new (0.10.4, instant pages) |
| `AskAgain` | [Data and reads](../patterns/data-flow.md#remembered-answers) | `components/ask-again.tsx` | *Try again* for a page that stands on what it remembers: asks for everything that waits, and keeps the focus while it does. Counts down where the server said how long to wait. | new (0.10.4, instant pages) |
| `Answered`, `useWaiting` | [Data and reads](../patterns/data-flow.md#remembered-answers) | `components/answered.tsx` | Holds the form and its unversioned Save until the server answers, then mounts the form anew. | new (0.10.4, instant pages) |
| `afterFailure`, `leavesOpen`, `inHand`, `stillCurrent`, `noteMark`, `markOf`, `earliest`, `Reading` (type) | [Data and reads](../patterns/data-flow.md#remembered-answers) | `hooks/poll-reading.ts` | Which inputs are still current, what a failed read leaves on screen, whether a write can use it and what had changed when the earliest input was requested. | new (0.10.4, instant pages) |
| `useHiddenSections` | [Shell](../shell.md) | `hooks/use-hidden-sections.ts` | The sections an account keeps out of its sidebar, and the way to change them. | keep |
| `useServerDiscovery` | [Shell](../shell.md#the-first-run-question) | `hooks/use-server-discovery.ts` | Existing services for onboarding and Server migration, with the sources still loading or incomplete. | keep |
| `pollLoop`, `PollPage` (type), `PollFailure` (type), `PollHandle` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/poll-loop.ts` | Fetches, then schedules the next fetch once the last settled. | keep |
| `sharedPoll`, `createPollShare`, `FRESH_MS`, `KEEP_MS`, `NO_SHARED_ANSWER`, `SharedSnapshot` (type), `SharedReader` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/poll-share.ts` | One answer for every reader of a key, kept a while for whoever opens the page again in the same session. | keep |
| `useAccountLink` | [Data and reads](../patterns/data-flow.md) | `hooks/use-account-link.ts` | This server's link to a just-dashboard.com account. | keep |
| `useAppDomain`, `AppDomainControls` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-app-domain.ts` | This server's just-dashboard.com address, and claiming, releasing and issuing it. | keep |
| `useTailnetShares`, `shareOf`, `onThisServer` | [Data and reads](../patterns/data-flow.md) | `hooks/use-tailnet-shares.ts` | The container ports shared on the tailnet, one poll for every port tag; finding a port's share; whether the page was opened on this server. | keep |
| `useArrivals` | [Data and reads](../patterns/data-flow.md) | `hooks/use-arrivals.ts` | The rows a poll just brought, for them to rise in (§11). | keep |
| `useAuth`, `AuthProvider`, `whoseAnswers`, `useReadSession` | [Data and reads](../patterns/data-flow.md) | `hooks/use-auth.tsx` | The signed-in account, what it can do and the signal that ends its reads. | keep |
| `useContainerLive`, `useContainerFrame`, `ContainerLive` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-container-live.ts` | One container's stats socket as a reading and a rolling window, and its newest frame. | keep |
| `useGitHubAccount`, `useGitHubApp`, `githubAppStage`, `forgeMediaUrl`, `githubAvatarUrl`, `GitHubAppStage` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-github.ts` | Who the dashboard is to GitHub, its GitHub App, and media through this server. | keep |
| `useHubLink`, `HubLinkProvider`, `useShellHub`, `outdated`, `ShellHubValue` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-hub-link.tsx` | This server's link to a Just Hub, and the hub the shell draws. | keep |
| `useMetricsHistory`, `useStorageHistory`, `useGPUHistory`, `useMetricEvents`, `useRangePreference`, `HistoryState` (type), `StorageState` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-metrics-history.ts` | The recorded history over a window, its filesystems, its GPUs (asked for only where the snapshot has one), its events and the chosen window. | keep |
| `useWorkloadHistory`, `useWorkloadMoments`, `usePinnedInstant`, `WorkloadWindow` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-workloads.ts` | The recorded workloads over a window and at chosen moments, and the chart's pinned instant held in `?at=`. | keep |
| `useMetricsWindow`, `WindowControls` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-metrics-window.ts` | The window charts are drawn over, and how it was reached. | keep |
| `useMetrics`, `useMetricsValue`, `useHost`, `useHostName`, `MetricsStream` | [Data and reads](../patterns/data-flow.md) | `hooks/use-metrics.ts` | The live metrics store, one value of it, the host's description and its name, and the stream that feeds it. | keep |
| `useNearViewport` | [Data and reads](../patterns/data-flow.md) | `hooks/use-near-viewport.ts` | Whether a block is within reach of the screen, so a chart draws when it is about to be seen. | keep |
| `useAdopted`, `newerOf` | [Data and reads](../patterns/data-flow.md) | `hooks/use-adopted.ts` | What a press answered, until a round of the poll that was asked after it has answered. | keep |
| `useEdits` | [Data and reads](../patterns/data-flow.md#remembered-answers) | `hooks/use-edits.ts` | What was typed into a form, laid over what is read: untouched fields follow the server, typed ones stay, and only the edits are saved. | new (0.10.4, instant pages) |
| `typingNow`, `useWhenLeft` | [Data and reads](../patterns/data-flow.md#remembered-answers) | `hooks/use-edits.ts` | Whether what is set just now is being typed, and letting go of what was only put back once its field is left. For a form that keeps edits of its own beside `useEdits`. | new (0.10.4, instant pages) |
| `useRowKeys` | [Data and reads](../patterns/data-flow.md) | `hooks/use-row-keys.ts` | A key for each row of a list that has none of its own, which stays with the row while it is edited and where the server sorts the list, and is never given out again. | new (0.10.4, instant pages) |
| `useJobs` | [Data and reads](../patterns/data-flow.md) | `hooks/use-jobs.ts` | Shares the job list and keeps a running job’s lock in place while a write refreshes the list. | keep |
| `usePoll`, `sharedReading`, `freshReading`, `PollState` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-poll.ts` | A read that asks again on an interval after each answer, shared between readers of one key, and a fresh answer to build a write on. | keep |
| `useProjects`, `readProjectsAgain` | [Data and reads](../patterns/data-flow.md) | `hooks/use-projects.ts` | The fleet's project summaries by id, and asking for them again when a page has met a deployment they do not list. | keep |
| `createFleetStore`, `EMPTY_FLEET`, `FRESH_MS`, `RETRIES` | [Data and reads](../patterns/data-flow.md) | `hooks/fleet-store.ts` | One shared fleet read for `useProjects`, with capped retries, forgotten when the session or permissions change. Unit-tested without React or the network. | keep |
| `useSettled` | [Data and reads](../patterns/data-flow.md) | `hooks/use-settled.ts` | Whether what a part of a page waits for has landed, or a wait has run out without it, latched once true: a part drawn only once the reads above it answer lands under nothing that moves (D11), and one whose read hangs is drawn anyway. A stack's Overview and its Files' side column wait with it. | keep |
| `useFeedDropped` | [Data and reads](../patterns/data-flow.md) | `hooks/use-feed-dropped.ts` | Whether a socket's feed is arriving: `flowing` while frames come (a dot may breathe), `dropped` once it is closed past its grace or, for a paced feed, open and gone quiet by its own pace (`lib/feed-pace.ts`). The Docker overview and the Containers page read the containers feed through it. | keep |
| `useLocationHash`, `subscribeHash` | [Data and reads](../patterns/data-flow.md) | `hooks/use-location-hash.ts` | Follow the active fragment when a link opens a section or the browser goes Back or Forward. | keep |
| `useQuerySelection`, `openRepoPull`, `closeRepo`, `workspaceTab` | [Data and reads](../patterns/data-flow.md) | `hooks/use-query-selection.ts` | A selection held in the address, and the git workspace's own. | keep |
| `useSelfConfig`, `configPhaseLabel` | [Data and reads](../patterns/data-flow.md) | `hooks/use-self-config.tsx` | The dashboard's own settings and the restart that applies a change, its phases in words. | keep |
| `useSelfUninstall` | [Data and reads](../patterns/data-flow.md) | `hooks/use-self-uninstall.tsx` | Removing the dashboard, watched from the page it removes. | keep |
| `useSelfUpdate`, `SelfUpdateProvider`, `updateHasNews`, `phaseLabel` | [Data and reads](../patterns/data-flow.md) | `hooks/use-self-update.tsx` | The dashboard's own upgrade: its state, whether the rail has news, and its phases in words. | keep |
| `useSocket`, `retryDelay`, `standOn`, `Envelope` (type), `SocketState` (type) | [Data and reads](../patterns/data-flow.md) | `hooks/use-socket.ts` | One of the dashboard's push sockets, reconnecting with jittered backoff. | keep |
| `useUpdateHistory` | [Data and reads](../patterns/data-flow.md) | `hooks/use-update-history.ts` | The release notes this build was compiled with, newest first. | keep |
| `useUsagePing` | [Data and reads](../patterns/data-flow.md) | `hooks/use-usage-ping.ts` | The optional daily count of servers, and this server's answer to it. | keep |

### Icons

`components/icons.tsx` gives Heroicons the names the product uses. It also draws the panel
toggles, loading ring, circular arrows, API key, SSH and traffic symbols inline. The API key
sits between code brackets. Traffic pairs incoming and outgoing arrows. Both use the colour
of their navigation row. The title adds a second colour to distinguish the brackets, the prompt in the SSH padlock or the two
directions of traffic. `RotateClockwise` uses a single circular arrow for
restart and retry. `RotateCounterClockwise` and `ClockRewind` mirror that arrow for actions such
as rollback and for history. `RefreshClockwise` uses two arrows for refresh. Add new glyphs here so
features can use the same vocabulary. The names are listed below.

`AcronymCsv`, `AcronymJson`, `AcronymMarkdown`, `ApiKey`, `Archive`, `ArrowCircleUp`, `ArrowDown`, `ArrowLeft`, `ArrowLeftRight`, `ArrowMove`, `ArrowRight`, `ArrowUp`, `ArrowUpDown`, `ArrowUpRight`, `Backspace`, `Bell`, `BlendMode`, `BookOpen`, `Box`, `BranchPlus`, `Bridge`, `Bug`, `Building`, `Calculator`, `ChartActivity`, `ChatBubble`, `Check`, `CheckCircle`, `ChevronDoubleDown`, `ChevronDoubleUp`, `ChevronDown`, `ChevronLeft`, `ChevronRight`, `ChevronUp`, `Clipboard`, `Clock`, `ClockRewind`, `CloudDownload`, `CloudUpload`, `Code`, `CodeBracket`, `CodeWrap`, `Command`, `Connection`, `Copy`, `CornerDownLeft`, `CornerUpLeft`, `CornerUpRight`, `Cpu`, `Crop`, `Cross`, `CrossCircle`, `Crosshair`, `Database`, `DesktopDevice`, `DotMark`, `Download`, `Envelope`, `External`, `Eye`, `EyeOff`, `File`, `FileText`, `FileZip`, `Filter`, `Fingerprint`, `FirewallCheck`, `FloppyDisk`, `FolderClosed`, `FolderOpen`, `FolderPlus`, `Fullscreen`, `FullscreenClose`, `Gauge`, `GitBranch`, `GitCommit`, `GitHubMark`, `GitMerge`, `GitPullRequest`, `GitTag`, `Globe`, `GridMasonry`, `GridSquare`, `Hash`, `Heart`, `Home`, `Hub`, `Icon`, `IconProps`, `Image`, `Inbox`, `Information`, `Inspect`, `Key`, `Layers`, `Layout`, `Lifebuoy`, `Lightning`, `LineChart`, `Link`, `Linked`, `ListOrdered`, `ListUnordered`, `LoaderCircle`, `Location`, `LockClosed`, `LockOpen`, `Logout`, `Logs`, `MagnifyingGlass`, `MagnifyingGlassMinus`, `MagnifyingGlassPlus`, `Minus`, `Monitoring`, `Monorepo`, `MoreHorizontal`, `Music`, `NetworkDevice`, `Notes`, `PaperAirplane`, `Pause`, `Pencil`, `PhoneDevice`, `Pin`, `Play`, `Plus`, `PlusSquareSmall`, `PreviewDocument`, `Puzzle`, `Question`, `RefreshClockwise`, `Rocket`, `RotateClockwise`, `RotateCounterClockwise`, `Route`, `Router`, `Rss`, `SecureConnection`, `ServerMap`, `Servers`, `SettingsGear`, `SettingsSliders`, `Shield`, `ShieldCheck`, `ShieldOff`, `SidebarLeftClose`, `SidebarLeftOpen`, `SidebarRightClose`, `SidebarRightOpen`, `SignIn`, `Slash`, `SlashForward`, `Sparkles`, `Star`, `StarFill`, `Stop`, `StopCircle`, `Stopwatch`, `Table`, `TabletDevice`, `Terminal`, `TerminalWindow`, `TextFormat`, `TextTitle`, `TextUppercase`, `Topology`, `TrackNext`, `TrackPrevious`, `Traffic`, `Trash`, `UserMinus`, `UserPlus`, `UserSettings`, `Users`, `Video`, `Warning`, `WarningFill`, `Wrench`

## Area kits

Exports outside the shared folders that more than one page of an area builds from, or that a
shared family names. They are their area's (the area's page in [`../features/`](../features/) says
where they are used); a page in that area takes them instead of drawing a copy.

| Export | Family or area | File | One line | Status |
| --- | --- | --- | --- | --- |
| `AlertChoice` | [Alerts](alerts.md) | `components/alerts/alert-choice.tsx` | The compact starter or radio for a database or traffic rule. | keep |
| `AlertChannels` | [Alerts](alerts.md) | `components/alerts/alert-channels.tsx` | The four rule editors' named group of channel switches. | keep |
| `RuleEditor` | [Alerts](alerts.md) | `components/alerts/rule-editor.tsx` | The form, its spoken rule and the sheet footer that submits that form. | keep |
| `AlertList` | [Alerts](alerts.md) | `components/alerts/alert-list.tsx` | Active readings, rule rows and quiet mutes, with space for the page’s history and channels. | keep |
| `AlertHistory` | [Alerts](alerts.md) | `components/alerts/alert-history.tsx` | Recent transitions, including past kinds and removed rules. | keep |
| `AlertChannelPanel` | [Alerts](alerts.md) | `components/alerts/alert-channel-panel.tsx` | Channel tests with a link to Notifications and an independent loading state. | keep |
| `useRuleSheet` | [Alerts](alerts.md) | `components/alerts/use-rule-sheet.ts` | The host and proxy sheet’s current selection and fresh form key. | keep |
| `KindTile`, `KindCard`, `KindCards`, `AlertsWatched`, `RuleSheet`, `RuleForm`, `PAIRED_HEAD`, `ALERT_CARDS` | [Alerts](alerts.md) | `components/alerts/kit.tsx` | The alerts pages' kit: a kind as a tile and as a card, what the rules watch as a reading line an area, and a rule's sheet and form. | keep |
| `AlertKinds` (type), `AlertKindSpec` (type), `AlertArea` (type), `areaOf`, `kindProduct`, `reaches`, `alertCounts`, `groupSubjects`, `isAlertKind` | [Alerts](alerts.md) | `components/alerts/kinds.ts` | What a page's alert kinds are, the area and product each belongs to, which channels a rule reaches, and the counts the line says. | keep |
| `AllClear`, `SubjectCard`, `HistoryRow`, `NothingTold`, `ChannelTests` | [Alerts](alerts.md) | `components/alerts/alert-parts.tsx` | The parts that do not know a page's kinds: the all-clear, a subject's card, a line of history, nobody told, the channels with their tests. | keep |
| `ConnectionString` | [Databases](../features/databases.md) | `components/database/kit/connection-string.tsx` | A connection string in its shapes, with Copy and the password's eye: the Connect popover and an account's snippet. | keep |
| `EnvironmentTag`, `ProtectedTag` | [Databases](../features/databases.md) | `components/database/kit/environment-tag.tsx` | What the operator said a database is for, as a tag in its one hue, and that a connection is protected (`compact` is the lock alone). | keep |
| `DatabaseMissingPage` | [States](states.md) | `components/database/shell/missing-page.tsx` | An address under a database that no page claims, its rail the nearest pages. | keep |
| `WorkbenchFrame`, `WorkbenchMain`, `ObjectHead`, `WorkbenchSide`, `useSideColumn`, `NOTICE_ON_A_WORKBENCH` | [Workbench](workbench.md) | `components/database/workbench/chrome.tsx` | The database workbenches' one head: the surface (run to the window's edges, no frame), the open-object line, the side column (256px opening width), the one rule for when it stands beside the work, and the inset of a notice above it. | keep |
| `RailHead`, `RailFind`, `RailGroupHead`, `RailRow`, `RailSkeleton`, `RailNoMatch` | [Workbench](workbench.md) | `components/database/workbench/rail.tsx` | The database workbenches' one rail kit: the head, the find box, a group's head, a row, the skeleton and no match. | keep |
| `ContainerPicker` | [Databases](../features/databases.md) | `components/database/kit/container-picker.tsx` | Which container a workbench is looking at (a schema of a SQL database, a MongoDB database) and the way to another. | keep |
| `NameMark` | [Databases](../features/databases.md) | `components/database/kit/marks.tsx` | A container's own colour, stable for its name, as a small square before it. | keep |
| `SchemaChips` | [Databases](../features/databases.md) | `components/database/kit/schema-chips.tsx` | The schemas a page reads, as chips with the rest in a menu; `mode` is a choice of one or a tick of several. | keep |
| `SchemaHead` | [Databases](../features/databases.md) | `components/database/kit/schema-head.tsx` | The head of a schema where an object would stand before one is chosen: the engine's mark, the name, one line of what it holds, its verbs. | keep |
| `ColumnsTable` | [Table](table.md) | `components/database/schema/columns-table.tsx` | A table's columns with the marks of a key and each column's verbs; it measures the width it is given and reads down on a narrow one. | keep |
| `parseJsonDoc`, `printJsonDoc`, `respaceJson`, `nodeAt`, `nodeSize` | [Databases](../features/databases.md) | `components/database/kit/json-doc.ts` | The one lossless JSON parser, and its printer. | keep |
| `TreeDisclosure`, `TreeActions`, `treeCopyVerbs`, `useTreeMenu` | [Databases](../features/databases.md) | `components/database/tree-controls.tsx` | Shared field controls for SQL JSON, MongoDB and Redis. A single menu holds the row's actions on touch. | keep |
| `CHANGE_STATE` | [Databases](../features/databases.md) | `components/database/grid/legend.ts` | A staged change's sign, words and hue. | keep |
| `PageControls` | [Databases](../features/databases.md) | `components/database/data/foot.tsx` | A pager's size picker and arrows. | keep |
| `FileDrop` | [Databases](../features/databases.md) | `components/database/data/file-drop.tsx` | An import's file picker and drop zone. | keep |
| `RunningCommand` | [Databases](../features/databases.md) | `components/database/kit/running-command.tsx` | Stop, for a read that is out. | keep |
| `COMMAND_CLASS`, `CommandClassTag` | [Databases](../features/databases.md) | `components/database/kit/command-class.tsx` | What a console command does: reads, writes, removes or is refused. | keep |
| `streamExport`, `settledExport`, `exportBlob`, `exportName`, `saveExport` | [Databases](../features/databases.md) | `lib/stream-export.ts` | The database exports' stream, record and save. | keep |
| `exitWords`, `changeWords`, `crashed` | [Docker](../features/host.md) | `components/docker/words.ts` | What an exit code and a file change read as, and whether an exit was a crash. | keep |
| `Definition`, `GLOSSARY` | [Docker](../features/host.md) | `components/docker/explain.tsx` | A Docker term as a dotted word or a `?` on the shared `Explain` toggletip, and the terms it knows. | keep |
| `HostReadings` | [Readings](readings.md) | `components/metrics/host-readings.tsx` | Renders the five live host readings with Overview links or Metrics comparisons. | keep |
| `hostResourceValues` | [Metrics](../features/host.md) | `components/metrics/host-resource-values.ts` | Aggregates one host frame and marks unreported measurements separately from zero. | keep |
| `cpuModes` | [Metrics](../features/host.md) | `components/metrics/cpu-modes.ts` | Where the processor's time went, as the one line said under CPU: "12% user · 4% sys · 1% wait". | keep |
| `ScaledPair` | [Readings](readings.md) | `components/metrics/hardware-panels.tsx` | Two sides of one quantity as one bar against the largest beside it, for a table cell: the shared `SplitBar` with `total`. | keep |
| `RoleTag`, `ROLE_NAME` | [Workspace](../features/workspace.md) | `components/account/role.tsx` | An account's role as a tag, and the name each role is said by. | keep |
| `ViewHead`, `ViewBody`, `ReadingView`, `WorkbenchView`, `LogPaneWaiting`, `ViewInstead`, `VIEW_SCROLL`, `PANEL_INSET` | [Proxy and Security](../features/proxy-security.md) | `components/security/view-frame.tsx` | A stable header, content column and scrollbar allowance for Packages and Security. | keep |
| `SettingsIndex`, `IndexedSection` (type) | [Forms and settings](forms.md) | `components/security/settings-index.tsx` | Jump to a section of the SSH settings form with the current section, directive counts and draft marks. | keep |
| `DayCounts`, `DayCountsWaiting` | [Readings](readings.md#daycounts-and-daycountswaiting) | `components/security/day-counts.tsx` | One group of four labels and figures, each a press into the matching log lines, with no edge round any. SSH marks the active filter and a second press clears it. Loading holds four places in the same layout. | keep |
| `LensReadingLine` | [Readings](readings.md) | `components/logs/lens-reading-line.tsx` | A log lens's reading as a `ReadingLine` whose press narrows the log to the lines it counts. | keep |
| `lineDiff`, `diffCounts`, `unifiedBody` | [Values](values.md) | `lib/line-diff.ts` | Two texts as a line diff, its added and removed counts, and a unified body `DiffView` can draw. `exact` (a drift repair's file change) treats an empty file as no lines and keeps trailing whitespace and a missing final newline as changes. | keep |
| `useAddressTab`, `ViewTabs`, `StepArrows`, `View` (type) | [Rail](rail.md) | `components/system-users/detail-shell.tsx` | System users now use `useDetailTab`, `ViewTabList` and `TabView`. The stepping arrows were removed. | retired (0.9.0) |

## Families

| Family | Page |
| --- | --- |
| Page header and identity header | [`page-header.md`](page-header.md) |
| Facts lines | [`values-facts.md`](values-facts.md) |
| Section head | [`section-head.md`](section-head.md) |
| Surfaces | [`surfaces.md`](surfaces.md) |
| Search and toolbar | [`search-toolbar.md`](search-toolbar.md) |
| List row | [`list-row.md`](list-row.md) |
| Card row | [`card-row.md`](card-row.md) |
| Choice card | [`choice-card.md`](choice-card.md) |
| Rail | [`rail.md`](rail.md) |
| Tabs, chips and segments | [`tabs-chips-segments.md`](tabs-chips-segments.md) |
| States | [`states.md`](states.md) |
| Status, tone and tags | [`status-tag.md`](status-tag.md) |
| Values | [`values.md`](values.md) |
| Overlays and confirmations | [`overlays-confirm.md`](overlays-confirm.md) |
| Menus | [`menus.md`](menus.md) |
| Forms and settings | [`forms.md`](forms.md) |
| Readings | [`readings.md`](readings.md) |
| Wiring pictures | [`wiring.md`](wiring.md) |
| Workbench | [`workbench.md`](workbench.md) |
| Feedback | [`feedback.md`](feedback.md) |
| Table | [`table.md`](table.md) |

Adding one: [`../contributing-a-component.md`](../contributing-a-component.md).

The map below is the one that closed `shell.md`, kept for the rules and the history it carries.
The catalogue above is the index; where the two differ, the catalogue and the family page are
current.

## The map carried over from the shell page

A small set of files defines the visual language, and pages compose them rather than hand-rolling
layout. The rules are in [`../standard.md`](../standard.md) and [`../foundations/`](../foundations/README.md); this is the map.

- `components/page.tsx` — `Page` (one measure, gutter and rhythm; `fill` for terminal and logs, whose
  content *is* the viewport), `PageContext` (an accessible page name, the way back as `back`, and the
  walk and help, with no visual page title; a thing's verbs are on its identity line, and list
  commands live in their section or workbench),
  `PageState`; and beside it, each in a file named after it, `section.tsx` (`Section`),
  `toolbar.tsx` (`Toolbar`), `search-input.tsx` (`SearchInput`), `detail-list.tsx`
  (`DetailList`/`Detail`) and `row-link.tsx` (`RowLink`) (`SearchInput` is
  44px and a line of its own below `sm`). **None of the heading primitives takes a
  `description`** — see rule 5 in [`design-system.md`](../design-system.md).
- `components/panel.tsx` — `Panel`, `PanelHeader`, `PanelToolbar`, `PanelBody`, `PanelFooter`; `Pane`,
  `PaneHeader`, `PaneFooter`; `Well`. A **panel** is a plain block of content
  with space below its title. `Panel framed` is a group: related things on one opaque step of fill, with no
  edge and no shadow (§2). A destination uses `framed interactive` for its hover. A **pane** is the same
  fill for a working region of the page, such as a session rail, a file tree or a log console, and it
  scrolls on its own. A panel is a block in a page's flow and a pane is a part of a tool.
- `components/row-list.tsx` — `RowList` and `Row`: the list-of-rows you *read*. A leading mark, a
  title, an optional second line and whatever sits at the right edge. With `reflow` on the list,
  the text wraps and the right edge moves below it under 16rem. A row with `href` is a link
  and one with `onClick` is a button. Neither adds an arrow. With neither prop the row is inert.
  Its counterpart is `ChoiceList`/`ChoiceRow` in `components/choice-row.tsx`, for a row you *take* — a
  project to enter, a site to open, a stack to look inside. Same anatomy, on a fill of its own that steps
  up under the pointer. Which one a list gets is decided by whether its rows are destinations, not by
  which register the page is in: see §15 pass 3 and §16 in `design-system.md`.
- `components/neighbours.tsx` — `Neighbours`: what stands on either side of a thing, as two
  `RowList`s side by side under one `Section` title, each row saying what it is to the subject in
  its label ("Started by it", "Needs"). The process, service, PM2 and package pages share it, in
  place of the wired pictures they opened on until 14 Dec 2026 (issue #721). `loading` holds both
  lists as waiting rows; a lane with nothing says its `empty` words.
- `components/modal.tsx` — `Modal` for a centred task, `StageModal` for a viewer and `PaletteModal`
  for search, with `PaletteCancel` in the search header on a phone. `SidePanel` in
  `components/side-panel.tsx` opens a short form from the right.

  **Which detail views are sheets: a small add or edit form, and nothing else** (D9). An item's
  detail has its own route, a way back and views named in `?tab=`
  ([`../recipes/detail-page.md`](../recipes/detail-page.md)). The address that
  opened a sheet redirects to the page. What follows is how the product got there. A sheet was for a
  *glance*: you open it with the list still showing, read it, and close it. A detail that holds a
  **stream, a terminal, or an editor** is not that. You stay in it for minutes, the list behind it is
  dead weight, and a sheet's `sm:max-w-3xl` is about ninety columns of terminal. Those are their own
  destination with a breadcrumb back: `PageContext` with `back` and the verbs on the identity line
  (`IdentityVerbs`), then the resource name and state among the page's facts — an identity line
  (`IdentityHeader`) on a container's page and on a stack's, with the verdict at its end. The run page
  (`deploy/run-page.tsx`) goes one step further: since 2026-10-05 it opens on the header its
  project's pages open on (`run-header.tsx`, the project's tile, the commit, the run's state and how
  long it took, one line of provenance),
  because a run is one of the project's Deployments, and that header is the first thing on the
  page — its verbs sit at its far end beside the run's state, and the way back is the rail's panel
  and the menu's Open project rather than an eyebrow. (From 2026-09-24 it opened on the
  `IdentityHeader` line the host Overview opens on instead.) A container,
  a compose stack and a backup job went that way on 2026-09-21, and a proxy site
  (`/proxy/sites/<name>`) on 2026-09-27, since it now holds its logs — the way back is a "Sites" link
  beside its verbs, the form and the raw file staying sheets it opens. A process followed in 0.8.6 and a network
  device and a volume in 0.8.7, and since 0.8.7 every item's detail is a page. A sheet that shows a log — a unit's journal, a PM2
  application's output — draws the service logs in their `layout="sheet"` form (no readings, no value
  columns, no facts beside the name), because the unit or the process is still the glance and the log
  one tab of it.

  Their tabs stay **in** the page — they are views of one thing, which is what `ViewTabs` is for.
  Do not reintroduce a route-level strip for them (see the note on route-level strips below), and do not give
  one a `useNavScope`: the rail drills into a *section* with many pages, not into a leaf.

  Guard unsaved work in `onOpenChange` and, where Back sets a draft aside, in the sheet's
  [`onBack`](overlays-confirm.md#sidepanel) too. Files keeps the quick-edit
  sheet and also offers `/files/editor`, a destination with a collapsible file tree.
  `files/editor-surface.tsx` keeps the text editor's controls identical in both surfaces.
  Opening the destination transfers text/image drafts in memory; file contents never become a browser
  storage preference. The destination guards file switches and links with ordinary confirmation,
  browser unload with `beforeunload`, and cancelable history traversals with the Navigation API.
  Older browsers without cancelable traversal retain the link and unload guards.
  `Modal` and `SidePanel` share one anatomy on one sheet of glass: a title, a body that is the only
  part that scrolls, and the commands at the foot with the main one trailing. No line or fill marks off
  the head or the foot. Both take `actions` beside the title. `Modal`'s
  `size="full"` is the whole viewport with that anatomy intact, for the one task that is looking
  at a thing rather than filling in a form (the file viewer). Their `description` is rendered `sr-only` — Radix wants an
  accessible description and nothing is drawn. Pages and feature panels use these
  [shared overlays](overlays-confirm.md) for dialogs and sheets.
- `components/tabs.tsx` — [page views](tabs-chips-segments.md#page-views) use `ViewTabs` or
  `Tabs` with `pageViews` and a `ViewTabList`. Packages uses these for Installed, Updates,
  Add software and Log. `PageViewLinks` gives TLS tools and Assistant the same layout with
  native links. A log pane's modes and the deploy wizard's source choices stay inline.
  `useViewTab` (`hooks/use-view-tab.ts`) keeps a view in `?tab=`. Beside it,
  `components/chips.tsx` holds `FilterChip`, `ChipCount` and `ChipStrip`. A strip scrolls
  sideways on a phone and wraps from `sm` by default.
- `components/form.tsx` — what goes inside a task surface: `Field` (a label, a control, one line under
  it — a hint, or the error while there is one), `FieldRow`, `FormSection` (a title with space below it
  opening part of a longer form), `FormSections` (a run of `FormSection aside`s, each head over its
  fields, held to the fields' 48rem),
  `FieldCheck` (one rule a value has to meet, marked as it is met and saying "met" or "not yet" to a
  screen reader) and `FieldChecks` (the polite live region a run of them sits in),
  `useFieldControl` (what a control reads from the `Field` it sits in), `OptionList`/`OptionRow` (a switch with its sentence), `FormFacts`
  (what the form operates on, as data under the title), `Statement` (the SQL a schema-editing form is
  about to run, with a copy) and `FormNote`. The databases section's dialogs are built from these and
  nothing else, and the statement one shows is the server's own plan of the change (`?preview=1`),
  never a page's approximation of it.
- `components/explain.tsx` — `Explain`, the one toggletip for an explanation (ⓘ, dotted term, or
  wrapped control), opened by hover, focus, press or tap.
- `components/security/day-counts.tsx` — `DayCounts` is the day's four counts under **Last 24
  hours**, each a `FilterChip` with a `ChipCount` drawn without its edge. All four stay visible as
  the available width changes.
  Use `DetailList` for static label and value pairs, such as a remote session's frame rates.
- `components/outcome-strip.tsx` — `OutcomeStrip`, the last few attempts at something as a square per
  attempt in the colour of how it ended, oldest first: a backup job's runs, a project's runs, a
  channel's messages, a webhook's deliveries, a schedule's firings. One drawing, so a strip means the
  same thing on every page it appears on.
- `components/status-dot.tsx` — `Status`, the one live-state indicator: a coloured dot and a word.
  `components/tag.tsx` — `Tag`, a word on a quiet fill marking a *fixed property* of a row.
  **There is no badge and no coloured pill in this product**, and `design-system.spec.ts` checks that no
  page draws one beside a name. A capsule is something you press. A count is `.numeric` text, a state is a
  `Status`, a property is a `Tag`, and anything longer than three words is prose.
- `components/icon-action.tsx` — `IconAction` (an icon-only row control with a real tooltip label),
  `RowActions` (the cluster of them that appears on hover, stays on keyboard focus and on an open menu,
  and is always visible on touch) and `DimActions`, the same cluster for a row whose controls have a
  column to themselves: always drawn, dimmed until the pointer arrives.
  `rowReveal(group, "control" | "cluster")` is the one reveal; `RowActions` is its cluster form.
- Copying has two kinds of feedback. `copyText` (`lib/clipboard.ts`), called directly with the words
  to announce, raises a toast that says *what* was copied (340 rows as SQL); `useCopy`
  (`hooks/use-copy.ts`) sets a `copied` flag for 1.6 s, for an inline tick that says *that* it worked
  without moving the reader's eye (a chip about to be pasted) or where a toast would sit on what was
  copied (a set of recovery codes). The tick controls are `CopyButton`, `CopyAction` and
  `CopyValue`. With `CopyIdentifier` the value itself is the button. See `components/copy.tsx` ([values](values.md#copy)).
- `components/finding-list.tsx` — `FindingList`, a `RowList` of findings whose titles open evidence
  on a phone screen or in a desktop popover. Plain findings share a row with the remedy when it fits.
  Automatic attention panels, routine settings
  recommendations and navigation attention marks were removed in 0.7.5. Pending-edit marks still
  represent saved changes. Operational error messages and diagnostic evidence remain visible.

**Reach for `Panel`/`Pane`/`Page`, not raw `Card`**, and add a variant there rather than a one-off in a
feature page — before these existed, fourteen pages read as fourteen products.
`components/loading.tsx` (`Spinner`, `LoadingRows`, `LoadingPanel`, `Hold`) and
`components/state.tsx` (`EmptyState`, `EmptyNote`, `ErrorState`, `Notice`) cover the other page
states. `LoadingPanel plain` holds the space of a block that is no group. Give `EmptyState` a `mark`
for the product or engine the reader would see in the list. Notices and errors share the toast's
inline `MessageMark` and stand on a small tinted group with no edge. Set `min-w-0` on the group and its children
so a wide table scrolls inside its panel and leaves the shell in place.

**A page arrives from the top.** A block whose answer is taller than its skeleton, or that is not on
the page until its read answers, pushes everything under it down when it lands; eight pages moved that
way while they loaded, past a quarter of the window on Certificates. `Hold` (in `loading.tsx`) is the
answer where the loaded height cannot be reserved: `<Hold until={!read.loading} />` after the block
leaves a marker until the read's first answer, and a rule in `globals.css` keeps what follows the marker,
and every block of the `Page` under the one the marker is in, off the page until then. What is held is
mounted, so its own reads start with the page; it is only not drawn, so when it appears nothing that
was already there moves. Its children are what stands there meanwhile; `LoadingRows hold` and
`LoadingPanel hold` are the same for a skeleton that already stands in the block. A hold lets go once
and for good (a filter that makes the read load again takes nothing away) and after four seconds
whatever the read is doing, so a read that hangs does not keep the page from its reader. A band is not
a case for it: a band is drawn during load at its one height (design-system §10). `design-system.spec.ts`
makes the reads of those eight pages land apart, in both orders, at 1280 and at 390, and holds what the
browser's `layout-shift` observer reports under 0.02 (`tests/browser/layout-shift.ts`).

**Nothing in the page lifts.** A page is near-black ground, opaque groups on it and controls on those. Each
is one step of fill above what it stands on, with no border, no gloss and no shadow. Glass, with its blur,
its rim and its shadow, belongs only to what floats over the page: the sidebar, a bar, a menu, a dialog, a
toast and the tools over a canvas ([surface rules](../foundations/surfaces.md#2-nothing-lifts)). A press
dims a control and settles it to 97% on touch. Editable text uses [`fieldSurface`](forms.md#anatomy) for
its fill and edge.

The sidebar's rows are 14px beside a quiet glyph. The current one takes a light fill, a semibold name and
a blue glyph. Product artwork such as `DockerGlyph` keeps its own colours. The group labels are small,
muted and in sentence case. `SidebarMenuButton` sets the face, and `AppSidebar` the space between rows and
groups (shell.md, *How the sidebar is drawn*).

The brand ships as files in `public/brand-logo/`: the J mark (`just-mark*.svg`, with a `-small` cut
for 16px and under), the horizontal and stacked lockups of the mark with "Just Dashboard"
(`just-dashboard-*.svg`), each in ink, white and brand blue, and the app-icon tiles
(`just-tile-*.svg`). The `just-hub-*` files are the same system for Just Hub and are not drawn by the
dashboard. Anything outside the app — the README, a slide — uses those files as they are.

`components/logo.tsx` is how the app draws them, and nothing else does. `Logo` is the horizontal
lockup with the version as small muted text beside it: the lettering is the brand's own, outlined, and not
the interface font beside a glyph, because the lockup fixes how large the mark is against
the words. It is one colour, `text-brand`, as `just-dashboard-on-dark.svg` draws it on this ground.
When large text leaves too little room, the version stays accessible off the visible line
and the complete lockup scales. On a phone it stands at the top of *More* and not over a page.
`LogoStacked` is the stacked lockup, for the start-up splash where the composition is centred.
`LogoGlyph` is the mark alone and `LogoMark` the mark as the collapsed rail's home link. All of them
are inline `<svg>` on `currentColor` — the same paths as the files, no raster — so they tint with the
palette and stay crisp in the sidebar and on a retina sign-in alike, and the glyph takes whatever
tone the surface it sits on gives it. `LogoGlyph small` draws the `-small` cut: at 16px and under,
the regular mark's gap between tittle and stem antialiases shut, so every call site at `h-4` or
below passes it. This is the only rendering of the product's name, so sidebar, sign-in and splash
agree and a rename is one file.

Where the UI draws the dashboard *itself* as one thing among others — the `just-dashboard` Compose
stack, its containers on a network, the sockets it listens on, the routes and rules it made, the
audit log's machine actors, a backup of its own store — it takes the mark (`DashboardMark` on a
product tile, in `components/logo.tsx`; `LogoGlyph` bare), not the Docker or Caddy logo its images would otherwise resolve to.

The browser icons are `just-tile-ink.svg`: `app/icon.svg` is the file itself, and `favicon.ico`
(16–128px) is rasterised from it, an ink tile rather than the bare mark because the pale mark would
vanish on a light tab strip. `apple-icon.png` is the tile's mark on a full-bleed ink square, because
iOS rounds the corners itself and fills transparency with black. `app/manifest.ts` names the
192px and 512px home-screen icons in `public/brand-logo/` (`just-tile-192.png` and
`just-tile-512.png`).

**What is chosen is a lighter fill, everywhere.** The active session in the terminal rail, a chosen
segment, an applied `FilterChip`, a highlighted command row, a selected table row, the current file in the
tree and the current sidebar entry are all a neutral fill above their ground, with a corner that follows
the thing. A filter or a tab is never blue: blue is the *command*, *where you are* and focus. The one
thing with a blue edge is a card you picked, and it carries a tick as well
([choice card](choice-card.md)).

`components/ui/*` originated as shadcn/ui (new-york, zinc), with its icons rewired to
the Heroicons vocabulary in `components/icons.tsx`. Compose these shared primitives in features;
product-wide control changes belong in the primitives. [`Select`](menus.md#select) looks like a
field, opens a glass menu and takes the choices as children. Select, dropdown and context-menu rows share
`ui/menu-styles.ts`. `ui/menu-item-text.tsx` keeps option names and metadata in one text column.
Every side-panel toggle — the tablet strip's navigation button,
the terminal's rail and Files/Diff, the Files sidebar and details, the logs sources, the ER diagram's inspector — draws its panel's side and
state with `SidebarLeftOpen`/`Close` or `SidebarRightOpen`/`Close` (drawn inline in `icons.tsx`,
since Heroicons has no sidebar): a rounded window with a bar inset on the panel's side, solid while
the panel shows and an empty outline of the same bar while it is hidden. They are drawn one pixel
wide on a 16px grid and render at 16px, where every line lands on a pixel. They mean a panel toggle and nothing else, which is why the Files page's
Places menu is a map pin. `ui/context-menu.tsx` is the right-click menu, drawn from `ui/menu-styles.ts`
alongside the dropdown and select so all three read as one menu; a feature that needs both (the file listing) renders one verb list into whichever
opened. Feature pieces live in `components/<feature>/`: `database/`, `docker/`, `files/`, `git/`, `logs/`,
`metrics/`, `packages/`, `procs/`, `proxy/`, `security/`, `terminal/`, `update/`.
