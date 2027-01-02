# Overlays and confirmations

Dialogs, sheets, the viewer, the confirmation and the one-name prompt; tooltips and explanations;
and what floats at the foot of the window: the save bar and the docks.

**Members:** `Modal`, `ModalDescription`, `DialogSubject`, `StageModal`, `PaletteModal`, `PaletteCancel`
(`components/modal.tsx`); `SidePanel`, `SidePanelFooter`, `useInSidePanel`
(`components/side-panel.tsx`); `ConfirmDialog`, `useConfirm` (`components/confirm-dialog.tsx`);
`PromptDialog`, `usePrompt` (`components/prompt-dialog.tsx`); `ImageLightbox`
(`components/image-lightbox.tsx`); `FloatingBar`, `SaveKey`, `useFloatingBarHost`
(`components/floating-bar.tsx`); `Dock` (`components/dock-panel.tsx`), `useStackOccupant`, `useBottomStack`, `stackOffsets`
(`components/dock.tsx`), `RowPopover` (`components/row-popover.tsx`), `usePhoneOverlay`, `watchPhoneBack`, `isOverlayBack`,
`holdTraversal`, `CONFIRMED_TRAVERSAL` (`hooks/use-phone-overlay.ts`);
`usePhonePaneBack` (`hooks/use-phone-pane-back.ts`),
`useFullscreen` (`hooks/use-fullscreen.ts`); `ui/popover`,
`ui/hover-card`, `ui/tooltip`, and `Explain` (`components/explain.tsx`).

## The rule (D9)

An item has [its own page](../recipes/detail-page.md) with a link back to its parent list.
Its views are named in `?tab=`, and the item takes the available width.
The address that opened a sheet redirects to the page. An overlay is for a short task that ends:
a small add or edit form, a question, a name, a picture.

| The task | Use | Not |
| --- | --- | --- |
| create, rename, import, edit one row | `Modal` | a page of its own for one field |
| a small add or edit form beside the page it belongs to | `SidePanel` | a sheet for an item's detail (a page) |
| a destructive or hard-to-undo act | `ConfirmDialog` through `useConfirm` | a `Modal` with a red button |
| one name and one verb | `PromptDialog` or `usePrompt` | a `Modal` with an `Input` |
| a picture as large as the window | `ImageLightbox` (on `StageModal`) | `Modal size="full"` |
| search that is its own header | `PaletteModal` | a `Modal` with an input in the body |
| the name of an icon control | `Tooltip` (through `IconAction`) | a `title` attribute |
| a reason a reader needs explained | `Explain` ([`forms.md`](forms.md)) | a tooltip or a hover card |

Pages use `Modal`, `PaletteModal`, `StageModal` and `SidePanel`. `eslint.config.mjs` keeps raw
`Dialog` and `Sheet` imports out of features.

## What an overlay is made of

