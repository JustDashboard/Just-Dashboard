# Surfaces

The dashboard has two layers. **Content** is opaque and lies on one near-black window. **Glass** is
the layer above it: the sidebar, bars, menus and dialogs. Apple calls this material Liquid Glass and
draws the same two layers in macOS and iOS.

The layer says what a thing is. Glass is what you navigate and act with. Opaque is what you read
and work on. A table in glass or a menu without it would say the wrong thing.

## Which surface may be glass

| Surface | Utility | Blurs what is under it | Radius (px) |
| --- | --- | --- | --- |
| The docked sidebar | `glass-panel` over `glass-ground` | no, nothing scrolls under it | 22 |
| A floating bar: the save bar, the bar for picked rows, a phone's tab bar and its search button, a canvas's tools | `glass-bar` | yes | 28, a capsule at one line |
| A menu, a popover, a select's list, a toast | `glass-menu` | yes | 20 |
| A dialog, a sheet, the command palette, always over the scrim | `glass-sheet` | yes | 20 |
| A panel that floats over a canvas: the map, a board, a remote screen | `glass-bar` or `glass-menu` | within the budget below | 20 |
| Everything else | none, it is opaque | never | the ladder below |

Everything else means the page, groups, rows, tables and their heads, logs, the terminal, code,
charts, fields, chips, tooltips and every button in the page.

```tsx
// Right: the bar floats over the page, so it is glass.
<div className="glass-bar px-3 py-2">…</div>

// Wrong: a group is content.
<section className="glass-menu">…</section>
```

| Rule | Held by |
| --- | --- |
| Only the six kinds of surface above are glass, and only through a `glass-*` utility. A blur is never typed by hand. | lint `glass-hand` |
| No glass stands in glass. On glass, a chosen row is `glass-chosen`, the row under the pointer is `glass-hover`, and a segment, a field or a button is a flat fill. | spec `design-system.spec.ts` (*is glass, within the budget …*) |
| Words on glass keep 4.5:1 over a white picture, a bright chart and a black page. | the same spec, on pixels (`tests/browser/ink-contrast.ts`) |
| A live blur is counted: see the budget. | the same spec (`tests/browser/live-glass.ts`) |
| Every glass surface has a solid colour for a reader who asks for it. | the same spec (*is solid, with an edge …*) |

### The budget

The browser composites a live blur again on every frame that something moves under it, so each one
costs a share of every scroll.

| When | Live surfaces |
| --- | --- |
| A page at rest, on a desk | one floating bar |
| A page at rest, on a phone | two: the tab bar and the search button beside it |
| With a menu or a dialog open | one more |

Never give a live blur to something a page can repeat. Twenty-five blurred row buttons cost more
than ten large surfaces.

On a canvas the zoom or Fit bar, or a wide drawing's tool strip, gets the one live blur. Set
`data-glass="solid"` on a secondary bar or its container to use the same material without another
blur. Where the shell draws tabs and Search, the canvas bars, save bar, docks and compact
session controls stay solid even in landscape.
`tests/browser/live-glass.ts` uses the shell's `PHONE_SCREEN` query. The populated cases are in
`map-panes.spec.ts`, `database-schema.spec.ts`, `boards-ui.spec.ts`, `shell-phone.spec.ts` and
`remote-desktop.spec.ts`.

### Three rules of the browsers

1. **Write filter values out.** Safari on macOS 14 drops a `backdrop-filter` that contains `var()`.
2. **Know where the blur sits.** An ancestor below full opacity, or with a mask or a filter, hides the
   page from a blur inside it. So a bar blurs on its `::before`, where a menu inside the bar can
   still blur the page. A menu fades in and scrolls, so it blurs on its own element. Never fade or
   mask a wrapper around glass.
3. **Draw what opens from glass in a portal.** A fixed child of an element with a `backdrop-filter` is
   fixed to that element and not to the window.

Two more follow from bugs that are still open. Never put `corner-shape` on an element that has a
`backdrop-filter`. Never animate the radius of a blur: animate opacity and scale.

`app/glass.css` holds the utilities and says why each value is what it is.

