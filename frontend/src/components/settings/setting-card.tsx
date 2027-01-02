"use client"

import { useState } from "react"
import { FormNote, FormSection, FormSections } from "@/components/form"
import { useWaiting } from "@/components/answered"
import { ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { SkeletonOf } from "@/components/loading"
import type { PollState } from "@/hooks/use-poll"
import { useSaveBarEntry, type SettingApplies } from "@/components/settings/save-bar"

/**
 * The shape every deployment settings page is drawn in.
 *
 * One centred column of groups, one to a section, each with its head at the
 * top carrying what the section currently is as data. Configuration and the
 * account's Security page read the same way. No group has a Save of its own:
 * the page has one, so a section is what belongs together and never a card
 * to be finished on its own.
 *
 * The pieces, outermost first:
 *
 *   `SettingsPage` (`settings-page.tsx`) — loads the configuration, then the
 *   pending strip and the page's forms in the `SettingsColumn`, rising once
 *   when the first read lands; and the page's one Save, which floats at the
 *   bottom while anything holds an edit (`save-bar.tsx`).
 *   `SettingForm` — one form, one write. It may span several sections
 *   (Runtime is five), because what one PUT writes is one form; the bar
 *   saves every dirty form on the page in order.
 *   `SettingSection` — one head and its fields.
 */

/**
 * One form of a settings page: its sections, and the refusal when the server
 * turned the save down. It draws no Save of its own — it puts itself on the
 * page's save bar, which counts its edits beside the rest of the page's and
 * calls `onSave` when Save is pressed. Enter in a field submits the form,
 * which is the bar's Save too, so one key never saves half a page.
 *
 * `name` is the form's accessible name — the thing a reader, an assistive
 * technology and a test all find it by — and the word the bar uses for the
 * part of the page the edits are in. `dirty` and `changes` come from
 * `useSettingDraft`. `onSave` resolves true when the write went through and
 * false when it was refused, which is how the bar knows to say *Saved*.
 * `note` is a line about this form at its foot — why it cannot be edited.
 */
export function SettingForm({
  name,
  onSave,
  saveLast,
  dirty = false,
  changes = 0,
  saving = false,
  invalid = false,
  canEdit,
  onDiscard,
  applies = "next-deployment",
  note,
  error,
  held,
  children,
}: {
  name: string
  onSave: () => Promise<boolean>
  /** A write that leaves this page must wait for every other edited form to succeed. */
  saveLast?: boolean
  dirty?: boolean
  changes?: number
  saving?: boolean
  /**
   * Holds the bar's Save while a field cannot be saved. The bar names the
   * first control the form marks as wrong (`Field`'s `error`, or `data-fault`
   * where the control is not drawn as wrong) and goes to it when pressed.
   */
  invalid?: boolean
  canEdit: boolean
  onDiscard?: () => void
  applies?: SettingApplies
  note?: React.ReactNode
  /** A refusal that belongs to the whole form rather than to one field. */
  error?: React.ReactNode
  /**
   * Why the bar's Save is held while no field in the form is wrong: said in
   * the bar in place of the field to fix. A held draft stays on the bar
   * for Discard and the leave guard even if the form has become read-only.
   */
  held?: string
  children: React.ReactNode
}) {
  const [form, setForm] = useState<HTMLFormElement | null>(null)
  const inert = useWaiting()
  const saveAll = useSaveBarEntry(
    canEdit || (dirty && Boolean(held)),
    { name, dirty, changes, saving, invalid: invalid || Boolean(held), applies, note: held, form },
    { save: onSave, discard: onDiscard, saveLast },
  )
  return (
    <form
      ref={setForm}
      inert={inert}
      aria-label={name}
      onSubmit={(event) => {
        event.preventDefault()
        void saveAll?.()
      }}
      className="min-w-0"
    >
      {/* What Enter in a field presses. Save stands in the page's bar, outside of the form, and a
          form of several fields is sent by no key unless a button of its own submits it. */}
      <button type="submit" hidden />
      <FormSections>{children}</FormSections>
      {error && (
        <FormNote tone="danger" role="alert" className="mt-3 animate-rise px-5">
          {error}
        </FormNote>
      )}
      {note && <FormNote className="mt-3 px-5">{note}</FormNote>}
    </form>
  )
}

/**
 * One section of a settings form: the head, the fields under it.
 *
 * The head carries three things, each optional and each data rather than a
 * caption (§5): under its title `state`, what the section currently is — the
 * host and branch it builds from, the port it answers on — which may hold a
 * product glyph or a branch chip; and at its far end `status`, from
 * `settingStatus`, then `actions`, the small outline buttons that add a row
 * to the section. The status is at the end rather than under the state so
 * that "Unsaved changes" arriving with the first keystroke does not push the
 * field being typed in down a line.
 */
export function SettingSection({
  id,
  sectionPending,
  title,
  state,
  status,
  actions,
  tone = "default",
  className,
  children,
}: {
  /** A scroll target, for a link from elsewhere into this section. */
  id?: string
  /** Keep a section link waiting while the initial reads can still move its heading. */
  sectionPending?: boolean
  title: React.ReactNode
  state?: React.ReactNode
  status?: React.ReactNode
  actions?: React.ReactNode
  tone?: "default" | "danger"
  className?: string
  children?: React.ReactNode
}) {
  return (
    <FormSection
      aside
      id={id}
      sectionPending={sectionPending}
      data-slot="setting"
      className={className}
      title={tone === "danger" ? <span className="text-destructive">{title}</span> : title}
      hint={state && <div className="min-w-0 break-words">{state}</div>}
      actions={
        status || actions ? (
          <>
            {status}
            {actions}
          </>
        ) : undefined
      }
    >
      {children}
    </FormSection>
  )
}

/**
 * A section whose saved values are still on their way, or could not be read.
 *
 * It is drawn in the place of the form and never under one. A form filled from defaults would show
 * them as if they were what is saved, and its Save would send every one of them with the one field
 * somebody changed. Its `state` and its fields (`children`), filled from the defaults, are handed
 * over all the same: unseen, they say how high the form will be, so the page under it holds still.
 *
 * While it is read, a link to a section further down waits for it (`app/(dashboard)/section-links`).
 */
export function SettingUnread({
  id,
  title,
  what,
  read,
  rows,
  state,
  children,
}: {
  id?: string
  title: React.ReactNode
  /** What could not be read, as the error's headline says it: "the rollback terms". */
  what: string
  read: Pick<PollState<unknown>, "error" | "refresh">
  /** In how many parts its room is drawn, one for each part of the form. */
  rows?: number
  state?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <FormSections>
      <SettingSection
        id={id}
        title={title}
        sectionPending={!read.error}
        state={
          state &&
          !read.error && (
            <div inert className="invisible">
              {state}
            </div>
          )
        }
      >
        {read.error ? (
          <ErrorState what={what} error={read.error} onRetry={read.refresh} />
        ) : (
          <SkeletonOf rows={rows}>{children}</SkeletonOf>
        )}
      </SettingSection>
    </FormSections>
  )
}

/**
 * Where a section stands against what is saved and what is live, as the one
 * `Status` its head carries — or nothing, which is the common case: a
 * "Live" on every head would be noise.
 *
 * `notLive` is for a section that one kind of pending change maps onto
 * exactly — a source change is General's Source, a check change is Runtime's
 * Health checks. A build or runtime plan's digest covers several sections,
 * so those say it once, in the page's strip, rather than guess which head.
 *
 * Drafts outlive a visit to another page, so a reader coming back sees
 * which heads still hold unsaved edits. Each state has its own key, so a
 * status that changes arrives (§11) rather than being repainted in place.
 */
export function settingStatus({
  dirty,
  refused,
  notLive,
}: {
  dirty?: boolean
  refused?: boolean
  notLive?: boolean
}): React.ReactNode {
  if (refused)
    return <Status key="refused" tone="danger" label="Not saved" className="animate-rise" />
  if (dirty)
    return <Status key="dirty" tone="warning" label="Unsaved changes" className="animate-rise" />
  if (notLive)
    return (
      <Status key="not-live" tone="notice" label="Saved · not live yet" className="animate-rise" />
    )
  return null
}
