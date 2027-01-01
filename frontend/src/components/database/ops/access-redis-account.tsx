"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { INLINE_LINK } from "@/components/inline-link"
import { Fact } from "@/components/fact-line"
import { useConfirm } from "@/components/confirm-dialog"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { SettingForm, SettingSection } from "@/components/settings/setting-card"
import { FormSections } from "@/components/form"
import { Trash } from "@/components/icons"
import { Detail, DetailList } from "@/components/detail-list"
import { IdentityHeader } from "@/components/identity-header"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { Answered } from "@/components/answered"
import { ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { useEdits } from "@/hooks/use-edits"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { asListed, GONE } from "@/lib/current-row"
import { errorMessage, put } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { read } from "@/components/database/home/read"
import { ProtectedTag } from "@/components/database/kit"
import { useAccessFilter } from "@/components/database/ops/access-filter"
import {
  aclChanged,
  aclDraftOf,
  aclOver,
  aclRequest,
  aclSummary,
  type AclShow,
} from "@/components/database/ops/access-model"
import { AccountMark, AccountTitle } from "@/components/database/ops/access-parts"
import { AclFields, redisDropRequest } from "@/components/database/ops/access-redis-parts"
import type { RedisACL, RedisACLChange, RedisACLUser } from "@/components/database/ops/access-types"
import { accessHref } from "@/components/database/ops/account-address"
import {
  AccountFacts,
  AccountFrame,
  AccountPane,
  NoSuchAccount,
  type AccountView,
} from "@/components/database/ops/account-frame"
import { ServerDown, isDown } from "@/components/database/ops/performance-parts"
import { useFocusTrail } from "@/hooks/use-focus-return"
import { useDatabase } from "@/components/database/shell/database-context"

/** How a user's password stands, as its line says it. The server never sends one back. */
function passwordWords(user: RedisACLUser): string {
  if (user.noPassword) return "accepts any password"
  if (user.passwords === 0) return "no password set, so nothing signs in as it"
  return `${plural(user.passwords, "password")} set`
}

/**
 * One ACL user of a key–value server, as a page: whether it may connect, and
 * the rule it is held to.
 *
 * Two views. Rule is the reading — the rule as the server holds it, and its
 * commands, keys and channels each on a line of their own. Settings is the
 * form that rewrites it, on the page's one save bar; only the part of the
 * rule that was edited is sent. A reader who may not change a user has the
 * reading alone, with no strip.
 *
 * The user the dashboard connects as is marked, and what would cut the
 * dashboard off — switching it off, deleting it, taking commands or keys away
 * from it — is drawn held, with the reason.
 */
export function RedisAccount({ name }: { name: string }) {
  const { id, readOnly, status } = useDatabase()
  const { can } = useAuth()
  const router = useRouter()
  useFocusTrail()
  const down = isDown(status.state)
  const filter = useAccessFilter(id)
  const show = filter.show as AclShow
  const [unsaved, setUnsaved] = useState(0)
  const acl = usePoll(
    (signal) =>
      read<RedisACL>(
        `/databases/${id}/redis/acl`,
        (answer) => Array.isArray(answer.users),
        undefined,
        signal,
      ),
    30_000,
    [id],
    { enabled: !down },
  )
  const { confirm, dialog } = useConfirm(acl, acl.data?.users)
  const all = useMemo(() => acl.data?.users ?? [], [acl.data])
  const user = all.find((one) => one.name === name)
  const mayEdit = can("system.admin") && !readOnly
  const mayDelete = mayEdit && can("destructive")
  const views: AccountView[] = [
    { key: "grants", label: "Rule" },
    ...(mayEdit ? [{ key: "settings" as const, label: "Settings", unsaved: unsaved > 0 }] : []),
  ]

  const verbs: Verb[] =
    user && mayDelete && !user.self && !user.system
      ? [
          {
            key: "delete",
            label: "Delete user",
            icon: Trash,
            danger: true,
            run: () =>
              confirm((listed) =>
                redisDropRequest(
                  id,
                  asListed(listed, user, (one) => one.name),
                  () => {
                    acl.refresh()
                    router.replace(accessHref(id, show))
                  },
                ),
              ),
          },
        ]
      : []

  const mark = <AccountMark name={name} />
  const title = <AccountTitle name={name} />
  const identity = user ? (
    <IdentityHeader
      label={`About ${user.name}`}
      slot="account-identity"
      className="animate-rise"
      logo={mark}
      title={title}
      state={
        <>
          <Status
            tone={user.enabled ? "running" : "stopped"}
            label={user.enabled ? "switched on" : "switched off"}
          />
          {user.self && <Tag>this connection</Tag>}
          {user.system && <Tag>default</Tag>}
          {user.noPassword && <Tag tone="warning">any password</Tag>}
          {readOnly && <ProtectedTag />}
        </>
      }
      facts={
        <AccountFacts>
          <Fact className="min-w-0 truncate font-id text-foreground" title={aclSummary(user)}>
            {aclSummary(user)}
          </Fact>
          <Fact className="numeric shrink-0">{passwordWords(user)}</Fact>
        </AccountFacts>
      }
      menu={
        verbs.length > 0 ? <VerbMenu verbs={verbs} label={`Actions for ${user.name}`} /> : false
      }
    />
  ) : (
    <IdentityHeader
      slot="account-identity"
      logo={mark}
      title={title}
      state={
        down || acl.data || acl.error ? undefined : (
          <span className="flex text-xs">
            <TextShimmer>Reading the user…</TextShimmer>
          </span>
        )
      }
      facts={<span>&nbsp;</span>}
      menu={false}
    />
  )

  const gone = (
    <NoSuchAccount name={name} noun="user">
      It may have been deleted, or the server restarted without an ACL file to keep it.
    </NoSuchAccount>
  )

  return (
    <AccountFrame
      name={name}
      kind="User"
      show={show}
      identity={identity}
      views={views}
      unsaved={unsaved}
    >
      {(tab) => (
        <>
          <AccountPane view="grants">
            {down ? (
              <ServerDown what="Its users" />
            ) : !acl.data ? (
              acl.error ? (
                <ErrorState what="the user" error={acl.error} onRetry={acl.refresh} />
              ) : (
                <Panel aria-hidden>
                  <PanelHeader title="Rule" />
                  <PanelBody className="space-y-2.5">
                    {[72, 34, 28, 22].map((width) => (
                      <Skeleton key={width} className="h-6" style={{ width: `${width}%` }} />
                    ))}
                  </PanelBody>
                </Panel>
              )
            ) : !user ? (
              gone
            ) : (
              <RuleReading user={user} />
            )}
          </AccountPane>
          {mayEdit && (
            <AccountPane view="settings" keep>
              {down ? (
                <ServerDown what="Its users" />
              ) : user ? (
                <Answered by={acl}>
                  <RuleSettings
                    key={user.name}
                    user={user}
                    read={acl}
                    shown={tab === "settings"}
                    onPending={setUnsaved}
                  />
                </Answered>
              ) : acl.data ? (
                gone
              ) : acl.error ? (
                <ErrorState what="the user" error={acl.error} onRetry={acl.refresh} />
              ) : null}
            </AccountPane>
          )}
          {dialog}
        </>
      )}
    </AccountFrame>
  )
}

/** One part of a rule on its line: what it is, then each rule as the server writes it. */
function RulePart({ label, rules, none }: { label: string; rules: string[]; none: string }) {
  return (
    <Detail label={label} className="flex flex-wrap gap-x-3 gap-y-1">
      {rules.length === 0 ? (
        <span className="text-muted-foreground">{none}</span>
      ) : (
        rules.map((rule, index) => (
          <code key={`${rule}:${index}`} className="font-mono text-xs">
            {rule}
          </code>
        ))
      )}
    </Detail>
  )
}

/** What the user is held to, read: the server's own line, then its three parts. */
function RuleReading({ user }: { user: RedisACLUser }) {
  return (
    <Panel aria-label="Rule" className="animate-rise">
      <PanelHeader title="Rule" />
      <PanelBody className="space-y-3">
        <Well
          aria-label="The rule as the server holds it"
          className="text-hint leading-relaxed break-words whitespace-pre-wrap"
        >
          {user.rule || "no rule"}
        </Well>
        <DetailList ruled size="body">
          <RulePart label="Commands" rules={user.commands ?? []} none="none" />
          <RulePart label="Keys" rules={user.keys ?? []} none="none" />
          <RulePart label="Channels" rules={user.channels ?? []} none="none" />
        </DetailList>
      </PanelBody>
    </Panel>
  )
}

/**
 * The form that rewrites a user's rule. Only what was edited is sent; the
 * route leaves an absent part as it is, so a change of the key patterns
 * cannot touch the password.
 */
function RuleSettings({
  user,
  read: { asked, fresh, refresh },
  shown,
  onPending,
}: {
  user: RedisACLUser
  /** What `user` is a row of. */
  read: PollState<RedisACL>
  /** The view is on screen: its edits are on the save bar only then. */
  shown: boolean
  onPending: (count: number) => void
}) {
  const { id, href } = useDatabase()
  const { saved, edits, draft, next, set, discard, settle, rebase } = useEdits(
    aclDraftOf(user),
    asked,
  )
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const changes = Object.keys(aclRequest(saved, next)).length
  useEffect(() => {
    onPending(changes)
  }, [changes, onPending])
  const held = user.self
    ? "The dashboard connects as this user. It stays switched on, and its keys and commands stay as they are: changing them would cut the dashboard off from the server."
    : undefined

  const save = async () => {
    setSaving(true)
    setRefusal(undefined)
    try {
      const listed = (await fresh()).users.find((one) => one.name === user.name)
      if (!listed) throw new Error(GONE)
      const now = aclDraftOf(listed)
      const over = aclOver(edits, now)
      if (over.moved) {
        rebase({ commands: now.commands })
        refresh()
        setRefusal(
          `The user's commands were changed since you began: ${over.moved}. They are read in their order, so go over what is typed here; Save then puts it in their place.`,
        )
        return false
      }
      const request = aclRequest(now, over.draft)
      if (!aclChanged(request)) {
        // Somebody else has made the same change.
        discard()
        refresh()
        return true
      }
      const answer = await put<RedisACLChange>(
        `/databases/${id}/redis/acl/${encodeURIComponent(user.name)}`,
        request,
      )
      settle()
      notify.success(`Saved ${user.name}`, {
        description: answer.persisted ? undefined : "Kept until the server restarts.",
      })
      setNotice(answer.notice)
      refresh()
      return true
    } catch (err) {
      setRefusal(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  return (
    // The room at the foot is the save bar's, so it never lies over the last field.
    <div className="settings-column animate-rise space-y-6 pb-(--form-foot)">
      <SaveBarProvider inline>
        {notice && (
          <Notice tone="warning" title="The server said">
            {notice}{" "}
            {user.self && (
              <Link href={`${href("settings")}#connection`} className={INLINE_LINK}>
                Open Settings
              </Link>
            )}
          </Notice>
        )}
        <FormSections>
          <SettingForm
            name="The user's rule"
            canEdit={shown}
            dirty={changes > 0}
            changes={changes}
            saving={saving}
            applies="immediately"
            onSave={save}
            onDiscard={() => {
              discard()
              setRefusal(undefined)
            }}
            error={refusal && <>Nothing was changed. {refusal}</>}
          >
            <SettingSection title="Rule">
              <AclFields
                draft={draft}
                exists
                tips
                held={held}
                onChange={(patch) => {
                  set(patch)
                  setRefusal(undefined)
                }}
              />
            </SettingSection>
          </SettingForm>
        </FormSections>
      </SaveBarProvider>
    </div>
  )
}
