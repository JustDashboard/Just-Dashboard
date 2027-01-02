"use client"

import { useState } from "react"
import { Pencil, Shield, ShieldCheck, Trash } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { Explain } from "@/components/explain"
import { Segments } from "@/components/segments"
import { Disclosure, Field, FormNote, OptionRow } from "@/components/form"
import { Modal } from "@/components/modal"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { AccountActions } from "@/components/system-users/form-parts"
import { Section } from "@/components/section"
import { ProductLogo } from "@/components/product-logo"
import { Row, RowList } from "@/components/row-list"
import { SearchInput } from "@/components/search-input"
import { ACCESS_ROW, useAccount } from "@/components/system-users/account-page"
import { groupGrant, sudoScope } from "@/components/system-users/access"
import { GroupWord, groupProduct } from "@/components/system-users/marks"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useReadSession } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { answers } from "@/lib/answers"
import { del, get, patch, put } from "@/lib/api"
import { reapply } from "@/lib/current-row"
import { writes } from "@/lib/in-turn"
import { notify } from "@/lib/toast"
import type {
  AccountSudo,
  RootRoute,
  SudoLevel,
  SudoRule,
  SystemGroup,
  SystemUser,
} from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * How far the account can reach, read from sudo's own files rather than guessed
 * from a group's name, and the groups that decide it. They are one panel because
 * they are one question: `sudo` and `docker` are memberships and root access at
 * once, and an operator changing one is changing the other.
 */
export function RootPanel() {
  const session = useReadSession()
  const { user, path, readOnly, refresh, query, fresh, answered } = useAccount()
  const { confirm, dialog } = useConfirm()
  const [editingGroups, setEditingGroups] = useState(false)
  const [saving, setSaving] = useState<"commands" | "level">()
  const [review, setReview] = useState<{ asked?: number }>()
  const sudo = usePoll(
    (signal) => get<AccountSudo>(`${path}/sudo`, undefined, signal),
    0,
    [path, user.uid, user.groups.join(",")],
    // The level and its commands are written together, from what stands here.
    { remember: false },
  )
  const { data } = sudo
  const scope = data && sudoScope(user, data)
  const waiting = !answered || sudo.loading || !!sudo.error || !!saving
  const disabled = waiting || !!review
  const changed = () => {
    sudo.refresh()
    refresh()
  }
  const leaveGroup = (group: string) =>
    confirm({
      title: `Take ${user.username} out of ${group}`,
      confirmLabel: "Leave group",
      description: <p>It stops working at the next sign-in, not the current one.</p>,
      action: async () => {
        // The host is given the whole list, so it is the list of now that goes back without one:
        // a group the account was taken out of meanwhile must not come back with it.
        const kept = supplementary(await fresh()).filter((g) => g !== group)
        await patch(path, { groups: kept }, { query })
        changed()
      },
    })

  const removeRule = (rule: SudoRule) =>
    confirm({
      title: "Remove this sudo rule",
      confirmLabel: "Remove",
      description: (
        <p>
          Rewrites <span className="font-id">{rule.file}</span> without it. sudo checks the file
          before it takes effect, and the old one comes back if the check fails.
        </p>
      ),
      action: async (typed) => {
        await del(`${path}/sudo/rules`, { confirm: typed, query: { ...query, id: rule.id } })
        changed()
      },
    })

  const setLevel = async (level: SudoLevel, commands?: string[]) => {
    if (disabled || !data) return false
    setSaving(commands ? "commands" : "level")
    try {
      // Check even a just-read rule. Taking the commands from a grant that has since been
      // removed would turn a password change on a limited rule into unrestricted access.
      const [account, current] = await writes.inTurn(
        [path],
        (signal) =>
          Promise.all([
            get<SystemUser>(path, undefined, signal),
            get<AccountSudo>(`${path}/sudo`, undefined, signal),
          ]),
        { session, mark: answers.mark },
      )
      if (sudoScope(account, current) !== scope) {
        setReview({ asked: sudo.asked })
        changed()
        throw new Error("The account or its sudo rule changed. Review it before trying again.")
      }
      await put(`${path}/sudo`, { level, commands: commands ?? data.managed.commands }, { query })
      notify.success(level === "none" ? "This account's own rule was removed" : "sudo rule written")
      changed()
      return true
    } catch (err) {
      notify.error("sudo was not changed", err)
      return false
    } finally {
      setSaving(undefined)
    }
  }

  const rules = data?.rules ?? []
  const ruleOf = (route: RootRoute) => rules.find((rule) => rule.id === route.ruleId)
  const isRoot = user.uid === 0

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Section label="Root access" title="Root access" grouped>
        {user.rootRoutes.length === 0 ? (
          <p className="px-5 py-3.5 text-body text-muted-foreground">
            None. This account cannot become root.
          </p>
        ) : (
          <RowList className="@container/access animate-rise">
            {user.rootRoutes.map((route, index) => (
              <RootRouteRow
                key={route.ruleId ?? route.via ?? index}
                route={route}
                rule={ruleOf(route)}
                readOnly={readOnly}
                onLeave={leaveGroup}
                onRemove={removeRule}
              />
            ))}
          </RowList>
        )}
        {!isRoot && !readOnly && sudo.error && (
          <ErrorState what="the sudo rule" error={sudo.error} onRetry={sudo.refresh} />
        )}
        {!isRoot && !readOnly && data && scope && (
          <div className="space-y-3 px-5 pt-2 pb-5">
            {review && (
              <div className="space-y-2">
                <FormNote tone="warning" role="status">
                  The account or its sudo rule changed. Review the current rule before continuing.
                  {data.managed.level === "none" &&
                    " Either password choice now grants every command."}
                </FormNote>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={waiting || sudo.asked === review.asked}
                  onClick={() => setReview(undefined)}
                >
                  I have read it
                </Button>
              </div>
            )}
            <Field label="This account's own rule">
              <Segments
                activation="manual"
                label="This account's own sudo rule"
                scrollable
                disabled={disabled}
                value={data.managed.level}
                onChange={(level) => void setLevel(level)}
                options={[
                  { value: "none", label: "None" },
                  { value: "password", label: "Asks for password" },
                  { value: "nopassword", label: "No password" },
                ]}
              />
            </Field>
            {data.managed.level !== "none" && (
              <CommandsFold
                scope={scope}
                commands={data.managed.commands}
                disabled={disabled}
                pending={saving === "commands"}
                onSave={(commands) => setLevel(data.managed.level, commands)}
              />
            )}
          </div>
        )}
      </Section>

      <Section
        label="Groups"
        title="Groups"
        actions={
          !readOnly && (
            <Button size="xs" variant="outline" onClick={() => setEditingGroups(true)}>
              <Pencil className="size-3" />
              Edit
            </Button>
          )
        }
        grouped
      >
        <p className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 px-5 py-3.5 text-body">
          {user.groups.map((group) => (
            <span
              key={group}
              className={cn(
                "inline-flex items-center",
                group === user.primaryGroup && "text-muted-foreground",
              )}
              title={group === user.primaryGroup ? "Main group" : groupGrant(group)}
            >
              <GroupWord
                name={group}
                sudo={user.rootRoutes.some((r) => r.kind === "sudo" && r.via === group)}
              />
            </span>
          ))}
        </p>
      </Section>
      {editingGroups && answered && (
        <GroupsDialog onClose={() => setEditingGroups(false)} onChanged={changed} />
      )}
      {dialog}
    </div>
  )
}

