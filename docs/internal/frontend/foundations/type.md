# Type

## Reference

The face is Source Sans 3. Every step has its own line height, so a line's box never comes from
an ancestor.

| Role | Utility | Size / line (px) | Weight | Ink | For |
| --- | --- | --- | --- | --- | --- |
| micro | `text-micro` | 11 / 14 (15 on touch) | 500 (600 in `.eyebrow`) | muted, faint for axes | eyebrow, caps tag, axis tick, chip count |
| hint | `text-hint` | 12 / 16 | 400 (500 for a table head) | muted | a row's second line, a field hint, a facts line, a table head, a caption |
| xs | `text-xs` | 13 / 16 | 400 | foreground or muted | a table cell, a status word, a tooltip |
| body | `text-body` | 14 / 20 | 400 reading, 500 a name | foreground | a row title, a field, a select, a menu item, a button label |
| sm | `text-sm` | 15 / 20 | 500 | foreground | an option row's title, and nothing else |
| title | `text-title` | 16 / 22 | 600 | foreground | a surface's title and a page section's head |
| identity | `text-lg/6` | 18 / 24 | 600 | foreground | the identity header's name |
| display | `text-2xl` | 24 / 32 | 600 | foreground | a flow page's question, a stat figure, a one-time code |

Every step is one pixel up from 0.9.0 (Spoke, adopted 23 Nov 2026), which puts micro, hint, body and
title exactly on Just Hub's scale, and each keeps the line it sat on, so a row is the height it was.
`text-xs` and `text-sm` are Tailwind's names, retuned in `globals.css` to move with the rest. A phone
sets the same sizes as a desk: the touch step T1 gave 12 and 11px to a phone, and the desk reads
those now too.

**Tracking.** The body is set at −0.005em (`--tracking-normal`), nearly the face's own spacing. It
was −0.02em, which pressed a line of Source Sans 3 into a block. Heads (`h1`–`h3`) keep −0.015em.

**Weights.** Nothing is bold.

| Weight | Utility | Is |
| --- | --- | --- |
| 400 | `font-normal` | reading text, secondary text, values |
| 500 | `font-medium` | a thing's name: a row title, a field label, a button, a tab, a table head |
| 600 | `font-semibold` | a head (surface, section, identity, display) and the eyebrow |

A `font-normal` is a reset only where a primitive bakes a weight in (`Button` is 500, so a select
trigger that composes it resets to 400). Semibold on `text-hint`, `text-micro` (outside
`.eyebrow`), `text-xs` or `text-body` emphasis is off the rule: a head is a head's size, and
emphasis in a sentence is the name's 500.

**Caps labels.** `.eyebrow` (11, 600, 0.08em, muted) opens a section, a panel header or a tile.
`.caps` (11, 500, 0.06em, uppercase, faint) is a `Tag`'s face and every copy of it.

**Figures.** `.numeric` wherever figures are compared (tabular figures), and by default in table
cells. `tracking-code` spaces a one-time code.

| Rule | Held by |
| --- | --- |
| Only the steps above; no `text-[Npx]`. | lint `type-scale`; coming: `text-lg`, `text-xl` refused outside their role (WP-39) |
| A field is 16px on a touch screen whatever its caller passes (iOS zooms on a smaller one). | spec `touch-targets.spec.ts` |
| No text ink faded with opacity. | lint `ink-opacity` |
| No sentence under a title. | type |

## 8. Type

