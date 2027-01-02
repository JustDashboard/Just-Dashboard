# Type

The interface is set in the reader's own San Francisco on an Apple device and in **Inter** everywhere
else. Code is set in SF Mono or in **Geist Mono**. The sizes are Apple's text styles, and a phone has
its own.

## The scale

| Role | Utility | Desk, size/line | Phone, size/line | Weight | For |
| --- | --- | --- | --- | --- | --- |
| page name | `text-page` | 26/32 | 28/34 | 700 | the page's name, a flow's question |
| long name | `text-name` | none | 22/28 | 700 | a page's name that does not fit a phone at 28 |
| title | `text-title` | 17/22 | 20/25 | 600 | a section's head, a dialog's name |
| sm | `text-sm` | 15/20 | 16/21 | 500 | the title of an option or a card you pick |
| body | `text-body` | 14/20 | 15/20 | 400, a name 500 | a row's title, a field, a menu's row, a button |
| hint, xs | `text-hint`, `text-xs` | 13/16 | 13/18 | 400, a table's head and a label 500 | a row's second line, a table's cell, a hint, a status word, a label over some rows |
| micro | `text-micro` | 12/14 | 12/16 | 500 | a tag, an axis, a chip's count |

The phone's sizes are in the tokens. A call site writes `text-body` once and never
`max-sm:text-…`. A page's name that does not fit on one line of a phone steps down to 22px and wraps:
still larger than the 20px of the section heads under it.
It is never cut.

```tsx
// Right
<p className="text-body font-medium">api-production</p>
// Wrong: a size the scale does not have, and a second one for the phone.
<p className="text-[13.5px] max-sm:text-[15px]">api-production</p>
```

| Rule | Held by |
| --- | --- |
| Only the steps above. No `text-[…px]`. | lint `type-scale` |
| No `text-lg`, `text-xl` or larger, and no `tracking-tight`: the theme has them off, so they set nothing. | lint `type-step` |
| Nothing under 11px. The tab bar's words are the one place that uses 11. | convention |
| No weight under 400. 700 is the page name's alone. | convention |
| No label in capitals and no spacing between letters typed by hand. | lint `caps-hand` |
| A field is 16px under a finger (`max-sm:text-base pointer-coarse:text-base`, the only use of `text-base`). iOS zooms into a smaller one. | spec `touch-targets.spec.ts`, lint `type-step` |
| No opacity on text, nor on the box it stands in. | lint `ink-opacity`, `word-fade` |
| Every button is in the interface face. | spec `design-system.spec.ts` (*every button … is set in the sans*) |

**Weight.** 400 is reading text. 500 is a thing's name: a row's title, a label, a button. 600 is a head
inside the page. A name inside a sentence is 500, never 600.

**Labels.** A label over some rows is `.eyebrow`: 13px, 500, in the second ink. A quiet kind inside a row
is `.caps`: 12px, 500, in the third ink. Despite the names of the classes, both are written as a
sentence is, with one capital at the start.

**Tracking.** Each size brings its own letter spacing with it (`--track-*`): none at 12px and a little
closer at every step up, to −0.016em at the page's name. On an Apple device San Francisco spaces its own
letters, so there every step is nothing. A call site never sets it: there is no `tracking-tight`.
`tracking-code` spaces a one-time code.

## Code and names

A machine gives two kinds of text. **Code** is something you run, paste or compare character by
character. A **name** is something you read in a sentence or a row. Only code is monospaced, so a row
with a host, a path and a port in it reads as one line of text.

| `font-mono`, code | `font-id`, a name |
| --- | --- |
| the terminal and the editor | a host, a domain, an address |
| a log, a command and its output | a path, a file, a folder |
| a diff | a port, a protocol |
| SQL and query results as text | a version, a tag, a branch, a commit in a row |
| a config file, JSON, an environment file | a container, an image, a service, a user |
| a hash, a key, a token you copy | a number, a size, a duration |

`font-id` is the interface face today. The class still says that a machine wrote the text, so it is
never translated, never put in capitals and never hyphenated.

**A name takes the size of the words around it.** Monospace letters are wide, so a name in them used to
be written one step smaller to look level. In the interface face the same `text-xs` only makes the name
look less important than its own label. Write `font-id` alone inside a sentence, a fact, a menu item, a
select or a shared component's `title`, and `font-id text-body` for the first line of a row you build
yourself. `text-xs` stays where the whole line is 13px: a table, a rail, a toolbar.

Figures that stand in a column take `.numeric`, which gives every digit one width. A table's cells
have it already. A figure in a sentence does not need it.

```tsx
<span className="font-id">10.0.0.4:5432</span>
<pre className="font-mono">docker compose up -d</pre>
```

## 8. Type

### The faces

| Token | Order | Files |
| --- | --- | --- |
| `--font-sans` | the system's own on Apple devices, Inter, the system | `app/font.ts` (the Latin upright, preloaded), `app/fonts.css` (the rest, fetched when a page needs them) |
| `--font-mono` | SF Mono where a browser offers it, Geist Mono, the system's monospace | `app/fonts.css` |

The files are in `src/app/fonts/` beside their licences, both the SIL Open Font License 1.1. Nothing
is fetched from another server, at build time or in the browser.

A canvas cannot use a class. The terminal, the editor and file comparisons share one choice per
document in `lib/code-font.ts`. On Apple devices they use the system face. Elsewhere they wait up to
one second for Geist Mono before measuring a cell. If the file fails or takes longer, the system's
monospace stack stays in use for that document. A late download cannot move text under a measured
caret. `terminal-diff.spec.ts` checks the socket and an edit in both cases.
`app/fonts.css` says how the files were made.

`body` sets `text-rendering: geometricPrecision`. Without it, Chromium on Linux rounds the width of
every letter to a whole pixel and small text falls apart.

### A row's text shares one centre line

A bare `span` in a flex row keeps the line box of its parent. A 13px status inside the page's 24px line
then stands three pixels low. Give a wrapper round a status `flex`, or the type size of what is in
it. `design-system.spec.ts` checks every page (*a centred row sets every item's text on its centre
line*).

### `cn` knows the names

`cn` resolves two classes that say the same thing, and it only knows Tailwind's own names. A new step,
radius, layer or duration has to be added to `lib/utils.ts`, or `cn` reads `text-micro` as a colour and
drops it. `lib/utils.test.js` fails for a name that is missing.

### Where a size is not a choice

- A table's head is `text-hint` at 500 in the second ink. It is opaque, on the ground of the block it
  stands in (`--panel-ground`), so rows pass under it.
- A form has four ranks: the section's head is `text-title`, an option's name `text-sm`, a field's label
  `text-body` at 500, and a hint `text-hint`.
- A field, a select and a search field are `text-body`, and 16px below `sm` and under a finger.
- A menu's row is `text-body`. A label in a menu is an eyebrow.
- A view's name in a strip or a list is `text-body`.
