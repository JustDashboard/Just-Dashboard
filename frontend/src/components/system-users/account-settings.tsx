"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { SaveBarProvider } from "@/components/settings/save-bar"
import {
  SettingForm,
  SettingSection,
  SettingUnread,
  settingStatus,
} from "@/components/settings/setting-card"
import { Field, FieldRow, FormNote, FormSections, OptionRow } from "@/components/form"
import { accountHref } from "@/components/system-users/access"
import { useAccount } from "@/components/system-users/account-page"
import { validDays, validLimit, validWhole } from "@/components/system-users/fields"
import { Unit } from "@/components/system-users/form-parts"
import { ShellGlyph } from "@/components/system-users/marks"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { useEdits } from "@/hooks/use-edits"
import { usePoll } from "@/hooks/use-poll"
import { get, patch, put } from "@/lib/api"
import { Answered } from "@/components/answered"
import { typed } from "@/lib/edits"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { AccountLimits, SystemGroup, SystemUser } from "@/lib/types"

const NO_LOGIN = "/usr/sbin/nologin"

/**
 * The fields nobody needs twice a year, as one column of sections under one
 * bar: what the account is, the rules its password lives under, and how much
 * of the machine it may use. They were three folded boxes at the foot of the
 * account, each with a Save of its own.
 *
 * They are still three writes, because they are three different things on the
 * host: a change of shell has nothing to do with a memory limit, and a typo in
 * one must not refuse the other. A rename waits for the other edits to save
 * under the current username, so a refused form stays here for another try.
 *
 * A package's account is shown and cannot be changed until its changes are
 * allowed, which is said once at the head of the page.
 */
export function AccountSettings({ onReveal }: { onReveal: () => void }) {
  const { user } = useAccount()
  return (
    <SaveBarProvider key={user.username} guard="page" onReveal={onReveal}>
      {(saving) => <AccountForms saving={saving} />}
    </SaveBarProvider>
  )
}

function AccountForms({ saving }: { saving: boolean }) {
  const { user, asked } = useAccount()
  const profile = useEdits(profileOf(user), asked)
  // Limits follow the number, even when a rename has to be the last write.
  // Keep the old number's limits separate until the host confirms the new one.
  const renumbering = Boolean(profile.edits.uid) || profile.saved.uid !== String(user.uid)
  return (
    <fieldset
      data-slot="account-settings"
      aria-label="Account settings"
      className="settings-column animate-rise pb-(--form-foot)"
      disabled={saving}
    >
      <FormSections>
        <ProfileForm profile={profile} saving={saving} />
        <AgingForm />
        <LimitsForm renumbering={renumbering} />
      </FormSections>
    </fieldset>
  )
}

