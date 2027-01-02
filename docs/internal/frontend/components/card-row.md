# Card row

A thing you open: a row on a ground of its own with a 16px corner, with a logo tile, a name over a
second line and state columns, and no arrow (D5).

**Members:** `ChoiceList`, `ChoiceRow`, `ChoiceListSkeleton`, `GroupRule`, `useChoicePress`,
`CHOICE_ROW_BOX` (`components/choice-row.tsx`), `surfacePress`, `choicePress`, `CONTROL`
(`lib/choice-press.ts`), `OpenCard`
(`components/open-card.tsx`) and `FleetCardSurface` (`components/fleet-card-surface.tsx`).

## Purpose

`ChoiceRow` is one *instance* among many of one kind — a repository, a project, a webhook, an alert
rule — that you open or take. It is a card because it is a destination. A ground of its own that
steps up under the pointer says *takeable* (§16), which a `Row` you read does not carry. A configured thing in a list is a
`ChoiceRow` by the deploy standard; a reading in a list is a `Row` ([`list-row.md`](list-row.md)).

`OpenCard` is the same job at the size of a shelf card: a repository with its languages and its
pull requests, a drawing with its preview. A shelf with a mark and trailing actions can use
`@container/open-card` so the name gets its own line below 16rem. Check that both the
title link and the separate menu remain usable at enlarged text sizes.

## The ground

Rows and cards you open or pick share one ground.

| State | How it is drawn |
| --- | --- |
| at rest | an opaque fill one step above what it stands on, with no edge. A row and a choice have 16px corners, a card on a shelf 20px |
| under the pointer | the fill steps up. Nothing moves, lifts or lights |
| picked | a blue edge and a tick. Two marks, so it is never told by colour alone |
| not available | the same fill, with no hover |
| switched off (`off`) | the same fill and press. The name takes the second ink and the line under it the faint one; only the mark fades. Never an opacity on the row, which takes its words under 4.5:1 |
| forced colours | the edge is drawn, and the picked one takes the system's selection colour |

The edge is always there and transparent, so picking a card moves nothing. Inside a group the fill
starts one step higher, or the card would be the group's own colour.

## Anatomy

```
╭───────────────────────────────────────────────────────────────╮
│ [leading]  Title (the control)              [trailing]  [⋯]   │  56px inside a clear 1px edge: 58px
│            description (hint, muted)                          │
╰───────────────────────────────────────────────────────────────╯
```

- `leading`: the thing drawn as itself (`ProductLogo size="sm"`, a `ProjectMark`, a `KindTile`, an
  avatar).
- `title` with `verb`: the title's press is an empty `<button>` (or `Link` with `href`) laid over
  it, and `verb` is its accessible name, "Edit api-production" (§12). The verb holds the thing's
  name, the first words the title shows (WCAG 2.5.3, label in name), because a voice user says what
  they see: "Open ens3" over "ens3" with a `bridge` tag beside it passes, and "Open Traffic" over
  "Requests" does not. Axe cannot read a name against words it is laid over, so
  `axe-gate.spec.ts` checks the first run of words under every press laid over its words itself. A word that says more about the thing (its kind as a `Tag`, its port) may
  stay out of the verb.
  Below 16rem, a title under the actions gets at least 44px of its own on touch screens.
  This keeps a tap near the name from activating the command above it.
- `description`: one line under the title; `columns` sets them side by side for a list read down its
  columns.
- `trailing` holds readings and inline controls (a `Status`, a meter, a `Switch`), followed by
  `actions` (`VerbActions` or a `VerbMenu` in `DimActions`). The menu comes last.
- **A section page of short things beside another reads as its neighbour does.** Notifications and the
  deployments' other short lists are one-line `ChoiceRow`s with the state's dot and word in a fixed
  column, and the detail in a popover.
- `children`: a second band at the card's full width. Use it for status, ownership or controls
  that need their own line on narrow cards. Moving readings between this band and `trailing`
  keeps the title and action controls mounted so a dialog can return focus after rotation.

`CHOICE_ROW_BOX` (`min-h-14` with `px-3 py-2.5`) sits inside a clear 1px edge. At the default text
size the minimum is 58px. A 40px mark makes it 62px. Long names and larger text can wrap.

## Props worth knowing

Use `wrapTitle` on a narrow account or key row so the name has a second line. Give the title
and menu the first line of the card. Put status, owner and last activity below at full width.
Place any inline role or sign-in control in a separate row inside the same card.
When the trailing group would crowd out the name, it moves as a unit to the next line.
At 16rem of card width the name reserves 4rem, at 24rem it reserves 6rem and at 32rem it
reserves 8rem (14rem for two columns). Groups with their own fixed-width children still
need a compact arrangement for those children. The action slot remains independent of
the title press when it wraps.
Between 16rem and 20rem, a list's width on a 320px phone, that reserve is a third of a name. There
the mark and the name ask for the width of the name's own words: a trailing group that would cut
them moves below, and a card whose name fits beside it keeps one line. A name longer than the card
wraps. The description asks for no width and is cut as elsewhere. `wrapTitle` cards keep their own
second line instead.
Every card narrower than 16rem gives the name and description the full width below
the mark and actions. There the name wraps onto as many lines as it needs.
A trailing reading sits below the action on the right, as on a deployment's clock below Cancel.

| Prop | Does |
| --- | --- |
| `onSelect` / `href` | Chooses in place, or navigates |
| `disabled` | Something with nowhere to go yet: keeps its card and actions, loses the pointer and the control. Never fade a row with an opacity |
| `busy` | A light runs round its edge while the thing works (§11 *live*) |
| `index` | The arrival stagger; leave it out for a list under a poll |
| `workspaceItem` | The workspace's item id and name on the title control |

## The press

