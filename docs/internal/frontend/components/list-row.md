# List row

A row you read: a mark, a title, a second line and a trailing state, one height in every state.

**Members:** `RowList`, `Row`, `RowsSkeleton`, `ROW_BLEED`, `TABLE_BLEED` (`components/row-list.tsx`);
`RowLink` (`components/row-link.tsx`); `FindingList` (`components/finding-list.tsx`); `RowActions`,
`DimActions`, `IconAction`, `rowReveal` (`components/icon-action.tsx`).

## Purpose

`RowList` and `Row` are the list of *a few things, each with a name and a state* that a reading page
draws: recent activity (the Overview's, the Docker overview's), a file's revisions, a check's
findings. One list, one row, one hover. Before it each page drew its own padding, its own hover and
its own idea of where the second line goes.

A row is **read**. A list of things you **open** is a `ChoiceList` of `ChoiceRow` cards
([`card-row.md`](card-row.md), D5). An `href` row is right only where the list is a reading first
and each line merely links to its detail, as an activity feed does.

## Anatomy

```
[leading]  Title ............................  [trailing]  [children]
           second line (hint, muted, truncated)
```

- `leading`: a mark, at the size the list uses throughout (a `StatusDot`, a 32px tile).
- `title`: one line, `text-body font-medium`, truncated.
- `subtitle`: one line, `text-hint` muted, truncated; `mono` marks a name a machine wrote (a path, an
  image reference) and sets it in `font-id`, the interface font today. Prose or a value, never a state.
- `trailing`: the state at the right edge (a `Status`, a `Tag`, a figure, a menu).
- `children`: anything else, drawn after the trailing slot inside the same face.
- The face is `px-5 py-3`: 44px with one line, 60px with a second line or a 32px mark and a second
  line.
- **The lines between rows are inset.** Each hairline starts and stops at the rows' words, not at the
  edges of the group, and the last row has none.
- A row drawn without `RowList` or a table (the Docker lists) takes its line from the `row-line` utility.
  A border on a row whose wash has round corners curls up at both ends, and Apple's separators are
  straight. `--row-line-inset` says how far in the words start.
- **The hover is a rounded fill set in from the group's sides.** `ROW_BLEED` gives it that inset. In a
  plain `Panel` the fill reaches a step past the words instead, never further than the page's inset, so
  the text stays aligned and the row stays inside the page at 200% text.

When the list can give a row more room, `<RowList reflow>` lets the title and subtitle wrap
below 16rem of list width. The trailing slot takes the full line underneath. Recent activity,
proxy changes and phone firewall rules use this to keep the name readable beside a long state or
a menu. The layout follows the available width. Opening the menu never expands the row.
Keep fixed and virtual lists on their usual pitch.

## Props

| Prop | Does |
| --- | --- |
| `href` | The whole row is a `Link` with no trailing arrow, including on hover and touch |
| `onClick` | The row is a `<button>` spanning the row |
| neither | The row is inert and takes no hover |
| `current` | The one row open beside the list (a revision in the editor, the finding a link pointed at): `aria-current` (`page` on a link, `true` otherwise) and the chosen row's rounded fill (§3). Every list, rail and tree uses the same one. Never type it by hand |
| `className` | Goes on the **face**, not the `<li>` |
| anything else | `id`, `data-*`, `aria-*`, `style` go on the row's `<li>`, so an anchor or a spec hook needs no wrapper |

`TABLE_BLEED` is the table's counterpart of `ROW_BLEED`: put it on a table's `containerClassName` or
a flush `PanelBody` inside a plain panel, so the first column starts on the panel title's edge. It
replaces the hand-typed `-mx-4`, `-mx-3` and `-mx-2`.

## Room for the row

`useColumnWidth()` returns a callback ref, the width in CSS pixels and a ref to the
attached element. Measuring starts when the column mounts, even after a loading screen.
Use `useColumnWidth("rem")` for a row that changes shape as its text grows. The same
measurement drives `useComparisonTable`. All readers of the root font size share a single
invisible ruler. It leaves the document when the last reader unmounts.

`useColumnRoom()` returns `rowRef`, `width`, `element`, the size of a `rem` in pixels and a
`scale` factor for enlarged text. Multiply the minimum readable width by that factor
before deciding how many columns fit. Keep stored pane widths in CSS pixels. For a
virtual grid or log with its own viewport observer, `useTextScale` returns just the
factor. It starts at one and doubles when the root font reaches 32px.

## States

- **Loading.** `RowsSkeleton({ rows, mark, subtitle })` draws the rows at a `Row`'s own pitch: the
  same face, a bone on each line (`Bone` keeps the line box its words will have), a 32px mark's
  place. The list is as tall loading as loaded, so nothing under it moves (D11). `LoadingRows` is
  left for a list whose shape is not known yet.
- **Empty.** `EmptyNote` inside a framed region, `EmptyState` for a list that is the page's subject
  ([`states.md`](states.md)).
