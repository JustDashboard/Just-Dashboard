"use client"

import { useRef, useState } from "react"
import { Fact } from "@/components/fact-line"
import { Fingerprint, Pencil, Trash, UserPlus, Users } from "@/components/icons"
import { del, errorMessage, get, patch, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { plural, relativeTime } from "@/lib/format"
import type { DashboardUser, Role } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow, FormNote } from "@/components/form"
import { DimActions } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Select, SelectItem } from "@/components/ui/select"
import { VerbMenu, type Verb } from "@/components/verbs"
import { ROLE_SUMMARY } from "@/components/account/capabilities"
import { ROLE_HUE, ROLE_MARK, ROLE_NAME } from "@/components/account/role"
import {
  ROLES,
  inUserScope,
  neverSignedIn,
  peopleVerdict,
  type UserScope,
} from "@/components/account/access"
import { IdentityHeader } from "@/components/identity-header"
import { ChipStrip } from "@/components/chips"
import { FilterChoices } from "@/components/filter-choices"
import { useBelow } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"
import { RoleChoice } from "@/components/account/role-choice"
import { UserAvatar, displayNameOf } from "@/components/user-avatar"
import { useAccountColumns } from "./use-account-columns"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

export function useDashboardUsers(enabled = true) {
  return usePoll(
    (signal) => get<DashboardUser[]>("/dashboard-users/", undefined, signal),
    30000,
    [],
    { enabled },
  )
}

/**
 * The role, changed where it is read. Each option carries the sentence the
 * new-user form shows for it: this is where a role is handed to an account
 * that already exists, at one press, and the word alone let "limited" read as
 * less than root.
 */
function RolePicker({
  label,
  value,
  onChange,
}: {
  label: string
  value: Role
  onChange: (role: Role) => void
}) {
  const Mark = ROLE_MARK[value]
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v as Role)}
      size="sm"
      className="w-full max-w-44 text-xs *:data-[slot=select-value]:grow *:data-[slot=select-value]:text-start max-sm:gap-1 max-sm:has-[>svg]:px-2 @max-3xs/choice:gap-1 @max-3xs/choice:has-[>svg]:px-1.5 @max-3xs/choice:*:data-[slot=select-value]:text-xs @5xl/choice:w-38 @5xl/choice:pointer-coarse:w-44"
      aria-label={label}
      leading={
        <Mark
          aria-hidden
          className="size-3.5 @max-3xs/choice:hidden"
          style={{ color: ROLE_HUE[value] }}
        />
      }
      contentClassName="w-72"
    >
      {ROLES.map((r) => (
        <SelectItem key={r} value={r} hint={ROLE_SUMMARY[r]}>
          {ROLE_NAME[r]}
        </SelectItem>
      ))}
    </Select>
  )
}

/**
 * One account, as the person it is: their picture (or their initials in
 * their own hue), their name, and the three readings an administrator
 * compares down the list — what they may do, whether a code guards them, and
 * when they were last here. The role and whether they can sign in are
 * changed where they are read; the card opens the account's editor, and the
 * rarer verbs are in its menu.
 *
 * A card rather than a table row because each one is a destination — the
 * editor — and the Docker lists and the backup jobs draw theirs the same way
 * (§12, §16). With 64rem the readings sit beside the name. In a narrower list
 * they use the full width below it.
 */
