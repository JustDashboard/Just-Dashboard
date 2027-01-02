# Settings: save and pending

Settings are one centred column under one floating save bar, with a strip for what is stored and
not in force yet (D8). There is no autosave (T8 was not adopted).

A reader changes three things two screens apart and then looks for Save. One bar, in one place,
says how many edits the page holds, where they are and when they take effect.

## The three states of a setting

| State | Where it is said | With |
| --- | --- | --- |
| **Typed, not saved** | the floating bar at the foot (the count, the parts the edits are in, when they apply, Discard and Save), and *Unsaved changes* at the far end of each section's head | `SaveBarProvider`, `SettingForm`, `settingStatus`, `EditedTag` |
| **Saved, not in force** | a strip at the head of the column, with each pending thing and where it is changed | `PendingStrip` |
| **Live** | nothing. A "Live" on every head would be noise | |

## The parts

- **`SettingsColumn`** (`components/settings/settings-column.tsx`): the one centred column at the
  fields' width, the strip at its head and room at its foot for the bar. Every settings page is
  drawn in it, so their widths cannot drift.
- **`SettingForm`** (`components/settings/setting-card.tsx`): one `<form>` and one write. It draws
  no Save. It puts itself on the page's bar with whether it is dirty, how many edits it holds and
  its `onSave`, which resolves true when the write went through. It may span several sections.
- **`SettingSection`**: one group holding a section's head (title, what the section is now as data, one
  status at the far end, small grey actions) and its fields ([`sections.md`](sections.md)). Sections
  stand 14px apart.
- **The bar** (`components/settings/save-bar.tsx`, drawn with `FloatingBar`): the one thing on a
  settings page that floats, so it is glass. It slides in once something is edited. Save is its blue
  command, at the trailing end. Save writes dirty forms
  in page order. A form that changes the page address, such as a system account rename, sets
  `saveLast` and waits for all other edits to save successfully. Ctrl+S or ⌘S (`SaveKey`) and
  Enter in a field are the same Save.
- **`PendingStrip`** (`components/settings/pending-strip.tsx`): a headline, a line of detail and
  the pending items, each a link to where it is changed. It has no button of its own: the page's
  command takes the items live.
- **`DangerRows`** and **`DangerRow`**: the last group on the page, under a red title. Each row is one
  destructive act with its sentence and its one button, parted by a hairline.

## The rules

1. **One Save on a page.** A form never ends on its own button. The bar's Save, Ctrl+S or ⌘S and Enter
   in a field each send it once, and nothing else that can be pressed in it does
   ([`forms.md`](../components/forms.md#button), held by `form-submit.spec.ts`). Enter in a search box
   inside the form searches.
2. **The bar says when it applies.** `applies` on the form is `immediately`, `next-reload`,
   `restart` or `next-deployment`, and the bar's line says it in words (`appliesLine`).
3. **A save that needs an answer waits for it.** Where saving replaces a container or turns
   something off, the bar asks first; Save waits on the confirmation, and a cancelled or refused
   change leaves the draft as it was chosen ([`confirmations.md`](confirmations.md)).
   A remembered dirty form counts on the bar immediately. Its `Answered` holds Save and the
   keyboard shortcuts while the read is out, unless the server checks the draft's revision
   ([`data-flow.md`](data-flow.md#remembered-answers)).
   The page's save shortcut waits while a dialog, menu or listbox owns the keyboard.
   Moving the highlight in an open `Select` leaves both the selection and the draft alone.
4. **A save that is held names the field.** *Fix “Cache size” before saving*, by the field's label, and
   pressing it goes to the field. Give the `Field` its `error`, or mark the control or the section's
   note with `data-fault` (`components/settings/save-bar-fault.ts`). Where nothing typed is wrong,
   `held` says the reason in words. If a form stays mounted behind another view, pass
   `onReveal` to `SaveBarProvider` to reopen that view before focusing the field.
5. **A refusal stays with the form.** The server's words stand over the form that was refused, the
   field it names is marked, and the draft is kept.
6. **The strip arrives for what is stored, never for what is typed.** A strip that came with the
   first keystroke would push the field being typed in down a line. Unsaved edits are the bar's and
   the heads'.
7. **A switch is one line.** `SwitchRow`: what it switches at the left, the switch at the far end,
   the reasoning behind the ⓘ beside its name. A small closed choice is `Segments`. A setting with
   a shape gets one line under its section's title saying what the fields decide, never a picture.
8. **A draft outlives a visit to another page.** A reader who comes back sees which heads still
   hold unsaved edits. It outlives a change by somebody else too: what was typed stays, the fields
   nobody touched follow the server, and Save sends the difference (`useEdits`,
   [`data-flow.md`](data-flow.md#remembered-answers)). And it outlives its own save: after the write a
   form calls `settle()`, which leaves what was typed since as unsaved. `discard()` is the bar's Discard
   and never follows a save, unless the fields are shut while it runs.
9. **A setting on a reading page takes the same bar.** The page mounts a `SaveBarProvider` around
   one `SettingSection`. A column beside a rail passes `inline`, so the bar holds to the foot of
   the column it saves instead of floating over the area.
10. **A read-only setting shows its value** in the control's place. A clean read-only form stays
    off the bar. If a form becomes read-only with unsaved edits, pass a `held` reason to keep
    the dirty form registered. Save stays disabled while Discard and the leave guard remain active.

## The phone

The column is the screen's width. The bar stands above the tab bar (the bottom
stack, [`../components/overlays-confirm.md`](../components/overlays-confirm.md)), and the strip's
items fold under its headline so the first field stays on the first screen.

## Accessibility

Each form is named (`name`), which is how a screen reader, a spec and the bar's line find it. The
bar is a named region whose count is announced politely. A section's head is an `h2`, and a danger
row's title an `h3`.

## Held by

`deploy-settings-a.spec.ts` and `deploy-settings-b.spec.ts` (the column, the bar, the strip),
`deploy-settings-saves.spec.ts` (the returning draft, the shortcut and concurrent changes),
`design-system.spec.ts` (*a settings page's sections are the level under its title*),
`proxy-config.spec.ts` (keyboard ownership), `system-users.spec.ts` (rename order, locked
fields, retry and separate account number and limit changes),
`network-dns-engine.spec.ts` (read-only drafts) and `network-vpn-page.spec.ts` (returning to an
invalid setting). The rest is review.

## Related

[`../recipes/settings-page.md`](../recipes/settings-page.md),
[`../components/forms.md`](../components/forms.md), [`sections.md`](sections.md),
[`confirmations.md`](confirmations.md).