Each one is a single sheet of glass. The table in
[`surfaces.md`](../foundations/surfaces.md#2-nothing-lifts) says which.

| Overlay | Surface | Corner | Behind it |
| --- | --- | --- | --- |
| a dialog, a side sheet, a confirmation, the command palette | `glass-sheet` | 20px | the scrim, black at 42% |
| a popover, a row's popover, a hover card, an `Explain`, a toast, a dock | `glass-menu` | 20px | the page, not dimmed |
| the save bar, a bar over a selection, a phone's tab bar | `glass-bar` | 28px | the page, not dimmed |
| a tip | `bg-popover`, solid | 8px | whatever the control stands on |
| any task on a phone | the page's own ground, solid | none | nothing |

- **One sheet, no strips.** The title and the commands stand on the sheet itself. They have no fill
  and no rule of their own. Space keeps them apart from the body.
- **A dialog is clearer than a menu** because the scrim has already darkened what is behind it.
  `glass-sheet` is used over the scrim and nowhere else.
- **Commands stand at the trailing end.** Cancel comes first and the command that does the work comes
  last. A destructive command is red and never blue.
- **What it holds is not glass.** A field, a group or a code box in a dialog is a flat fill. A menu
  opened from inside a dialog is the one second sheet, and it closes before the dialog does.
- **It grows out of what opened it.** A menu and a popover open from the corner nearest their control
  in 220ms and leave in half that time. A dialog comes up a little from 96% of its size. With reduced
  motion each one only fades.
- **On a phone a task is a page.** It fills the screen and nothing shows behind it, so it is solid.

The dialog and the sheet share their surface, ground and cross in `ui/overlay-styles.ts`
(`OVERLAY_GROUND`, `OVERLAY_CLOSE`). The toaster can take the same close button from there without
loading the dialog. `OVERLAY_FORM`, `OVERLAY_BODY` and `OVERLAY_FOOTER` keep the same scrolling and
the same place for the commands in both.

## Size: one vocabulary

`Modal` and `SidePanel` both take `size`, with the steps `sm`, `md`, `lg` and `xl` (`OverlaySize`).
The name says what the overlay holds, and each surface turns it into its own width:

| `size` | Holds | `Modal` | `SidePanel` |
| --- | --- | --- | --- |
| `sm` | a name, a sentence and a button: a rename, a confirmation | 28rem | 32rem |
| `md` | a form of a few fields | 32rem (default) | 42rem |
| `lg` | a form with a list, a table or a block of code | 42rem | 48rem (default) |
| `xl` | an editor or a table that wants the width | 56rem | 64rem |
| `full` | the whole window: the file viewer | `Modal` only | — |

A sheet is a column the height of the window, so each of its steps is the wider one.

## The phone

Navigation, search, a form or a detail take the visible screen. A phone turned sideways keeps
the same treatment. `Modal`, `SidePanel`, `PaletteModal` and the sidebar provide
`data-phone-screen` themselves. The surface fills `--screen-height` from `--screen-top`.
Transparent borders put the controls inside the safe edges while the colour reaches the glass.
Keep one scrolling body. A single arrow sits at the leading edge of the title. Name it
**Close** when it leaves a task and **Back** when it returns to a previous step. Search
keeps Cancel beside the field. A short question (`variant="alert"`) keeps its compact frame.
Keep the exit animation name across breakpoints and shorten its duration on a phone.
Radix needs the end event to remove a panel that was already closing as the screen turned.

Use `phoneTitle` on a task's `Popover` root, a destination's `DropdownMenuContent` or a
section-switching `Select`. A task opens with the common modal header. A navigation list
or a [menu with several named sections](menus.md) keeps the same items and keyboard
behaviour under a `DestinationHeader`. The wider layout
can still open beside its trigger. Give a search through models, units, zones, profiles
or services its own screen so the results have room above a keyboard. A field's short
choices, a hint and a row's short command menu stay local. Keep the same state, permissions,
links and actions in both presentations.
When the desk version has a named return action, give the root its `phoneBackLabel` and
let the common arrow carry that name. The phone content has `data-screen-content`. Use it
to omit a repeated heading or return button and leave vertical scrolling to the form body.
Use `backLabel` on `Modal` or `SidePanel` for the same return name. Only `onBack` changes
what the button does. In the file and proxy editors, set both props only while reviewing
a change. The arrow then says **Back to editing**. When it leaves the editor or asks about
an unsaved draft, its name is **Close**.

Below `sm` or with a coarse pointer, `usePhoneOverlay(open, onBack, body?)` tracks the visible
viewport and its offset. Attach its ref to the portalled surface. Inset surfaces use
`--overlay-top` and `--overlay-height` to clear the safe edges and the keyboard. Pass the form
body's ref so only that region scrolls to uncover a focused field after a resize or validation.
The whole `Field` comes into view with its input (`data-slot="field"`): its label, and the hint or
error under it. Where that does not fit above the keyboard the last lines go first, then the label.
The title and commands stay put while a field fits between them. Below 18rem of form
width both strips use compact spacing. If less than the larger of 72px and 3.5rem is
left for the body, the whole form scrolls as one, including the commands. This keeps
the field in reach at 200% text with the keyboard open. The same measurement protects
short desktop windows. Long confirmation labels wrap inside their button. Pinch zoom
leaves panning to the browser.
Centred surfaces reserve the larger of the two side insets on both sides.
In dashboard search the field and Cancel stay together at the top. If a landscape keyboard
leaves too little room for a result, the scope strip and footer scroll with the list. File
search also reserves room for a hit when its controls fill the available height.

`watchPhoneBack` gives the top open layer the first close request, including full-screen navigation.
A focused menu or picker closes first. A pending footer command holds the form open. Otherwise
the caller's close guard applies. The hook uses a native close watcher where available and
handles a cancelable one-step Back within the same document where the Navigation API allows it.
It adds no history entry. Ordinary layers leave Forward and longer jumps alone. Only a
[one-time result](#protecting-one-time-results) takes those steps too. Leaving the document
belongs to the browser. Keep Cancel, Close and Escape available independently.
For a detail that replaces a list in place, `usePhonePaneBack` accepts its return action and
gives back a ref for the visible Back control. Attach it to the pane itself if it stays mounted
to retain a draft. A resize that restores both columns releases the step when the control
disappears. A phone tap and a native Back request return to the same row and keep focus in
the workspace. A URL change still belongs to the router. Use `usePhoneOverlay` for a dialog.

The image step, stack deployment record and log inspectors use the return control.
For stack history this works even when the reader picks Record before the records arrive.
In Terminal Files the visible editor
owns the step. Back first leaves the diff. Closing a changed file uses the existing discard
question, and a pending write keeps the file open. The tests in `docker-image-page.spec.ts`,
`stack-compose.spec.ts`, `logs-views.spec.ts` and `terminal-diff.spec.ts` exercise Back from a
same-document visit.

Page guards check `isOverlayBack(event)` before asking about a draft. This lets the top layer
handle Back even if the page registered its listener first. Use `holdTraversal` to keep the
page in place. In WebKit 26.5 cancelling a move leaves the history cursor one entry out, so
the next Back skips a page. For a move within the same document the helper returns to the
original entry by key and keeps the two steps out of the router. A return or a move the
reader confirmed passes `CONFIRMED_TRAVERSAL` as the Navigation API's `info` for that one move.

## Modal

- **Anatomy.** A title at the top with `actions` beside the close button, a body that normally
  scrolls on its own, and the buttons at the foot. Cancel comes first (`outline` or `ghost`) and the
  one command stands at the trailing end. The three stand on the same sheet of glass with no strip
  and no rule between them. `progress` draws the action in flight at the foot, its words beside the
  buttons and its track above them.
- **Body, in order.** The subject first (`DialogSubject`), kinds as `ChoiceCard`s, groups as
  `FormSection`s, options as an `OptionList`. The order is written once, at
  `SidePanel`'s doc comment, and holds for both.
- **Props.** `open`, `onOpenChange`, `title`, `description` (read to a screen reader, never
  drawn), `size`, `variant` (`form` or `alert`), `actions`, `footer`, `progress`, `initialFocus`
  (`first`, `body`, or a ref to the control the keyboard lands on), `onCloseAutoFocus`,
  `bodyClassName`, `className`. An alert can override its `role`.
- **`variant="alert"`** is for a question that interrupts. It is announced as an alert dialog, a
  press outside it is not an answer (Cancel, the cross and Escape are), and its sentence is drawn in
  the body through `ModalDescription`, which is the dialog's accessible description.
- **Focus.** It opens on its first field, and on close the keyboard goes back to what opened it
  (`useFocusReturn`), trigger or not. When a page chooses the destination itself, it calls
  `claimFocusReturn` with the dialog as it leaves the document. Both the opener and the fallback
  check `focusReturnClaimed` for that dialog so the next one has its own return. A page that
  removes the opener with the dialog's own act (a
  key's Delete) also runs `useFocusTrail`, which acts only when nothing holds the keyboard after
  the dialog leaves. Settings Save and Trash Restore use the same fallback when a pending
  operation disables the launcher before the review opens. A file's Permissions dialog and
  Details drawer return to the active row or tile. A viewer or editor opened from Details
  keeps the keyboard until it closes.
- **The phone.** Only alerts keep the 1rem gutter below `sm`. The close control is 44px
  square, 32px with a fine pointer from `sm` up.

### Leaving an editor

`DiscardDialog` holds a pending move while a drawing, database table or account, settings
form or proxy editor has unsaved work. This compact question keeps its `dialog` role.
Put the affected object and any counts in `subject` and explain the
consequence in the body. Focus starts on Keep editing. Dismissing the question invokes
`onStay`. An optional `onReview` opens the staged work. Only `onDiscard` may clear the draft
and continue to the destination held by the editor. Use `stay` and `discard` to name a more
specific choice, such as leaving a drawing.

### Protecting one-time results

`useDiscardGuard` gives a dialog or sheet one `dismiss` handler for its close button, outside
press, Escape and supported Back gestures. While a request is busy, it stays open. For an
unsaved draft, `dirty` puts Keep editing and Discard below the question. `useMoved(...values)`
is that `dirty` for a form mounted when its dialog opens: true once a value differs from the one it
opened with, so a form nobody touched closes at once and a value put back does not ask. Keep a
submit handler from running while `asking`, since Return still reaches the form behind the question.
Protection's four editors (limit, blocklist, exception, kept address) and an SSH key's two forms use
it. **Cancel** closes without asking when the form offers it.

For database passwords, webhook signing secrets, generated SSH private keys and API keys,
set `oneTimePending` for the request that can issue the value. On success pass only its
kind as `oneTime` and keep the value in the owning component. From submission until failure
or explicit dismissal, `guardOverlayLinks` takes precedence over page guards. Links and
Search commands stay on this page. The guard drops the attempted action, so closing the
result can never run it. `watchPhoneBack` takes all cancelable same-document traversals
on desktop and phone, including Forward. It still gives a nested screen the first step.
`api-keys.spec.ts` checks both directions during a delayed creation and after the key arrives,
then follows the original history after acknowledgement.

Use the returned `footer` while it is present. It offers an explicit acknowledgement or,
after a dismissal attempt, Go back and Close. A second Escape keeps the value. The text stays
selectable throughout. A reload requests the browser's own warning. `DIALOG_ACTION` lets each
command take a full line when the question leaves little room. After closing a result that
replaced its confirmation, give the keyboard to its launcher or use `focusHeading` on the
section heading. The temporary tab stop leaves on blur.

The password, SSH and webhook paths run in `database-operate.spec.ts`, `system-users.spec.ts`
and `deploy-settings-b.spec.ts`, and Protection's drafts in `network-protection.spec.ts`.

```tsx
<Modal open={open} onOpenChange={setOpen} title="Rename volume" size="sm" footer={footer}>
  <DialogSubject mark={<ProductLogo id="docker" size="sm" />} name={volume.name} mono />
  <Field label="New name">…</Field>
</Modal>
```

## RowPopover

Use a `RowPopover` for a folded group’s sample, an exit’s last minute of output or one query
plan step’s facts. The next row stays in place. A real branch in a tree still expands in the tree.

Give it a button as `trigger`, a `title` that names the dialog, a `back` label for its close button
and the contents as children. `wide` makes room for log lines. Keep loading, empty and unavailable
states with the contents. Only the body scrolls. Escape and the close button return focus to the
trigger. On a phone, use the shared screen title and arrow for `title` and `back`, with
one scrolling body. At a desk the underlying `Popover` handles collision and a press outside.
Control `open` and
`onOpenChange` when identity matters across a refresh or a change of order. `onOpenAutoFocus`
can restore an individual run, and `onInteractOutside` can keep an order or refresh control usable.

```tsx
<RowPopover title="3 identical runs" back="Back to runs" trigger={<button type="button">×3</button>}>
  {sample}
</RowPopover>
```

The checks for focus, height and the following row are in `processes-ui.spec.ts`,
`logs-views.spec.ts`, `deploy-requests.spec.ts` and `database-explain.spec.ts`.

## DialogSubject

The thing a dialog acts on, drawn as itself at the head of the body: its mark (a `ProductLogo`,
`ProjectMark` or `EngineMark` at `size="sm"`), its name (`mono` for an identifier) and the facts
that tell it from its neighbours as `FormFact`s. A wrong subject is caught when it is recognised,
before it is read (§14). `ConfirmDialog` draws its `subject` with it; a dialog that edits one thing
opens on it the same way rather than composing its own.

## ConfirmDialog and useConfirm

The confirmation for a destructive or hard-to-undo act, in two forms: a plain question, and the same
question with a phrase to type (`phrase`) for the kinds the server checks a phrase for (permanent
project deletion, a whole database, a Docker stack, a Git checkout, a home with no archive). The
server re-decides either way; this is a guard against a slip, not the enforcement point.

- **Request.** `title` (the verb and the kind: "Remove volume"), `description` (what will happen,
  in plain words), `subject` (`DialogSubject`'s props), `phrase`, `confirmLabel`, `workingLabel`,
  `action(confirm, report)`, `onDone`. `useConfirm(restsOn, now)` names the reads the question is built
  from and what they say; a request given as a function of it is worded anew when they answer
  ([`../patterns/data-flow.md`](../patterns/data-flow.md#remembered-answers), point 5). `comesTo` is the
  word for what such a question comes to: when it changes, the button waits for *I have read it*.
  `held` shuts it for good, where nothing is left to confirm
  ([`../patterns/confirmations.md`](../patterns/confirmations.md), rule 12).
- **States.** At rest; typing the phrase (a tick at the field's end when it matches, the button
  live); running (`progress` in the footer, the dialog held open); failed (a toast titled "*title*
  failed" with the reason under it, the dialog still open). The reason is the error's own message,
  through `notify.error` (`confirmFailed`), so an `Error` the action throws itself reads as its words,
  not as `String(err)`'s "Error: …". An action that reports its own outcome resolves to
  `"reported"`.
- **Accessibility.** An alert `Modal`: no dismissal by a press outside, the sentence as its
  description, and the keyboard on Cancel — the answer that loses nothing — unless there is a phrase
  to type. The button is red, because most of these acts take something away. `tone: "command"` makes it the
  blue command, for one that does not: an upgrade, a merge, switching something on.
- **Role.** `ConfirmDialog` defaults to `role="dialog"`. A caller that already announces an
  interruption, such as Terminal's file tree, can pass `role="alertdialog"`. Both share
  the same Cancel focus, pending state and error handling.

```tsx
const { confirm, dialog } = useConfirm()
confirm({
  title: "Remove volume",
  description: <p>The volume and everything in it are deleted. Containers using it stop.</p>,
  subject: { mark: <ProductLogo id="docker" size="sm" />, name: volume.name },
  action: () => del(`/docker/volumes/${volume.name}`),
})
```

## PromptDialog and usePrompt

One name, sometimes a message, and one verb: Files' rename, new folder, new file; Git's branch from a
commit, tag, rename, stash label. `PromptDialog` is driven by props (`open`, `onOpenChange` and the
options); `usePrompt()` returns `{ prompt, dialog }` for a caller that asks imperatively.

- **Options.** `title`, `label`, `hint` (a line, or a function of what is typed, such as the path a
  new folder lands at), `placeholder`, `initial`, `verb` (required, one word), `facts` (what the
  name is given to), `message` (a second field), `validate` (a refusal said under the field),
  `onSubmit(value, message)`, `refusal` (the title of a server's refusal), `selectBasename`,
  `mono`, `requireChange`. On a rename, `requireChange` keeps both Enter and the button
  inactive until the trimmed name differs from the original. A suggested name for a new
  item can be accepted as given.
- **States.** A refusal from `validate` is the field's error, and the verb is disabled; a throw from
  `onSubmit` keeps the dialog open with the reason in a `Notice` above the field, so the name can be
  changed and sent again. Enter submits; the verb is the form's submit button.
- Files uses `usePrompt` with a path hint. Git uses `PromptDialog` with `mono` and a Git refusal title.

## SidePanel

Use a sheet for a short form beside its page, such as adding a credential or editing a mount.
Give it `open`, `onOpenChange` and `title`. It shares `Modal`'s `description`, `actions`, `footer`,
`className`, `bodyClassName` and `onCloseAutoFocus`. `size` defaults to `lg` and `initialFocus` to
`first`. Choose `body` to leave the first field's value unselected. Use `heading` for a history
with commands in the header. The title receives focus on open and stays out of the tab order, so
the reader can reach the commands with Tab. A form inside the body can put its command in
`SidePanelFooter` after the sheet's own controls. Give the submit button the form's id through `form`.

Phone Back calls `onOpenChange(false)` by default. Pass `onBack` to a modal or sheet when
the next move returns to an earlier step or sets a draft aside. The leading arrow and the
device use that same move. Keep any duplicate footer Back for larger screens only. Closing
the task still goes through the caller's discard guard. The variable editor in
`deploy/settings/variables.tsx` keeps the draft in memory and masks a
revealed value on return. Cancel discards a new variable. The hook stores no form contents.

## StageModal and ImageLightbox

`StageModal` is a viewer that takes the whole window on a dark ground: a strip of white controls
(`title`, `actions`, the cross) and the stage under it. It is still a dialog — the keyboard held
inside, Escape and the cross close it, the title is its accessible name, the keyboard goes back to
what opened it. `ImageLightbox` is the one viewer on it: arrows, the keys or a swipe walk the
pictures, a click on a picture larger than the window shows it pixel for pixel, and a press on the
ground closes it.

In Assistant, `PromptInput` prepares attachments in parallel. Each thumbnail waits for earlier
files in the same draft, including earlier pastes and drops. An unreadable image reports an error
and leaves its number available to the next one. The viewer, removal controls and outgoing question
all use that same order. `assistant.spec.ts` holds the first image until the second finishes.

## PaletteModal

The search input is the header. On a phone the palette fills the screen. On wider screens the
dialog hangs near the top so the input stays put as the results change. Its top sits 1rem
below the visible top on touch or 12% down the available height with a fine pointer.
Give it a `label` and `description` for
screen readers. Keep `PaletteCancel` in the search header, including while results load or fail.
It shows below `sm` and on touch. Below 16rem, dashboard search drops its magnifying glass
and Files puts Clear and Cancel below the field so there is still room to type. Enter on
Cancel closes the overlay without choosing a result. Command search and Files' Quick Open share
it. A press outside dismisses the dialog. Escape closes it after any `onEscapeKeyDown` handling
(command search clears a query first). Focus returns to the opener unless `onCloseAutoFocus`
handles the handoff.

## Tooltips, hover cards and explanations

A `Tooltip` gives an icon control its name. It is a small solid tip and never glass, because it lies
on glass as often as on the page. It has no beak and no title. A pointer can move onto the bubble (WCAG 1.4.13).
Keyboard focus opens the tip via `:focus-visible`. A tap can focus the control after the finger
lifts in WebKit. Opening the tip then can intercept the click, especially above a short keyboard.
The default 8px offset keeps the tip clear of the press area around a compact icon, including
when a reader switches from keyboard to touch with the hint still open.
`navigation.spec.ts` checks Pin at the moment the tap becomes a click, then tabs back to read its tip.
A strip the pointer scrubs, such as the deploy insights day strip, passes
`disableHoverableContent`, or the last bar's bubble holds while the pointer crosses to the next. A
`HoverCard` is a decorative preview only. Neither opens for a finger, so anything a reader needs
explained is an `Explain` ([`forms.md`](forms.md)): opened by hover or focus it is a `tooltip`
describing its mark; pinned by a press or a tap it is a small `dialog` named by its label.

## The bottom stack: save bar and docks

What floats at the foot of the window is one stack, in the float layer (`z-float`), and nothing in
it covers anything else. Each part is one capsule or rounded sheet of glass, inset from the edge of the
window, and the page scrolls on under it. When the bottom stack measures the phone's tab bar
(`nav`), the tabs and Search use both live blurs. `FloatingBar`, the docks and their compact session
capsule use solid glass above them.

A glass bar arrives by sliding up and never by fading in. A blur reads only as far as the nearest
element below full opacity, so a bar that fades shows the page through itself unblurred until the
fade is over.

- **Bars** stand along the foot: the phone's [tab bar](../foundations/layout-phone.md#the-tab-bar)
  and `FloatingBar` (the settings save bar, a proxy site's two-save bar). The switch between a phone's
  panes is not one of them. It stands under the page's title
  ([`PaneBar`](tabs-chips-segments.md#panebar)). Each bar reports how
  far it reaches up from the window's edge, including any extra height for enlarged labels
  (`useStackOccupant(element, "bar")`). A bar of a higher
  `order` stands above the ones under it, lifted by how far they reach. The tab bar is under every other
  bar, so on a phone the save bar stands above it and never on it. The stack takes the tallest reach, which is the upper bar's: a bar is measured
  again when its size changes and when its `style` does, since a lift moves its reach without
  changing its size (`watchOccupant`, `lib/stack-occupant.ts`).
  A bar anchored inside a pane, such as the Files selection and clipboard controls, passes
  `{ nested: true }`. Its reach runs from the top of the bar to the bottom of the viewport.
  This includes the tab bar and any space below an embedded file manager. A sticky bar (an inline
  save bar) counts its height and the distance it is held at instead: under a short column it stands
  where the column ends, and the empty room below it is not its own. Nested bars
  also measure on a visual viewport resize or pan. The keyboard can lift the Terminal editor's
  actions without changing the size of the strip.
- **Docks** sit in the bottom-right corner above every bar, and on each other in `order`, each
  lifted by the measured height of the ones below: Remote Desktop's held sessions (`order` 0, the
  corner first), then the assistant's conversations (`order` 1). `Dock` is the frame. It is one sheet
  of glass 22rem wide, or the window less its gutters on a phone, and it slides in and out.
  Each dock scrolls above 30% of the small viewport height, or sooner if the stack reaches
  the top safe edge. `DockRow` makes the subject and its status one return link. Disconnect
  and Hide stay separate. If a keyboard user closes a row, focus goes to the next link or
  the preceding one. On a narrow dock, keep the name and action ahead of the decorative mark.
  Below `xl`, a floating action bar or a touch screen under 30rem tall folds the dock into round
  buttons. On a tablet they stand in the strip at the top beside Search. On a phone they stand in a
  small glass capsule above the tab bar, or in the head of a page that takes the whole screen. Each
  button opens the same links and actions, on a full screen with a return control on a phone.
  Assistant chat and the Files listing reserve room for docks above the tab bar.
  In Files the footer holds the shortcuts control, and selection and clipboard actions
  count as floating bars so a held session folds into its button. Measure the border box
  so a rotation that changes only the safe-area padding also updates the stack.
  On a floating bar, put any remaining inset in the measured frame's padding. A CSS change
  to its bottom offset alone would move Save without telling other views to make room.
- **Safe area.** Count the home indicator once. The tab bar already includes it in its measured
  height. A floating bar above an empty edge leaves its usual gap above the inset. With only
  docks, both their bottom offsets and the top reported to the toaster include the inset.
  Docks keep their right gutter inside the safe edge and their width clears both side insets.
- **What the page gets.** The stack publishes `--bottom-occupied` (what the bars cover) and
  `--bottom-stack` (the top of everything, docks included) on the root. The tab bar's own height is
  published by itself as well, so a page held to the window can end above it. The `Toaster`
  (`ui/sonner.tsx`) stands 12px above the whole stack. The shell and any scroller marked
  `data-detail-scroll` use `--focus-scroll-padding` in `globals.css`. This reserves 0.5rem
  with an empty stack and up to 1.25rem above the stack when a bar or dock is present.
  WebKit can scroll just the selected text into view. The extra room keeps the field and
  its focus ring clear of a conversation even without a save bar. The regression test in
  `assistant.spec.ts` tabs into Application port from Command argv with the chat still open.
  From `xl` a detail page scrolls its body under a fixed
  header, so the body's scroller needs the same clearance. Give a new frame that scrolls
  its own body under a floating bar the attribute. To let the last row actually scroll past
  a dock or wrapped bar, a scrolling `Page` also grows its bottom padding to clear the whole
  stack by 0.5rem, and by the height of the shell's standing notice while there is one
  (`--standing-notice`, [Data and reads](../patterns/data-flow.md#remembered-answers)). Fixed
  workspaces retain their height and handle clearance inside their panes.
- **`stackOffsets`** is the arithmetic and `watchOccupant` the measuring, both unit-tested in
  `components/dock.test.js`.

`FloatingBar({ headline, note, noteWraps, state, actions, width, position, label, mark, onEscape,
announce })`: `headline` is what there is to save and shimmers while saving; `note` is what saving
does, one line (two on a phone), or whole with `noteWraps`, for a note that says what the commands
beside it leave out; `state` is `dirty`, `saving` or `saved`; `width` is `md`, `lg` for a third
command, or `xl` for more or for a note beside them; `position` is `viewport` (over the content
area, centred on it) or `sticky` (held to the foot of the column it is in, beside a rail);
`mark={false}` drops the amber dot for a bar that is not about saving (the Containers page's chosen
containers, `container-bulk.tsx`); `onEscape` is what Escape does with the keyboard on the bar,
which is portalled outside the page's element and so out of reach of the page's own Escape;
`announce` is what a screen reader is told in place of the whole bar, for a bar whose counts change
at every press or count a run through (the Containers bar says what is chosen and that a run has
started, and the run's end is its toast). Without it the bar is a polite live region. `SaveKey` is
the primary command's keycap. The logic of what to save stays with each bar: `SaveBarProvider` (many
forms, one Save; [`forms.md`](forms.md)) and `SiteSaveBar`.

## Full screen

`useFullscreen(root, { escape })` returns `{ full, fullscreen, immersive, toggle, leave }`. It asks
for the browser's full screen and, where that is refused, sets `immersive`, which the caller draws
as `fixed inset-0 z-immersive`. In the immersive overlay everything outside `root` is inert, Escape
leaves (unless the press was already an answer to a menu, a dialog, a field, or a handler that
called `preventDefault`), and the keyboard goes back to the toggle. `escape: false` is for a surface
whose Escape is its own key: the terminal and a remote desktop. The server map and a database's
diagram use it.

## What enforces it

- `eslint.config.mjs`: `no-restricted-imports` on `@/components/ui/dialog` and
  `@/components/ui/sheet` outside their assemblers.
- `components/verbs.test.js`, `components/dock.test.js`: the danger ink and the stack's arithmetic.
- `hooks/use-phone-overlay.test.js` covers close requests and history traversal.
  `tests/browser/phone-overlays.spec.ts` checks keyboard space, nested search, draft retention,
  dismissal on Back and the first and last controls of a tall popover.
- Browser specs: `shared-dropdowns`, `files-ui`, `git-ui`, `assistant`, `deploy-settings-a`,
  `proxy-site-builder`, `server-map`, `database-schema`.

**Related:** [`menus.md`](menus.md) (the verbs a confirmation follows), [`forms.md`](forms.md)
(fields, `SaveBarProvider`, the settings column), [`../foundations/layout-phone.md`](../foundations/layout-phone.md)
(the layers).

## Rail notices

Use `RailNotice` for news that stays above the sidebar account across pages. A transient
confirmation belongs in a toast. Render the 16px mark passed to `head` inside the first line.
Keep attribution before the news and let the dismiss control wrap when type is enlarged.
Versions, links and details get the whole width below. Use `RAIL_NOTICE_LINK` for the next step.
A notice is a plain rounded fill on the sidebar's glass and never a second sheet of glass. Its fill
stays neutral for every outcome. The shape, ink and words identify a warning or failure.

The phone screen and the wider drawer both use the expanded layout. The navigation scroller
keeps 4px of scroll padding at both ends so
the whole notice and the account can each scroll inside the safe area on a short screen
(`tests/browser/hub-link.spec.ts`). On the collapsed rail the glyph links to `href`, with
`label` as both accessible name and tooltip. Give the expanded section a name with `section`.
See `components/update/update-notice.tsx` and its coverage in `tests/browser/dashboard-ui.spec.ts`.