function UserCard({
  wide,
  user,
  me,
  require2fa,
  onEdit,
  onUpdate,
  verbs,
}: {
  wide: boolean
  user: DashboardUser
  me: boolean
  require2fa: boolean
  onEdit: () => void
  onUpdate: (body: Record<string, unknown>) => void
  verbs: Verb[]
}) {
  const name = displayNameOf(user)
  const access = (
    // Role options live in a portal. Keep their events out of the account editor.
    <span
      role="presentation"
      className="min-w-0 flex-1 @5xl/choice:flex-none"
      onClick={(event) => event.stopPropagation()}
    >
      <RolePicker
        label={`Role of ${name}`}
        value={user.role}
        onChange={(role) => onUpdate({ role })}
      />
    </span>
  )
  const signIn = (
    <label
      className="inline-flex min-h-11 shrink-0 items-center gap-2 text-hint text-muted-foreground max-sm:gap-1.5 @max-3xs/choice:justify-between"
      htmlFor={`account-sign-in-${user.id}`}
    >
      <span aria-hidden>Sign-in</span>
      <Switch
        id={`account-sign-in-${user.id}`}
        checked={!user.disabled}
        disabled={me}
        aria-label={`${name} can sign in`}
        onCheckedChange={(v) => onUpdate({ disabled: !v })}
      />
    </label>
  )
  const security = (
    <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 @5xl/choice:gap-x-5">
      <span className="flex @5xl/choice:w-38">
        <Status
          className="@max-3xs/choice:whitespace-normal"
          tone={user.totpEnabled ? "running" : user.role === "admin" ? "warning" : "notice"}
          label={
            user.totpEnabled ? "two-factor on" : require2fa ? "enrolment required" : "password only"
          }
        />
      </span>
      <span className="text-hint text-muted-foreground @5xl/choice:w-38">
        {neverSignedIn(user) ? "never signed in" : `signed in ${relativeTime(user.lastLoginAt)}`}
      </span>
    </span>
  )

  return (
    <ChoiceRow
      verb={`Edit ${name}`}
      onSelect={onEdit}
      leading={<UserAvatar user={user} scope="admin" size="md" />}
      wrapTitle={!wide}
      title={
        <span className="inline-flex max-w-full min-w-0 items-center gap-2 @max-3xs/choice:flex-wrap">
          {/* An account that cannot sign in is said in words on the line
              under it and set in the faint ink here — not faded, which took
              its readings under 4.5:1. */}
          <span
            className={cn(
              "min-w-0",
              wide ? "truncate" : "text-balance",
              user.disabled && "text-faint",
            )}
          >
            {name}
          </span>
          {me && <Tag>you</Tag>}
        </span>
      }
      description={
        <>
          <span className="wrap-anywhere whitespace-normal">
            @{user.username}
            {user.disabled && " · cannot sign in"}
            {user.mustChangePassword && " · Must reset password"}
          </span>
        </>
      }
      trailing={
        wide && (
          <span className="flex items-center gap-5">
            {access}
            {security}
            {signIn}
          </span>
        )
      }
      actions={
        <DimActions>
          <VerbMenu verbs={verbs} label={`More actions for ${name}`} />
        </DimActions>
      }
    >
      {!wide && (
        <>
          {security}
          <div className="flex min-w-0 items-center justify-between gap-2 @max-3xs/choice:flex-col @max-3xs/choice:items-stretch @max-3xs/choice:gap-1">
            {access}
            {signIn}
          </div>
        </>
      )}
    </ChoiceRow>
  )
}

/** The chips over the cards, each a narrowing and the tone its count takes while it is not zero. */
const SCOPES: { key: UserScope; label: string; warn?: boolean }[] = [
  { key: "admin", label: "Administrators" },
  { key: "limited", label: "Limited" },
  { key: "readonly", label: "Read-only" },
  { key: "bare", label: "Password only", warn: true },
  { key: "never", label: "Never signed in" },
  { key: "disabled", label: "Disabled" },
]

