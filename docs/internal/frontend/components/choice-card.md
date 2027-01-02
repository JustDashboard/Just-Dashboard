# Choice card

One thing you pick out of several kinds, by its mark.

**Members:** `ChoiceGrid`, `ChoiceField`, `ChoiceCard`, `ChoiceCardTitle`, `ChoiceCardHint`,
`ProductCard` (`components/choice-card.tsx`); `PurposeCard`, `ExperimentalMark`
(`components/onboarding/purpose-card.tsx`); `EngineCard` lives with the databases section, in
`components/database/engine-card.tsx`.

## Purpose

A block you **pick**: a deployment source, a template, a database engine, an alert's kind, what the
server is for. It is not a `Panel` (content that happens to be framed) and not a `ChoiceRow` (a thing
you open): it is a button that happens to be large. It stands on the same ground as a
[row you open](card-row.md#the-ground), and a blue edge and a tick say which one is picked.

## Anatomy and shapes

- **Compact** (no `verb`): the card is the `<button>` and its contents are its name — right when they
  are two short lines. `ProductCard` is this shape with a logo in front. Give it no `aria-label` that
  leaves out a word it shows: a browser test holds a group to that with `expectNamedByItsWords`.
- **With a sentence** (`verb`) the control moves onto the title. `verb` names the button or, with
  `href`, the link. The whole card takes the same press through
  [`useChoicePress`](card-row.md#the-press). `mark` is a kind's glyph and `logo` the product
  itself beside the words. `description` holds one or two lines and `trailing` a reading.
- The ground steps up on hover (§3, §6). Neither shape draws an arrow, even when choosing advances
  the flow or opens another page.

## ChoiceGrid

| Prop | Does |
| --- | --- |
| `join` | For `mode="single"`, `always` places the choices on one surface. `narrow` uses that surface below `xl` and a five-column grid on desktop. |
| `columns` | `2`, `3`, `fill` (as many 16rem columns as the grid holds, equal rows) or `compact` (a run of `ProductCard`s) |
| `mode="single"` | One choice out of the set: a `radiogroup` named by `label`, each card's control a `radio` with `aria-checked`, one tab stop (the picked card, or the first), and the arrow keys, Home and End move the pick as a native radio does. Only a bare key does (`choiceStep`): Alt+←, Ctrl/⌘ and Shift with a key stay the browser's and the page's |
| `mode="multi"` (default) | Several may be taken: each card is a toggle with `aria-pressed` |
| `label` | The set's name, which a single-choice grid needs ("Alert kind") |

The last column of a fill grid can shrink below 16rem to fit the available width. When a
compact grid has less than 16rem in total, each product logo sits above its label and
the name and detail can wrap.

Among a form's fields the grid goes in a `ChoiceField label="Kind"`: the name stands over the cards as
any field's label does, and is the group's name. Do not use a `<fieldset>` round a grid. Inside a
fieldset that switches a whole form off, put the form's parts in one `<div>` of their own: as the
fieldset's own children, Chromium gives the cards no height when a part beside them comes or goes.

A grid of single-choice cards without `mode="single"` is a row of toggle buttons with no name (PRM-10).

Use joined options for account templates, roles and key kinds. Each option is one radio button.
The name stays paired with its mark and the hint is its accessible description. The whole row
selects it, including the hint. Keep links, extra actions and further settings outside this group.
When enlarged type leaves less than 16rem for the whole group, keep the name and tick together
and use the width beneath them for the hint. Measure the group so a five-column desktop grid
keeps its normal layout.
The chosen row has a check at the end and a distinct ground; the others show nothing there, as in a
system list of one choice, and keep the room for it. Wide template grids keep the check beside the
blue edge. In forced colours it uses the system highlight colours.
A disabled group keeps the selected option legible and quiets the others.

## States

- **Selected** cards use a lighter ground, the blue edge and a `Check`. The `verb` shape puts the check
  after the name. A compact card puts it where its contents leave room. Joined choices use the check and
  the ground without the edge. With `join="narrow"`, they separate into cards from `xl`. A disabled
  selection stays legible.
- **Disabled** choices use faint ink unless selected. Joined choices keep the tick of a disabled selection.
  A disabled sentence card omits its button.
- **Working** (`ProductCard working`): a light round the edge while the thing picked is made.

## PurposeCard

`PurposeCard({ purpose, selected, onSelect, detail })` toggles a group of sidebar sections in
Account → Workspace. The product marks, title, affected sections and check share one card.
`ExperimentalMark` opens the line of affected sections. Below 16rem of space for the mark,
only **Experimental** remains visible.

A phone or a card with less than 20rem of space shows the first product. Below 16rem the
product and check move above the words, so the title and all affected sections can wrap.
The whole card is the toggle. Its visible words give it an accessible name, title first.
Several choices can be active (`aria-pressed`).

## The phone

A grid steps down to two or one column; `compact` keeps two. Hero cards become rows.

## Accessibility

The compact card's whole content is its name, so keep it to two short lines; past that, use `verb`.
An `aria-label` on it that leaves out some of what it shows breaks speech input (2.5.3), and the
accessibility gate fails it.
For a single choice, set `mode="single"` and `label` on the grid. For multiple choices, give
the set `role="group"` and an accessible name. The grid's `label` names only a radiogroup.

Under a `<legend>`, float the legend (`float-left w-full`) and clear the grid (`clear-both`):
Chromium stops drawing the cards when something beside the fieldset leaves while the legend sits in
the browser's own slot.

## Example

```tsx
<ChoiceGrid mode="single" label="Alert kind" columns={3}>
  {kinds.map((option) => (
    <ChoiceCard key={option} selected={kind === option} onClick={() => setKind(option)}>
      <ChoiceCardTitle>{KIND[option].label}</ChoiceCardTitle>
      <ChoiceCardHint>{KIND[option].hint}</ChoiceCardHint>
    </ChoiceCard>
  ))}
</ChoiceGrid>
```

## Related

[`card-row.md`](card-row.md) for a thing you open, [`forms.md`](forms.md) for a choice inside a
form, [`surfaces.md`](surfaces.md#7-which-surface), [`../recipes/flow-page.md`](../recipes/flow-page.md).
