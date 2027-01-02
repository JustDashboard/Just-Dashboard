# Colour

Neutral first. The window, the groups and the buttons are greys, so the few things in colour are the
few things to look at. Every colour is a token in `app/globals.css`, and
[`tokens.md`](tokens.md) lists them all.

| Rule | Held by |
| --- | --- |
| Dark only. No light palette and no theme switch. | convention |
| Every colour is a token. No Tailwind palette, no tint mixed by hand, no `[var(--…)]` for a registered colour. | lint `hardcoded-palette`, `tone-tint`, `colour-var` |
| Three inks for text. Each keeps 4.5:1 on every ground it is set on. | unit `lib/utils.test.js`; spec `design-system.spec.ts` (*faded secondary text keeps 4.5:1 …*) |
| No opacity on a text ink, nor on the box its words are in. A fainter word is `text-faint`. | lint `ink-opacity`, `word-fade`; spec `axe-gate.spec.ts` |
| Blue is the one command, where you are, and focus. | convention |
| No white text on the brand ink. A face you press is `command-face`. | lint `brand-face` |
| One blue button to a view. | convention |
| Status is a dot or a glyph with a word. Never colour alone. | convention |
| No coloured pill beside a name. | spec `design-system.spec.ts` (*renders no coloured pill*) |
| A selected row is a neutral fill. | spec `design-system.spec.ts` (*hover, selection and focus …*) |

## 1. One mode

The product is dark. A second palette would mean choosing and checking every tint, status hue and
chart colour twice. `lib/themes.ts` puts `.dark` on `<html>` before the first paint, so the `dark:`
variants of the generated primitives resolve.

Colours live on `:root` in `app/globals.css` and nowhere else. One page keeps a copy, because it
loads no stylesheet: `/hub/enter` (`lib/hub-enter.ts`). `hub-enter.test.js` fails when the two differ.

### Three inks

| Ink | Utility | For | On the window | On a group | On a phone's field, the hardest |
| --- | --- | --- | --- | --- | --- |
| first | `text-foreground` | names, values, reading text | 18.2 | 16.3 | 12.8 |
| second | `text-muted-foreground` | a row's second line, a label, a hint | 7.7 | 6.9 | 5.4 |
| third | `text-faint` | a placeholder, a count, a unit, an axis | 6.4 | 5.7 | 4.5 |

```tsx
// Right
<span className="text-faint">12 rows</span>
// Wrong: the ratio now depends on the ground.
<span className="text-muted-foreground/60">12 rows</span>
```