/** Keep the accounts with the most urgent sign-in risk one press away. */
function PeopleIdentity({
  users,
  require2fa,
  onScope,
  action,
}: {
  users: DashboardUser[]
  require2fa: boolean
  onScope: (scope: UserScope) => void
  action: React.ReactNode
}) {
  const active = users.filter((u) => !u.disabled)
  const admins = active.filter((u) => u.role === "admin")
  const latest = users
    .filter((u) => !neverSignedIn(u))
    .sort((a, b) => (b.lastLoginAt ?? "").localeCompare(a.lastLoginAt ?? ""))[0]
  const verdict = peopleVerdict(users, require2fa)
  const missing = verdict.admins || verdict.bare
  const group = plural(missing, verdict.admins ? "administrator" : "account")
  const shortGroup = plural(missing, verdict.admins ? "admin" : "user")
  const warning = `${group} ${require2fa ? "must enrol before signing in" : "on a password alone"}`
  const shortWarning = require2fa
    ? `${shortGroup} ${missing === 1 ? "needs" : "need"} 2FA`
    : `${shortGroup} without 2FA`
  return (
    <IdentityHeader
      fallback={Users}
      title="Dashboard users"
      command={action}
      facts={
        <>
          <Fact>
            {verdict.bare > 0 ? (
              <button
                type="button"
                title={warning}
                onClick={() => onScope("bare")}
                className="hit-area inline-flex items-center rounded-sm align-top focus-ring"
                aria-label={
                  require2fa
                    ? `Only accounts requiring enrollment, ${warning}`
                    : `Only the accounts a password alone opens, ${warning}`
                }
              >
                <Status
                  tone={verdict.tone}
                  label={
                    <>
                      <span className="@max-3xs/identity:hidden">{warning}</span>
                      <span className="hidden @max-3xs/identity:inline">{shortWarning}</span>
                    </>
                  }
                />
              </button>
            ) : (
              <Status
                verdict="ok"
                label={
                  <>
                    <span className="@max-3xs/identity:hidden">
                      every enabled account asks for a code
                    </span>
                    <span className="hidden @max-3xs/identity:inline">All enabled use 2FA</span>
                  </>
                }
              />
            )}
          </Fact>
          <Fact>{plural(users.length, "account")}</Fact>
          <Fact>
            {require2fa
              ? plural(active.length, "enabled account")
              : active.length === users.length
                ? "all enabled"
                : `${active.length} can sign in`}
          </Fact>
          <Fact>{plural(admins.length, "administrator")}</Fact>
          {latest && (
            <Fact>
              last sign-in {displayNameOf(latest)} {relativeTime(latest.lastLoginAt)}
            </Fact>
          )}
        </>
      }
    />
  )
}

/**
 * Every dashboard account, with the two things an admin changes daily — the
 * role and whether it can sign in — on each card, and everything rarer
 * behind the card's menu: a rename or password reset in the editor, a 2FA
 * reset, and deletion with ordinary confirmation.
 */