Which surface lies above which is the [layer table](layout-phone.md#layers).

### Words on glass

Glass lets through what is under it, so the page's second grey and its blue cannot keep 4.5:1 there.
The utilities change the ink tokens for everything inside them. A component writes
`text-muted-foreground` or `text-brand` as anywhere else and gets the ink that reads.

| Ink | In the page | On a menu, a dialog | In the sidebar | On a bar |
| --- | --- | --- | --- | --- |
| second, and faint | `#a1a1a9`, `#92929b` | `#b8b8c0` | `#c2c2ca` | `#e8e8ec` |
| blue | `#3d9bff` | `#6cb6ff` | `#6cb6ff` | `#6cb6ff`, only on `glass-chosen` |
| red | `#ff6259` | `#ff948c` | `#ff948c` | `#ff948c`, only on `glass-chosen` |

The sidebar's is a step lighter because its Search is a fill in the brightest corner of the window.
With *Increase contrast* the second and faint inks go up to `#ceced4` and `#c2c2ca` in the page and
`#d6d6dc` on glass, which is 7:1 on the page's own grounds.

A switcher's track on a menu or a dialog is darker than the glass, not lighter. White under the
grey labels would take them below 4.5:1.

### Solid

A reader can ask for no see-through surfaces. The `glass-solid:` variant answers four questions at
once: *Reduce transparency* in the system, *Increase contrast* in the system, a browser that cannot
blur, and the dashboard's own **Reduce transparency** in the account menu. The last one sets
`data-glass="solid"` on `<html>`. It is needed because Safari cannot say what its system is set to.

| Surface | Solid colour |
| --- | --- |
| bar | `#242428` |
| menu, dialog | `#29292e` |
| sidebar | `#18181b` |

The utilities do this by themselves. Use the variant for a layout that only makes sense under glass.
Under forced colours each surface is the system's `Canvas` with a visible border.

### Scroll edge

Nothing draws a line where content passes under a bar. The content fades into the ground first.
`scroll-edge-top-24` and `scroll-edge-bottom-32` are a sticky last child of the scroller, a gradient
without a blur, there only while something is under the bar. Do not mask the page's scroller: that
takes the blur from every glass control inside it.

A box that scrolls between a title and its commands has no bar over it and holds no glass: the body
of a dialog, a sheet or a flow step. It wears `scroll-fade`, a mask cut from its own padding, so
nothing at rest is dimmed. `Modal`, `SidePanel` and `FlowPanelBody` do this by themselves. A caller
that passes its own `bodyClassName` adds it only where the padding is at least 8px above and 12px
below. `scroll-fade-foot` fades the lower edge alone. Where the glass is drawn solid, neither fades.

## Grounds

| Ground | Utility | Desk | Phone | For |
| --- | --- | --- | --- | --- |
| window | `bg-background` | `#0a0a0c` | `#000000` | the page. It has no sheet or frame of its own |
| group | `bg-card` | `#18181b` | `#1c1c1e` | what belongs together: a list, a table, a form, a chart |
| well | `bg-surface-sunken` | `#0f0f11` | `#0f0f11` | output you read: a log tail, a diff, a command's answer |
| field | `bg-field` | `#202024` | `#2c2c2e` | what you type into |
| fill | `bg-fill` | white 10% | white 10% | a grey button, a tile behind a logo |
| solid panel | `bg-popover` | `#232327` | `#232327` | a small opaque thing that floats, such as a tooltip |

### Groups

A group holds what belongs together. It is opaque, it has a radius, and it has no border and no
shadow. The step of ground says where it ends. Its heading stands above it, on the window, closer to
its own group than to what comes before. In a form each section is a group, and its head is the first
line inside it. A head never has a ground or a line of its own.

What stands alone needs no group: a sentence, a chart, a few rows on a page with nothing beside them,
a table that is the whole page.

- **Never a box in a box.** Inside a group, a part is told by space, by a hairline between rows, or by a
  well, which is a darker fill without an edge. `Panel` and `Pane` do this by themselves.
- **Space parts sections.** There is no rule under a page's title and none between two sections.
- **A hairline parts rows** of one list or table, starting where the text starts, and the two halves of
  a split. It is never an edge around something.
- **A workbench is one surface.** A page held to the window (the terminal, Files, a map, a database's
  Data) runs its ground to the window's edges with no margin and no corner. Its panes are joined
  with one hairline between them. [`recipes/workbench.md`](../recipes/workbench.md) has the parts.

```tsx
<Panel framed>
  <PanelBody flush>
    <Table>…</Table>
  </PanelBody>
</Panel>
```

### Lines

`--line-subtle`, `--line` and `--line-strong` are white at 6, 8.5 and 20%, so one line reads the same
on the window, on a group and on glass. `--hairline` is the first and `--border` the second.

## 2. Nothing lifts

Nothing in the page has a shadow. A shadow means that something floats, so only glass and the few
opaque things over a canvas have one, and their utility carries it. A page on which everything
stands in front has no front.

- A button is a flat fill. The one light on a face is the command's own (`command-face`).
- In a page's own command row and on a workspace toolbar, a control may carry a thin light edge. The
  row sets `--control-rim` and the control draws it with `shadow-rim`. It never blurs.
- A press changes the fill. Under a finger the control also settles to 97%.
- A destination answers the pointer with a step of ground, not with a lift.

| Role | Utility | For |
| --- | --- | --- |
| none | none | everything in the page |
| float | `shadow-md` | a tooltip, a chart's reading, a small tool over a canvas |
| glass | in the utility | the sidebar, a bar, a menu, a dialog |

## 9. Radius

One radius per level, and capsules for what you press. Nested corners are **concentric**: the inner
radius is the outer one less the space between them, and never under 6px.

| Level | Utility | px | For |
| --- | --- | --- | --- |
| swatch | `rounded-xs` | 2 | a legend key, a bar's cap |
| checkbox | `rounded-check` | 6 | a checkbox |
| small control | `rounded-sm` | 8 | a control of 24 or 28px, a tag's ground, inline code |
| tight row | `rounded-md` | 10 | a row in something narrow, a small tile |
| field, well, row | `rounded-lg` | 12 | `Input`, `Select`, `Well`, a chosen row, a highlighted row |
| tile | `rounded-tile-md`, `rounded-tile-lg` | 12, 14 | the square behind a logo |
| choice | `rounded-choice` | 16 | a row or a card you pick |
| group | `rounded-group` | 20, 26 on a phone | `Panel`, `Pane`, a block of the page. `rounded-xl` is the same corner |
| menu, dialog | in the utility | 20 | what floats |
| sidebar | in the utility | 22 | the docked sidebar |
| capsule | `rounded-full` | half the height | a button, a view tab or a search field at 32px and up, a filter chip, a switch, a status dot, an account's picture |

A control that holds one glyph is round. A control of 24 or 28px is a rounded rectangle, because a
capsule that small reads as a tag. Controls that are joined keep their outer ends and square the
corners between them.

`concentric-N` goes on the outside and says how far in the children sit. `rounded-concentric` goes
on the child.

```tsx
<div className="glass-menu p-1.5 concentric-1.5">
  <a className="rounded-concentric">…</a>
</div>
```

**Apple's corner.** Every opaque box of 12px and up (`rounded-lg`, `rounded-tile-*`, `rounded-choice`,
`rounded-group`, `rounded-xl`) bends sooner and longer than a quarter circle, as Apple's own corners do. It
is a superellipse at 1.3 times the radius and stays within a third of a pixel of the plain corner, so
nothing moves in a browser that cannot draw it. The utilities do it: a call site only names the level.
A capsule, a circle, a corner under 12px and glass keep a plain corner (Safari draws a `backdrop-filter`
past a shaped corner). A frame laid over a box, or a child that fills it, takes `rounded-inherit`.

| Rule | Held by |
| --- | --- |
| Only the steps above. A bare `rounded` is `rounded-sm` spelled twice. | lint `radius-bare`, `radius-scale`, `radius-arbitrary` |
| Account pictures are circles at every size. `InitialsMark` and a forge's faces keep their small corner. | convention |

## The sidebar

`glass-ground` paints the window with a soft, nearly neutral light in two corners. `glass-panel` lies
on it, `--shell-inset` (10px) from the window's edge. A reader who switches **Floating sidebar** off
(Account, Workspace) sets that one token to zero, and the sidebar and the side panels run to the edges.
Where the sidebar opens over the page instead of beside it, it is a `glass-menu`, because then content
does pass under it.
