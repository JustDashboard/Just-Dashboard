# Forms and settings

Fields, options, settings sections, the save bar, the pending strip and the danger zone (D8).

**Members:** `Field`, `FieldRow`, `FieldCheck`, `FieldChecks`, `useFieldControl`, `useField`,
`FormSection`, `FormSections`, `OptionList`, `OptionRow`, `FormFacts`, `FormNote`, `Statement`,
`Disclosure` (`components/form.tsx`); `SecretField` (`components/secret-field.tsx`); `ListField`
(`components/list-field.tsx`); `OneTimeCodeInput`, `RecoveryCodes`
(`components/account/one-time-code.tsx`); `SettingsColumn`, `SwitchRows`, `SwitchRow`, `EditedTag`,
`NoticeLines`, `NoticeLine` (`components/settings/settings-column.tsx`); `SettingsPage`
(`components/settings/settings-page.tsx`); `SettingForm`, `SettingSection`, `settingStatus`
(`components/settings/setting-card.tsx`); `DangerRows`, `DangerRow`
(`components/settings/danger-row.tsx`); `SaveBarProvider`, `useSaveBarEntry`
(`components/settings/save-bar.tsx`); `PendingStrip` (`components/settings/pending-strip.tsx`);
`generatePassword`, `passwordChecks` (`lib/password.ts`); `Segments`; `ui/input-group`;
`Input` and `fieldSurface` (`ui/input.tsx`),
`Button`, `buttonVariants`, `hitAreaClasses` (`ui/button.tsx`).

**Status: current** for the parts below. The rules and their history follow from §7 on.

## Purpose

A form is a label, a control and one line under it, as many times as the task needs; a page that
*is* a form is one centred column of sections under one floating Save. These parts are the only way
the product draws either, so a field reads the same in a dialog, a sheet, a flow and a settings page,
and a screen reader hears its hint and its error wherever it is.

## Anatomy

- `fieldSurface` gives `Input`, `Textarea`, `InputGroup`, a closed `Select` and the editable Files path
  the same ground (`--field`), a 12px corner and a soft edge (`--field-edge`). The edge reaches 3:1 on
  hover (`--field-edge-hover`), on focus and when the reader asks for more contrast. The group draws the
  edge and the focus ring once around the field and its controls. A search field is the same surface as a
  capsule ([`search-toolbar.md`](search-toolbar.md)).