export function DashboardUsersView({ users }: { users: ReturnType<typeof useDashboardUsers> }) {
  const { status, refresh: refreshAuth } = useAuth()
  const require2fa = Boolean(status?.require2fa)
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useState<DashboardUser | null>(null)
  const phone = useBelow("sm")
  const [measure, wide] = useAccountColumns(64)
  const [scope, setScope] = useState<UserScope>("all")
  const list = useRef<HTMLDivElement>(null)
  const { data, error, loading, refresh } = users

  // A press on the verdict narrows the cards and brings them into view, as
  // it does on the System users page.
  const narrow = (next: UserScope) => {
    setScope(next)
    scrollIntoViewRespectingMotion(list.current)
  }

  const update = async (user: DashboardUser, body: Record<string, unknown>) => {
    try {
      await patch(`/dashboard-users/${user.id}`, body)
      notify.success(`${displayNameOf(user)} updated`)
      refresh()
      if (user.id === status?.user?.id) refreshAuth()
    } catch (err) {
      notify.error("Could not update", err)
    }
  }

  const verbsFor = (user: DashboardUser): Verb[] => {
    const me = user.id === status?.user?.id
    const name = displayNameOf(user)
    return [
      {
        key: "edit",
        label: "Edit",
        icon: Pencil,
        run: () => setEditing(user),
      },
      ...(user.totpEnabled
        ? [
            {
              key: "reset-totp",
              label: "Reset two-factor",
              icon: Fingerprint,
              run: () =>
                confirm({
                  title: "Reset two-factor",
                  confirmLabel: "Reset",
                  description: (
                    <p>
                      <b>{name}</b>{" "}
                      {require2fa
                        ? "must enrol an authenticator again before completing sign-in."
                        : "signs in with a password alone until they enrol an authenticator again."}{" "}
                      Do this when they have lost theirs and their recovery codes.
                    </p>
                  ),
                  action: async () => {
                    await post(`/dashboard-users/${user.id}/reset-totp`)
                    notify.success(`Two-factor reset for ${name}`)
                    refresh()
                  },
                }),
            },
          ]
        : []),
      ...(me
        ? []
        : [
            {
              key: "delete",
              label: "Delete",
              icon: Trash,
              danger: true,
              run: () =>
                confirm({
                  title: "Delete dashboard user",
                  confirmLabel: "Delete",
                  description: (
                    <p>
                      <b>{name}</b> loses access immediately, along with every session and API key
                      they hold.
                    </p>
                  ),
                  action: async (c) => {
                    await del(`/dashboard-users/${user.id}`, { confirm: c })
                    refresh()
                  },
                }),
            },
          ]),
    ]
  }

  if (loading && !data) return <LoadingRows rows={3} />
  if (error && !data) return <ErrorState error={error} onRetry={refresh} />
  if (!data) return null
  if (data.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No dashboard users"
        action={<CreateDashboardUserDialog onDone={refresh} />}
      />
    )
  }

  // Administrators first, then the rest by name: the accounts that can do
  // the most are the ones an administrator reads this list for.
  const ordered = [...data].sort(
    (a, b) =>
      ROLES.indexOf(a.role) - ROLES.indexOf(b.role) ||
      displayNameOf(a).localeCompare(displayNameOf(b)),
  )

  const shown = ordered.filter((u) => inUserScope(u, scope))
  const filters = (
    <ChipStrip role="group" aria-label="Show" bleed={false}>
      <FilterChoices<UserScope>
        value={scope}
        onChange={setScope}
        all={{ value: "all", label: "All" }}
        showAll
        options={SCOPES.map(({ key, label, warn }) => ({
          value: key,
          label: key === "bare" && require2fa ? "Enrollment required" : label,
          count: data.filter((u) => inUserScope(u, key)).length,
          warning: warn,
        })).filter((option) => option.count > 0 || option.value === scope)}
      />
    </ChipStrip>
  )

  return (
    <>
      <PeopleIdentity
        users={data}
        require2fa={require2fa}
        onScope={narrow}
        action={<CreateDashboardUserDialog onDone={refresh} />}
      />
      <Panel ref={list} className="scroll-mt-6">
        <PanelHeader
          title="Accounts"
          actions={phone ? filters : undefined}
          count={shown.length < data.length && `${shown.length} of ${data.length}`}
        />
        <PanelBody flush className="space-y-3">
          {!phone && filters}
          <ChoiceList ref={measure} className="animate-rise">
            {shown.map((user) => (
              <UserCard
                key={user.id}
                wide={wide}
                user={user}
                me={user.id === status?.user?.id}
                require2fa={require2fa}
                onEdit={() => setEditing(user)}
                onUpdate={(body) => update(user, body)}
                verbs={verbsFor(user)}
              />
            ))}
          </ChoiceList>
        </PanelBody>
      </Panel>
      {editing && (
        <EditUserDialog
          user={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            refresh()
            if (editing.id === status?.user?.id) refreshAuth()
          }}
        />
      )}
      {dialog}
    </>
  )
}

/** Display names are optional on creation only. A rename keeps past audit entries intact. */
function UserNames({
  editing = false,
  displayName,
  username,
  onName,
  onUsername,
}: {
  editing?: boolean
  displayName: string
  username: string
  onName: (name: string) => void
  onUsername: (username: string) => void
}) {
  const nameId = editing ? "edit-name" : "du-display"
  const usernameId = editing ? "edit-username" : "du-name"
  return (
    <FieldRow className={editing ? "sm:grid-cols-1" : "@max-md/overlay:sm:grid-cols-1"}>
      <Field
        label="Name"
        htmlFor={nameId}
        hint={editing ? undefined : "How they appear. Defaults to the username."}
      >
        <Input
          id={nameId}
          value={displayName}
          maxLength={64}
          onChange={(e) => onName(e.target.value)}
        />
      </Field>
      <Field
        label="Username"
        htmlFor={usernameId}
        hint={
          editing
            ? "What they sign in with. One word. Earlier audit entries keep the old name."
            : "What they sign in with. One word."
        }
      >
        <Input
          id={usernameId}
          value={username}
          maxLength={64}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => onUsername(e.target.value)}
        />
      </Field>
    </FieldRow>
  )
}