The face is **Source Sans 3**, self-hosted from Adobe's
[3.052R release](https://github.com/adobe-fonts/source-sans/releases/tag/3.052R). The upright and
italic variable WOFF2 files sit in `src/app/fonts/` with their SIL Open Font License. `next/font/local`
loads both in `app/layout.tsx` at weights 200–900 and emits `--font-source-sans-3`; `--font-sans` in
`globals.css` puts it ahead of the system fallback. Nothing at build or run time reaches out to a
font CDN. **Only the upright is preloaded.** The two faces are declared apart (`app/font.ts`,
`app/font-italic.ts`) because one `localFont` call preloads every file it names, and the italic's
138 KB then raced the page's JavaScript on each first visit for a face most screens never draw; it is
fetched when italic text first appears. Both declarations assign to a constant named `sourceSans3`,
which is what the build names the family after, so they are one family and `font-style: italic` picks
the italic file with nothing else said; `app-states.spec.ts` checks that, and that the response preloads
the upright alone. The files are whole, not subset to Latin: the licence reserves the name "Source", so
a subset is a modified font that could not keep it. `--font-mono` stays fixed-width for terminals, source code, and technical identifiers.

**Glyphs are laid out at their real widths.** Chromium on Linux hints a web font and rounds every
glyph's advance to a whole pixel, and against the body's then −0.02em tracking that broke the 11–13px
lines into uneven pieces — "No tes", "Emp ty", a hint reading "Howitis listed" — at any device
scale. `body` sets `text-rendering: geometricPrecision`, which lays glyphs out at their true
advances there; macOS and Windows already did.

The ladder is `text-micro` (11) → `text-hint` (12) → `text-xs` (13) → `text-body` (14) →
`text-sm` (15) → `text-title` (16). It was one pixel smaller at every step until 0.9.1. An arbitrary `text-[Npx]` is a departure from it, and the linter
says so.

**`text-title` is what a surface calls itself.** A `PanelHeader`, `Section`, `Modal` and
`SidePanel` all use the 16px semibold step above the 14px body. The identity name is 18px.
A flow question or a headline figure takes the 24px step.

The sidebar, the densest surface, reads in steps of ink rather than of weight, as Just Hub's does
(0.9.1): group labels in the eyebrow's caps and the faint ink, each row's glyph muted, every row's
label `font-medium` in the secondary ink, and the current row primary with its glyph in the mark's
ice on the accent fill. One weight for every row means the current one does not widen as it lights.
A panel's head is a size above the rows, `text-title` semibold after the section's glyph or the
scope's own mark (a project's favicon or product, a connection's engine), so it says what the rows
belong to. It is never in caps: a section's name in the eyebrow spoke in its own group labels' voice,
and small caps turned a name the reader typed, `api-production`, into API-PRODUCTION, the corruption
§4 keeps literal strings out of caps for.

A `DropdownMenuLabel` or `SelectLabel` is an eyebrow over the group it names. Options and actions
use `text-body`. Selects, action menus, right-click menus and form popovers share the surface and
opening motion in `ui/menu-styles.ts`. Menu rows are at least 44px tall, including on a landscape
touch screen. Only a fine pointer from `sm` up takes the 32px minimum. Reduced motion removes the
opening animation.

[`Select`](../components/menus.md#select) draws its own outline `Button` with the value in
`font-normal`. Its chevron follows the trigger's own open state, even inside an open dialog.
The menu opens 4px below it, aligned to the start by default. Radix can flip it above or constrain
it to the viewport. Radix also handles the arrows, typeahead, Home, End, Escape, scrolling and
focus return.

**No option's value is `""`.** A choice of nothing has its own word — `none`, `auto`, `prefix` —
mapped back to empty by the caller. `Select` never passes `""` to `onValueChange`. Inside a form,
Radix keeps a hidden native `<select>`. When the value is set to one it has no `<option>` for, it
reads that value back as `""` and reports it as a choice. Before 0.8, Discard on a deploy settings
page restored the Source's GitHub App credential, which the Git credential picker does not offer.
The picker turned the reported `""` into credential 0, and the form stayed dirty however often
Discard was pressed.

**An option has one text column.** `MenuItemText` draws an option's name and any useful metadata
beneath it, never at the far end of a second column. `SelectItem` uses this for its `hint`, outside
Radix's item text, so metadata is excluded from the option's accessible name and the value copied into the
closed trigger. `CredentialSelect` keeps the host's glyph beside the name and the host and kind
below it. File locations, terminal snippets, database switchers, saved queries and export menus use
the same text component. Keyboard shortcut hints retain their end alignment. A one-word property
stays on the option's own line instead: a column picker's option (the Data page's Sort and Columns
menus) is the column as its grid header names it, the name and then its type as a mono `Tag`, and a
schema picker's option ends on the schema's count where the rail under it ends its rows' figures.
Beneath the name, each was a few characters on a line of their own, which made every option twice
the height of the rows it was chosen beside.

`OwnershipSelect`, shared by deployment domains, mounts and volume dependencies, offers only
Managed, Linked and (where supported) Observed in the menu. Its button shows the chosen word;
the selected removal consequence is connected with `aria-describedby`. In a tight row,
`quiet` keeps that description for a screen reader and puts the explanation in an `Explain`.

**A field is 16px on a phone and under a finger.** `Input`, `Textarea`, `Select` and
`SearchInput` use `max-sm:text-base pointer-coarse:text-base` to avoid zoom on focus.
Command search and Files' Quick Open use the same minimum. A page search takes a line of its
own below `sm`. In a `ListToolbar`, search and sort both stand 44px tall below `sm` and on
touch. Elsewhere a compact select keeps its 40px face and a 44px touch target.

Dialogs, sheets and toasts share a close button (`OVERLAY_CLOSE`) with a 44px target, 32px
from `sm` up under a fine pointer. `FormFacts` uses two columns on a phone. `IdentityHeader`
keeps its tile and title on one row with one line of facts beneath them.

A **view label** uses `text-body` in the side list, the picker and a pane's inline strip.
It was `text-xs` while the page title was 20px and the strip sat within two pixels of both
the title and the panel titles; the earlier 24px title gave the strip a rank of its own, and 12px
chrome under it read as an afterthought. The sidebar lists the pages in a section.
Within a resource, [page views](../components/tabs-chips-segments.md#page-views) use the same
type whether they switch panels or follow links.

A **form runs four ranks**. Section heads are 16px semibold (`text-title`), option titles 15px
medium (`text-sm`), field labels 14px medium (`text-body`) and hints 12px muted (`text-hint`).
In a settings column a section's current state takes `text-xs` (13px). `FormSections` draws
the rule between sections, leaving the space under each head clear.

A **table header** is `text-hint`, medium weight, muted — not the eyebrow's small caps. At 10px
tracked-out caps a nine-column header was the loudest line in the table, above rows it exists only to
name. It is opaque, so rows scroll *under* a sticky header rather than through it, and the ground it
is opaque with is `--panel-ground` — declared by the panel (`--card` framed, `--background` plain),
never assumed by the table. A card that frames a table without being a `Panel` (the Files browser)
declares `--panel-ground` itself; left undeclared, the header is transparent. Reading `--card` there put a faint unexplained band across every table on
a plain panel, overhanging the title by the table's own `-mx-4` bleed.

**A row's text shares one centre line.** A bare `span`, `div` or `Link` placed in a flex row is a
block, and a block keeps the line box it inherits — the page's 16px, 24px-tall one where nothing
set another. A 12px `Status` or `Tag` inside it rests on that box's baseline, three pixels below the
button beside it: the database strip's "connected", a deployment's route and certificate columns,
a container card's state, a release note's kind and the identity line's aside all shipped that way.
A wrapper around an inline status is a flex box (`flex`, or `flex flex-col items-start` for a state
over its detail), or it carries its content's own type size. A glyph beside a title is nudged by
the title's line box, not by habit: `mt-0.5` centres a 16px glyph on a 20px line and drops it two
pixels below a `leading-tight` one. A field and its button in one row are `items-center`, since the
field is 44px on a phone and a compact button is 40. A view strip's tabs draw their face 4px inside
the tab on every side, so their labels sit on the strip's centre line with whatever shares the strip.
`design-system.spec.ts` checks the first of these on every surface it opens.

`.eyebrow` is the small-caps label that opens a section, a panel header or a stat tile. `.numeric` is
any figure meant to be compared with the one above it — tabular digits stop a polling table from
shimmering.

**`cn` has to be told about these names, and `lib/utils.ts` is where that happens.** tailwind-merge
resolves conflicts by looking each class up in a table of groups built from stock Tailwind. The four
custom steps are not in it, so `text-micro` fell through to the generic `text-{colour}` matcher and
was treated as a colour — which meant any element carrying both a size and a colour silently lost the
size and rendered at the browser's default 16px. Every `Tag` in the product did exactly that, which is
why they looked oversized while the markup was correct. Adding a step to the scale means adding its
name to the `font-size` group in `extendTailwindMerge`, or it will not survive a `cn()`.
