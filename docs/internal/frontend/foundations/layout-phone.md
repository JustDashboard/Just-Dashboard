# Layout and the phone

A phone is not a narrow desk. Each page is one screen of an app: its name first, its parts as a
switch under the name, its lists as groups, and one tab bar at the foot of every screen.

## The phone

### The tab bar

**One bar, on every screen.** It holds *Overview*, *Projects*, *Files* and *More*, with a separate round
*Search* button beside it. It is `glass-bar`, it floats 1.25rem from the sides and stands above the
home indicator, and its words are 11px under a glyph.

- The section you are in is lit. A page outside the first three lights *More*.
- It respects the sections an account hides and what the account may do.
- *More* opens the whole navigation as a page. The server's name, the switch to another server and
  the version stand at the top of it.
- What is running (a held terminal, a remote session) stands above the bar.
- Content fades out under the bar, and the last row can always scroll clear of it.

It gives way only to something that needs the whole screen: the terminal, the editor, a remote desktop, a
virtual machine's screen, a drawing, a chat with the assistant, an open keyboard, and a form or a dialog
that is a page of its own. Each of those has a way back at the top.

### The page

- **The page's name is the title.** It stands at the top left with its one command and `⋯` beside it. The
  product's name is not on the screen. A page inside another has a round back button before its name.
- **Panes are a switch under the title.** A page of several panes shows one at full height, and a segmented
  control or a scrolling row of capsules directly under the title moves between them. There is never a
  second bar at the foot. `PaneBar` and `paneShown` (`components/phone-panes.tsx`) do it.
- **Lists are groups** of rows 44px tall or more, on a ground one step up from black, with a 26px corner.
- **Nothing is cut off.** A table becomes rows. It is not scrolled sideways for its main reading.
- **An item's details are a page**, not a stack of sheets (D9).
- **A long log is a link** into the Logs page, never a console inside another page (`EmbeddedLog`).

### Under a finger

- 44px to press, and 8px between two targets. A face may be smaller when `hit-area` makes up the rest.
- A button with words is a capsule and a button with a glyph is a circle.
- A menu's rows are 44px. A menu with much in it is a page.
- A field is 16px, because iOS zooms into a smaller one.
- What a pointer reveals is always drawn, because a finger has no hover.
- Every canvas can be panned and pinched, and moved with keys and with buttons (T10).

| Rule | Held by |
| --- | --- |
| No page spills sideways at 320 or 390. | page specs at 390 (`network-ui.spec.ts`); convention |
| A target is at least 44px on touch and 24px under a mouse. | spec `touch-targets.spec.ts`, `touch-targets-pages.spec.ts`, `touch-edges.spec.ts` |
| A field keeps 16px whatever class its caller passes. | spec `touch-targets.spec.ts` (*a field asked for text-xs …*) |
| One full-height pane at a time, with no hand-drawn bar. | unit `phone-panes.test.js` |
| A phone's bar and its search button are the only live glass at rest. | spec `design-system.spec.ts` (*no page at rest blurs more …*) |
| The page clears the notch and the home indicator. | `app/layout.tsx` (`viewportFit: cover`); `pt-safe` to `mb-safe` |
| The type steps to the phone's sizes by itself. | `globals.css`; [`type.md`](type.md#the-scale) |

### A phone held sideways, a keyboard, larger text

- `usePhoneScreen()` and the `phone-screen:` variant mean a screen under `sm` or a phone held sideways (a
  coarse pointer and less than 30rem of height). Use them to decide whether something opens as a page.
  Keep the query in `PHONE_SCREEN` and the variant together.
- `useShortTouch()` is the second half of that question. A workbench uses it to keep one pane at a time
  after the phone turns.
- A keyboard can take half the height. Keep the field in use and the actions of its panel inside what is
  left.
- Count the home indicator once. The lowest bar clears it and reports its height in `--bottom-stack`,
  and everything above reads that.
- When larger text leaves a toolbar less than 18rem, put `compact-toolbar` on the strip of controls. Only
  on the controls: content and rows grow with the text.