`useChoicePress({ href, onSelect, disabled })` is the one press of a card's surface, used by
`ChoiceRow`, `ChoiceCard`, `OpenCard` and `FleetCardSurface`. It returns `onClick` for the surface and
`go` for the title control. A row with an existing callback, including `TableRow`, a setting switch and the phone
lists, calls `surfacePress(event, onOpen, { disabled })` from `lib/choice-press.ts`.
Both paths use the same rule. Ignore a press

- on a nested control, including fields, labels, switches, checkboxes and menu items
- already handled with `preventDefault()`
- carried up by React from a portal outside the surface, such as a menu's group label
- that ends a text selection, so selecting a path to copy it does not open it
- on a disabled card.

With Cmd, Ctrl or Shift held, a card with `href` opens it in a new tab. In the current tab,
`useChoicePress` checks [the same draft guard](../patterns/keyboard-and-place.md#drafts-and-navigation-failures)
as the title link before following the destination. The title is the card's only Tab stop
for opening it.

Docker inventories handle a whole group through `pressInventoryRow` in
`components/docker/shared.tsx`. The primary link supplies the destination for modified
clicks. A button that opens a detail pane keeps its own callback.

## OpenCard

`OpenCard` puts the control on the visible `title` and gives the rest of the card the same
press through `useChoicePress`. Use `index` for the arrival stagger, `mark` before the title,
`titleHint` for a full path and `primary` to mark the workspace item's main control.

- A destination takes `href`. Its name is a link. Set `verb` when the accessible name needs
  context, as in `github/home/repo-card.tsx`, where it includes the repository's owner.
- An action takes `onOpen`. Its name is a button. Here an optional `href` gives a modified
  press on the surrounding card an address to open in a new tab.
- `media`: a preview across the card's top (a drawing).
- `aside`: a reading at the end of the name's line (how far a branch has drifted).
- `subtitle`: the lines under the name.
- `children`: the body; `foot`: the card's floor, pushed down so a run of cards lines its feet up.
- `menu` ends the line. The name, the ground and the hover show that the card opens.

`RepoCard` (Local Git), GitHub's repository cards, `DrawingCard` (Excalidraw), the Overview's
workspace card and Intrusion's engine
cards (`security/intrusion-overview.tsx`; a reader's Suricata card, which opens nothing, is a plain
card on the same ground instead) use it.

## Fleet cards

Use `FleetCardSurface` inside the fleet's own `BlurFade` when the card has a live operation and
a custom layout. It draws the ground, runs the beam while `busy` and takes the surface press
through `useChoicePress`. Supply the name as a real link to the same `href` among its children.
The link handles keyboard and middle clicks. A selected passage, menu, button or separate link
keeps its own interaction. Use `className` for padding and gaps inside the card.

`OpenCard` has a shared header and arrival timing. The two fleets need different ones.
`deploy/fleet-card.tsx` keeps the project's fixed height, separate touch targets for the name and
address, traffic and run progress on both Overview and Deployments. `database/fleet/fleet-card.tsx`
keeps the engine, protection, backup and recovery controls together, with a wrapping header on
a narrow card. Each fleet owns the waiting shape, polling and arrival cadence. Check presses
in `fleet-card-surface.spec.ts` and sizes in `deploy-projects.spec.ts` and
`database-control-center.spec.ts`.

## States

- **Loading.** `ChoiceListSkeleton({ rows, mark = "sm", lines = 1, aside = true, band })` draws
  ghost cards at `CHOICE_ROW_BOX` on the same ground: a mark's place (`sm` 32px, `md` 40px,
  `false` none), a bone where the name goes, a second under it with `lines={2}`, and a trailing
  bone hidden on a phone. Pass `lines={2}` whenever the rows carry a `description`.
  For cards with `children` on a phone, use `band={1 | 2}` to reserve one or two lines
  of hint text below `sm` while the list loads. Every piece keeps `data-slot="skeleton"`. `rows={0}` draws nothing. Use the same component in Network lists.
- **Empty.** `EmptyState` with the products the list is for as its `mark`.
- **Disabled, busy.** Above.
- **Never grows.** A failure, a sample, a detail goes in the trailing state with a popover, or a
  `Notice` above the list (D11).

## The phone

Keep the name and the reading needed to make a decision. Move related readings to a
full-width band below the name when space runs out. Shorten labels if they stay clear.
A description can wrap when the sentence itself matters, as on an alert rule.

## Accessibility

The `ChoiceRow` title control carries the verb. It is an empty link or button laid over the title
(`data-slot="choice-press"`), not a wrapper round it, so a title with more words than the verb says
(a `Tag`, a port) does not break label in name; the title's words are hidden from a screen reader
only where the verb says every one of them (`nameSays`). The actions are separate controls and
pressing them never opens the card. The press covers only the name, but Enter on it opens the whole
card, so the keyboard's ring goes round the card (`focus-ring-card`). A `ChoiceList` takes an `aria-label` when the page has more than one.

## Example

```tsx
<ChoiceList aria-label="Alert rules">
  {rules.map((rule) => (
    <ChoiceRow
      key={rule.id}
      verb={`Edit ${label}, ${sentence}`}
      onSelect={() => edit(rule)}
      leading={<KindTile kinds={kinds} kind={rule.kind} />}
      title={label}
      description={sentence}
      trailing={status}
      actions={<VerbActions dim verbs={verbs} menuLabel={`Actions for ${label}, ${sentence}`} />}
    />
  ))}
</ChoiceList>
```

## Related

[`choice-card.md`](choice-card.md) for a thing you pick, [`list-row.md`](list-row.md) for a row you
read, [`surfaces.md`](surfaces.md#7-which-surface), [`../patterns/registers.md`](../patterns/registers.md).
