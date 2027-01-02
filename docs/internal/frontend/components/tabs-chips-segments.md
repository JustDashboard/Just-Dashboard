# Tabs, chips and segments

Views of one page, filters over a list, a closed set of short words, a chart's window, and the
phone's bar between panes. Five controls that look alike in a screenshot and do different jobs.

**Members:** `PageViewLinks`, `ViewTabs`, `ViewTabList`, `useViewTab` (`components/tabs.tsx`,
`hooks/use-view-tab.ts`); `FilterChip`, `ChipStrip`, `ChipCount` (`components/chips.tsx`);
`Segments` (`components/segments.tsx`); `WindowPicker` (`components/window-picker.tsx`); `PaneBar`
(`components/phone-panes.tsx`, whose frame is in [`workbench.md`](workbench.md)).

`DetailWorkspace` and `useDetailRefresh` live in `components/detail-workspace.tsx`.

## Which one

| The reader is choosing | Use | Role a screen reader hears | Not |
| --- | --- | --- | --- |
| which view of this page is on screen (Overview, Journal, Settings) | `ViewTabs` | tab list, tabs, a panel each | a route change: that is a link |
| which subset of the rows is shown, often several at once, with counts | `FilterChip` in a `ChipStrip` | toggle buttons, pressed | a view of the page |
| one answer from short labels, usually two to five (a Python release, a method) | `Segments` | radio group | a `Select` for a closed set; two switches for one row's binaries |
| how far back a chart reaches (1h, 6h, 24h, 7d) | `WindowPicker` | radio group | a popover form with dates: that is `TimeWindow` |
| which pane fills a phone's screen | `PaneBar` | navigation of buttons, one current | a view strip; a tab list |