function routeWords(route: RootRoute, rule?: SudoRule): { title: string; ink: string } {
  if (route.kind === "uid0") return { title: "This account is root", ink: "text-destructive" }
  if (route.kind === "group") return { title: `Through ${route.via ?? ""}`, ink: "text-warning" }
  if (route.limited) {
    return { title: `Only ${rule?.commands.join(", ") ?? "some commands"}`, ink: "" }
  }
  if (!route.usable) {
    return { title: "Would be root, but has no password", ink: "text-muted-foreground" }
  }
  if (route.noPassword)
    return { title: "Anything as root, no password asked", ink: "text-destructive" }
  return { title: "Anything as root, asks for its password", ink: "text-warning" }
}

function RootRouteRow({
  route,
  rule,
  readOnly,
  onLeave,
  onRemove,
}: {
  route: RootRoute
  rule?: SudoRule
  readOnly: boolean
  onLeave: (group: string) => void
  onRemove: (rule: SudoRule) => void
}) {
  const { title, ink } = routeWords(route, rule)
  const { kind, via } = route
  const detail =
    kind === "uid0" ? (
      "It can do anything, and nothing here can take that away."
    ) : kind === "group" ? (
      groupGrant(via ?? "")
    ) : (
      <>
        {via && `Through ${via} · `}
        <span className="font-id">{route.file}</span>
      </>
    )
  const fixed = readOnly || kind === "uid0" || (kind === "sudo" && rule?.managed)
  return (
    <Row
      className={ACCESS_ROW}
      leading={
        <ProductLogo
          id={kind === "group" ? groupProduct(via ?? "") : undefined}
          size="sm"
          fallback={kind === "uid0" ? Shield : ShieldCheck}
        />
      }
      title={
        detail ? (
          <Explain
            face="term"
            label={title}
            className={cn("block max-w-full text-left decoration-muted-foreground", ink)}
            align="start"
            entry={{ title, body: detail }}
          >
            <span className="block truncate @max-3xs/access:wrap-anywhere @max-3xs/access:whitespace-normal">
              {title}
            </span>
          </Explain>
        ) : (
          <span className={ink}>{title}</span>
        )
      }
      subtitle={detail}
      trailing={
        fixed ? undefined : via ? (
          <Button size="xs" variant="outline" onClick={() => onLeave(via)}>
            Leave group
          </Button>
        ) : (
          kind === "sudo" &&
          rule && (
            <Button size="xs" variant="danger" onClick={() => onRemove(rule)}>
              <Trash className="size-3" />
              Remove
            </Button>
          )
        )
      }
    />
  )
}

