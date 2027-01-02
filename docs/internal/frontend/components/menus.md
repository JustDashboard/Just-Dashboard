# Menus

A thing's verbs, declared once as data and drawn as icons, buttons or menu items; the dropdown and
context menus they are drawn into; and the selects, from the same menu styles.

**Members:** `MenuVerb`, `Verb`, `VerbSpec`, `VerbActions`, `VerbBar`, `VerbMenu`, `VerbItems`, `VerbItemList`,
`DANGER_AT_REST` (`components/verbs.tsx`); `ui/dropdown-menu`, `ui/context-menu`, `ui/select`,
`ui/menu-styles.ts`, `MenuItemText`, `useCollisionPadding`.

## The surface

Menus, selects, right-click menus and popovers are one floating surface, `menuSurfaceClasses` in
`ui/menu-styles.ts`. It is a leaf of `glass-menu` with 6px round its rows.

| Part | How it is drawn |
| --- | --- |
| the leaf | 20px corners. It grows from the corner nearest its control in 220ms and leaves in half the time. |
| a row | 32px tall, 44px under a finger, 14px corners, concentric with the leaf |
| the row under the pointer or the keyboard | `glass-hover`, a denser neutral fill, with no fade behind it |
| the current choice | a tick at the end of the row, never a blue fill |
| the name of a group of rows | small muted words written as a sentence is |
| the line between two groups | a faint line inset to the words |
| the shortcut | small muted text at the end |
| a destructive verb | red words, also on the highlight |
| a second leaf | a submenu, and nothing deeper on a desk |

The labels on glass are the first ink or the muted one, never the faint one.

## Placing it

For anchored menus and selects, leave 8px inside the device’s safe area. Popovers and tips use
their own gap inside the same edges. `useCollisionPadding` in `lib/portal-container.ts`
adds the four insets from the root stylesheet and updates on rotation. A portal is
positioned against the viewport, outside the body’s padding. Keep the height and width
within the space Radix reports, including for a submenu beside a cutout.