- **Current.** `current`, above.
- **Never open.** A row does not grow in any state (D11, [`../patterns/rows-never-grow.md`](../patterns/rows-never-grow.md)).
  `RowPopover` opens a sample or a step's facts beside its row at a desk. Its title
  and return control stay in place while the sample scrolls. An item can also have
  a page of its own.

## Row actions

Three answers to *where are this row's controls*, one API each:

- `rowReveal(group?, "control" | "cluster")` is the reveal: hidden until the row's hover
  (`group-hover`), the keyboard (`focus-visible` on the control, `group-focus-visible` on the row,
  `focus-within` in a cluster), an open menu (`data-state=open`), and always on a touch screen.
  `IconAction reveal` is it for one control; `RowActions` is it for a cluster
  (`rowReveal(group, "cluster")`). Use it where the controls are an extra in a shared column: a copy
  glyph, an external-link arrow.
- `DimActions` (`row-dim` in `globals.css`): always drawn, quiet until the pointer is on the row. Use
  it where the controls have a column of their own, which a reveal would leave empty and full width.
- Never type the four mechanisms by hand. A named group (`row`, `path`, `folder`) is passed as
  `group`, because Tailwind reads literal class names only.

## Findings

`FindingList` is a `RowList` of findings: a severity dot, the problem as the title, its consequence
where needed and the next action. A short finding and its remedy share a line when both fit.
The text can wrap, and the action moves below it before the label is squeezed. A remedy
uses a named button or link without an arrow. The evidence (the measured detail, the advice
and the caller's `extra`, such as a log sample or a link to copy) opens from the title’s chevron.
A phone gives it a full **Finding details** screen with Back. At a desk it opens in a popover.

- `anchor(id)` gives each row an `id` to link to. `defaultOpen` marks the linked row as `current`
  and opens its evidence. Closing returns focus to its title. The evidence stays closed through
  a refresh of the readings and opens again when the reader returns to the link with Forward.
- An action with `reveal: true` opens the same evidence.
- `showLevel` prints the severity beside the source, as in nginx lint. The title and the
  visible label share one accessible description. Leave severity out of `meta`.
- `emphasize` gives the first remedy the blue command's face, for an attention list.

## Neighbours

`Neighbours` (`components/neighbours.tsx`) is what stands on either side of a thing, as two
`RowList`s side by side under one `Section` title (stacked below `lg`): a process's supervisor and
parent, then what it started, listens on and holds; a unit's starters and needs, then its
processes; a PM2 application's daemon and boot hook, then its workers; a package's needs, then what
it gives. Each lane (`NeighbourLane`) has a title with its count, its rows and the words it says
when it has none. A row (`NeighbourNode`) is a glyph or product logo, an optional `StatusDot`
before the name, and a second line that starts with what the thing is to the subject (*Started by
it*, *Main process*, *Needs*) before a fact; `tone` colours that word and the glyph when the row
is what is wrong. A row with `href` or `open` is a link or a button. Below 16rem each lane lets
both lines wrap so the name and its relationship to the subject stay legible.
`loading` holds both lanes as that many waiting rows, and `listClassName` holds the lists at one
height loading and loaded (D11). It replaced the wired pictures those four pages opened on until
14 Dec 2026 (issue #721).

## The phone

`RowPopover` uses a full screen for the request chart, plan steps, ranked values, folded
runs and container event samples. Pass the title and the name of the return action,
such as *Back to the plan*. The screen supplies the heading, one leading Back button
and the scroll area. Closing returns focus to the opener. Returning from a run's History
reopens the sample at the selected run and its previous scroll position.

Ordinary rows keep one line of title and one of subtitle. `FindingList` lets a plain finding
wrap to show its full text. When a finding has evidence, a summary or metadata, move its
actions below the words under `@xl` of the list's own width. A finding's
title button uses `hit-area`. Its parent clips long titles horizontally and leaves room above and
below the text for the full 44px target. Touch shows every revealed control.

## Accessibility

- The `<li>` is the list item; the face is the link or button. `current` is announced through
  `aria-current`.
- A finding's title is a button named by the title and described by its severity ("Critical issue",
  "Warning", "Observation") and its consequence; the popover is a dialog named by the title.
- A revealed control is reachable by the keyboard: focus reveals it.

## Example

```tsx
<RowList aria-label="Revisions">
  {revisions.map((revision) => (
    <Row
      key={revision.id}
      onClick={() => setPicked(revision.id)}
      current={revision.id === picked}
      title={actionLabel(revision)}
      subtitle={`${revision.actor} · ${when(revision)}`}
    />
  ))}
</RowList>
```

## What enforces it

- `design-system.spec.ts` (*hover, selection and focus are three different marks*).
- The `finding-list`, `proxy-traffic`, `proxy-tls` and `proxy-tls-monitor` specs read findings
  through their titles and actions.

## Related

[`card-row.md`](card-row.md) for rows you take, [`table.md`](table.md) for readings down columns,
[`surfaces.md`](surfaces.md#7-which-surface), [`states.md`](states.md).