- Test a wrapped save bar, a long error, an open keyboard and a turn with a cutout on one edge.
  `phone-actions.spec.ts`, `phone-toasts.spec.ts` and `phone-overlays.spec.ts` do.

## Breakpoints

Viewport breakpoints decide the frame: the sidebar, the tab bar and whether a pane is shown.

| Name | Width | Means |
| --- | --- | --- |
| `sm` | 640 | below it, the phone's ground, corners and type. From it, a field's row stops stacking |
| `md` | 768 | the page's gutter becomes 32 |
| `lg` | 1024 | a workbench may show another column |
| `xl` | 1280 | the sidebar is docked |
| `2xl` | 1536 | rarely, a second column of readings |

No other widths. `lib/breakpoints.ts` exports `BREAKPOINTS`, `breakpointQuery`, `useBreakpoint("lg")`
and `useBelow("sm")`. `useIsPhone()` means below `sm`. `useIsMobile(shellRem)` says when the
sidebar gives way, which larger text can cause as well as a narrow window. Lint `media-literal`
refuses a width typed by hand.

## Container queries

A block that can stand at two widths in one window answers to its container: a detail beside a rail,
half of a band, a sheet, a grid of cards.

| Container | Declared on | Sizes |
| --- | --- | --- |
| `@container/page` | `Page` | `@3xl` 48rem, `@5xl` 64rem, `@6xl` 72rem |
| `@container/detail` | the detail column | the same |
| `@container` | a row, a card, half of a band | `@xl` 36rem, `@2xl` 42rem, `@max-stack:` 38rem for "this row stacks" |

The page's gutter is `--page-inset`: 20px below `md` and 32px from it. Whatever runs to the edges reads
that name. `use-column-width.ts` gives the body `--measured-rem`, so container queries follow a change
of text size in every browser.

## Layers

Named layers, never a number. Lint `z-layer` refuses the number.

| Layer | Utility | Value | For |
| --- | --- | --- | --- |
| raised | `z-raised` | 10 | a sticky cell, a chip over a chart, a scroll edge |
| sticky | `z-sticky` | 20 | a table's sticky head, a page's own bar at the top, a resize handle |
| pane | `z-pane` | 30 | a workbench's side column laid over the work, a drop target |
| float | `z-float` | 40 | the save bar, a phone's tab bar, held sessions, docks: one stack at the foot |
| immersive | `z-immersive` | 45 | a map, a terminal or a remote screen at full screen |
| overlay | `z-overlay` | 50 | a dialog, a sheet, a menu, a popover |
| tooltip | `z-tooltip` | 55 | a tooltip, above the dialog it may stand in |

## Control sizes

One height per density. A touch screen gets the taller one from the token, so a call site never writes
two.

| Density | Mouse | Touch | Button | Field | Shape |
| --- | --- | --- | --- | --- | --- |
| dense | 24 | 32, 44 to press | `xs`, `icon-xs` | none | rounded, 8px |
| compact | 32 | 40, 44 to press | `sm`, `icon-sm`, `IconAction` | `Select size="sm"` | capsule or circle |
| regular | 36 | 44 | `default`, `icon` | `Input`, `Select`, `Textarea` | capsule or circle, a field 12px |
| large | 40 | 48 | `lg`, `icon-lg` | none | capsule or circle |

`hit-area` widens the press to 24px under a mouse and 44px under a finger without growing the row. Cut long
words inside the control (`<span className="truncate">`), not on it, or the press box is cut too.
Inside a scroller, keep the press box within the content (`after:inset-x-0`), or it makes the
scroller scroll.

## Named layout values

`grid-cols-main-end`, `grid-cols-start-main`, `grid-cols-start-main-end`, `grid-rows-fill`, `w-rail` (18rem),
`w-inspector` (22rem), `h-workbench`, `max-h-rail`, `glyph-inline` and `code-inline`. A grid that appears
once and a table's column widths may be written by hand.
