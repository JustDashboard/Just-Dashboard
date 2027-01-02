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

- `fieldSurface` gives `Input`, `Textarea`, `InputGroup` and the editable Files path the same
  background (`--field`) and border (`--field-edge`, `--field-edge-hover` on hover) in both
  themes. The group draws the edge and focus ring once around the field and its controls.
  A `Select` trigger keeps the outline button face.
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
- **`SettingsColumn`** centres the pending strip and `FormSections` on the same 48rem measure.
  Leave 5rem at the foot. At any width the column reserves more when needed to scroll the last
  field 8px clear of the measured [bottom stack](overlays-confirm.md#the-bottom-stack-save-bar-and-docks).
- **`SettingSection`**: a `FormSection aside`: an h2, under it what the section currently is as data
  (`state`), at its far end one `settingStatus` and the section's small outline buttons.
  Both components accept `sectionPending` alongside `id` for a [link to a section](../shell.md#links-to-a-section).
  Set it only while the initial reads can still move the heading or change the section's height.
  A later refresh leaves the reader where they are.
- **`DangerRows` and `DangerRow`**: the danger zone's one frame in `border-rule-danger`, a hairline
  between acts; each act is an optional mark (what it is done to, drawn as itself), an h3 title, one
  sentence, its facts, and its one button beside them.

## Button

Keep the command face (`default`) for the step that advances. Use `outline` for a quieter button,
`ghost` for a control without a face, `link` for a word in a line and `destructive` for the final
destructive command. A toggle keeps its `ghost` or `outline` variant and sets `aria-pressed`.
The selected wash follows that state, including on `IconAction`. See the Match case and regular
expression buttons in `files/quick-open.tsx`.

`pending` disables the button and sets `aria-busy`. A button with its own label replaces its
glyph with the spinner while it waits. `asChild` keeps the child's contents. Small buttons use
`hit-area` for a 24px press box, 44px under a coarse pointer, without making the row taller.

## Use when, and when not

| You need | Use | Not |
| --- | --- | --- |
| A labelled control | `Field` around the control | `Label` + `Input` in a `space-y-1.5` div |
| Two or three short fields on one line | `FieldRow` | a hand grid |
| A rule the value must meet, lit as it is met | `FieldChecks` of `FieldCheck`s, inside the `Field` | a hand `aria-live` paragraph |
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
  `aria-invalid`), disabled. Checks lit one by one while typing.
- **A settings column:** loading (the page's skeleton, final shape), clean (no bar), dirty (the bar
  rises with the count and what applies when), saving, refused (the form keeps its edits and says
  why under the field), saved.
- **A danger act:** open (its button), held (no button, quiet title, the sentence says why),
  not drawn (the role cannot take it). Stop turning into Start, or a held act getting its button,
  arrives rather than being repainted: the row's block is keyed on its title and state.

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
      facts={<>Container <span className="font-mono text-foreground">{name}</span></>}
      action={<Button variant="destructive" size="sm" onClick={remove}><WarningFill />Remove…</Button>}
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

**A page that is a form stacks each section's head over its fields, in one column.** `FormSection
aside`, run in `FormSections`, sets the title over the fields with the section's current state under
it as data — the address it answers at, the certificate on disk — and holds the whole section to
`max-w-3xl`, the 48rem the fields already had. `FormSections` keeps to the same width, so the
hairline between two sections, and between two of a settings page's forms, stops where the fields
stop. The heads used to sit in a rail, a 15rem column beside the fields from `lg` (from `xl` inside
a project's settings), made for `/dashboard/configuration`, whose five sections with their heads
over their fields had read as one long run in which a head was as far from the fields above it as
from its own. The rail spent a third of the width on a few words a section and set each head on the
line of the first field label beside it, so a section read as two labels side by side. `aside`
keeps its name from that column, and now means a section of the page rather than of a dialog.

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

**Spacing does what the rail was for, and type keeps the ranks apart.** The space is asymmetric on
purpose: 32px above and below every section, so 64px and a hairline between one section and the
next, against 16px from a head to its own fields, which stand 20px apart — a head is always nearer
its own fields than the ones above it. The title is the section head, `PanelHeader` plain at
16/600, an h2 on a page and an h3 inside a dialog. `FormSections` draws the rule between sections.
The state under the head takes `text-xs` (13px), between the 16px title and 12px field hints.
`actions` and `settingStatus` share the far end of the head's row, so "Unsaved changes" takes no
line of its own and pushes no field down.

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

**The deployment settings are that shape, and they were the last pages in the product that were
all containers.** Each of the nine was a stack of framed cards — a title strip, the form, a footer
holding Save — on the argument that things filled in one at a time read best as bordered boxes,
which is the wrong shape for a page that *is* a form. `components/settings/setting-card.tsx` and
`settings-page.tsx` draw them now. `SettingsPage` reads the configuration, then, in the same
`SettingsColumn` the account and Configuration pages use, draws what is saved but not live yet (a strip with no
button: the project context row already carries the one "Deploy changes", and a second brand face a
hundred and fifty pixels under it was two commands on one surface; `PendingStrip` in
`components/settings/pending-strip.tsx` draws it from a headline and a list of items — a mark, a name, a word for
what happened to it, where it is changed — and `pending-changes.tsx` feeds it the deployment's, so any
settings form can say what it holds that is not in force yet), the page's readings, and its
forms in one run of sections. `SettingForm` is one `<form>` and one write, and may span several
sections, because what one PUT writes is one form — Runtime is five. `SettingSection`
is a section's head carrying what the section currently is as data (the host and branch it builds
from, the port it answers on) and, at its far end, at most one `settingStatus`: *Not saved*,
*Unsaved changes* or *Saved · not live yet*. A form draws no Save of its own. Each one ended on
its own button at the fields' right edge, so a page of three forms carried three Saves in three
places and none of them was where the eye was after an edit two screens up. The page has one Save
instead (`components/settings/save-bar.tsx`): `SettingsPage` mounts a `SaveBarProvider`, every `SettingForm`
puts itself on it with its dirty state, its count and its `onSave` (which resolves true when the
write went through), and while any form holds an edit a bar floats at the foot of the content area. It is the one thing on a settings page that floats, so it takes a
popover's surface and shadow (§2), and it rises in (§11). It counts the edits across the page,
names the parts they are in and when they apply, and carries Discard and Save. ⌘S (Ctrl+S) and
Enter in a field are the same Save. The shortcut leaves handled keys alone and waits while a
dialog or menu owns the keyboard, including the question about leaving a draft.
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
moment it is chosen). A deployment form keys its draft on a digest of its own saved value
(`useSettingDraft`). Saving a neighbouring section writes a new revision of the whole
configuration, so the revision alone would throw away the draft.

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
family on hairlines, in a `SettingForm` on a `SaveBarProvider` the page mounts itself, with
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
Health checks and release tasks were framed boxes of fields, open all the time, so two of either
made the foot of the page a stack of forms. Each is a `ChoiceRow` now (`settings/health-checks.tsx`,
`settings/release-tasks.tsx`): what it is drawn as, its name over what it does in mono, its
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
too. The deployment section's sheets each put a different body in the one frame — a `Select` for a
kind, an eyebrow `<legend>` over a group, Cancel on one and not the next — so a sheet was
recognisable by which page opened it. A sheet that edits is titled `Edit {name}`, one that adds
`Add {kind}`, and a read-only history sheet `{name} · history`, waiting on the skeleton of its
list. In order: a sheet that edits a thing that exists opens on
that thing, its mark, its name and its `FormFacts`, so the subject is recognised before a field is
read; a choice between kinds — a credential kind, a channel's service, a webhook's provider, an
alert's measure, a schedule's action — is a `ChoiceGrid` of cards carrying their marks (a
service's own logo where it has one), never a `Select`, because a kind is picked by its mark;
groups of fields use `FormSection` with a clear title, never a legend quieter than the labels
it heads (§8); options are an `OptionList`; and the footer is Cancel, then the one command,
right-aligned, with a line about what the command will do first and pushed to the left. A body that brings its own command — the traffic-alert form,
which opens both on Automation and on Logs — hands it to the sheet's footer through
`SidePanelFooter` rather than drawing a second foot inside the body.

**A field and the controls that belong to it are one box.** `ui/input-group.tsx` — shadcn's
`InputGroup`, re-sized onto this product's control ladder — holds an `InputGroupInput` with
`InputGroupAddon`s at either end, separated from the field by a hairline rather than by a gap. It
exists because of the shape the deployment forms had in four places: an `Input`, a 14px `Switch` and
a 36px `Button` standing in one wrapping flex, so a single decision — *this host, over HTTPS, check
it* — was three boxes at three heights, and the smallest of them was the one that decides whether
the site answers on 443. Inside a group there is one border, one height and one focus ring: the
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
is `bg-accent` and a `text-brand` mark, which is §3's selection), never a `Switch` — a switch is the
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
**Every rule inside a group is the addon's**, drawn for each child after the first — a call site
adding its own `border-l` to the button it puts there gets two pixels where §2 asked for one, which
is what the environment rows shipped with while the hostname field a section above them drew the
same divider correctly.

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

**A rule a value has to meet is lit as it is met.** `FieldCheck` (`form.tsx`) sits under the field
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
even when the first or last control opens an explanation. The loop is held for 100ms after the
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
phones use [`FilterChoices`](tabs-chips-segments.md#filterchoices). A chip at rest takes an `--input` edge,
so it reads as a control beside a search field. A chosen chip takes the chosen fill
(`bg-chosen`). A legend chip can colour its count to identify a series.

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
the rest of the product draws. It exists because one screen had four of these in three spellings:
two bare `<summary>`s at different sizes, and — on Configure's Advanced — a full-width framed strip
in `bg-surface-header`, a ground this file reserves for a `Pane`'s chrome, carrying a glyph §14 does
not allow a header and the word "Show" at the far end. It was the only block on that screen still
drawing a box around itself.

Unifying those three left the opposite defect: a left chevron in front of a 13px word, in a column
of sections that each began with a title and a rule, so the two largest parts of Configure — the
build settings and Advanced — read as stray lines of text. Giving it a section's anatomy instead —
the title at a section's rank, a chevron at the far end — fixed the rank and not the affordance, and
made the affordance worse: the fold was then *indistinguishable* from the `FormSection` heads above
and below it, and the only thing saying otherwise was a 16px chevron a thousand pixels from the word
it belonged to. Nothing on it said "press me" until the pointer was already on it, which is no use,
because the reader has to decide to go there first.

**So a section fold is drawn as what it is: a wide button.** `--control` over `--input` at
`rounded-lg`, which is the resting anatomy of every other control on the screen — the outline
button, the select, the field — with the chevron anchored to that edge and the body below it needing
no rule, because the head has its own. §2 allows a control a face; what it refuses is a block
pretending to be one, and the framed strip this descends from was refused for its ground
(`--surface-header`, a `Pane`'s chrome), a glyph §14 bans and the word "Show", never for having an
edge. `quiet` is the other rank, for a fold *inside* a section — a pasted block, a clone option, an
effective plan: no face, a hover wash, and its chevron **leading**, because at the far end of a line
of body text a marker reads as unrelated punctuation.

`facts` says what is inside while it is shut, because "Advanced" tells the reader nothing about
whether their answer is in there and the cost of finding out is a press and a wall of fields. It is
drawn in the `<summary>`, which is the one place content survives the fold being closed, so it joins
the control's accessible name — and that is the right name. It takes a third of the row and no more,
because the title's `flex-1` gives it a flex base of zero and a facts line sized by its own content
would otherwise take the width it wanted and truncate the title instead. It yields the row entirely
below `sm`, which is the one thing to know when choosing what to put in it: **`facts` is what the
fold holds, never a caveat the reader needs whether or not they open it.** "Clone options · apply to
every import here" keeps its qualifier in the title for exactly that reason — the switches inside
govern the rows above the fold, so a phone that never sees the second half of the sentence is a
phone that cloned without submodules and was not told.

Both fold styles reserve at least 44px for a finger, including on a landscape phone or tablet.
Only a fine pointer at `sm` or wider gets the shorter summary.

The summary carries `role="button"` and `aria-expanded`: a native `<summary>` is a disclosure widget
the platform knows about but exposes no readable expanded state, and the framed strip this replaced
was a real `<button aria-expanded>` that did. `aria-expanded` is seeded from `open` and thereafter
fed by the element's own `toggle` event rather than derived from the prop — a caller may pass `open`
without `onOpenChange` (the build fold computes its initial state from detection and has nowhere to
store the operator's later answer), and React writes the `open` property only when the prop changes,
so a prop-derived value went on announcing "collapsed" over fields that were plainly on screen. The
one thing `role="button"` costs is the heading outline: a button's descendants are presentational,
so a fold cannot also be a heading the way a `FormSection` is (an `<h2>`), and the standard
`<h3><button aria-expanded>` shape is not available inside `<details>`, whose first child must be
the `<summary>`. That is the same as it was before the unification — the framed strip was not a
heading either — and the widget semantics are worth more here than the outline entry. A caller that
has to open one from outside passes `open`/`onOpenChange`; the rest pass neither.

**An option is one control, not a sentence with a switch at the end of it.** Three things had come
apart in `OptionRow`. Its switch was `size="sm"` — 14px, shorter than the 13px line of text naming
it, and the only place in the product drawing that size while every other switch was the default 18.
Its text ran the full measure of a 1200px panel, so the switch was not at the end of a sentence but
across a void from one. And what the switch *revealed* was a sibling of it at the same rank: on
Configure, "Hostname" sat directly under "Publish on a public hostname" in the same 13px medium,
with nothing saying the field existed *because* the switch was on. It is now the product's own
switch, a label row that washes under the pointer so both ends light as one target, a measure that
stops where a line stops being readable, and children indented behind a rule — the containment §7
gives a `Group`, drawn as one line rather than four sides because this fence already has a head.
The switch is centred on the row rather than hung off the title's line: a two-line option put it
against the top edge of a box it was nowhere near the middle of, and it read as having slipped.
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