function CommandsFold({
  scope,
  commands,
  disabled,
  pending,
  onSave,
}: {
  scope: string
  commands: string[]
  disabled: boolean
  pending: boolean
  onSave: (commands: string[]) => Promise<boolean>
}) {
  const [edit, setEdit] = useState<{ scope: string; text: string }>()
  const changed = !!edit && edit.scope !== scope
  const text = edit?.text ?? commands.join("\n")
  const list = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  return (
    <Disclosure
      quiet
      summary="Only these commands"
      facts={commands.length > 0 ? `${commands.length} named` : "Everything"}
    >
      <div className="space-y-2 pt-2">
        {changed && (
          <FormNote tone="warning" role="status">
            The sudo rule changed. It now allows {commands.join(", ") || "every command"}.
          </FormNote>
        )}
        <Textarea
          value={text}
          disabled={disabled || changed}
          onChange={(e) => setEdit({ scope, text: e.target.value })}
          rows={3}
          className="font-mono text-xs"
          placeholder="/usr/bin/systemctl restart nginx"
        />
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || changed}
          pending={pending}
          onClick={async () => {
            if (await onSave(list)) setEdit(undefined)
          }}
        >
          Save
        </Button>
        {changed && (
          <Button size="xs" variant="outline" onClick={() => setEdit(undefined)}>
            Use current commands
          </Button>
        )}
      </div>
    </Disclosure>
  )
}

/** What an account belongs to beside its own group: what `usermod --groups` replaces. */
const supplementary = ({ groups, primaryGroup }: Pick<SystemUser, "groups" | "primaryGroup">) =>
  groups.filter((group) => group !== primaryGroup)

function GroupsDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { user, path, query, fresh } = useAccount()
  const [before] = useState(() => supplementary(user))
  const [chosen, setChosen] = useState(before)
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(false)
  const { data, loading, error, refresh } = usePoll(
    (signal) => get<SystemGroup[]>("/system-accounts/groups", undefined, signal),
    0,
    [],
  )
  // What hands over power first: those are the memberships somebody came here to
  // decide, and an alphabetical list puts `adm` above them and `sudo` on page two.
  const rank = (g: SystemGroup) =>
    g.sudoRules.length > 0 || g.rootEquivalent ? 0 : !g.system ? 1 : groupGrant(g.name) ? 2 : 3
  const groups = (data ?? [])
    .filter((g) => g.name !== user.primaryGroup && g.name.includes(search.trim().toLowerCase()))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))

  const save = async () => {
    if (busy || !data) return
    setBusy(true)
    try {
      const now = supplementary(await fresh())
      await patch(path, { groups: reapply(before, chosen, now) }, { query })
      notify.success("Groups saved")
      onChanged()
      onClose()
    } catch (err) {
      notify.error("The groups were not changed", err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Groups for ${user.username}`}
      footer={
        <AccountActions busy={busy} onCancel={onClose} onSubmit={save} disabled={!data}>
          Save
        </AccountActions>
      }
    >
      <div className="grid gap-2">
        <SearchInput
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label="Find a group"
          clearable
          clearLabel="Clear the group filter"
          stopEscape
          placeholder="Find a group"
        />
        {loading && !data && <LoadingRows rows={3} />}
        {error && !data && <ErrorState what="the groups" error={error} onRetry={refresh} />}
        {data && !groups.length && <EmptyNote>No other groups match.</EmptyNote>}
        <div className="max-h-96 overflow-y-auto">
          {groups.map((group) => (
            <OptionRow
              key={group.name}
              disabled={busy}
              title={<GroupWord name={group.name} sudo={group.sudoRules.length > 0} />}
              hint={
                group.sudoRules.length > 0
                  ? "Runs commands as root through sudo"
                  : groupGrant(group.name)
              }
              checked={chosen.includes(group.name)}
              onCheckedChange={(on) =>
                setChosen((now) =>
                  on ? [...now, group.name] : now.filter((name) => name !== group.name),
                )
              }
            />
          ))}
        </div>
      </div>
    </Modal>
  )
}