For a list of destinations, give `DropdownMenuContent` or `VerbMenu` a `phoneTitle`.
`VerbMenu` also uses its label as the title when `hasMenuSections` finds a change
of `group` among the remaining actions. An unnamed first section counts. Keep short
commands beside their row. A separator before Delete alone does not need a screen.
The [phone screen](overlays-confirm.md#the-phone) keeps the list's keyboard behaviour
and adds Back as the first item. Use menu items for every action that the arrow keys
must reach. A press on a phone completes before the list opens so releasing the
pointer cannot choose a row underneath it. A click without a pointer works too.

A touch select scrolls natively. Keep the scroll arrows for fine pointers. When either
arrow mounts, Radix can move the list back to the focused option during a swipe. Check
the first and last options with the home indicator present in both orientations.

## A verb is a word

A row's verbs are declared once, as data: the label, the capability already applied, the
confirmation already attached. A surface decides only how many it has room to draw. Two or three go
inline as icons — the ones pressed daily, whose glyphs are conventional — and everything else goes
behind one menu where each verb is its word, one to a line. A verb that needs a sentence to be
understood needs a better word, or a confirmation that carries the sentence
([`../foundations/words.md`](../foundations/words.md#13-a-verb-is-a-word)).

## Menus are words

No menu item draws a glyph in front of its word: the operator's *Menus are words*
([standard](../standard.md)), product-wide since 27 Nov 2026. A verb's `icon` is drawn where it is
an inline control, never in a menu. What an item may still draw is what it *is*: a tick on the
current choice, a colour's swatch (`mark`), a status dot, the chevron of a submenu, the arrow after
a link that leaves the product, and in a list of things (places, containers, servers) each one's
own mark. `components/ui/menu-words.test.js` reads every `.tsx` in `src` and fails on a dropdown or
right-click item whose content starts with a glyph; a mark that is the thing itself is named there
with its reason.

## Select

Use `Select` for one value from a long list or a list of long names. For two to five short words,
use [`Segments`](tabs-chips-segments.md). A command belongs in a verb menu.

```tsx
<Field label="Credential">
  <Select value={value} onValueChange={setValue} className="w-full">
    <SelectItem value="none">Server default</SelectItem>
    {credentials.map((item) => (
      <SelectItem key={item.id} value={String(item.id)} hint={item.target}>
        {item.name}
      </SelectItem>
    ))}
  </Select>
</Field>
```

- Give `Select` the choices directly. Use `SelectGroup` with a `SelectLabel` for a named group
  and `SelectSeparator` for a break. `hint` stays under the option in the menu. Only the item's
  name and mark reach the closed button.
- `placeholder` stands for no selection yet. Give an explicit choice of none a nonempty value
  such as `"none"`. A hidden native select can report `""` when a saved value is missing, so
  `onValueChange` ignores it. `displayValue` can name that missing value, as `CredentialSelect`
  does. `leading` stays beside the value as the choice changes.
- `Select` owns the field and the menu. Closed, it is a field with a flat fill, no line and 12px
  corners, like `Input`. Pass `disabled`, `id`, `autoFocus`, `size`
  (`default` or `sm`), `className`, `style` and ARIA attributes on `Select`. The button takes
  its label, descriptions and invalid state from [`Field`](forms.md). Outside a field, or in
  `Field group`, name each control. `align` (`start` by default, or `end`) and
  `contentClassName` apply to the menu. A section selector can take `phoneTitle` so
  it stays open as a full screen through rotation. Leave it out for field choices.
  On that screen Tab and Shift+Tab move between Back and the selected option. With no
  enabled selection, they return to the first enabled option without choosing it.

## The verb

`MenuVerb` holds what a menu needs, including any submenu. `VerbSpec` adds the icon a row or
bar draws and its optional shorter label, position and progress text. `Verb` is a `VerbSpec`
with `run`, the form a caller holds when it presses a verb itself (`verb.run()`).

| Field | What it is |
| --- | --- |
| `key`, `label`, `icon` | its id, its word, its glyph |
| `short` | a shorter word for a named button in a narrow bar (`VerbBar`, the identity line's command from `IdentityVerbs`), which keeps `label` as its accessible name; the menu says `label` |
| `run` | what pressing it does; a verb with `href` or `submenu` leaves it out |
| `href`, `internal`, `download` | a verb that opens something is a link: through the router when `internal`, saved when `download` (a file name, or `true`) |
| `onNavigate` | remember a return position when the router follows an internal link in this tab. Copying the link and opening it in a new tab leave the current page alone. |
| `inline` | drawn as a control of its own in a row or bar; the rest go behind the menu |
| `progressive` | the word a row says while it runs: "Restarting" |
| `danger`, `disabled`, `reason` | the destructive ink, a held verb and why it is held. A disabled menu item with a reason stays focusable so the keyboard can reach the explanation. |
| `group` | the part of a long menu it belongs to; a group opens under its name |
| `shortcut` | the key at the end of the item, or a short reading such as the age of the data beside Refresh |
| `hint` | an optional second line for the exact command or default expression a choice will use. Drawn by `MenuItemText`. |
| `checked` | the current one of a set of choices: a tick, and `menuitemcheckbox` to a screen reader |
| `mark` | a drawing in front of the word in a menu, which otherwise draws none: a colour's swatch |
| `submenu` | verbs one level down |

A verb that navigates is a link, never a handler calling `router.push`: it can be opened in a new
tab, copied, and middle-clicked.

## The surfaces

- **`VerbActions({ verbs, mode, menuLabel })`** — a row's controls: the inline verbs as
  `IconAction`s, the rest behind `VerbMenu`. `mode` is `plain` (always there), `reveal` (for a row
  whose last column is shared: they appear with the pointer, and are always there with no hover) or
  `dim` (for controls that own their column: drawn, quiet until the pointer is on the row). The
  booleans `reveal` and `dim` are the old spelling, deprecated. A disabled inline button with a
  reason keeps its name and exposes the reason in its accessible description and hover tooltip.
  Show the explanation on the page too, so it is available without hovering.
  All three use `PlainActions` for spacing. On touch screens, leave 4px between 40px controls so each action has its own
  44px target, including the last action beside the menu.
- **`VerbBar({ verbs, menuLabel })`** — a detail surface's controls: the inline verbs as named
  `xs` grey buttons (`short` where given), the rest behind the menu.
- **`VerbMenu`** opens from an ellipsis with an accessible `label` or a custom `trigger`. A choice
  closes the menu. Keep the default focus trap unless a verb opens an inline editor during the
  same press. The database and file trees and the assistant's Rename action use `modal={false}`
  so the field can take focus. A single `note` under the list explains a restriction shared by
  several actions, such as the reason a network interface must stay up. Use `contentClassName`
  for a menu that needs room for a command. Alignment defaults to the end of the trigger.
  Set `side` when the toolbar leaves more room in one direction. Terminal actions opens to the
  left on short touch screens so Clear screen stays within reach.
  Use `variant="outline"` for an ellipsis beside grey buttons, as in Files. Controls that act on one
  thing together, such as a command and the menu of its variants, stand in one joined group.
  The file editor passes children and `onCloseAutoFocus` for the indentation radio group,
  checkboxes and text size commands. They keep their keyboard behavior and return focus to
  the editor when a command takes over. Use verb lists for ordinary commands.
- **`VerbItems({ verbs, kind })`** — the items alone, for a menu whose root is the caller's:
  `kind="dropdown"` or `kind="context"` (one right-click root for a whole listing, say).
  `VerbItemList({ verbs, parts })` is the same with parts of the caller's.

For groups separated only by rules, pass `groups: MenuVerb[][]` in place of `verbs` to
`VerbMenu`, `VerbItems` or `VerbItemList`. A group left empty by a capability check adds no
separator. Use the flat list with `group` for named sections.

## Danger

A danger verb in a menu is the destructive item, last and under a faint line from the rest. A danger verb drawn
as an icon of its own is in the muted ink at rest at every width and turns destructive only under
the pointer or the keyboard (`DANGER_AT_REST`): a phone has no hover to keep a row's reveal grey,
and a list of dumps showed a red bin on every card. The red is for the moment of pressing and for
the confirmation that follows ([`overlays-confirm.md`](overlays-confirm.md)). One drawn with its word, as
`VerbBar` draws its inline verbs, is the `danger` button: red words on grey ([`forms.md`](forms.md)).
A verb is a danger verb when what it acts on stops or is gone afterwards: Stop, Delete, Empty. Restart
is not one, though it asks first where it interrupts somebody, because it brings its subject back.

## The phone

In a full-screen list such as **Files → More**, a choice with children opens the next
level in the same screen. `DestinationPath` records the key and scroll position of
each parent. `VerbItems` resolves the current choices from the live actions. Back,
Escape and Left return focus to the row that opened that level. Right enters it.
Choosing an action closes the list and returns to the calling control. The desktop
menu and a context menu still open their choices beside the parent.

For controls such as the editor's **Indentation**, make `DropdownMenuBranch` a direct
child of `DropdownMenuContent` or `VerbMenu` with a `phoneTitle`. Put the choices in the
branch, use `title` for the heading and supply `trigger` if the row also shows a reading.
Give a changing or repeated title a stable `branchKey`, as **Split terminal** does for
each window. Keep the branch outside fragments and groups so the menu can read its
current choices after a selection or a resize.

Let action labels wrap. Keep a short count at the end with `ChipCount menu`. For a name
and a reading such as disk use, `MenuItemText inlineHint` puts the reading beside the name
when both fit and below it when space runs out. A normal `hint` stays below at every width.

Select, dropdown and context-menu rows are at least 44px tall, including in landscape. Only a fine
pointer from `sm` up gets the 32px minimum. Inline verbs keep their 44px press box under a coarse
pointer (`IconAction`'s `hit-area`). Reveal rows show their controls at rest.

Set a preferred minimum width on the content with `[--menu-min:--spacing(56)]`. The shared
surface limits it to the space Radix measures. A direct `min-w-*` wins over the maximum
and can put the count and check mark off screen when someone enlarges the text. If less
than 8rem remains beside an anchored submenu trigger, `menu-width` lets the choices overlap their
parent. The keyboard still moves between levels with the arrow keys.

Selects and dropdowns scroll within the space Radix finds above or below the trigger. To cap a
long list, set `[--menu-limit:--spacing(72)]` on `Select`'s `contentClassName` or
`DropdownMenuContent`'s `className`. The menu uses the smaller of that limit and the available
height. A `max-h-*` class would replace the available-height check and could put the last choices
off screen in landscape.

Dropdowns wait for a completed tap on a touch screen. In a short window the menu can cover
the trigger. Opening on touch-down let the same finger choose an item on release. A scroll
leaves the menu closed. Mouse and keyboard use the library's trigger behaviour. A form
select also has a native control hidden after its trigger. Keep that control one pixel
wide so WebKit excludes its option labels from the page's scroll width.

By default, the trigger names its menu. Pass `aria-label` to `DropdownMenuContent` when
the menu needs its own name. A server name on the trigger then opens **Servers**, and a
trigger with separate wide and narrow labels announces **Site filters** once.

## Accessibility

If a disabled action shows a reason on the next line, keep it in the arrow-key order
with `aria-disabled` and prevent selection. This keeps the explanation reachable even if
all commands in the menu are unavailable.

The ellipsis is named (`label`, "More actions" by default; `menuLabel` names it after its row where a
surface draws several). Items are Radix menu items: arrows move, Enter chooses, Escape closes and
the keyboard goes back to the trigger. If the reader has already moved focus during the exit
animation, the closing dropdown leaves it there. Dropdowns and popovers share
`keepMovedFocus` for this handoff. Forwarding an optional handler without a value keeps
that default. The Packages browser spec checks Escape and the view picker. The domain
row spec holds the menu open until the redirect editor has focus, then finishes its exit
and checks that the destination field still has focus.

Dropdowns and popovers key their content by the opening count from `useOverlayOpening`.
Reopening during the exit animation replaces the old focus scope and outside-press handler.
Otherwise the closing menu can dismiss the new one on the very press that opened it. The
Files spec pauses the exit after **Show hidden files**, reopens the folder menu and checks
that **New folder here** still puts focus in the name field.

An anchored `PopoverContent` and the detailed form of `Explain` share `popoverSurfaceClasses`. Radix
measures the room on the chosen side of the trigger. The surface fits that width and height
and scrolls inside when needed. Callers set the width they want and leave the limits there.
The short form of `Explain` uses the same height limit. Only the words scroll.

On a phone, reading a record or searching a list takes a full task screen. Use
[`Popover phoneTitle`](overlays-confirm.md) and let its body scroll. Keep a short
explanation, an immediate command or a choice in a single field by the trigger.
The body of a screen and its Back control both respect the row's propagation guard.

A link item is handed the item's role and keys through
`asChild`. A checked verb is `menuitemcheckbox` with `aria-checked`.

```tsx
const verbs: VerbSpec[] = [
  { key: "logs", label: "Logs", icon: Terminal, href: `/docker/${id}/logs`, internal: true, inline: true },
  { key: "restart", label: "Restart", icon: Refresh, run: restart, inline: true, progressive: "Restarting" },
  { key: "rm", label: "Remove", icon: Trash, run: () => confirm(removal), danger: true },
]
<VerbActions verbs={verbs} mode="reveal" menuLabel={`Actions for ${name}`} />
```

`docker/container-list.tsx` draws the same container verbs through `VerbActions` in a table row and
`VerbMenu` on a phone card. Files supplies action groups in `files/file-actions.tsx` and
`files/file-manager-verbs.ts`. The listing's right-click and long-press menus and the compact
strip's More menu share `VerbItems`. Colour, view and sort choices announce their checked state.

## What enforces it

- `components/verbs.test.js`: links, checks, submenus, groups, an item drawn as its word, and the
  danger ink at rest.
- `components/ui/menu-words.test.js`: no menu item in `src` starts with a glyph, except the marks it
  names.
- `components/form.test.js` and `components/ui/field-controls.test.js` cover field wiring and
  the select's control face.
- `tests/browser/shared-dropdowns.spec.ts`: the open menus.
- `tests/browser/files-ui.spec.ts` checks the file language menu's cap. It and
  `tests/browser/packages-ui.spec.ts` check that the last choice in a long select or dropdown
  stays reachable on a phone in landscape.

**Related:** [`overlays-confirm.md`](overlays-confirm.md), [`list-row.md`](list-row.md) (where a
row's verbs sit), [`../foundations/type.md`](../foundations/type.md#8-type) (menus and selects).