Editor tabs that close and rename (the query editor's `TabStrip`) and the segmented switcher inside a
form (`ui/tabs` `TabsList`, in the rule and site forms) are their own controls and stay apart. All of
them are drawn the way Just Hub draws them (its `.stitch/DESIGN.md` 4, Tabs and chips, and Segmented
control); see *The look, from Just Hub* below.

## The look, from Just Hub

Since 0.9.1 the product's tabs and segments are Just Hub's. Selection, hover and focus stay three
marks ([`../foundations/states.md`](../foundations/states.md)), and none of them is an underline: the
blue strip under the chosen tab was a colour bar, the mark the product draws nowhere else.

| Control | At rest | Hover | Chosen | Focus |
| --- | --- | --- | --- | --- |
| A quiet tab (`ViewTabs`, `ViewControl`, `ui/tabs` `line`) | muted ink, no ground | `--accent` face, foreground ink | `--control` face, foreground ink | the ring, 2px clear of the face |
| A segment (`Segments`, a joined outline `ToggleGroup`, `ui/tabs` `default`) | muted ink on the track | foreground ink | the chosen fill (`--chosen`, white 7%) with the lit edge (`shadow-edge`), no outline | the ring, inset in the segment |
| A filter chip (`FilterChip`, and the chips drawn by hand on a site's Settings and the log window's presets) | muted ink inside an `--input` line | the row's wash | the chosen fill in place of the line, foreground ink | the ring, outside the chip |

**The quiet tab's face is inside the tab.** With a fine pointer a tab keeps its strip's height
(40px, 36 in a pane, 44 in a flow's source picker). Horizontal tabs and mode strips on touch
need 44px, including the results of a SQL query. Let their parent row grow with them. A
transparent 4px border with the fill clipped inside it (`bg-clip-padding`) draws the face 4px
in from every side. On a desk the face in a page's strip is therefore 32px high.
The inset ring (`focus-ring-inset`) lands in that border, 2px clear of the face. That is the
Hub's ring, and a scroller cannot clip it, which an outside ring on a scrolling strip would be. The
face takes the control's corner (`--radius-md`), so the tab's corner is that plus the border. The tab's
padding is `px-2`, so the label sits 12px from the tab's edge, where the underline left it, and a
strip is as wide as it was.
Under forced colours (Windows High Contrast) the transparent border would be painted in the text's
colour, so there it is `Canvas`, the page's own: the gap stays a gap. Forced colours also repaint
every fill as the page and every ink as the text, which took the chosen face away, so there the
chosen tab (`ViewTabs` and `ViewControl` alike) is the system's selection: Highlight under
HighlightText, kept from that repaint with `forced-color-adjust: none`. The ring stays an outline
in the `Canvas` gap, in Highlight, so selection is still a face and focus a line round it; normal
colours are untouched and keep the face with no outline. On a raised
sheet (the command palette's scopes) the chosen tab takes `--control-hover`, one step up, as the
Hub's palette does: on `--popover` the control face sat a shade off the hover face.

**The segmented control is one track.** A control-filled track under the subtle line
(`--hairline`) with 3px of padding; the segments sit in it and the chosen one is the chosen fill. With
one answer the face is a single
element measured onto the chosen segment, and it slides to the next one (`duration-base`,
`ease-arrive`; reduced motion makes it a jump). With several answers (`type="multiple"`), or until it
is measured, each chosen segment draws its own face. The whole track is the old control's height:
`sm` is 32/40 round a 24/32 segment, `default` 36/44 round 28/36, and `Segments`' `inline` keeps 24/32
with a 2px track round an 18/26 segment.

**The chosen face has no outline.** A chosen segment or chip is `--chosen`, white at 7%: one soft step
up from whatever it sits on (the track, a card, a sheet), the same in each. Until 25 Nov 2026 a chosen
segment was a `--popover` face, darker than its track, under `--border-strong`, and a chosen chip the
accent ground under the same line. The bright line round the answer was louder than the answer, and
the Hub took it off the day before. A segment keeps the lit top edge; a chip has none, since the chip
at rest is a line and no face.

**Under forced colours the chosen one is the system's selection.** Forced colours (Windows High
Contrast) repaint every fill as the page and every ink as the text, so a chosen chip, segment or tab of
the shared kit (`ui/tabs`) read as any other. There each takes Highlight under HighlightText, kept from
that repaint with `forced-color-adjust: none`: the chip's face, a segment's own face and the face that
slides under the segments, and a `TabsTrigger` in either look. A chip's ring is drawn outside it, on
the page, so it is Highlight; a segment's and a kit tab's ring is inset, inside the Highlight face, so
it is HighlightText. Normal colours are untouched. `components/chosen-forced.test.js` and
`forced-colours.spec.ts` hold it. The two strips drawn by hand as chips take the same classes: a
site's Settings parts (`proxy/site-settings.tsx`, whose count takes HighlightText there too) and the
log window's presets (`logs/time-window.tsx`), each with its own case in `forced-colours.spec.ts`.

## Page views

For two or more addressable page views of the same resource, set `pageViews` on `Tabs`
(or the root-owning form of `ViewTabs`). Put `ViewTabList` first and `TabsContent` panels
beside it. See the package detail in `components/packages/package-page.tsx`. A view that owns
its own route uses `PageViewLinks` with native anchors and `aria-current`. Tab moves between
those links and Enter follows one. TLS tools and Assistant use this form. The phone chat's
pane bar already includes Settings. Below `lg` the chat passes `hideControls` to unmount
the chooser and its open popover together, leaving the conversation mounted.

A compact page picker can share its line with a related control in `trailing`, as Traffic
does with its chart device. If the two labels need more room, the second control wraps.
Below 16rem of space, even a single picker gives the view name the width of the View prefix.
The prefix stays in the accessible name. A workbench keeps its own compact control.

Keep a workbench's full width. When page-level choices belong in an existing 40px header,
use `pageViews="workbench"` for a compact picker in that header, as in MongoDB Schema and
Aggregations and the Redis console. Its 36px button uses `hit-area` for a 44px touch
target. The Redis console reserves the whole 44px above the 1px divider on touch and
keeps the 40px header with a fine pointer. Inside a pane, keep document strips, log modes and
field choices with the content they affect. The local switch inventory in
`src/page-navigation.test.js` checks the labels and call sites, including custom switches.

`usePageViewLayout` measures the width available to the controls and body. From `xl` with 1024px inside the gutters they
share it as a 176px vertical list, a 24px gap and at least 824px for the view. The enclosing
page can grow to 1640px including gutters, the same as a page without views. Waiting for
the global sidebar at `xl` prevents a wider window from losing the list. Below either
threshold one View button opens
the same named list with all permitted views. It fills the visible screen on a phone,
including in landscape. Back returns to the current view without selecting another one.
In a picker, a pointer activates on click. If leaving requires a decision, the picker
closes as the question opens so **Keep editing** returns to the form. Keyboard and
assistive activation go through the same page checks.
The active name, count and attention dot stay
visible when closed. `PageViewContext` carries this decision only as far as the next tabs
root. `PageViewsWaiting` reserves the controls and takes the loading body as its children.

For tabs, Up and Down move focus. Home and End reach the ends. Enter or Space activates the choice.
Escape dismisses the picker and restores focus to its button. When resizing replaces a
focused chooser, focus moves to the new button or the selected item. A focused field in
the panel keeps focus. Only the selected page tab sets `aria-controls`, since a page can
mount its panels one at a time. Keep disabled choices, counts and unsaved changes accessible.
The existing page handler still owns the URL, draft checks and lifetime of each panel.

The compact picker animates independently of the page. Before comparing loading
and loaded positions, wait for `stillFrame(page)` in `tests/browser/risen.ts`, as the Docker
network and Intrusion specs do. This keeps the exact bounds checks meaningful throughout
the transition between waiting and loaded content.

Use `pageViews="focus"` for Docker, VM and GitHub details with full-height tools.
`DetailFrame` and `DetailHead` keep the identity aligned with the list. On a short touch
screen the back arrow sits beside the identity and retains the parent link's accessible name.
Keep 16px after the identity. A link in its last line of facts reaches 14px below that line
on touch and needs to clear the view picker.
The frame can scroll when a warning or the keyboard takes room from the active panel.
Use `DETAIL_SCROLL` on the scrolling panel to keep the page inset available to its rows.
For Docker and VM readings, `READING_SCROLL` limits that space to 0.75rem from `sm` up
so rows in a plain panel can extend into the gutter without adding a horizontal scrollbar.
`READING` and `WORKBENCH_PANE` share the remaining space. Focus trades the list for the picker and
gives the tool the whole width without changing the URL or unmounting the panel. When the
controls have less than 18rem the Focus button keeps its icon and accessible name, giving
the remaining room to the active view. Verify
the geometry, keyboard behavior and panel lifetime in `page-views.spec.ts`.

## DetailWorkspace

Use `DetailWorkspace` for a keyed resource that owns its data reads beneath a stable workspace.
The Docker container, image, network and volume pages and the GitHub repository use it.
Pass the accessible workspace `name`, its existing `stateKey` and the keyed detail as children.
It places that detail in `DetailFrame` on both phone and desktop. Keep a direct `Workspace` for
screens that manage the refresh themselves or need extra row, search or command handling.

The mounted detail calls `useDetailRefresh` with the function that reads its data again.
On a change of resource the old registration is released. F5, the workspace refresh shortcut
and the command palette all reach the current reading. The wrapper adds no focus stop and
leaves loading, errors and panel selection to the caller. See `components/docker/image-page.tsx`
and the address and refresh checks in `docker-image-page.spec.ts`.

## ViewTabs

With `CompactViews` enabled, a page-size `ViewTabList` with more than five choices shows its first
four (or its designated primary views), plus the current tab and any tab with a status dot.
More tabs reveals the rest in place, without changing the selected view. The container page
keeps Overview, Logs, Configuration and Shell when available. Smaller pane strips stay as they are.

The strip of a page's views, on Radix Tabs: the arrow keys move along it, Home and End reach its
ends, the focus roves, and each tab names the panel it shows.

**Inline anatomy.** A strip with a bottom hairline. Each tab is the label at the body size (14px), medium,
the muted ink at rest and the foreground on a control face when chosen. A count sits after the label
(`ChipCount`) and a dot marks a view that wants a look. A `trailing` slot at the right end holds a
search or a verb, outside the tab list.

```tsx
const VIEWS = [
  { key: "overview", label: "Overview" },
  { key: "journal", label: "Journal", count: errors },
  { key: "settings", label: "Settings", dot: unsaved ? { tone: "warning", label: "not saved" } : undefined },
] satisfies TabView<View>[]

const [view, setView] = useViewTab(VIEWS)

<ViewTabs pageViews label={`Views of ${unit.name}`} views={VIEWS} value={view} onValueChange={setView}
  rootClassName="min-h-0 flex-1">
  <TabsContent value="overview">…</TabsContent>
  <TabsContent value="journal">…</TabsContent>
  <TabsContent value="settings">…</TabsContent>
</ViewTabs>
```

| Prop | What it does |
| --- | --- |
| `label` | The tab list's name, required: "Views of nginx.service". Keep the `Views of <name>` form. |
| `views` | `{ key, label, count?, countRoom?, dot?, disabled? }[]`. A count of 0 is not drawn. `countRoom` (1, 2 or 3 figures) is for a count the page reads after it draws the strip: its room is held from the first paint, empty while the count is undefined or 0 and holding the figure once known, so the tabs after it stand still as it lands (D11); a page opts in with `count: data ? n : undefined, countRoom: 2`. Without it a count takes its room only once drawn. `dot` is `{ tone, label }`; the label is read after the tab's name. |
| `value` | The view on screen. |
| `pageViews` | Places the chooser alongside the panel or above it when space is tight. Use `"focus"` for an expandable tool and `"workbench"` for a toolbar picker. |
| `onValueChange` | Given, `ViewTabs` holds the `Tabs` and its `children` are the panels (`TabsContent` from `ui/tabs`). Left out, it is the strip alone and stands inside the caller's `Tabs` (`ViewTabList` is that strip by name). |
| `size` | `md` for a page (40px by default) or `sm` for a pane or workbench (36px). Both reach 44px on touch. |
| `mono` | The labels are names a machine wrote: units, keys, files. |
| `sticky` | Holds the strip at the top of its scroller, on the panel's ground. |
| `trailing` | Controls at the right end, outside the tab list. |
| `hideWhenSingle` | With `onValueChange` only. Draws no strip with one view or none: one tab is a title, not a choice. The panel then has no tab to be labelled by, so it is a plain box, not a tab panel pointing at a trigger that is not there and not a tab stop. What the view holds names itself (an account's view is a region named for it); a second region of the same name round it would be one landmark twice. A `Tabs` inside that panel is tabs again. |
| `className`, `rootClassName` | The strip's box; the `Tabs` it holds. |

**States.** Chosen: the foreground ink on the `--control` face, a count in the label's ink. At rest:
the muted ink, a count in `--faint`. Hover: the `--accent` face and the foreground. Focus: the ring,
inset in the tab so the scrolling strip cannot clip it, 2px clear of the face. Disabled: `--faint`, no
hover.

**Inline controls on a phone.** The strip never wraps. When the views run past the edge it scrolls sideways with no
scrollbar, and the edge they run under is shaded (a mask on the list, 32px), so the cut tab reads as
more rather than as a word cut short. The chosen tab is scrolled into view, clear of the shade, when
the strip mounts and whenever the view changes, so a `?tab=` link to the fifth view opens with it on
screen. The strip scrolls sideways only: a strip below the fold does not move the page.

**The address.** `useViewTab(views, { param, remember })` returns `[view, setView]`:

- `param` is `tab` (the default) for an item's pages and `view` for a workbench's views.
- The first view is the bare address; choosing it takes the parameter out.
- A view is replaced in the history, never pushed, so Back leaves the page.
- A value the page does not have opens the first view.
- An address that changes under the page is followed.
- `remember: "<page>.<thing>"` reopens a bare address on the view last chosen on this screen
  (`useViewState`), and a link that names a view is remembered in its turn.

`pickView` and `viewSearch`, the hook's two rules as pure functions, are held by
`hooks/use-view-tab.test.js`.

**Not this.** A strip whose tabs change the route is links in a `nav` with `aria-current="page"`;
since 0.6.7 the rail lists a section's pages and the product has no route-level strip. Use `Segments` for a form choice.

For an in-place mode switch without a separate panel, `ViewTabs` takes `mode="buttons"`
(or `mode="navigation"` for a named navigation region). It exposes the chosen button as pressed,
keeps each available choice in the tab order and brings the selected view into sight on a phone.
See the Files search for a switch that returns focus to the input.

`ViewControl` gives one child the same selected, hover and focus states. Use it for a link with
`aria-current` or a specialised control like the query editor's closable tabs. Its `selected` and
`size` control the face. The child keeps its own semantics and keyboard handling. Use the full
strip for ordinary views. The tab-strip rule guards the shared implementation.

## FilterChoices

Use `FilterChoices` for a single applied filter when all the chips would occupy several lines
above the results. Give it the `all` option, the other `options`, the selected `value` and
`onChange`. Each item keeps its label, count, mark and warning tone at both sizes. A missing count
means the result is unknown. Keep an applied filter in the list even when its count reaches zero.

Docker inventories, API keys and dashboard users use the same choices as individual chips
from `sm` up. Set `showAll` to include an explicit **All** chip in a group. A labelled
`ChipStrip` exposes its label as a group name. Pressing the active chip
clears it. On a phone **Filters** opens the entire set as radio items with the clearing option first.
The trigger names the applied filter. Keep independent switches outside this menu.
Use `menuLabel` to keep this same menu at every width when the filter is secondary to
another choice, such as **Source type** next to **All** and **Picked** in a backup's settings.

## FilterChip, ChipStrip and ChipCount

A chip narrows a list to a subset. It is a toggle button (`aria-pressed`), so several can be on.
Two chips in a toolbar are not toggles, and say so. **Clear** (every filter at once) is an action:
a `FilterChip` without `selected`, in the face every chip has at rest, so a reader hears no
"pressed" and nobody sees a filter called Clear that is on. **A chip that opens a menu** of the
choices (the Containers page's project) keeps the chosen face while one is chosen but passes
`aria-pressed={undefined}`: it is a menu button (`aria-haspopup`, `aria-expanded`), and the choice
is in its name ("Project: shop").

**Anatomy.** 28px, squared (`rounded-lg`), the hint size (12px), an edge at rest
(`--input`) and, chosen, the chosen fill (`bg-chosen`) in place of the edge, the face a chosen segment
has. Under a finger each chip reserves at least 44px of width, even for a short label such as
*All* or *1h*. The `hit-area` extends the face vertically to 44px. A single row still takes
28px in the layout. Keep the first 8px below the last row clear. For example, API keys uses
top margin on the following list. Padding on that list would intercept the bottoms of the chips.

`ChipCount` is the count after a chip's or a tab's label: tabular, the micro size, in `--faint`
(4.5:1 on every ground a chip sits on) and in the label's own ink inside a chosen chip, tab or
segment, which set `--count-ink`. It used to be the label's ink at 80% opacity, which the one-mode
rule forbids. A legend chip can colour its count (`text-warning`). The fleet omits a filter
with no matches and uses danger ink for a non-zero failed count. Use `<ChipCount menu>` in a
menu to keep the count clear of the check mark as a long name wraps.

[`DayCounts`](readings.md#daycounts-and-daycountswaiting) keeps all four log filters visible,
including measured zeros, and draws them without the chip's edge, as one group. Each count
provides its own touch height. The group wraps according to its width so every count can be read
without scrolling sideways.

`ChipStrip` is the run the chips sit in. The links between a proxy site's settings use the same
strip with their own routes and markers. On a phone it scrolls sideways and bleeds to the page's
gutter (`--page-inset`, 20px until the page names it), so the chip cut at the edge is cut by the
screen; from `sm` it wraps. The bleed is sideways only. It used to step out above and below as room
for the focus ring, and inside a `space-y` stack that negative margin replaced the gap, so the
certificate sources sat flush on the first certificate (PGP-06). On a phone the ring is drawn inside
the chip instead. It scrolls sideways only (`overflow-y: hidden`): under a finger a chip's 44px press
box reaches 8px past its 28px face, and a strip that scrolled both ways moved up and down under a
thumb swiping it along. The strip clipped that reach but still held the part below as content (36px
of scroller showing 28, until 0.9.22), so a chip pressed only as its face. Under a finger the strip
now makes the room itself, at every width: 8px of padding above and below, 16px taken back by its top
margin only (so a `space-y` stack's gap below it stays its own, PGP-06), and drawn 8px lower
(`top`). It is its line in the layout, where it was (a strip that wraps from `sm` too), and every
press box is all of 44px inside the scroller, as the touch standard asks
([`layout-phone.md`](../foundations/layout-phone.md)). Its padding is drawn over its neighbours, so
the strip presses nothing itself (`pointer-events: none`, its children `auto`), and a neighbour's
press box under it keeps its presses. A swipe lands on what is under the thumb, so one that started
between two chips, or in the bleed before the first, fell through to the page and the strip did not
move: each chip's press box reaches a pixel past half the gap to the next (`--strip-gap`, 6px; Ports
spaces its runs 12px apart and says so there rather than with a `gap-x-*` of its own), 4px inside a
`role="group"` of chips, and the first's and the last's reach into the strip's bleed or its own
padding, which it names as `--strip-edge`, also where a group opens or closes the strip.
The same inset sets horizontal scroll padding, so moving focus to an end chip brings the whole
target inside the viewport, including when the text ends at a fractional pixel. An empty
`aria-hidden` rule between two runs takes the line's 44px and the gap on each side; one that stands
further off pads itself (`box-content px-1 bg-clip-content`, Backups' coverage and the log lens)
rather than taking a margin nothing covers. A caller that bleeds by another amount sets
`--strip-edge` rather than its own margin and padding (a webhook's deliveries in a sheet, 16px; the
lifecycle feed, 8px), a strip in a bar that pads its own ends names that padding (the log lens and a
database's statements, 8px), and a strip that wraps on a phone sets it to nothing. The press boxes
lie under every face (`z-index: -1` inside the strip's `isolation`), and a group of chips presses
nothing itself. On touch screens wrapped lines leave 16px between their 28px faces. The 8px
above and below each face bring the targets to 44px without overlap. Groups that wrap inside a
strip inherit the same gap. The `[data-chip-strip]` rules under `@media (pointer: coarse)`
in `globals.css` are unlayered so a
caller's own `py-*` does not undo the room; the strip's position and top margin and its children's
`pointer-events` are the rules' too, so a strip that should stick or hide stands in a box that does. `pointer: coarse` is the primary pointer, as `hit-area` reads it:
a mouse's press box is the chip's face, so under one (a touch laptop driven by its touchpad too) the
strip is the plain 28px scroller it always was, and a wheel anywhere over it scrolls it. A
`scroll-affordance` strip draws its edges the chips' height. A strip that wants space around it
stands in a box that has it (API keys, the database access lists, CrowdSec), and a bar that took its
height from the strip's padding holds it with a `min-h` (the log lens bar).

A strip in a bar beside other controls (the log lens, a database's statements, a project's request
log) stays one scrolling line from `sm` up too: `oneLine`.

`touch-targets-pages.spec.ts` holds each strip on the Sites, Containers and Images lists to one 28px
line in the layout with nothing more inside it and every chip in it to a 44px press box, a swipe
from a chip, a gap or the bleed to moving the strip, every point along the line of the Ports,
Backups and Audit strips (a wider gap, a rule, a group at either end) to landing in the strip, a
wheel over a gap on a narrow window under a mouse to scrolling it, and at 820 under a finger the
lens's one-line strip to 44px press boxes and Audit's wrapped strip to its lines' footprint and
every point of every face to pressing its own chip. At 844×390 it tests the edges of the
filters on the new and edit backup pages and the *All* chip beside *Administrators* on Accounts.

| Prop | What it does |
| --- | --- |
| `bleed` | `true` (the default) reaches the page's gutter on a phone; `false` keeps the strip in its box, for a strip inside a form, a dialog, a pane or a rail. |
| `oneLine` | One line that scrolls sideways at every width, for a strip in a bar beside other controls. |
| `role="group"` and `aria-label` | Name the run when the chips are a question of their own ("Which extensions are listed"). |

```tsx
<ChipStrip role="group" aria-label="Source">
  {SOURCES.map((source) =>
    counts[source.key] > 0 ? (
      <FilterChip key={source.key} selected={shown.has(source.key)} onClick={() => toggle(source.key)}>
        {source.label} <ChipCount>{counts[source.key]}</ChipCount>
      </FilterChip>
    ) : null,
  )}
</ChipStrip>
```

**Not this.** One answer of a few words is `Segments`. A filter is chips first, then the search, in a
`Toolbar`, in lists and rails alike (NET-13).

## Segments

Use `Segments` for a fixed set of short labels, usually two to five. Runtime versions and
replica counts can have more options. Let these scroll inside the field. `Segments` owns
the only single-choice `ToggleGroup`. Pressing the selected segment keeps it selected.

| Prop | What it does |
| --- | --- |
| `label` | The group's name. Inside a `Field` it may be left out: the field's visible label names the group (`aria-labelledby`), because a `<label for>` cannot name a group. One or the other is required. |
| `value` | The choice; a value that is none of the options (a dragged chart span) shows none chosen. |
| `options` | `{ value, label, ariaLabel?, title?, icon?, mono?, disabled? }[]`. Use `ariaLabel` to spell out a short time range or name an icon. Use `title` for a longer preset description on hover. A disabled option stays visible. |
| `onChange` | Hears a new choice only. |
| `onReselect` | Hears the chosen segment pressed again, for one that opens something (a typed range). |
| `activation` | Defaults to `automatic`. The arrow keys move and choose in one step, skip unavailable answers and wrap at the ends. Use `manual` when changing the choice immediately performs an operation, reveals a secret, replaces a draft or moves focus elsewhere. Arrows then move focus and Space or Enter confirms. |
| `size` | `inline`, 24px (32 under a finger, pressing as 44), in a toolbar or a row; `sm`, 32/40, beside a section title or over a chart (the default); `field`, 36/44, on a form's line beside an input. |
| `fill` | Shares the whole width equally. With `fill="auto"` on phones each label takes the space it needs first, then the choices share the remaining width. |
| `scrollable` | Keeps the track on one line with edge fades and brings the active option back into view after rotation. Combined with `fill`, each option reserves its full label before the track shares the rest of the width. The track keeps the height set by `size`. |
| `presets` | Draws separate buttons that can wrap. Use this for starting values the reader can also type, such as a schedule or a database variable name. |

Inside a `Field` it is also described by the field's hint and error. Labels are `text-xs`; the
segments not chosen step back to the muted ink, and the choice is the chosen fill that slides (*The
look, from Just Hub*). A caller that pinned a segment's height for a dense header (the ER diagram's
detail, the Data editor's boolean and JSON switches) pins the segment inside the track, so the whole
control keeps the height it had.

On touch screens each choice reserves at least 44px of width. Certbot methods, site
auth servers and the Features scope and preset use `fill="auto"` to keep every choice visible in a narrow form. Larger text can
move choices to a second row, with room for a full press on both rows. Use a scrollable track when
one line of choices can be wider than its header. For presets, the group keeps the same
keyboard navigation and selection behavior across rows. A custom value can leave all
presets unselected. In forced colours a selected preset takes the system selection colours,
with the focus ring outside its face. A joined segment keeps the ring inside.

```tsx
<Field label="Python version" hint="The release the build image runs.">
  <Segments fill scrollable value={version} options={VERSIONS} onChange={setVersion} />
</Field>
```

Use `FilterChip` for a filter that can be cleared by pressing it again. Use `Select` for a long
list of answers. A group of independent, related toggles uses `ToggleGroup type="multiple"`.
Only `Segments` owns a single-choice `ToggleGroup`.

## WindowPicker

How far back a chart reaches. `WindowPicker` uses one scrollable `Segments` at `sm` across
Metrics, Database Activity, Network Traffic, VPN history and Docker events. The default label is
"How far back the charts reach". A single chart can give its group a more specific name.
Use `fill` when a phone gives the range a row of its own, as Metrics and Network Traffic do.
The track shares the width evenly while all labels fit. A wider label can take more space.
When the full set no longer fits, only the track scrolls. Each choice retains at least 44px.

```tsx
<WindowPicker windows={WINDOWS} value={zoomed ? "" : window} onChange={setWindow} />
```

What a page adds around it stays the page's: Metrics' pan and zoom-out once a span is dragged
(`value=""` while it is), the traffic page's typed range (`onReselect` reopens its form). The log
console's `TimeWindow` is a popover form, not this.

## PaneBar

Each stop at the foot of a phone's frame is normally 56px tall, with the glyph above its
label at the hint size. Below 18rem of bar width the stops can grow to fit enlarged labels.
On a touch screen under 30rem tall, a bar at least 512px wide (`@pane-row/panes`) puts the
glyph beside the label. Enlarging the text keeps this layout. Each stop is then
`max(44px, 1.5rem)` tall, with room for the count beside the glyph.
The bar clears the home indicator and hides from the break up.
A press shows the menu hover wash immediately. The frame and its panes are in
[`workbench.md`](workbench.md).

It is a `nav` of buttons, and the stop on screen is `aria-current="page"`: each pane is a page of its
own on a phone, the way an app's bottom bar moves between them. Each stop is a Tab stop. It is not a
tab list: it used to claim `role=tablist` with `aria-selected` and had no arrow keys and no panels it
named, so a screen reader announced keys it did not answer (PRM-37). A spec finds a stop with
`getByRole("navigation", { name }).getByRole("button", { name })` and asks which is shown with
`toHaveAttribute("aria-current", "page")`. A count is the stop's `aria-description`, not part of its
name.

## What enforces it

- `components/tabs.test.js`: the chosen quiet tab is a control face with no underline, the face sits
  inside a tab that keeps its height and an inset ring, every panel is labelled by a tab that is
  there and a lone view's panel is no tab panel, under forced colours the chosen tab is the
  system's selection and only there, a segmented control is one track with the
  chosen fill and no outline (24px at `inline`, separate controls with `spacing`), and a chosen chip
  trades its line for the same fill.
- `hooks/use-view-tab.test.js`: the address parameter, the remembered view, the fallback to the first.
- `components/phone-panes.test.js`: no page draws a foot bar by hand; the bar is a nav of buttons
  with the shown stop current and its words at the hint size.
- Browser specs that drive these controls: `phone-panes`, `logs-views`, `database-performance`,
  `proxy-site-page`, `network-device-page`, `deploy-settings-a`. `proxy-site-page` also holds the forced-colours
  selection and ring apart.
- The tab-strip rule reserves the raw tab list for shared tabs. The toggle-group rule guards single selection.

## Related

[`forms.md`](forms.md) (a closed set of short words, a run of filter chips),
[`search-toolbar.md`](search-toolbar.md) (chips before the search), [`workbench.md`](workbench.md)
(the phone's panes), [`../foundations/type.md`](../foundations/type.md#8-type) (the view strip's
size).