A count beside a label is faint at rest and takes the label's ink when its chip or tab is chosen
(`--count-ink`, which `ChipCount` reads). A glyph may be faded with opacity when it carries no meaning
of its own. Glass changes the second and third ink for everything on it
([`surfaces.md`](surfaces.md#words-on-glass)).

**What is off steps back in ink.** A job that is paused, a database a copy leaves out, a stage that is
skipped, a file that was cut: the name takes the second ink, the line under it the third, and only
its logo or glyph fades. An `opacity-60` on the whole row takes its words under 4.5:1 and its red
with them. Three fades are left, and the lint `word-fade` knows each by how it is written:

- a control that cannot be used, by its own state (`disabled:opacity-50`, `aria-disabled:opacity-50`);
- what ends by itself, by a condition of that name: an old answer while the new one is on its way
  (`loading`, `pending`, `waiting`, `settling`), a thing being carried (`dragging`, `moving`), the rest
  of a picture while one part of it is singled out (`dim`, `dimmed`), and the control that was pressed
  while what it opens is still being read (`[data-opening]` in `globals.css`);
- a mark, by its component's name (`…Logo`, `…Glyph`, `…Mark`, `…Icon`), or a box that holds only one.

An answer that is out of date for longer than a read takes is not faded. A line over it says so, as
the generator's "Not written again" does.

## 3. One blue, three jobs

Blue says three things. This is the page's one command. This is where you are. This has the focus.
Nothing else is blue, so a reader finds each of the three at once.

| Job | Drawn as | Token |
| --- | --- | --- |
| Command | The face of the one action of the view, under a white label. `command-face` carries rest, hover and press, and each step is darker than the last, so the label never falls under 4.5:1. | `--command`, `--command-hover`, `--command-active` |
| Where you are | The glyph of the current row in the sidebar and of the current tab on a phone. The row itself is a light neutral fill. | `--brand` as ink, `--glass-accent` on glass |
| Focus | The ring round the control with the keyboard. | `--signal`, read as `--ring` |

Three values, because one cannot do all three. White on `--brand` is 2.9:1, so a face you press is the
deeper `--command`. `--brand` is the ink that reads at 6:1 on a group. `--signal` is the most vivid,
for a mark that has to be found at once.

- **One command.** A view has at most one blue button, at the trailing end. Its neighbours are grey.
  When two actions look equal, neither is the command yet.
- **A link is text.** `text-foreground` with an underline on hover, or muted among muted words. Request
  paths, hosts and identifiers take the ink of the words around them.
- **No blue glow and no blue edge** except the focus ring. The one other edge is on a row or card the
  reader has picked, beside its own mark.
- **A control that is on is blue**, because the system draws it so: a switch, a ticked checkbox, the
  tick of a chosen option. It says *on* and nothing about the page.
- `--selection` is the ground of selected text. White reads on it at 7:1.

```tsx
<Button>Deploy</Button>                     {/* the one command */}
<Button variant="outline">Preview</Button>  {/* grey, for everything else */}
```

## Status

`--success`, `--warning` and `--destructive` say how something is, and nothing else. Each arrives with
a word: a `Status` dot and its label, a figure with a `tone`, a `Notice`.

- **A kind is not a status.** Colours for kinds and for the reader's own labels come from `--tag-*`. Git
  and pull request states use the same ramp, so *added* and *healthy* are two different greens.
- **A command is red only when it destroys something.** Rolling back moves traffic between releases and
  deletes nothing, so it is grey or the command.
- **Red has three values.** `--destructive` is the ink. A red face is `--destructive-face`, because white on
  the ink is under 3:1. Hover and press go darker. Red words on a grey button are
  `--destructive-on-fill`, a lighter red, because the ink is under 4.5:1 on that fill.
- A contribution calendar is the one quantity in steps of a hue (`--contribution-*`). Its green is the
  forge's open green, not `--success`, because a busy day is not a healthy one.

## Fills and tints

| Fill | Utility | For |
| --- | --- | --- |
| button | `bg-fill`, `hover:bg-fill-hover`, `active:bg-fill-active` | a grey button, on any ground |
| row under the pointer | `bg-row-hover` | a table's or a list's row |
| chosen row | `bg-accent` | a selected row, rounded and inset |
| track and choice | `bg-track`, `bg-chosen` | a segmented control and its chosen segment |
| on glass | `glass-hover`, `glass-chosen` | a menu's row, the current row of the sidebar |
| switch | `bg-switch-on`, `bg-switch-off` | the two grounds of a switch |
| meter | `bg-meter-fill`, `bg-meter-track` | a bar that measures |
| notice, a tinted row | `bg-wash-*` | a `Notice`, the severity of a log line, a change in a diff |
| glyph's square | `bg-plot-*` | the square behind a glyph with a tone |

A fill is white at a low alpha, so it is one step up from whatever it lies on. `border-rule-*` is the
edge of a tone, for the few places a tone still needs one.

A colour the reader gave something (a folder, a system on the map) is not a tone. It is mixed in
`globals.css` from the hue they picked (`--folder-*`, `--map-tint`).

## Edges of controls

A field has a soft edge at rest (`--field-edge`), and its fill already sets it apart. Hover, focus and
the reader's *Increase contrast* draw the edge in full, at 3:1 or more (`--field-edge-hover`). A grey
button has no edge. With *Increase contrast* it gets one. A switch that is off is 3:1 against its group.

| Rule | Held by |
| --- | --- |
| A field in use has an edge of 3:1 against its fill and its group. | unit `lib/utils.test.js` (*a field in use …*) |
| The command and the red face carry a white label at 4.5:1 in every state. | unit `lib/utils.test.js` (*the command's face …*), `ui/button.test.js` |
| The ring and both states of a switch are 3:1 against their ground. | unit `lib/utils.test.js` (*the ring, and a switch on or off …*) |

## Charts

`--chart-1` to `--chart-5` in order. The first is the brand blue. No status hue is a series. `--chart-5`
is a teal, the received half of every in and out pair, more than 25° from `--success`
(unit `lib/utils.test.js`). A terminal's ANSI colours come from `--tag-*` and the chart slots.