- **`Field`**: the label (`text-body`, medium), an optional ⓘ (`info`) beside it, an optional
  `trailing` control at the label row's far end, the control, then the hint or the error
  (`role="alert"`). The warning glyph starts the first line. Later lines use the full field width.
  The field makes the ids and hands them to its
  control through a context (`useFieldControl`). A trailing action wraps below the label if
  they no longer fit. In a narrow column disclosure titles can wrap, and options keep their
  labels clear of the switch. `Input`, `Textarea`, [`Select`](menus.md#select),
  `InputGroupInput`, `Switch` and `Checkbox` read it, and `ToggleGroup` takes the label's id as its
  name (`useField()?.labelId`), since a group is not a control a `for` can point at.
- **`Field group`**: a field of several controls, each named by its own words (a foreign key's
  column pairs, a role's settings as a name and a value, a stream's rules). The field is a
  `role="group"` named by its label (`aria-labelledby`) and described by its hint and error, and its
  controls take neither its id nor its description; the error still marks each one invalid. Without
  it every control took the field's one id and the label's `for` named the first.
- **A switch** is a 40 by 22px track with a white oval thumb. It is blue when it is on. When it is off its
  track keeps 3:1 against the group it stands on. **A checkbox** is 16px and blue with a white mark.
- **`SettingsColumn`** centres the pending strip and `FormSections` on the same 48rem measure.
  Leave 5rem at the foot. At any width the column reserves more when needed to scroll the last
  field 8px clear of the measured [bottom stack](overlays-confirm.md#the-bottom-stack-save-bar-and-docks).
- **`SettingSection`**: a `FormSection aside`: one group, and at the top of it an h2, under it what the
  section currently is as data (`state`), at its far end one `settingStatus` and the section's small
  grey buttons.
  Both components accept `sectionPending` alongside `id` for a [link to a section](../shell.md#links-to-a-section).
  Set it only while the initial reads can still move the heading or change the section's height.
  A later refresh leaves the reader where they are.
- **`DangerRows` and `DangerRow`**: the danger zone, one group like any other with a hairline between
  acts. Its red is in the words and the buttons, not round the group; each act is an optional mark (what it is done to, drawn as itself), an h3 title, one
  sentence, its facts, and its one button beside them.

## Button

A button is a flat fill with no line, no shadow and no glass.

| `variant` | Looks like | For |
| --- | --- | --- |
| `default` | the blue command, white words | the one step that advances. One on a page |
| `outline` | a grey fill | every other command |
| `ghost` | no fill until the pointer is on it | a control inside a row, a menu's trigger |
| `link` | a word, underlined on hover | a word in a line |
| `danger` | the same grey fill, red words | a destructive command where it stands: in a row, a section, a danger zone, a bar over what is chosen |
| `destructive` | a red fill, white words | the button that confirms a destructive act, in the dialog or sheet that asks |

- **A destructive command has one look before it is pressed, and one where it is confirmed.** On the page
  its words are red on the grey of the buttons beside it. The red fill appears only on the answer, so a
  page never shows more than one filled command. Never write the red ink on a grey button by hand:
  `danger` uses `--destructive-on-fill`, which keeps 4.5:1 on that fill, where `text-destructive` does
  not on a phone. In a menu it is the red item ([`menus.md`](menus.md)); as an icon alone it is grey at
  rest (`DANGER_AT_REST`).
- **The shape follows the size.** At 32px and up a button with words is a capsule. A button that holds one
  glyph is a circle. At 24px a button with words is a rounded rectangle with an 8px corner, because a
  capsule that small reads as a tag.
- **Joined buttons are one control**: a command and the menu of its variants, or fetch, pull and push. The
  outer ends keep their shape and the corners between them are square. The shared component does it. Never
  square a corner by hand.
- **Hover steps the fill up and a press takes it down.** Under a finger, which covers the fill, the button
  also settles to 97%.
- **A toggle keeps its variant and sets `aria-pressed`.** The chosen fill follows that state, including on
  `IconAction`. See the Match case and regular expression buttons in `files/quick-open.tsx`.

**It submits a form only where it says so.** The browser's own default is `submit`, so a button in a form
used to send the form as well as do its own act: *Read again* in nginx's settings saved what was typed.
`Button` and `IconAction` are `type="button"` unless they are given another type, a form's own command says
`type="submit"`, and the lint refuses a raw `<button>` without a type (`react/button-has-type`). A
`SettingForm`, whose Save stands in the page's bar, holds a hidden submit button, so that Enter in any of
its fields is that Save. The command of a dialog or sheet stands in its footer, outside of the form: it is
`type="submit" form={id}` with the form's `id` from `useId`, and no `onClick`. Enter in any field is then that
command, and is nothing while the command is disabled or pending. `form-submits.test.js` refuses a
`<form onSubmit>` no button submits.

**A search inside a form does not send it.** `SearchInput`, and an `Input` of type `search`, keep Enter to
themselves (`keepFormUnsent`, `lib/keys.ts`): it is pressed to find something, and would save what is half
filled in. A form that is the search itself has `role="search"`, and Enter sends that one.

`pending` disables the button and sets `aria-busy`. A button with its own label replaces its
glyph with the spinner while it waits. `asChild` keeps the child's contents. Small buttons use
`hit-area` for a 24px press box, 44px under a coarse pointer, without making the row taller.

## Use when, and when not

| You need | Use | Not |
| --- | --- | --- |
| A labelled control | `Field` around the control | `Label` + `Input` in a `space-y-1.5` div |
| Two or three short fields on one line | `FieldRow` | a hand grid |
| A rule the value must meet, ticked as it is met | `FieldChecks` of `FieldCheck`s, inside the `Field` | a hand `aria-live` paragraph |
| A password the dashboard makes or the reader types | `SecretField` (show, generate, copy) | an `InputGroup` built again |
| A password made in code | `generatePassword()` from `lib/password.ts` | a second generator |
| Values added one at a time | `ListField`, with `parse` for a value that can be refused | a field and a tag list built again |
| An authenticator's six digits | `OneTimeCodeInput`, `size="flow"` on a sign-in step, `"reading"` elsewhere | an `Input` with its own `inputMode` and tracking |
| Recovery codes shown once | `RecoveryCodes` (`framed` in a settings column) | a `Well` and two buttons |
| A page that is a form | `SettingsColumn` (a deployment's: `SettingsPage`) | the column's classes typed again |
| A switch in a settings column | `SwitchRow` in `SwitchRows` | `OptionRow` |
| A switch on a task surface (dialog, sheet, flow) | `OptionRow` in an `OptionList` | `SwitchRow` |
| An act that cannot be undone | `DangerRow` in `DangerRows`, under a `SettingSection tone="danger"` | a red card per act |
| A small fixed set of short labels, usually two to five | `Segments` | a `Select` |

**`SwitchRow` or `OptionRow`.** Both are a switch with its name, and they are kept apart on purpose.
A settings column is read top to bottom on every visit, so a switch there is one line: a short
label, the reason behind the ⓘ (`info`), nothing under it, and a row with a reason is as tall as one
without. That is `SwitchRow`. A task surface — a dialog, a sheet, a step of a flow — is read once,
while deciding, so its switch carries its sentence under the title. That is `OptionRow`. One rule
for every settings page: a short label, the explanation behind the ⓘ, and a visible line under a
field only where a mistake is costly or the value has a unit or a format. An explanation never goes
in the label after a dash ("Backup before deploy — the release waits for this job") — the dash
clause is the ⓘ's.

Keep the `SwitchRow` container positioned. In a form, Radix adds an invisible, absolutely
positioned checkbox. Without a local containing block, a switch below the fold can extend the
outer shell's scroll range. Centring Save would then move the whole shell, including the bar.
The settings column should scroll while the bar stays at the foot of the window.

Let long switch names wrap and give the help button its own space with `Explain layout="control"`.
The switch's touch target extends outside the visible track. Use the reading panel's gutter
so that the scroll boundary does not clip it. For an immediate change, `pending` blocks
activation through the label, the row and the switch while preserving keyboard focus.
Use `disabled` for an unavailable setting.

## Props

- `SecretField({ id, label, hint?, value, onChange, error?, shown? = true, generate? = true,
  copy? = true, length? })`. `shown` is how the value starts: a made password is shown, because the
  reader has to read or copy it; a typed one passes `shown={false}`. `length` is how long Generate
  makes one (`generatePassword`'s 30 otherwise).
- `generatePassword(length = 30)`: letters and digits from `PASSWORD_ALPHABET`, which every engine,
  shell and `htpasswd` line takes unquoted and which leaves out I, l, 1, O and 0.
- `ListField({ id, label, placeholder, values, onChange, hint?, info?, error?, disabled?, parse?,
  mono? = true })`. `parse(typed, values)` returns `{ entry }`, `{ error }` (shown as the field's
  error until the reader types again) or null (nothing added); without it an entry is trimmed and
  one already listed is skipped. `disabled` draws the values without their controls.
- `OneTimeCodeInput({ id?, value, onChange, size? = "reading", autoFocus?, required? })`: always
  `inputMode="numeric"`, `autoComplete="one-time-code"`; anything but a digit is dropped and then
  the first six are kept (`codeDigits`), so "123 456" pasted from a message arrives as the code. It
  has no `maxLength`: the browser applies one to the pasted text, before the space goes, and
  "123 456" became "12345".
- `RecoveryCodes({ codes, onDone, framed?, busy? })`.
- `SettingsColumn({ strip?, sectioned? = true, className?, children })`. `sectioned={false}` when
  the children already hold the strip and the sections, because one wrapper has to hold both (a
  database's `SettingsPending`, which the pages report to).
- `SettingsPage({ state, pageKinds?, children })`: a deployment's configuration read, then
  `SettingsColumn` with the pending strip and the last failure's remedy as its `strip`.
- `DangerRow({ mark?, title, sentence?, facts?, action?, children? })`. Without `action` the title
  goes quiet and the sentence says why the act cannot be taken, or what comes first. `children`
  outlives the row's own block, so the confirmation an act opens goes there.

## HSTS

Use `HSTSFields` inside an enabled HSTS option. The deployment route in
`deploy/settings/domains.tsx` and the site in `proxy/site-form/encryption.tsx` each own
HTTPS eligibility, the outer switch, review and save. The field group takes the age
control’s `id`, a domain for the warning, a controlled `value` and an `onChange` callback.
A change lists only the affected settings. An explicit `undefined` clears an override.
A site stores the inverse of *Include subdomains*. A route supplies its current policy
as the trailing status and keeps any refusal beside the options. A reader without edit
access gets the disabled controls. The lifetime tip stays inline in the new-site flow
and moves behind the info button in site Settings.

*Remember for* keeps an existing custom duration and omits the six-month default when
chosen. At large type the switches can move below their text. Turning on *Preload* first
opens a confirmation with Cancel focused. The consequences come first and a long domain
wraps inside the warning on a phone. Accepting includes subdomains and raises the lifetime
to at least a year, preserving a longer one. Shorter options stay disabled until preload
is cleared. Turning subdomains off clears preload too. The page still has to save the
draft. `hsts-fields.test.js`, `route-access.test.js` and `tests/browser/hsts-fields.spec.ts`
check these dependencies, keyboard access, previews and pending or refused saves.

## States

- **A field:** empty, typed, invalid (the error replaces the hint, the edge turns red through
  `aria-invalid`), disabled. Checks are ticked one by one while typing.
- **A settings column:** loading (the page's skeleton, final shape), clean (no bar), dirty (the bar
  slides up with the count and what applies when), saving, refused (the form keeps its edits and says
  why under the field), saved.
- **A danger act:** open (its button), held (no button, quiet title, the sentence says why),
  not drawn (the role cannot take it). Stop turning into Start, or a held act getting its button,
  arrives rather than being repainted: the row's block is keyed on its title and state.

A part the browser draws in a field looks like ours. A field with a `list` shows a select's chevron
(`globals.css`), and a file button has a button's fill (`file:bg-fill`), which holds on glass.

## The phone

Fields are 44px under a finger and 16px text, so iOS does not zoom (`Input`'s guard). `FieldRow`
stacks below `sm`. `SecretField` keeps its whole value editable. The action labels give way
to icons in a narrow field. Below 16rem the actions share a row under the input, within
the same border. Each keeps a 44px touch target and its accessible name.

When a native date and time field sits beside other controls, let the browser size it for the
locale, font and precision. Recovery and Traffic use `numeric w-auto max-w-full` on `Input`.
This keeps the month, seconds where applicable and AM/PM visible together. A fixed width can hide
a segment even when the input reports no overflow. The browser tests in `database-pitr.spec.ts`
and `network-traffic-maturity.spec.ts` compare the field to its intrinsic width after an edit.

A danger act's button goes full width under its sentence. The pending strip folds its items under its
headline. Each linked change and the link to the current deployment get separate 44px
targets. Where a field has an explanation, the label row reserves room for its full press
box above the input. The code field keeps its height on a touch screen (`pointer-coarse:`).

## Accessibility

Every control in a `Field` is named by its label and described by its hint, its error and its
checks; the error is an alert once and the field stays described by it. `Checkbox` never takes the
field's id, because boxes come in runs each named by its own words; a `Switch` with its own
`aria-label` keeps the hint and error but not the id. A box's mixed state
(`checked="indeterminate"`, `aria-checked="mixed"`) is filled and draws a minus, where it drew the
checked tick without the fill. `FieldChecks` is a polite live region, never an alert. A danger
act's title is an h3 under the zone's h2. The sign-in page's fields are all `Field`s, so its "These
do not match yet." is announced.

## Example

```tsx
<SettingSection id="danger" tone="danger" title="Danger zone">
  <DangerRows>
    <DangerRow
      mark={<ProductLogo id="docker" size="sm" />}
      title="Remove its container"
      sentence="Removes the container that runs this server, with the volumes it wrote to."
      facts={<>Container <span className="font-id text-foreground">{name}</span></>}
      action={<Button variant="danger" size="sm" onClick={remove}><WarningFill />Remove…</Button>}
    />
  </DangerRows>
</SettingSection>
```

## What enforces it

`components/ui/button.test.js` (faces, press boxes and pressed state), `components/form.test.js` (a
field's wiring), `components/ui/field-controls.test.js` (Switch,
Checkbox and ToggleGroup in a field), `components/account/one-time-code.test.js`,
`components/settings/danger-row.test.js` and `lib/password.test.js`. The browser specs `sign-in`,
`auth-recovery`, `account-passkeys`, `database-operate` and `deploy-settings-b` fill these fields by
their labels. `phone-actions.spec.ts` checks the last field clears a wrapped save bar.

## Related

[`overlays-confirm.md`](overlays-confirm.md) (a sheet's anatomy, confirmations),
[`tabs-chips-segments.md`](tabs-chips-segments.md) (`Segments`, chips),
[`../patterns/settings-save-and-pending.md`](../patterns/settings-save-and-pending.md),
[`../recipes/settings-page.md`](../recipes/settings-page.md).

## 7. Which surface: what goes inside a task surface

**What goes inside a task surface is `components/form.tsx`.** A `Field` is a label at `text-body`,
a control, and one line under it — a hint, or the error while there is one; `FieldRow` puts two or
three side by side; `FormSection` opens each part of a longer form with a title;
`OptionRow` is a switch with its sentence, because "Stop on error" as a checkbox label asks the reader
to guess what an error stops; `FormFacts` states what the form operates on as data under the title;
`Disclosure` is the part of a form that is folded away; and `Statement` shows the SQL a
schema-editing form is about to run, nearest the button that runs it.
A `Field` wires itself to its control: it makes the ids of its label, hint, error and checks and
hands them, with `aria-invalid` while there is an error, through a context that `Input`,
`Textarea` and `Select` read (`useFieldControl`), so tabbing back to a field reads its hint
or its error and the red edge follows the error without the caller setting `aria-invalid`. Give
`htmlFor` only when the control has an id of its own; one control per `Field`, or `group` for a
field of several, which the `design-system/primitives` lint (`field-group`) asks for when two
controls could take the field's id at once. The error line carries a warning glyph, so it is not
told by colour alone.
The databases section's dialogs had assembled their own forms out of `Label`, `Input` and a
`space-y-1.5` div and arrived at three label sizes, two input heights and no way to write an error
beside the field that caused it. They are built from these now, and the statement in one is the
server's own: a structure change (`components/database/schema/change-dialog.tsx`) asks its route with
`?preview=1` as the reader types and draws the answer, the command stays off until the server has
planned exactly what the form says, and the run sends the same body. A change that rewrites or may
refuse rows adds a warning `Notice` under the statement and asks its second question in the dialog's
own footer rather than in a second dialog, because the subject and the statement it is about are
already above it; a change that destroys goes through `useConfirm` with the subject named and the
statement from one preview. A row edit is reviewed the same way (`kit/sql-review.tsx`): the
statements a change set will run are the server's dry run of it.

**A page that is a form is a column of groups.** Each `FormSection aside` in a `FormSections` is one
group no wider than 48rem. Its head stands inside the group at the top, with the section's current state
under it as data, such as the address it answers at or the certificate on disk. The fields follow in the
same group. This is the one place where a heading stands inside its group instead of above it, because
here the group is the section. In a surface that is a group already, such as a dialog, the sections are
parted by a hairline instead.

**Centre the form in its page or active view.** `SettingsColumn` uses the shared
`settings-column` class in `globals.css` and leaves room for the save bar. Use the same class
for loading placeholders and for a form that needs its own scroll container. The column
fills the space inside the gutters up to 48rem. Any extra space falls equally on either
side, after the view list and its gap. Keep notices, pending changes and errors on the
fields' edges. Resource headers, toolbars and full-width views keep their usual width.
Use `--form-foot` for the usual 5rem minimum or `--form-foot-lg` where a form needs 6rem.
Both account for the measured bars and docks. A scrolling `Page` leaves at least 8px above
the home indicator or the top of the stack, whichever is higher. It contributes the extra space
once. The `READING` surface in a fixed workspace does the same. Declare the form allowance
where the surface adds its padding so the column only contributes its share. A stand-alone
form inside a fixed frame gets the full allowance.

**Space and type keep the ranks apart.** The groups stand 14px apart, so a run of them reads as one form.
Inside a group the head stands 16px above its fields and the fields stand 20px apart. The title is the
section head, `PanelHeader` plain: an h2 at `text-title` on a page, and an h3 at `text-sm` inside a dialog,
whose own title is already `text-title`. Under it the run reads option (`text-sm` at 500), field
(`text-body`), hint (`text-hint`). `actions` and
`settingStatus` share the far end of the head's row, so "Unsaved changes" takes no line of its own and
pushes no field down.

**A strip at the head of a settings column arrives for what is stored, never for what is typed.**
A database's settings draw `PendingStrip` for the one thing a server holds that is not in force: a
value it reads only when it starts (`database/ops/settings-pending.tsx`). It names each, links it to
where it is changed, and carries Restart, because here no header owns that command. Below 16rem
on a phone, long setting names wrap and their values can move to the next line. Unsaved edits
are named on it while it is drawn and are otherwise the save bar's and the heads' alone: a strip
that arrived with the first keystroke would push the field being typed in down a line, which is what
`settingStatus` at a head's far end exists to avoid. A change that replaces a server's container is
a field like any other and is saved by the bar, which asks first (`database/ops/settings-ask.tsx`):
Save waits on the confirmation, and a cancelled or refused change leaves the draft as it was chosen.

**The deployment settings are that shape.** `components/settings/setting-card.tsx` and `settings-page.tsx`
draw them. `SettingsPage` reads the configuration, then, in the same `SettingsColumn` the account and
Configuration pages use, draws what is saved but not live yet. That strip has no button, because the
project's own header carries the one "Deploy changes" and a second blue command under it would be two
commands on one page (`PendingStrip` in
`components/settings/pending-strip.tsx` draws it from a headline and a list of items — a mark, a name, a word for
what happened to it, where it is changed — and `pending-changes.tsx` feeds it the deployment's, so any
settings form can say what it holds that is not in force yet). Then come the page's readings and its
forms in one run of sections. `SettingForm` is one `<form>` and one write, and may span several
sections, because what one PUT writes is one form — Runtime is five. `SettingSection`
is a section's head carrying what the section currently is as data (the host and branch it builds
from, the port it answers on) and, at its far end, at most one `settingStatus`: *Not saved*,
*Unsaved changes* or *Saved · not live yet*. A form draws no Save of its own. The page has one Save
(`components/settings/save-bar.tsx`): `SettingsPage` mounts a `SaveBarProvider`, every `SettingForm`
puts itself on it with its dirty state, its count and its `onSave` (which resolves true when the
write went through), and while any form holds an edit a bar floats at the foot of the content area.
It slides in from the foot (§11) on glass (§2), solid when the phone tabs are present. It counts
the edits across the page, names the parts they are in and when they apply, and carries Discard
and Save. ⌘S (Ctrl+S) and Enter in a field are the same Save. The shortcut leaves handled keys
alone and waits while a dialog, menu or listbox owns the keyboard, including the question about
leaving a draft.
Save normally writes dirty forms one at a time in page order. Set `saveLast` on a form whose
write leaves the page, as Profile does for a system account rename. It waits for every other
edited form to succeed so a refusal leaves both drafts available for retry.
Where a later write depends on the fields staying fixed, `SaveBarProvider` accepts a
function as its child. It receives `saving` for the whole sequence, so System users can
disable its settings fieldset from the first write through the rename.
For forms that share a configuration, `useConfiguration.save` sends the
revision the last write handed back and fills what a form does not own from that copy, and a form
that owns only a field of a part (Build's release tasks are a field of `build`) passes a function
of the latest copy. A refused form keeps its edits and says why under the field, and the bar stays
with what is left; when everything went through it says *Saved* and when it applies, then leaves —
so the forms no longer toast their own success. What the bar says is one rule
(`components/settings/save-bar-words.ts`): a form's `applies` is one of four kinds (at once, when nginx next
reloads, when the server restarts, on the next deployment), a page holding several is told which is
soonest and what the rest wait for, a form whose save does something none of them says gives the
line and the command in its own words (`note`, `verb`; the note is also where it says why it cannot
be saved). Without a note, the bar names the first field in the way by its label (*Fix “Restore limit”
before saving*), and pressing that moves the focus to the field and scrolls it into view. It used to
say only that a value was out of range, on pages whose fields run to several screens. The bar reads this
from the form (`components/settings/save-bar-fault.ts`): the first control with `aria-invalid`, which
`Field`'s `error` sets, or with `data-fault`. Use `data-fault` for a problem no control is drawn with:
`true` keeps the control's own name, and words name something that has none (*Rule 2*, *Password for
api.example.com*). A `<details>` it is folded in opens first. A form that sets `invalid` marks what is
wrong in one of those two ways, or the bar can only name the form. When a view stays mounted
and its bar remains visible in other views, give `SaveBarProvider` an `onReveal` callback.
It opens the owning view before the bar looks for the field, as in System users and DNS.
`SettingForm`'s `held` explains why Save is disabled when the fields are valid, as when a
backup job changed during editing. If `canEdit` becomes false, a dirty form with a `held`
reason stays registered for Discard and the leave guard. Clear the reason when editing resumes.
A column beside a rail asks for the bar `inline`, at the foot of that column. A proxy
site's form keeps a bar of its own, since it is one draft with two saves. A clean page has nothing to save and no button:
re-checking an untouched Source means saving an edit to it. The game server's settings take the
same bar, and hold its Save while a value is outside its declared range; so does Account → Workspace,
whose purposes and rail switches are one draft of the sidebar, and the profile, whose display name
and sign-in name are a draft beside the rail's card drawn from it (the picture still applies the
moment it is chosen). A deployment form keeps its draft with what its own section said when it was
typed (`useSettingDraft`). Saving a neighbouring section writes a new revision of the whole
configuration, so the revision alone would throw away the draft. Its own save goes through `draft.send`,
which lays what was typed while it was on its way over the value that comes back, and the form hands
`draft.saving` to the bar: Save and Discard are held until the answer, also on a page that is opened
meanwhile. A save refused because somebody else changed the same settings reads them, and what was typed
stands over them, as it does where the page was left and is opened again after such a change
([Data flow](../patterns/data-flow.md)).

**Ask once before leaving a draft.** A `SaveBarProvider` with `guard="page"` asks
when leaving the page. Use `guard="view"` if changing the `tab` also drops the draft.
`guardEdits` accepts the names of sections with their own commands, so the one question
covers those edits too. The bar's Save and Discard still act only on registered forms.
A mounted view with `showBar={false}` keeps its guard while disabling its bar and shortcuts.
Where the view unmounts and the page keeps the draft, put `SettingsExit` on the page
with the changed section names in `edits`. Leave the provider's guard off in that case.

**A setting on a reading page takes the same bar.** Routing's forwarding is two switches on a
page that otherwise reports, and stood mid-page as two half-width blocks with a sentence and
footnotes each. It is a view of that page now (`network/routing/forwarding.tsx`): one centred
`SettingSection` saying in words what the setting carries and for whom, then a switch row a
family with a hairline between them, in a `SettingForm` on a `SaveBarProvider` the page mounts itself, with
`applies="immediately"`. A switch pressed is a draft; Save turns a family on at once and asks
before it turns one off, the bar waiting on the answer (`onSave` resolves when the confirmation
closes). What was a footnote (how Docker was counted, the kernel's forwarded count, why a switch is
locked) is behind the `ⓘ` beside the row's name, and an account that cannot change the setting
reads *On* or *Off* in the switch's place.

**A switch says one clause; the reasoning is behind a mark on the section's facts line.** The
switches on Runtime, Build and Domains each carried three or four lines under their name (what
traffic replay sends and withholds, what sleeping keeps, how a rehearsal restores its copy), read
again on every visit. An `OptionRow`'s hint is one clause now, the section's facts line still says
what the section currently is, and the paragraph a reader wants once is an `Explain` at the end of
that line (`components/settings/facts-line.tsx`, `FactsLine`; `components/explain.tsx`, which a
hover, a keyboard's focus or a press opens, and a tap on a phone): there rather than on a field the switch reveals,
because those fields are not on the page while the switch is off, which is when the question is
asked. **A list inside a settings form is one line per thing, and the line opens its small form.**
A health check and a release task are each a `ChoiceRow` (`settings/health-checks.tsx`,
`settings/release-tasks.tsx`): what it is drawn as, its name over the command it runs, its
readings in columns (how long a check keeps trying and whether it is required; how a task last
went and its timeout), and the row opens a `SidePanel` holding the same labelled fields. The sheet
edits the page's draft and has no Save of its own — its foot is Remove, *Saved with the page* and
Done — so what is saved, and when, is still the page's one bar. A refusal that names the row takes
the line its summary was on, so a refused row is the height of every other. **A game server's
settings file is the same page** (`game/settings.tsx`): `SettingsPage` with its pending strip, the
blueprint's declared keys under World, Players and Network (`game/settings-model.ts` sorts them and
writes each head's facts; a key it does not know lands in a last section), `Segments` for a closed
choice, the file's own key on the label's hover and in the folded file view, what a changed field
was at the far end of its own label line so an edit moves nothing, and *Applies when the server
restarts* on the save bar (`SettingApplies` `"restart"`).

**Ask before leaving a draft that lives only on the page.** On a `SaveBarProvider` that stays
mounted with its forms, `guard="page"` asks when the path changes. The question names the
forms with unsaved edits. *Keep editing* has focus. *Discard and go on* continues to the
chosen destination without saving. Switching views within the page can keep the same draft.
Use `guard="view"` when changing `?tab=` also removes the form, as in nginx Configuration.
Pass the view change through [`holdNavigation`](../patterns/keyboard-and-place.md#drafts-and-navigation-failures)
before replacing the address. Neither guard stores field values.

Keep one question at the level that owns the edits. A database account, for example,
can have staged grants as well as edits in its Settings. The account asks for both, so
its inline provider leaves `guard` unset. When a page stages changes separately from
the forms on its save bar, `guardEdits` takes their labels. Firewall includes staged
rules in the question about Defaults without adding them to the bar's Save.

**A settings view can hold its save bar at its own foot.** A database account
(`database/ops/access-account.tsx`, `access-redis-account.tsx`) keeps its `SaveBarProvider`
`inline` within the view that owns the draft. Staged grants use a sticky `FloatingBar` named
*Pending grants* in their own view. It joins the stack while visible. *Review…* requests the
server's statements for inspection before applying changes. The floating bar announces its
headline and note through a polite status, or uses the supplied `announce` message. A modal
review hides the covered actions from screen readers until it closes.
sshd's Settings (`security/ssh-settings.tsx`) centre the Jump to menu (`SettingsIndex`), fields
and save bar together in the space left by the view list. The provider inside `SettingsColumn`
is `inline` so the bar stays under the fields as the list gives way to the picker.
An inline bar still joins the bottom stack. `VIEW_SCROLL` uses the shell's
[`--focus-scroll-padding`](overlays-confirm.md#the-bottom-stack-save-bar-and-docks)
so a directive reached by keyboard clears both the bar and any floating conversation
or remote session.

**A database's Settings are that shape too, as pages.** They were one page of six sections under a
sticky strip of anchors, and the section a reader most often came for — the danger zone, one
parameter — was the one at the foot of six screens. Since the 2026-10-16 pass each is a page of its
own, listed under a *Settings* group in the database's rail the way a project's are
(`database/shell/settings-pages.ts` beside `PROJECT_SETTINGS_NAV`): General, Network, Resources,
Parameters, Extensions (a key–value server's *Modules*), Version and Danger zone, each
listed only where the engine has it, Version only for an administrator and the danger zone only for a
role that may destroy. What else
the server holds is not among them: it changes nothing about the connection, and Home's *Databases on
this server* already lists it with Connect and New database, so the old `#databases` anchor opens Home. Every page
is one centred column of `SettingSection`s under the page's one save bar, and the labels and the
protection switch are one `SettingForm` over two sections, saved there rather than by a button of
their own. Two of them open on their facts: General on the address the dashboard dials (the
account it signs in as, the server that answers and whether it does, the database it opens), with
Test at the head's end, and Network on who can reach the port, read down the way in (this machine's
programs, the outside in amber while it is published on every interface, what the firewall does, the
container that publishes it, where the server listens). Access opens on the accounts' list, and
Backups on two lines over the dumps: the schedule with the way to change it, and the directory with
the newest dump's age in the colour of how recent it is. Each of these four was a picture until
14 Dec 2026 (issue #721). An address from the one-page Settings (`#danger`, `#reachability`, a
parameter search `?q=`) is sent on to the page that holds it.

**A sheet is the same anatomy wherever it opens**, which is `SidePanel`'s doc comment and `Modal`'s
too. A sheet that edits is titled `Edit {name}`, one that adds
`Add {kind}`, and a read-only history sheet `{name} · history`, waiting on the skeleton of its
list. In order: a sheet that edits a thing that exists opens on
that thing, its mark, its name and its `FormFacts`, so the subject is recognised before a field is
read; a choice between kinds — a credential kind, a channel's service, a webhook's provider, an
alert's measure, a schedule's action — is a `ChoiceGrid` of cards carrying their marks (a
service's own logo where it has one), never a `Select`, because a kind is picked by its mark;
groups of fields use `FormSection` with a clear title, never a legend quieter than the labels
it heads (§8); options are an `OptionList`; and the foot is Cancel, then the one command at the
trailing end, with a line about what the command will do first and pushed to the left. A body that brings its own command — the traffic-alert form,
which opens both on Automation and on Logs — hands it to the sheet's footer through
`SidePanelFooter` rather than drawing a second foot inside the body.

**A field and the controls that belong to it are one box.** `ui/input-group.tsx` — shadcn's
`InputGroup`, re-sized onto this product's control ladder — holds an `InputGroupInput` with
`InputGroupAddon`s at either end, separated from the field by a hairline rather than by a gap. One
decision, such as *this host, over HTTPS, check it*, is one box and not three at three heights.
Inside a group there is one border, one height and one focus ring: the
group takes `focus-ring-within` and the field drops its own, because the border it would hang a ring
on now belongs to the group. On a touch screen the group paints its border over the field so both
the field and the buttons receive all 44px, including their edges.

For an input followed by several commands, put `@container/input-actions` on the enclosing
`Field`. Put the labelled icon buttons inside one `InputGroupAddon` with `align="inline-end"`.
Below 16rem of field width the input and the controls each take a line inside the same
border and focus ring. Keep the action names accessible even when their visible words give
way to the icons. The secret, hostname, connection string and variable fields use this layout.

A binary inside a group is a
`Toggle` the height of the field (pressed
is the chosen fill and a blue mark, §3's selection), never a `Switch` — a switch is the
control for an option in a list of options, where a sentence names it and it answers. That toggle is
`InputGroupToggle`, in the same file: it began as `/deploy/new`'s HTTPS segment, and the settings
pages wanted the same control for two more fields — *Read only* on a container path, *Reference* on
a variable's value — and the credential and channel sheets and first sign-in a third, *Show* on a
secret. Its word goes on a phone, where 390px of
field had become 140px of field and 250px of labels, and its `aria-label` says the whole of what it
does ("Serve this hostname over HTTPS") at every width. The requests page's path filter is the
reference for a field that holds its own binary: *Pages only* inside the path's group, and the
narrowings already applied beside it as chips that each clear themselves. A group sits
*inside* a `Field` and takes its label, its hint and its error; it does not replace one.
**Every line inside a group is the addon's**, drawn for each child after the first. A call site that adds
its own `border-l` to the button it puts there gets two pixels in place of one.

**Use one segmented control for a fixed set of short options.** `components/segments.tsx`
uses a single-choice `ToggleGroup` for choices such as Secret or Config, a health check's kind
or an HTTP method. Most groups have two to five options. Runtime versions and replica counts
can have more. Keep these on one scrollable line.

Use muted text for unselected options. Pressing a selected option again keeps it selected.
Domain settings for HTTPS, password and tunnel access can each be enabled independently.
Use an outline `ToggleGroup type="multiple"` for these.

**A value the operator stores is not a password field.** Chrome ignores `autocomplete="off"` on a form
with a `type="password"` field: it offers saved sign-ins there and reads the text field before it as
the username. The three variable editors take `secretValueField` and `NOT_A_SIGN_IN` from
`lib/secret-field.ts`, a text field drawn as dots with `-webkit-text-security`, and it stays a text
field while masked because Chrome remembers a field that has ever been a password one.

**A rule a value has to meet is ticked as it is met.** `FieldCheck` (`form.tsx`) sits under the field
it belongs to — a credential's name rules, a Telegram channel's token and chat id, a password's
length and mix — so an error is
never the first the reader hears of a rule; a run of them is a `FieldChecks`, the polite live
region (never `role="alert"`, because a rule being met is news rather than an interruption), and
each check says "met" or "not yet" to a screen reader.

**An explanation one step from a thing is an `Explain`** (`components/explain.tsx`): an ⓘ after a
label or a fact (`face="icon"`, the default; `Field`'s `info` draws one), a dotted term inside a
sentence (`face="term"`), or the consequence behind a control that already does something
(`face="wrap"`). A resting mouse opens it and can move onto it, the keyboard's focus opens it, and
a press, a tap or Enter pins it until Escape or a press outside, so it opens on a phone. Its press
box is 24px, 44 on a touch screen, without the glyph growing. A `Tooltip` is only the name of an
icon control, and a `HoverCard` only a decorative preview: neither opens for a finger.
Hovering another mark cannot replace a pinned explanation, even if the page scrolls
under the pointer. Escape returns focus to its mark without reopening the tip. If the pointer
has already opened a neighbouring tip during the fade, that tip stays open when focus returns.
Tabbing away and back opens the original tip again. In a dialog, Tab and Shift+Tab stay inside
even when the first or last control opens an explanation. The loop is held for a second after the
explanation has gone, because the dialog resumes its own only a moment later. When focus moves
on, the unpinned tip closes without a fade so a single Escape reaches the dialog. A reader who
has moved to another control keeps focus there (`tooltip-focus.spec.ts`). A long explanation wraps
and scrolls on the available side of its trigger. Pinning it gives the overflowing text keyboard focus for Page Down
and End. Keep the pointer outside the scroll area so it stays aligned with the trigger.

An icon beside a button, a segment or a field takes `layout="control"` when its row needs to
reserve the whole 44px touch target. Account actions, the scope explanation above the Hub cards,
optional features, search help on Ports
and the IPAM pool header use it. Routing keeps that same space while the answer loads. An inline icon (the default) borrows
15px on each side of its 14px glyph on touch screens. Use it where that space is already clear, as
in a `Field` label. With an info icon, `Field` adds 8px below that label on touch screens so the
icon clears even a compact segmented control. The icon stays above the next line of text so the
line cannot take a tap on the icon's lower edge. Terms and wrapped controls keep their own layout.
Give a short term used as a standalone label enough width for touch, as the image page does for
**Tag**. A wrapped button supplies its own press area.

For filters in a strip use `ChipStrip` (`chips.tsx`). It scrolls sideways to the page's
edge on a phone and wraps from `sm` by default. For a single choice that needs a menu on
phones use [`FilterChoices`](tabs-chips-segments.md#filterchoices). A chip is a capsule on the grey fill
of a button, with no edge. A chosen chip takes the chosen fill (`bg-chosen`). A legend chip can colour its count to identify a series.

Keep 16px between wrapped rows of 28px controls on touch screens. Each press area reaches
8px above and below its face. `PanelToolbar`, `Toolbar` and the filter row in `ListToolbar` reserve
this space. Use `expectPressBox` in a browser test to check what receives a tap at either edge
when the controls wrap.

**A confirmation names its subject.** `ConfirmRequest.subject` draws the thing an act touches above
its sentence — its mark, its name and the facts that tell it from its neighbours — because "Remove
credential" over GitHub's logo and *GitHub PAT · github.com* is recognised before it is read, which
is the moment the wrong one gets caught. Where the act takes a typed phrase, the phrase is a
`Field` like every other in the product rather than a bare label at a fourth size, an `InputGroup`
whose mark at the end answers the typing: the phrase is right, and the button under it is live.

**A fold is a section whose head is a button.** `Disclosure` is a native `<details>`, so a page can
open one from outside by setting `.open` (which is how a preflight finding reaches a control folded
away inside one) and find-in-page can reveal it; the platform triangle is replaced by the chevron
the rest of the product draws.

**A section fold is drawn as what it is: a wide button.** It has a control's grey fill, a 12px corner and a
chevron at its far end. Drawn like a section's head it would read as one, and nothing on it would say that
it opens. `quiet` is the other rank, for a fold *inside* a section — a pasted block, a clone option, an
effective plan: no face until the pointer is on it, and its chevron **leading**, because at the far end of a line
of body text a marker reads as unrelated punctuation.

`facts` says what is inside while it is shut, because "Advanced" tells the reader nothing about
whether their answer is in there and the cost of finding out is a press and a wall of fields. It is
drawn in the `<summary>`, which is the one place content survives the fold being closed, so it joins
the control's accessible name — and that is the right name. It takes its own width up to
half the row, three fifths of a wide one, because the title's `flex-1` gives the title a flex base of
zero and a facts line with no limit would take the width it wanted and truncate it. It yields the row entirely
below `sm`, which is the one thing to know when choosing what to put in it: **`facts` is what the
fold holds, never a caveat the reader needs whether or not they open it.** "Clone options · apply to
every import here" keeps its qualifier in the title for exactly that reason — the switches inside
govern the rows above the fold, so a phone that never sees the second half of the sentence is a
phone that cloned without submodules and was not told.

Both fold styles reserve at least 44px for a finger, including on a landscape phone or tablet.
Only a fine pointer at `sm` or wider gets the shorter summary.

The summary carries `role="button"` and `aria-expanded`: a native `<summary>` is a disclosure widget
the platform knows about but exposes no readable expanded state. `aria-expanded` is seeded from `open` and thereafter
fed by the element's own `toggle` event rather than derived from the prop — a caller may pass `open`
without `onOpenChange` (the build fold computes its initial state from detection and has nowhere to
store the operator's later answer), and React writes the `open` property only when the prop changes,
so a prop-derived value went on announcing "collapsed" over fields that were plainly on screen. The
one thing `role="button"` costs is the heading outline: a button's descendants are presentational,
so a fold cannot also be a heading the way a `FormSection` is (an `<h2>`), and the standard
`<h3><button aria-expanded>` shape is not available inside `<details>`, whose first child must be
the `<summary>`. The widget semantics are worth more here than the outline entry. A caller that
has to open one from outside passes `open`/`onOpenChange`; the rest pass neither.

**An option is one control, not a sentence with a switch at the end of it.** `OptionRow` has the product's
one switch, a label row that fills faintly under the pointer so that both ends read as one target, and a
measure that stops where a line stops being readable. What the switch reveals is indented under it, which
says that a field exists because the switch is on. The switch is centred on the row.
The minimum gap between text and switch grows with the available width, from two spacing
steps to six. This keeps the label in the normal flow when a new choice changes several
hints and dependent settings at once, as it does when a stream changes transport.

**And on `/deploy/new`, an option's title says the whole thing.** §5 took the sentence out from under
every page, panel and chart title in the product and left it under a switch, one rung smaller — so a
flow screen of six options was six titles and six captions, and the caption is what made the row two
lines tall in the first place. "Report each release on the commit" plus "Posts a pending, success or
failure status to GitHub through the dashboard's own credential" is one fact written twice; "Report
each release as a commit status" is the fact (Settings, which knows the host, names it: "…as a GitLab
commit status"). Where the hint carried a *consequence* the title
has to carry it too — "Required — a failing readiness check blocks activation", not "Readiness check
required" — and where it carried something that belongs to the whole section rather than to one
switch (which branch is watched, that nothing fires before the first deployment) it moves to the
section's `FormNote`, where it is said once. Configure's container access is the shape to copy:
"Run privileged — every host device and kernel capability", "Share the host's network — every port
it opens is open on the host", "Build without the cache — every layer from scratch". A risky
option's title turns amber only while it is on — a reading of state, not a warning at rest — and a
template's yes-or-no input is an `OptionRow` whose label is the title, never a switch under a
label with an *On*/*Off* word beside it.

`hint` stays on the component, and §5's second exception is why: the ambiguous-candidate rows on
the Project step show confidence, framework, build method and directory. That is data about the
option. The candidates form a single-choice `ChoiceGrid` because the operator picks one service
for detection. Use `OptionRow` for options the operator can switch independently.