function EditUserDialog({
  user,
  onClose,
  onDone,
}: {
  user: DashboardUser
  onClose: () => void
  onDone: () => void
}) {
  const [displayName, setDisplayName] = useState(displayNameOf(user))
  const [username, setUsername] = useState(user.username)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()

  const save = async () => {
    if (busy) return
    setRefused(undefined)
    setBusy(true)
    try {
      const body: Record<string, string> = {}
      if (displayName.trim() !== displayNameOf(user)) body.displayName = displayName.trim()
      if (username.trim() !== user.username) body.username = username.trim()
      if (password) body.password = password
      if (Object.keys(body).length > 0) {
        await patch(`/dashboard-users/${user.id}`, body)
        notify.success(`${displayName.trim() || displayNameOf(user)} updated`, {
          description: password ? "Their sessions were signed out." : undefined,
        })
        onDone()
      }
      onClose()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      size="sm"
      title={<span className="min-w-0 wrap-anywhere">Edit {displayNameOf(user)}</span>}
      description="Rename the account or give it a new password."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={save}
            disabled={busy || !displayName.trim() || !username.trim()}
            pending={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <div className="flex min-w-0 items-center gap-3">
          <UserAvatar user={user} scope="admin" size="lg" />
          <div className="min-w-0">
            <p className="text-body font-medium wrap-anywhere">{displayNameOf(user)}</p>
            <p className="text-hint wrap-anywhere text-muted-foreground">
              @{user.username} · {ROLE_NAME[user.role]}
            </p>
          </div>
        </div>
        <UserNames
          editing
          displayName={displayName}
          username={username}
          onName={setDisplayName}
          onUsername={setUsername}
        />
        <Field
          label="New password"
          htmlFor="edit-password"
          hint="Leave blank to keep the current one. Setting it signs them out everywhere."
        >
          <Input
            id="edit-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {refused && (
          <Notice live="alert" tone="danger" title="Could not update">
            {refused}
          </Notice>
        )}
      </fieldset>
    </Modal>
  )
}

export function CreateDashboardUserDialog({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [displayName, setDisplayName] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [role, setRole] = useState<Role>("readonly")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()

  const close = () => {
    setOpen(false)
    setRefused(undefined)
    setDisplayName("")
    setUsername("")
    setPassword("")
    setRole("readonly")
  }

  const create = async () => {
    if (busy) return
    setRefused(undefined)
    setBusy(true)
    try {
      await post("/dashboard-users/", {
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        role,
      })
      notify.success(`Created ${displayName.trim() || username.trim()}`, {
        description: "They must choose their own password at first sign-in.",
      })
      close()
      onDone()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <UserPlus className="size-4" />
        New user
      </Button>
      <Modal
        open={open}
        onOpenChange={(o) => !o && !busy && close()}
        title="New dashboard user"
        description="An account for somebody else to sign in to this dashboard."
        footer={
          <>
            <Button variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button
              onClick={create}
              disabled={!username.trim() || !password || busy}
              pending={busy}
            >
              Create user
            </Button>
          </>
        }
      >
        {/* The parts stand in a box of their own. As the fieldset's own children,
            Chromium gives the cards of a choice no height when a part beside them
            comes or goes. */}
        <fieldset disabled={busy} className="min-w-0">
          <div className="min-w-0 space-y-5">
            <UserNames
              displayName={displayName}
              username={username}
              onName={setDisplayName}
              onUsername={setUsername}
            />
            <Field
              label="Temporary password"
              htmlFor="du-pw"
              hint="At least 12 characters, mixing three character classes. They replace it at first sign-in."
            >
              <Input
                id="du-pw"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <RoleChoice label="Role" value={role} onChange={setRole} />
            <FormNote>
              Whether they must also enrol an authenticator is decided by this install&apos;s
              two-factor policy, under Settings → Configuration.
            </FormNote>
            {refused && (
              <Notice live="alert" tone="danger" title="Could not create user">
                {refused}
              </Notice>
            )}
          </div>
        </fieldset>
      </Modal>
    </>
  )
}