function agingFacts(user: SystemUser) {
  const parts = [
    user.disabled && "Account disabled",
    user.expiresOn && !user.disabled && `Account expires ${user.expiresOn}`,
    user.aging.maxDays !== undefined && `Password lasts ${plural(user.aging.maxDays, "day")}`,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(" · ") : "No expiry"
}

const profileOf = (user: SystemUser) => ({
  name: user.username,
  comment: user.comment,
  shell: user.shell,
  home: user.home,
  uid: String(user.uid),
  primary: user.primaryGroup ?? "",
})

function ProfileForm({
  profile,
  saving,
}: {
  profile: ReturnType<typeof useEdits<ReturnType<typeof profileOf>>>
  saving: boolean
}) {
  const router = useRouter()
  const { user, path, query, refresh, readOnly } = useAccount()
  const { edits, draft, changes, set, discard, settle } = profile
  const [moveHome, setMoveHome] = useState(true)
  const [busy, setBusy] = useState(false)
  const { data: groups } = usePoll(
    (signal) => get<SystemGroup[]>("/system-accounts/groups", undefined, signal),
    0,
    [],
  )
  const shells = Array.from(new Set([...user.shells, user.shell, NO_LOGIN]))
  // Said about what was typed here, never about what the host already holds.
  const errors = {
    name: edits.name && draft.name.trim() === "" ? "An account needs a name." : undefined,
    home: edits.home && draft.home.trim() === "" ? "An account needs a home." : undefined,
    uid:
      !edits.uid || validWhole(draft.uid, 0, 4294967294) ? undefined : "A whole number, 0 or more.",
  }

  const save = async () => {
    setBusy(true)
    try {
      const body = {
        ...(edits.name && { newName: draft.name }),
        ...(edits.comment && { comment: draft.comment }),
        ...(edits.shell && { shell: draft.shell }),
        ...(edits.home && { home: draft.home, moveHome }),
        ...(edits.uid && { uid: Number(draft.uid) }),
        ...(edits.primary && { primaryGroup: draft.primary }),
      }
      const updated = await patch<SystemUser>(path, body, { query })
      settle()
      notify.success("Saved")
      // A renamed account lives at another address, and its settings with it.
      if (updated.username !== user.username) {
        router.replace(`${accountHref(updated.username)}?tab=settings`)
      } else refresh()
      return true
    } catch (err) {
      notify.error("That was not saved", err)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingForm
      name="Profile"
      onSave={save}
      saveLast={Boolean(edits.name)}
      dirty={changes > 0}
      changes={changes}
      saving={busy}
      invalid={Object.values(errors).some(Boolean)}
      canEdit={!readOnly}
      onDiscard={() => {
        discard()
        setMoveHome(true)
      }}
      applies="immediately"
    >
      <SettingSection
        title="Profile"
        className="@container/profile"
        state={
          <span className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className="inline-flex items-center gap-1.5 font-id">
              <ShellGlyph shell={user.shell} />
              {user.shell}
            </span>
            <span className="text-faint">·</span>
            <span className="font-id">{user.primaryGroup ?? `gid ${user.gid}`}</span>
          </span>
        }
        status={settingStatus({ dirty: changes > 0 })}
      >
        <FieldRow>
          <Field
            label="Username"
            htmlFor="profile-name"
            info="Its private group and crontab move with it."
            error={errors.name}
          >
            <Input
              id="profile-name"
              className="font-id"
              autoComplete="off"
              value={draft.name}
              disabled={readOnly || user.protected}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Full name" htmlFor="profile-comment">
            <Input
              id="profile-comment"
              value={draft.comment}
              disabled={readOnly}
              onChange={(e) => set({ comment: e.target.value })}
            />
          </Field>
        </FieldRow>
        <FieldRow>
          <Field label="Shell" htmlFor="profile-shell" className="@max-3xs/profile:compact-toolbar">
            <Select
              value={draft.shell}
              onValueChange={(shell) => set({ shell })}
              disabled={readOnly || saving}
              id="profile-shell"
              className="w-full font-id @max-3xs/profile:h-auto! @max-3xs/profile:min-h-11"
            >
              {shells.map((option) => (
                <SelectItem key={option} value={option} className="font-id">
                  <span className="inline-flex items-center gap-1.5 @max-3xs/profile:wrap-anywhere @max-3xs/profile:whitespace-normal">
                    <ShellGlyph shell={option} />
                    {option}
                  </span>
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field label="Main group" htmlFor="profile-primary">
            <Select
              value={draft.primary}
              onValueChange={(primary) => set({ primary })}
              disabled={readOnly || user.protected || saving}
              id="profile-primary"
              className="w-full font-id"
            >
              {(groups ?? []).map((group) => (
                <SelectItem key={group.name} value={group.name} className="font-id">
                  {group.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </FieldRow>
        <FieldRow>
          <Field label="Home" htmlFor="profile-home" error={errors.home}>
            <Input
              id="profile-home"
              className="font-id"
              value={draft.home}
              disabled={readOnly || user.protected}
              onChange={(e) => set({ home: e.target.value })}
            />
          </Field>
          <Field
            label="Account number"
            htmlFor="profile-uid"
            info="Files outside the home keep the old number."
            error={errors.uid}
          >
            <Input
              id="profile-uid"
              type="number"
              min={0}
              className="numeric"
              value={draft.uid}
              disabled={readOnly || user.protected}
              onChange={(e) => set({ uid: e.target.value })}
            />
          </Field>
        </FieldRow>
        {edits.home && (
          <OptionRow
            title="Move the files too"
            hint="Otherwise the old directory stays where it is and the new one starts empty."
            checked={moveHome}
            onCheckedChange={setMoveHome}
            disabled={readOnly || saving}
          />
        )}
      </SettingSection>
    </SettingForm>
  )
}

const DISABLED_SINCE =
  "The account was disabled since this page read it. Enable it before you give it a date."

function dayValue(value: number | undefined) {
  return value === undefined ? "" : String(value)
}

const rulesOf = (user: SystemUser) => ({
  expires: user.disabled ? "" : (user.expiresOn ?? ""),
  maxDays: dayValue(user.aging.maxDays),
  minDays: dayValue(user.aging.minDays),
  warnDays: dayValue(user.aging.warnDays),
  inactiveDays: dayValue(user.aging.inactiveDays),
})

function AgingForm() {
  const { user, asked, path, query, refresh, fresh, readOnly } = useAccount()
  const { edits, draft, changes, set, discard, settle } = useEdits(rulesOf(user), asked)
  const [busy, setBusy] = useState(false)
  const errors = {
    maxDays: validDays(draft.maxDays, 1) ? undefined : "A whole number of days from 1, or empty.",
    minDays: validDays(draft.minDays) ? undefined : "A whole number of days, or empty.",
    warnDays: validDays(draft.warnDays) ? undefined : "A whole number of days, or empty.",
    inactiveDays: validDays(draft.inactiveDays) ? undefined : "A whole number of days, or empty.",
  }

  // chage's own spelling of "no rule" is -1; an empty box says the same thing.
  const days = (value: string) => (value.trim() === "" ? -1 : Number(value))
  const save = async () => {
    setBusy(true)
    try {
      // The rules are written together, so those nobody typed in go as they are now.
      const now = await fresh()
      const rules = { ...rulesOf(now), ...typed(edits) }
      if (edits.expires && now.disabled) {
        refresh()
        throw new Error(DISABLED_SINCE)
      }
      await patch(
        path,
        {
          // The date goes only where it was typed. An empty one is also how a
          // disabled account is enabled, which saving a password rule must not do.
          ...(edits.expires && { expiresOn: rules.expires }),
          aging: {
            maxDays: days(rules.maxDays),
            minDays: Math.max(days(rules.minDays), 0),
            warnDays: Math.max(days(rules.warnDays), 0),
            inactiveDays: days(rules.inactiveDays),
          },
        },
        { query },
      )
      settle()
      notify.success("Saved")
      refresh()
      return true
    } catch (err) {
      notify.error("That was not saved", err)
      return false
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingForm
      name="Password rules"
      onSave={save}
      dirty={changes > 0}
      changes={changes}
      saving={busy}
      invalid={Object.values(errors).some(Boolean)}
      canEdit={!readOnly}
      onDiscard={discard}
      applies="immediately"
    >
      <SettingSection
        title="Password rules and expiry"
        state={<span className="numeric">{agingFacts(user)}</span>}
        status={settingStatus({ dirty: changes > 0 })}
      >
        <FieldRow>
          <Field
            label="Account expires"
            htmlFor="aging-expires"
            info={
              user.disabled
                ? "The account is disabled, which the host keeps as a date already passed. Enable it to give it a date of its own."
                : "Every way in closes on this date."
            }
          >
            <Input
              id="aging-expires"
              type="date"
              value={draft.expires}
              disabled={readOnly || (user.disabled && !edits.expires)}
              onChange={(e) => set({ expires: e.target.value })}
            />
          </Field>
          <Field
            label="Password lasts"
            htmlFor="aging-max"
            info="Empty is forever."
            trailing={<Unit>days</Unit>}
            error={errors.maxDays}
          >
            <Input
              id="aging-max"
              type="number"
              min={1}
              className="numeric"
              placeholder="Forever"
              value={draft.maxDays}
              disabled={readOnly}
              onChange={(e) => set({ maxDays: e.target.value })}
            />
          </Field>
        </FieldRow>
        <FieldRow columns={3}>
          <Field
            label="Warn before it expires"
            htmlFor="aging-warn"
            trailing={<Unit>days</Unit>}
            error={errors.warnDays}
          >
            <Input
              id="aging-warn"
              type="number"
              min={0}
              className="numeric"
              value={draft.warnDays}
              disabled={readOnly}
              onChange={(e) => set({ warnDays: e.target.value })}
            />
          </Field>
          <Field
            label="Keep at least"
            htmlFor="aging-min"
            info="How long before a new password can be changed again."
            trailing={<Unit>days</Unit>}
            error={errors.minDays}
          >
            <Input
              id="aging-min"
              type="number"
              min={0}
              className="numeric"
              value={draft.minDays}
              disabled={readOnly}
              onChange={(e) => set({ minDays: e.target.value })}
            />
          </Field>
          <Field
            label="Grace after expiry"
            htmlFor="aging-inactive"
            info="How long it can still sign in to change an expired password. Empty is no limit."
            trailing={<Unit>days</Unit>}
            error={errors.inactiveDays}
          >
            <Input
              id="aging-inactive"
              type="number"
              min={0}
              className="numeric"
              value={draft.inactiveDays}
              disabled={readOnly}
              onChange={(e) => set({ inactiveDays: e.target.value })}
            />
          </Field>
        </FieldRow>
      </SettingSection>
    </SettingForm>
  )
}

const GB = 1024 ** 3

function limitFacts(limits: AccountLimits) {
  const parts = [
    limits.cpuPercent > 0 && `${limits.cpuPercent}% of a core`,
    limits.memoryBytes > 0 && bytes(limits.memoryBytes),
    limits.tasks > 0 && plural(limits.tasks, "process", "processes"),
    limits.quota && limits.quota.hardBytes > 0 && `${bytes(limits.quota.hardBytes)} of disk`,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(" · ") : "No limits"
}

const inGB = (value: number | undefined) => (value ? String(value / GB) : "")
const inBytes = (value: string) => Math.round((Number(value) || 0) * GB)

const limitsOf = (limits: AccountLimits) => ({
  cpu: limits.cpuPercent ? String(limits.cpuPercent) : "",
  memory: inGB(limits.memoryBytes),
  tasks: limits.tasks ? String(limits.tasks) : "",
  soft: inGB(limits.quota?.softBytes),
  hard: inGB(limits.quota?.hardBytes),
})

/** What the form is as high as until its limits are read. */
const UNREAD: AccountLimits = { cpuPercent: 0, memoryBytes: 0, tasks: 0, systemd: true }

function LimitsForm({ renumbering }: { renumbering: boolean }) {
  const { path, query, user, readOnly } = useAccount()
  const poll = usePoll((signal) => get<AccountLimits>(`${path}/limits`, undefined, signal), 0, [
    path,
    user.uid,
  ])
  const limits = poll.data ?? UNREAD
  const { edits, draft, changes, set, discard, settle } = useEdits(limitsOf(limits), poll.asked)
  const [busy, setBusy] = useState(false)
  const errors = {
    cpu: validLimit(draft.cpu, 5) ? undefined : "A whole number from 5, or empty.",
    memory: validLimit(draft.memory, 0, false) ? undefined : "A number of GB, or empty.",
    tasks: validLimit(draft.tasks, 16) ? undefined : "A whole number from 16, or empty.",
    soft: validLimit(draft.soft, 0, false) ? undefined : "A number of GB, or empty.",
    hard: validLimit(draft.hard, 0, false) ? undefined : "A number of GB, or empty.",
  }
  const nothing = !limits.systemd && !limits.quota
  const offered = !user.protected && !nothing

  const save = async () => {
    setBusy(true)
    try {
      // They are written together, so those nobody typed in go as they are now.
      const now = await poll.fresh()
      const wanted = { ...limitsOf(now), ...typed(edits) }
      await put(
        `${path}/limits`,
        {
          cpuPercent: Number(wanted.cpu) || 0,
          memoryBytes: inBytes(wanted.memory),
          tasks: Number(wanted.tasks) || 0,
          ...(now.quota && { softBytes: inBytes(wanted.soft), hardBytes: inBytes(wanted.hard) }),
        },
        { query },
      )
      settle()
      poll.refresh()
      notify.success("Limits saved")
      return true
    } catch (err) {
      notify.error("The limits were not saved", err)
      return false
    } finally {
      setBusy(false)
    }
  }
  const fields = (
    <>
      {user.protected && (
        <FormNote>The system depends on this account, so it keeps what it has.</FormNote>
      )}
      {!user.protected && nothing && (
        <FormNote>
          This host has neither systemd nor disk quotas, so nothing here can be limited.
        </FormNote>
      )}
      {offered && limits.systemd && (
        <FieldRow columns={3}>
          <Field
            label="CPU"
            htmlFor="limit-cpu"
            info="Percent of one core: 200 is two cores. Empty is no limit."
            trailing={<Unit>%</Unit>}
            error={errors.cpu}
          >
            <Input
              id="limit-cpu"
              type="number"
              min={5}
              className="numeric"
              placeholder="No limit"
              value={draft.cpu}
              disabled={readOnly}
              onChange={(e) => set({ cpu: e.target.value })}
            />
          </Field>
          <Field
            label="Memory"
            htmlFor="limit-memory"
            trailing={<Unit>GB</Unit>}
            error={errors.memory}
          >
            <Input
              id="limit-memory"
              type="number"
              min={0}
              step="0.5"
              className="numeric"
              placeholder="No limit"
              value={draft.memory}
              disabled={readOnly}
              onChange={(e) => set({ memory: e.target.value })}
            />
          </Field>
          <Field label="Processes" htmlFor="limit-tasks" error={errors.tasks}>
            <Input
              id="limit-tasks"
              type="number"
              min={16}
              className="numeric"
              placeholder="No limit"
              value={draft.tasks}
              disabled={readOnly}
              onChange={(e) => set({ tasks: e.target.value })}
            />
          </Field>
        </FieldRow>
      )}
      {offered && limits.quota && (
        <FieldRow>
          <Field
            label="Disk warning"
            htmlFor="limit-soft"
            info={`On ${limits.quota.mount}. It uses ${bytes(limits.quota.usedBytes)} now.`}
            trailing={<Unit>GB</Unit>}
            error={errors.soft}
          >
            <Input
              id="limit-soft"
              type="number"
              min={0}
              className="numeric"
              placeholder="No warning"
              value={draft.soft}
              disabled={readOnly}
              onChange={(e) => set({ soft: e.target.value })}
            />
          </Field>
          <Field
            label="Disk limit"
            htmlFor="limit-hard"
            info="Writes past this fail."
            trailing={<Unit>GB</Unit>}
            error={errors.hard}
          >
            <Input
              id="limit-hard"
              type="number"
              min={0}
              className="numeric"
              placeholder="No limit"
              value={draft.hard}
              disabled={readOnly}
              onChange={(e) => set({ hard: e.target.value })}
            />
          </Field>
        </FieldRow>
      )}
    </>
  )
  const state = offered ? <span className="numeric">{limitFacts(limits)}</span> : undefined
  if (!poll.data)
    return (
      <SettingUnread title="Limits" what="the account's limits" read={poll} state={state}>
        {fields}
      </SettingUnread>
    )
  return (
    <Answered by={poll}>
      <SettingForm
        name="Limits"
        onSave={save}
        held={
          renumbering && changes > 0 ? "Save the account number and limits separately" : undefined
        }
        dirty={changes > 0}
        changes={changes}
        saving={busy}
        invalid={Object.values(errors).some(Boolean)}
        canEdit={offered && !readOnly}
        onDiscard={discard}
        applies="immediately"
      >
        <SettingSection title="Limits" state={state} status={settingStatus({ dirty: changes > 0 })}>
          {fields}
        </SettingSection>
      </SettingForm>
    </Answered>
  )
}
