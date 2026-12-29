# Layout and the phone

## Breakpoints

Viewport breakpoints are for the page's frame only: the shell, the rail, the bottom bar and whether
a pane is shown.

| Name | Width | Means |
| --- | --- | --- |
| `sm` | 640 | a field row stops stacking; a toolbar fits one line |
| `md` | 768 | the sheet gains its edge and the page gutter becomes 32 |
| `lg` | 1024 | a workbench may show another column if the tool has room |
| `xl` | 1280 | the sidebar appears. A local list requires 1024px inside the remaining gutters. A detail can hold its identity above the scrolling body (D9) |
| `2xl` | 1536 | rarely: a second column of readings |

No other viewport widths. In code, `lib/breakpoints.ts` exports `BREAKPOINTS` (in rem, as
Tailwind writes them), `breakpointQuery`, `useBreakpoint("lg")` (from that width up) and
`useBelow("sm")`, so nothing writes `useMediaQuery("(min-width: …px)")` by hand.
`useIsPhone()` in `hooks/use-mobile.ts` means below `sm`.
`useIsMobile(shellRem)` tells the shell to hide the permanent rail below `xl` or when text growth
leaves less than 80rem. Navigation then fills a phone screen and uses a drawer on wider displays.

When opening a screen, use `usePhoneScreen()` and the matching `phone-screen:` variant.
This includes a phone turned sideways (coarse pointer and less than 30rem tall). Keep the
query in `PHONE_SCREEN` and the variant in `globals.css` together. The [overlay](../components/overlays-confirm.md#the-phone)
owns the safe edges and keyboard. The page underneath keeps its place.

## Container queries

A block that can render at more than one width at one viewport width (a detail column beside a
rail, a band's half, a sheet, a card grid) answers to its container, not to the viewport. So does
any rule that would otherwise have to subtract a rail's width.

Changing the root text size can leave the column just as wide. The shared observer in
`use-column-width.ts` measures one rem and gives the body the same text size through
`--measured-rem`. This lets Firefox update container queries without waiting for a
window resize. Check both enlarging and restoring text on the same page before rotating.

| Container | Declared on | Sizes |
| --- | --- | --- |
| `@container/page` | `Page` | `@3xl` 48rem, `@5xl` 64rem, `@6xl` 72rem |
| `@container/detail` | the detail column | the same scale |
| `@container` | a row, a band's half, a form card | `@xl` 36rem, `@2xl` 42rem, and `--container-stack` 38rem for "this row stacks" |

The page, detail and security frames share `page-inset`. Below `md` the gutter stops growing
at 20px when text is enlarged. Edge-to-edge controls and panels read `--page-inset` so their
edges keep lining up. From `md` the gutter is 2rem.

## Layers

Named utilities, never a raw `z-` number.

| Layer | Utility | Value | For |
| --- | --- | --- | --- |
| raised | `z-raised` | 10 | a sticky cell, a chip over a chart, a pinned column |
| sticky | `z-sticky` | 20 | the top bar, sticky table and grid heads, resize handles |
| pane overlay | `z-pane` | 30 | a workbench's side column laid over the work below `lg`, a drop target |
| float | `z-float` | 40 | the floating save bar, the assistant dock, held sessions: one bottom stack |
| immersive | `z-immersive` | 45 | the full-screen map, ER diagram, terminal and remote screen |
| overlay | `z-overlay` | 50 | dialog, sheet, popover, menu, hover card, lightbox |
| tooltip | `z-tooltip` | 55 | a tooltip, above the dialog it may sit in |

## Control sizes

One height per density. A touch screen (`pointer: coarse`) gets the taller box from the token, so a
call site never writes `h-11 sm:h-9`.

| Density | Fine | Touch | Button | Field | Icon | Label |
| --- | --- | --- | --- | --- | --- | --- |
| dense | 24 | 32, with a 44 hit area | `xs`, `icon-xs` | — | `size-3` | `text-xs` |
| compact | 32 | 40, with a 44 hit area | `sm`, `icon-sm`, `IconAction` | `Select size="sm"` | `size-3.5` | `text-body` |
| regular | 36 | 44 | `default`, `icon` | `Input`, `Select`, `Textarea` | `size-4` | `text-body` |
| large | 40 | 48 | `lg`, `icon-lg` | — | `size-4` | `text-body` |

Page search (`SearchInput`) is 32px from `sm` up and 44px below it. Dense search is 28px.
Both are 44px on touch.

`buttonVariants` and `toggleVariants` set `--control-h` per size with a `pointer-coarse:` step
and draw `h-(--control-h)`, so a caller's `h-*`, `size-*` or `h-auto` still wins at every pointer.
Dense and compact sizes, `Switch`, `Checkbox` and the `Slider` thumb carry `hit-area`: a 24px
press box under a mouse and 44px under a finger, drawn by an `::after` so the row does not grow.
`Input` and `InputGroup` are `h-11 sm:h-9 pointer-coarse:h-11`. No control carries a drop shadow.
Editable fields share `fieldSurface`, a dark inset fill and a distinct border. Select
triggers and outline buttons use `--control` with a hairline and `shadow-edge`. Checkboxes
and unchecked switches draw `--border-strong` on `--control`.

`hit-area` gives an inline text button or a link in a row the same press box without growing
the row. The utility comes before the position utilities in the stylesheet, so a caller's
`absolute` still places the control.

An ancestor that cuts what leaves its box (`truncate`, `line-clamp`, an overflow) cuts the press
box too: cut the words inside the control (`<span className="truncate">`), not on it, or make the
control the line's own height. Inside a scroller, or at the edge of one, a press box must not
reach past the scroller's content: it makes the scroller scroll. Keep it to the control sideways
(`after:inset-x-0`) or entirely (`after:inset-0`), and size the control instead. Terminal's tab
strip gives its arrows and New window their own 44px touch slots and keeps the 44px Close
target within the tab.
`tests/browser/touch-targets-pages.spec.ts` checks press areas and scrollers. The checks in
`tests/browser/touch-edges.spec.ts` also test which element actually receives the outer pixels of
a press. Include a real tap when it could navigate to a different page or open a different action.

## Named layout values

`grid-cols-main-end` (`minmax(0,1fr) auto`), `grid-cols-start-main`, `grid-cols-start-main-end`,
`grid-rows-fill`, `w-rail` (18rem), `w-inspector` (22rem), `h-workbench` (`min(75svh, 40rem)`),
`max-h-rail`, `glyph-inline` and `code-inline`. A grid template that appears once and a table's
column percentages stay arbitrary: they are layout.

## The phone

Layout follows width. Target size also follows the pointer. A landscape phone or a tablet still
needs 44px to press a menu item, go Back or close a panel. A compact face may use `hit-area` if
the whole target is reachable and clear of its neighbours. A phone's browser can reduce the
visible height or pan over the page when a keyboard opens. Keep the focused field and the
panel's actions within that visible area. Back closes the top layer first where supported.

`useShortTouch()` in `lib/breakpoints.ts` detects a coarse pointer with less than 30rem of
viewport height. Files and SQL Query use it to keep pane navigation after a phone rotates.
For a section with its own measured space, use that space. Git Changes lets the file list and
commit form scroll together whenever their pane has at most 24rem of height.

When text enlargement leaves a toolbar less than 18rem, use `compact-toolbar` on the
strip of controls. It keeps the 4px spacing scale for gutters and marks, while text still
follows the reader’s preference and buttons keep at least 44px of width. Apply it only to
the controls. Content and list rows need to grow with their text. On short touch screens
keep compact spacing across the top strip at any width and on the
[pane bar](../components/tabs-chips-segments.md#panebar) when it fits icons beside labels.

Count the home indicator once. `PaneBar` includes it in the bar's measured height. Without
a pane bar, the first floating bar or dock clears it directly. `--bottom-stack` reports how
much of the window the controls cover. Leave enough scroll room to reach the last field and
put feedback above the controls. Test a wrapped Save bar, a long error, an open keyboard,
panning in navigation and rotation with a cutout on one edge in `phone-actions.spec.ts`,
`phone-toasts.spec.ts` and `phone-overlays.spec.ts`.

| Rule | Held by |
| --- | --- |
| No page spills sideways at 390. | page specs at 390 (`network-ui.spec.ts`: no sideways scroll on a phone); convention |
| A page of several panels is one full-height pane over a bar at the foot (`PaneBar` and `paneShown` in `components/phone-panes.tsx`). Never stacked scrolling boxes. | unit `phone-panes.test.js` (no hand-drawn foot bar) |
| An item's details are a page, not a stack of sheets. | D9 |
| Lists become cards; nothing is cut off; a table is not scrolled sideways for its main reading. | convention |
| A field keeps 16px text on a touch screen (iOS zooms on less), whatever class its caller passes. | spec `touch-targets.spec.ts` (*a field asked for text-xs is still 16px and 44 tall*) |
| A pressable target is at least 24px, and 44px on touch. | spec `touch-targets.spec.ts` (`Button` sizes and `Switch`), `touch-targets-pages.spec.ts`, `shell-phone.spec.ts` (*the strip's controls and the drawer's rows are a finger tall*) |
| A log at a page's foot is a card per source into the Logs page, never a console inside the page. | `EmbeddedLog` (`components/logs/embedded-log.tsx`); unit `embedded-log.test.js` |
| `text-hint` is 12px and `text-micro` 11px, on a phone and a desk alike (T1, folded into the scale in 0.9.1); a phone keeps micro's 15px line. | `globals.css` (the type `@theme`, and `@media (pointer: coarse)` for the line) |
| Hover reveals are for real pointers only; on touch the controls are drawn. | spec `design-system.spec.ts` (*row actions … are visible without a pointer*) |
| The page clears the home indicator and the notch (`viewportFit: cover`, safe-area utilities). | `app/layout.tsx` (`viewportFit: cover`, `themeColor`, `interactiveWidget`); `pt-safe` … `mb-safe` |
| Canvases (the server map, the ER diagram, the boards) pan and pinch like Excalidraw, and arrow keys pan and move on them (T10). The map's inspector also moves a box or a system with buttons, for a pointer that cannot drag. | unit `canvas-move.test.js`, `canvas-keys.test.js`; spec `server-map.spec.ts`, `database-schema.spec.ts`, `boards-ui.spec.ts` |
