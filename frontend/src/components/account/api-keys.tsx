"use client"

import { INLINE_LINK } from "@/components/inline-link"
import { Explain } from "@/components/explain"
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import {
  ApiKey,
  Check,
  ChevronDown,
  Copy,
  Key,
  Plus,
  RefreshClockwise,
  Rocket,
  Slash,
  Trash,
} from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import { del, errorMessage, get, post } from "@/lib/api"
import { calendarDate, duration, plural, relativeTime } from "@/lib/format"
import { keyProduct } from "@/lib/clients"
import type { ApiToken, DashboardUser, DbConnection, Role } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useCopy } from "@/hooks/use-copy"
import { useConfirm } from "@/components/confirm-dialog"
import { CopyButton } from "@/components/copy"
import { CredentialValue } from "@/components/credential-value"
import { DIALOG_ACTION, useDiscardGuard } from "@/components/discard-guard"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FormNote } from "@/components/form"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { ListToolbar } from "@/components/toolbar"
import { Modal } from "@/components/modal"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { ProductLogo } from "@/components/product-logo"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Select, SelectItem } from "@/components/ui/select"
import { VerbActions, type Verb } from "@/components/verbs"
import {
  inKeyFilter,
  matchesKey,
  orderKeys,
  replacementRoles,
  type KeyFilter,
  type KeyOrder,
} from "@/components/account/key-list"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { FilterChoices } from "@/components/filter-choices"
import { useBelow } from "@/lib/breakpoints"
import { ShellWords } from "@/components/code"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"
import { RoleChoice } from "@/components/account/role-choice"
import { ROLE_LADDER } from "@/components/account/capabilities"
import { ROLE_HUE, ROLE_NAME, RoleTag } from "@/components/account/role"
import { DAY, expired, expiringSoon, usableKeys } from "@/components/account/access"
import {
  clientConfig,
  deploymentsWithin,
  grantList,
  grantsOf,
  grantsWithin,
} from "@/components/database/fleet/mcp-server"
import { UserAvatar, displayNameOf } from "@/components/user-avatar"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Segments } from "@/components/segments"
import { ProjectMark } from "@/components/project-mark"
import { useProjects } from "@/hooks/use-projects"
import {
  CLI_DOWNLOAD,
  CLI_ON_SERVER,
  DEPLOY_KEY_CAN,
  DEPLOY_KEY_CANNOT,
  DEPLOY_KEY_HOST_RULE,
  OPENAPI_DESCRIPTION,
  deployKeyBody,
  deployKeyReady,
  deployReach,
  jdLogin,
} from "@/components/account/deploy-keys"
import { useAccountColumns } from "./use-account-columns"

export function useApiKeys() {
  return usePoll((signal) => get<ApiToken[]>("/tokens/", undefined, signal), 30000)
}

/**
 * The address a script would use, taken from the page rather than typed into
 * a config: it is the one URL guaranteed to reach this dashboard, because it
 * just did. Read after mount so the server render and the first client render
 * agree on the placeholder.
 */
export function useApiOrigin() {
  return useSyncExternalStore(
    subscribeNever,
    () => window.location.origin,
    () => "https://your-dashboard",
  )
}

/** The origin never changes under a mounted page; there is nothing to watch. */
function subscribeNever() {
  return () => {}
}

export function curlExample(origin: string, key = "vpsd_…", scope?: ApiToken["scope"]) {
  if (scope === "mcp") return clientConfig("claude-code", origin, key)
  if (scope === "deploy") return jdLogin(origin, key)
  const path = scope === "metrics.read" ? "metrics/databases" : "system/host"
  return `curl -H "Authorization: Bearer ${key}" ${origin}/api/v1/${path}`
}

/** A key narrowed to one job, in the words a row or a node has room for. */
export function scopeWords(token: ApiToken) {
  if (token.scope === "metrics.read") return "metrics only"
  if (token.scope === "mcp") return "MCP only"
  if (token.scope === "deploy") return "deploy only"
  return undefined
}

/**
 * What an MCP key's replacement reaches: the databases the key reaches that a
 * key can still be given, and the deployments as the key had them — the
 * grant, and the deployments it was narrowed to, so a replacement is never a
 * key that reaches more, and the generated tools only if the key had them. A
 * database protected since, or forgotten, is refused
 * every call already, and the server would refuse the whole list for it.
 */
async function replacementGrants(token: ApiToken | undefined, role: Role) {
  const saved = await get<DbConnection[]>("/databases/")
  const open = new Set(saved.filter((conn) => !conn.readOnly).map((conn) => conn.id))
  const connections = grantList(grantsWithin(grantsOf(token), role !== "readonly")).filter(
    (grant) => open.has(grant.connectionId),
  )
  const deployments = deploymentsWithin(token?.deployments, role !== "readonly")
  if (connections.length === 0 && deployments === "") {
    throw new Error("None of the databases this key reaches can be given to a key any more.")
  }
  return {
    connections,
    deployments,
    deploymentIds: deployments === "" ? [] : [...(token?.deploymentIds ?? [])],
    operations: deployments !== "" && (token?.operations ?? false),
  }
}

/** The one line a key's state comes down to. */
function keyStatus(token: ApiToken, now: number) {
  if (token.revoked) return <Status tone="stopped" label="revoked" />
  if (expired(token, now)) return <Status tone="stopped" label="expired" />
  if (token.expiresAt && expiringSoon(token, now)) {
    const left = duration((Date.parse(token.expiresAt) - now) / 1000)
    return <Status tone="warning" label={`expires in ${left}`} />
  }
  if (token.expiresAt) {
    return <Status tone="running" label={`until ${calendarDate(token.expiresAt)}`} />
  }
  return <Status tone="running" label="no expiry" />
}

/**
 * One key, drawn as what holds it: a key named for GitHub Actions carries
 * GitHub's mark, one named for a cron job keeps the key glyph (`keyProduct`
 * reads the name the key was given, and guesses nothing). The prefix is the
 * part of the secret a log line shows, so it is the second line's literal;
 * an administrator reading everyone's keys also sees whose each one is.
 *
 * The key, its owner and its access follow the same order at every width.
 * The last two groups go below the name when its column gets narrow.
 */
function KeyRow({
  wide,
  token,
  now,
  owner,
  mine,
  verbs,
}: {
  wide: boolean
  token: ApiToken
  now: number
  owner?: DashboardUser
  mine: boolean
  verbs: Verb[]
}) {
  const usage = token.lastUsedAt ? `used ${relativeTime(token.lastUsedAt)}` : "never used"
  const job = scopeWords(token)
  const accessClass =
    "@max-3xs/choice:max-w-full @max-3xs/choice:whitespace-normal @max-3xs/choice:wrap-anywhere"
  const spent = token.revoked || expired(token, now)
  const readings = (
    <span className="grid min-w-0 gap-2 text-hint @3xl/choice:grid-cols-[11rem_11rem] @3xl/choice:gap-6 @4xl/choice:grid-cols-[14rem_13rem]">
      <span className="flex min-w-0 items-center justify-between gap-x-2 @max-3xs/choice:flex-col @max-3xs/choice:items-start @max-3xs/choice:gap-y-1 @3xl/choice:flex-col @3xl/choice:items-start">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {owner && <UserAvatar user={owner} scope="admin" size="xs" />}
          <span className="min-w-0 wrap-anywhere">
            {mine ? "You" : owner ? displayNameOf(owner) : `User #${token.userId}`}
          </span>
        </span>
        <span
          className="shrink-0 text-muted-foreground"
          title={token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString() : undefined}
        >
          {usage}
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 @max-3xs/choice:flex-col @max-3xs/choice:items-start @3xl/choice:flex-col @3xl/choice:items-start @3xl/choice:gap-y-0">
        {job ? (
          <Tag className={accessClass} hue={ROLE_HUE[token.role]}>
            {job}
          </Tag>
        ) : (
          <RoleTag className={accessClass} role={token.role} />
        )}
        <span
          className="flex @max-3xs/choice:*:whitespace-normal"
          title={token.expiresAt ? new Date(token.expiresAt).toLocaleString() : undefined}
        >
          {keyStatus(token, now)}
        </span>
      </span>
    </span>
  )
  return (
    <ChoiceRow
      disabled
      verb={token.name}
      wrapTitle={!wide}
      leading={
        <ProductLogo
          id={keyProduct(token.name)}
          size="sm"
          fallback={Key}
          className={spent ? "grayscale" : undefined}
        />
      }
      title={token.name}
      description={
        <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 whitespace-normal">
          <span className="shrink-0 font-mono @max-3xs/choice:shrink">{token.prefix}…</span>
          <span className="hidden @xl/choice:inline">made {calendarDate(token.createdAt)}</span>
          {/* Which deployments is the first thing asked of a deploy key that
              leaked, so the row answers it without opening anything. */}
          {token.scope === "deploy" && (
            <span className="hidden @xl/choice:inline">· {deployReach(token)}</span>
          )}
        </span>
      }
      trailing={wide ? readings : undefined}
      actions={<VerbActions dim verbs={verbs} menuLabel={`More actions for ${token.name}`} />}
    >
      {!wide && readings}
    </ChoiceRow>
  )
}

/**
 * The command a key is for, with this dashboard's own address in it — the
 * sentence the page used to open on, now the one thing a reader who already
 * has a key comes back for.
 */
function CallExample() {
  const origin = useApiOrigin()
  const { copy, copied } = useCopy()
  return (
    <Panel>
      <PanelHeader
        title="Call the API"
        actions={
          <span className="flex items-center gap-2">
            <Explain label="How a key is sent" layout="control">
              Send the key as a bearer token on any request; this one answers what the Overview
              shows.
            </Explain>
            <Button size="xs" variant="outline" onClick={() => void copy(curlExample(origin))}>
              {copied ? <Check /> : <Copy />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </span>
        }
      />
      <PanelBody>
        <Well className="break-all">
          <ShellWords command={curlExample(origin)} />
        </Well>
      </PanelBody>
    </Panel>
  )
}

const SCOPES: { key: KeyFilter; label: string; warn?: boolean }[] = [
  { key: "week", label: "Used this week" },
  { key: "unused", label: "Never used", warn: true },
  { key: "idle", label: "Unused for 30 days", warn: true },
  { key: "expiring", label: "Expiring soon", warn: true },
  { key: "unbounded", label: "No expiry" },
]
const ORDERS: { key: KeyOrder; label: string }[] = [
  { key: "newest", label: "Newest first" },
  { key: "used", label: "Last used" },
  { key: "expiry", label: "Expiring first" },
  { key: "name", label: "Name" },
]

/**
 * The list's head counts usable keys and matches together. The identity
 * keeps its name as the filters change and puts expiry before the roles,
 * so a key about to stop is the first fact a phone shows.
 */
function KeysIdentity({
  usable,
  spent,
  now,
  command,
  failed,
}: {
  /** Undefined while the first read is on its way. */
  usable?: ApiToken[]
  spent?: number
  failed?: boolean
  now: number
  command?: React.ReactNode
}) {
  if (!usable) {
    return (
      <IdentityHeader
        fallback={ApiKey}
        title="API keys"
        // Keep the same header when the first read fails and New key is unavailable.
        state={null}
        facts={
          <Fact>
            {failed ? (
              <Status tone="warning" label="Unavailable" />
            ) : (
              <TextShimmer>reading</TextShimmer>
            )}
          </Fact>
        }
        command={command}
      />
    )
  }
  const roles = [...ROLE_LADDER]
    .reverse()
    .map((role) => ({ role, count: usable.filter((token) => token.role === role).length }))
    .filter(({ count }) => count > 0)
  const expiring = usable
    .filter((token) => expiringSoon(token, now))
    .sort((a, b) => (a.expiresAt ?? "").localeCompare(b.expiresAt ?? ""))
  const days = expiring[0]?.expiresAt
    ? Math.max(0, Math.floor((Date.parse(expiring[0].expiresAt) - now) / DAY))
    : 0
  return (
    <IdentityHeader
      fallback={ApiKey}
      title="API keys"
      state={usable.length === 0 ? <Status tone="unknown" label="none in use" /> : undefined}
      facts={
        // What needs doing first, so a phone's one line of facts shows it: the
        // keys about to stop, then the roles, then the ones already spent.
        <>
          {expiring.length > 0 && (
            <Fact>
              <Status
                tone="warning"
                // On the line's top, as a product fact's glyph is: on its
                // baseline the dot's box grew the line a pixel.
                className="align-top"
                label={`${expiring.length} expiring ${days === 0 ? "today" : `in ${plural(days, "day")}`}`}
              />
            </Fact>
          )}
          {roles.map(({ role, count }) => (
            <Fact key={role} className="numeric">
              {count} <span style={{ color: ROLE_HUE[role] }}>{ROLE_NAME[role].toLowerCase()}</span>
            </Fact>
          ))}
          {Boolean(spent) && <Fact className="numeric">{spent} revoked or expired</Fact>}
          {usable.length === 0 && !spent && (
            <Fact>keys that call this dashboard without a browser</Fact>
          )}
        </>
      }
      command={command}
    />
  )
}

/** Reading register: counts stay on the list and its filters. */
export function ApiKeysView({
  keys,
  users,
}: {
  keys: ReturnType<typeof useApiKeys>
  users?: DashboardUser[]
}) {
  const { status, can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const now = useNow(30_000)
  const phone = useBelow("sm")
  const [measure, wide] = useAccountColumns(48)
  const [scope, setScope] = useState<KeyFilter>("all")
  const [query, setQuery] = useState("")
  const [order, setOrder] = useState<KeyOrder>("newest")
  const [mine, setMine] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const newKey = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<ApiToken | "new" | null>(null)
  const { data, error, loading, refresh } = keys
  // The line and the list stand where they will, so the page does
  // not jump when the keys land.
  // The loading line carries the command it will have, held still, so on a
  // phone it is the loaded line's height and nothing under it moves (D11).
  if (loading && !data)
    return (
      <>
        <KeysIdentity
          now={now}
          command={
            <Button size="sm" disabled>
              <Plus className="size-4" />
              New key
            </Button>
          }
        />
        <LoadingRows rows={3} />
      </>
    )
  if (error && !data)
    return (
      <>
        <KeysIdentity now={now} failed />
        {/* A read: another try is always safe to offer. */}
        <ErrorState error={error} onRetry={refresh} retryable />
      </>
    )
  if (!data) return null

  const me = status?.user?.id
  const ownerOf = (token: ApiToken) => users?.find((user) => user.id === token.userId)
  const subject = (token: ApiToken) => ({
    name: token.name,
    mark: <ProductLogo id={keyProduct(token.name)} size="sm" fallback={Key} />,
    facts: <span className="font-mono">{token.prefix}…</span>,
  })
  const revoke = (token: ApiToken) =>
    confirm({
      title: "Revoke key",
      confirmLabel: "Revoke",
      subject: subject(token),
      description: (
        <p>
          Anything using this key stops working immediately. Its record stays in history; the key
          cannot be used again.
        </p>
      ),
      action: async () => {
        await del(`/tokens/${token.id}`)
        refresh()
      },
    })
  const remove = (token: ApiToken) =>
    confirm({
      title: "Delete key record",
      confirmLabel: "Delete record",
      subject: subject(token),
      description: (
        <p>
          This key already cannot authenticate. Delete its record from this list permanently? The
          audit trail is kept.
        </p>
      ),
      action: async () => {
        await del(`/tokens/${token.id}/record`)
        refresh()
      },
    })
  const verbsOf = (token: ApiToken): Verb[] => {
    const active = !token.revoked && !expired(token, now)
    return [
      ...(token.userId === me
        ? [
            {
              key: "replace",
              label: "Replace key",
              icon: RefreshClockwise,
              run: () => setEditor(token),
            },
          ]
        : []),
      {
        key: "prefix",
        label: "Copy prefix",
        icon: Copy,
        run: () => {
          void copyText(token.prefix, "Prefix copied")
        },
      },
      ...(active
        ? [
            {
              key: "revoke",
              label: "Revoke key",
              icon: Slash,
              danger: true,
              run: () => revoke(token),
            },
          ]
        : []),
      ...(!active && can("system.admin") && can("destructive")
        ? [
            {
              key: "delete",
              label: "Delete record",
              icon: Trash,
              danger: true,
              run: () => remove(token),
            },
          ]
        : []),
    ]
  }
  const usable = usableKeys(data, now)
  const spent = data.filter((token) => token.revoked || expired(token, now))
  const matches = (token: ApiToken) =>
    (!mine || token.userId === me) && matchesKey(token, query, ownerOf(token))
  const candidates = usable.filter(matches)
  const shown = orderKeys(
    candidates.filter((token) => inKeyFilter(token, scope, now)),
    order,
  )
  const inactive = orderKeys(spent.filter(matches), order)
  const filtered = Boolean(query.trim() || mine || scope !== "all")
  const yours = can("system.admin") && data.some((token) => token.userId !== me) && (
    <FilterChip selected={mine} onClick={() => setMine(!mine)}>
      Yours
      <ChipCount>{usable.filter((token) => token.userId === me).length}</ChipCount>
    </FilterChip>
  )
  const filters = usable.length > 0 && (
    <ChipStrip role="group" aria-label="Show" bleed={false}>
      <FilterChoices<KeyFilter>
        value={scope}
        onChange={setScope}
        all={{ value: "all", label: "All", count: candidates.length }}
        showAll
        options={SCOPES.map(({ key, label, warn }) => {
          const count = candidates.filter((token) => inKeyFilter(token, key, now)).length
          return { value: key, label, count, warning: warn && count > 0 }
        }).filter((option) => option.count > 0 || option.value === scope)}
      />
    </ChipStrip>
  )
  const clear = () => {
    setQuery("")
    setScope("all")
    setMine(false)
  }
  const createButton = (
    <Button ref={newKey} size="sm" onClick={() => setEditor("new")}>
      <Plus className="size-4" />
      New key
    </Button>
  )
  const row = (token: ApiToken) => (
    <KeyRow
      key={token.id}
      wide={wide}
      token={token}
      now={now}
      mine={token.userId === me}
      owner={ownerOf(token)}
      verbs={verbsOf(token)}
    />
  )

  return (
    <>
      {/* With no key at all the empty state under the line holds the one New key. */}
      <KeysIdentity
        usable={usable}
        spent={spent.length}
        now={now}
        command={data.length > 0 ? createButton : undefined}
      />
      {error && (
        <Notice tone="warning" title="Could not refresh keys">
          These are the last keys received.{" "}
          <button type="button" className={cn(INLINE_LINK, "hit-area")} onClick={refresh}>
            Retry
          </button>
        </Notice>
      )}
      {data.length === 0 ? (
        <EmptyState
          icon={Key}
          title="No API keys yet"
          description="A key lets a CI pipeline, a cron job or a tool on your laptop call this dashboard without a browser or your password."
          action={createButton}
        />
      ) : (
        <>
          <Panel ref={measure} id="keys" className="scroll-mt-6">
            <PanelHeader
              title="In use"
              actions={
                phone && (
                  <>
                    {filters}
                    {yours}
                  </>
                )
              }
              count={
                <span className="numeric text-hint text-muted-foreground" aria-live="polite">
                  {filtered
                    ? `${shown.length} of ${plural(usable.length, "key")}`
                    : plural(usable.length, "key")}
                </span>
              }
            />
            <PanelBody flush>
              <ListToolbar
                className="pb-3 max-sm:*:w-full sm:pt-3"
                search={
                  <SearchInput
                    aria-label="Search keys"
                    placeholder="Name, prefix, role or owner"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      if (event.target.value.trim()) setHistoryOpen(true)
                    }}
                    containerClassName="sm:flex-1"
                  />
                }
                sort={
                  <Select
                    value={order}
                    onValueChange={(value) => setOrder(value as KeyOrder)}
                    size="sm"
                    aria-label="Sort keys"
                    className="max-sm:grow"
                  >
                    {ORDERS.map((option) => (
                      <SelectItem key={option.key} value={option.key}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </Select>
                }
                actions={
                  <>
                    {!phone && yours}
                    {filtered && (
                      <Button size="xs" variant="ghost" onClick={clear}>
                        Clear filters
                      </Button>
                    )}
                  </>
                }
                chips={!phone && filters}
              />
              {usable.length === 0 ? (
                <EmptyState
                  icon={Key}
                  title="No key opens anything"
                  description="Every key here was revoked or has expired. Create a new key, or replace one from history."
                />
              ) : shown.length === 0 ? (
                <EmptyNote className="py-4">No active key matches these filters.</EmptyNote>
              ) : (
                <ChoiceList className="animate-rise">{shown.map(row)}</ChoiceList>
              )}
            </PanelBody>
          </Panel>
          {spent.length > 0 && (
            <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
              <Panel className="@container/history">
                <PanelHeader
                  title="Revoked or expired"
                  actions={
                    <span className="flex items-center gap-3 @max-3xs/history:compact-toolbar">
                      <Explain label="What these keys are">
                        These keys cannot authenticate.{" "}
                        {can("system.admin")
                          ? "Delete record removes an entry here; its audit trail is kept."
                          : "An administrator can delete inactive records; their audit trail is kept."}
                      </Explain>
                      <span className="numeric text-hint text-muted-foreground">
                        {query.trim() || mine
                          ? `${inactive.length} of ${plural(spent.length, "key")}`
                          : plural(spent.length, "key")}
                      </span>
                      <CollapsibleTrigger asChild>
                        <Button
                          size="xs"
                          variant="outline"
                          aria-label={historyOpen ? "Hide inactive keys" : "Show inactive keys"}
                        >
                          <ChevronDown
                            className={cn(
                              "size-3.5 transition-transform motion-reduce:transition-none",
                              historyOpen && "rotate-180",
                            )}
                          />
                          {historyOpen ? "Hide" : "Show"}
                        </Button>
                      </CollapsibleTrigger>
                    </span>
                  }
                />
                <CollapsibleContent>
                  <PanelBody flush>
                    {inactive.length > 0 ? (
                      <ChoiceList>{inactive.map(row)}</ChoiceList>
                    ) : (
                      <EmptyNote className="py-4">No inactive key matches this search.</EmptyNote>
                    )}
                  </PanelBody>
                </CollapsibleContent>
              </Panel>
            </Collapsible>
          )}
        </>
      )}
      <CallExample />
      {editor !== null && (
        <KeyDialog
          key={editor === "new" ? "new" : editor.id}
          replacement={editor === "new" ? undefined : editor}
          newKey={newKey}
          onClose={() => setEditor(null)}
          onDone={refresh}
        />
      )}
      {dialog}
    </>
  )
}

export const EXPIRY = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "0", label: "Never" },
]

/**
 * Minting a key: what it is called, what it may do, and how long it lasts —
 * then the key itself, once, with the command that uses it.
 *
 * The role is three cards with the sentence each one means, because
 * "limited" means nothing to somebody making their first key, and a key may
 * only ever narrow its owner's role: the server enforces that too, so the
 * cards only avoid a pointless round trip. The name's field carries the mark
 * the key will be drawn with, so "github-actions" shows GitHub's as it is
 * typed.
 *
 * An administrator is also offered a deploy key, the kind `jd` and a CI
 * pipeline run on, as a second card beside the ordinary one: the choice is
 * between two kinds of credential, each with its sentence (§4). Only an
 * administrator may mint one — the server asks for an administrator's
 * session — so nobody else is shown a choice that would bounce.
 */
/** Kept outside the empty/list switch so refreshing the first key cannot lose its secret. */
function KeyDialog({
  newKey,
  replacement,
  onClose,
  onDone,
}: {
  newKey: React.RefObject<HTMLButtonElement | null>
  replacement?: ApiToken
  onClose: () => void
  onDone: () => void
}) {
  const { status } = useAuth()
  const origin = useApiOrigin()
  const { confirm, dialog } = useConfirm()
  const now = useNow(30_000)
  const pending = useRef(false)
  const [refused, setRefused] = useState<string>()
  const [previousRevoked, setPreviousRevoked] = useState(false)
  const previousActive =
    replacement && !replacement.revoked && !expired(replacement, now) && !previousRevoked
  const [name, setName] = useState(replacement?.name ?? "")
  const [role, setRole] = useState<Role>(
    replacement
      ? replacementRoles(replacement.role, status?.user?.role ?? "readonly")[0]
      : "readonly",
  )
  const [kind, setKind] = useState<KeyKind>(replacement?.scope === "deploy" ? "deploy" : "api")
  const [every, setEvery] = useState(true)
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const [ttl, setTtl] = useState("90")
  const [secret, setSecret] = useState<string | null>(null)
  const generation = useRef(0)
  const [busy, setBusy] = useState(false)

  const admin = status?.user?.role === "admin"
  const allowed = replacementRoles(replacement?.role ?? "admin", status?.user?.role ?? "readonly")
  // The kind of key being made: a replacement is always the kind it replaces.
  const scope = replacement
    ? replacement.scope || undefined
    : kind === "deploy"
      ? "deploy"
      : undefined
  const deploying = scope === "deploy"
  const ready = deploying
    ? replacement
      ? name.trim() !== ""
      : deployKeyReady(name, every, chosen)
    : name.trim() !== ""

  const revokePrevious = () => {
    if (!replacement) return
    confirm({
      title: "Revoke previous key",
      confirmLabel: "Revoke previous key",
      description: (
        <p className="wrap-anywhere">
          Revoke <b>{replacement.name}</b> ({replacement.prefix}…)? Tools still using the previous
          key stop working immediately. Check that they use your new key first.
        </p>
      ),
      action: async () => {
        await del(`/tokens/${replacement.id}`)
      },
      onDone: () => {
        setPreviousRevoked(true)
        onDone()
      },
    })
  }

  const create = async () => {
    if (pending.current || !ready) return
    pending.current = true
    setRefused(undefined)
    const request = generation.current
    setBusy(true)
    try {
      // A replacement is made the same way as the key it replaces: a key limited
      // to one job is never replaced by one that can do what its owner can,
      // an MCP key's replacement reaches the same databases at its role, and a
      // deploy key's the same deployments — there is no route to re-point one.
      const res =
        scope === "mcp"
          ? await post<{ secret: string }>("/tokens/mcp", {
              name: name.trim(),
              role,
              ttlDays: Number(ttl),
              ...(await replacementGrants(replacement, role)),
            })
          : scope === "deploy"
            ? await post<{ secret: string }>(
                "/tokens/deploy",
                deployKeyBody(
                  name,
                  ttl,
                  replacement ? (replacement.deploymentIds ?? []) : every ? [] : [...chosen],
                ),
              )
            : await post<{ secret: string }>("/tokens/", {
                name: name.trim(),
                ...(scope ? { scope } : { role }),
                ttlDays: Number(ttl),
              })
      if (request === generation.current) setSecret(res.secret)
      onDone()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      pending.current = false
      if (request === generation.current) setBusy(false)
    }
  }

  const reset = () => {
    generation.current += 1
    setBusy(false)
    setSecret(null)
    setName("")
    setRole("readonly")
    setKind("api")
    setEvery(true)
    setChosen(new Set())
    setTtl("90")
  }

  const close = () => {
    if (pending.current) return
    onClose()
    reset()
  }

  const guard = useDiscardGuard({
    oneTime: secret ? "API key" : undefined,
    busy,
    onClose: close,
  })
  // Creation, a cancelled dismissal and a completed revocation can each
  // remove the button that had focus. Keep the new value in reach.
  const credential = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (secret && !guard.asking) credential.current?.querySelector("button")?.focus()
  }, [secret, guard.asking, previousRevoked])

  return (
    <>
      <Modal
        open
        onOpenChange={guard.dismiss}
        onCloseAutoFocus={(event) => {
          // The empty state's launcher moves to the header after the first
          // key. A revoked replacement can also lose its original menu.
          if ((!replacement || previousRevoked) && newKey.current) {
            event.preventDefault()
            newKey.current.focus()
          }
        }}
        title={secret ? "Your new key" : replacement ? "Replace API key" : "New API key"}
        description="A credential for scripts and other machines to call this dashboard's API."
        footer={
          secret ? (
            <>
              {previousActive && !guard.asking && (
                <Button className={DIALOG_ACTION} variant="outline" onClick={revokePrevious}>
                  Revoke previous key
                </Button>
              )}
              {guard.footer}
            </>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button onClick={create} disabled={!ready || busy} pending={busy}>
                {replacement ? "Create replacement" : "Create key"}
              </Button>
            </>
          )
        }
      >
        {secret ? (
          <div className="space-y-4">
            {replacement && (
              <Notice
                tone={previousActive ? "warning" : "success"}
                title={
                  previousActive
                    ? "New key ready; previous key still works"
                    : "Previous key is inactive"
                }
              >
                {previousActive
                  ? "Copy the new key into your tool and check it works before you revoke the previous key. Closing this dialog keeps both keys working."
                  : "Use this new key in your tool. The previous key cannot authenticate."}
              </Notice>
            )}
            <div ref={credential} className="min-w-0 space-y-1.5">
              <CredentialValue label="Key" value={secret} />
              <FormNote>
                Copy it now. The dashboard stores only its hash, so the key cannot be shown again.
              </FormNote>
            </div>
            <Field
              label="Try it"
              hint={
                scope === "mcp"
                  ? "Adds the dashboard to Claude Code. Databases → MCP server has Cursor's and VS Code's."
                  : scope === "deploy"
                    ? `Signs jd in with this key. On this server jd is already at ${CLI_ON_SERVER}; in CI, set JD_URL and JD_KEY instead.`
                    : scope
                      ? "Send the key as a bearer token. This one returns the recorded database metrics."
                      : "Send the key as a bearer token on any request. This one returns what the Overview shows."
              }
              trailing={
                <CopyButton label="Copy command" text={curlExample(origin, secret, scope)} />
              }
            >
              <Well className="break-all">{curlExample(origin, secret, scope)}</Well>
            </Field>
            {deploying && <CliDownload />}
          </div>
        ) : (
          // The fieldset only disables: Chromium gives the cards of a joined choice
          // no height when a part beside them inside its box comes or goes.
          <fieldset disabled={busy} className="contents">
            <div className="min-w-0 space-y-5">
              {replacement && (
                <Notice title={`Replacing ${replacement.name}`}>
                  <span className="font-mono">{replacement.prefix}…</span>
                  {previousActive
                    ? " keeps working until you revoke it. Create a new key, update your tool, then retire this one."
                    : " is inactive. This creates a separate key; it does not reactivate the old one."}
                </Notice>
              )}
              <Field
                label="Name"
                htmlFor="key-name"
                hint="Where it will live — a CI pipeline, a cron job, a laptop — so it is recognisable in this list later."
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ProductLogo id={keyProduct(name)} size="sm" fallback={Key} />
                  <Input
                    id="key-name"
                    value={name}
                    autoFocus
                    disabled={busy}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={kind === "deploy" ? "jd-laptop" : "github-actions"}
                  />
                </div>
              </Field>
              {!replacement && admin && <KindChoice value={kind} onChange={setKind} />}
              {scope === "mcp" ? (
                <Notice title="Opens the MCP endpoint only">
                  The replacement reaches the same databases and deployments as the key it replaces,
                  and opens nothing else on this dashboard.
                </Notice>
              ) : scope === "deploy" ? (
                <>
                  {replacement ? (
                    <Notice title="Reaches the same deployments">
                      The replacement reaches {deployReach(replacement)}, as the key it replaces
                      does, and nothing outside Deployments.
                    </Notice>
                  ) : (
                    <DeploymentChoice
                      every={every}
                      onEvery={setEvery}
                      chosen={chosen}
                      onChosen={setChosen}
                    />
                  )}
                  <DeployKeyReach />
                </>
              ) : scope ? (
                <Notice title="Reads database metrics only">
                  The replacement is limited the same way: it can scrape the metrics endpoint and
                  nothing else on this dashboard.
                </Notice>
              ) : (
                <RoleChoice label="Can" value={role} onChange={setRole} roles={allowed} />
              )}
              <Field
                label="Expires"
                hint={
                  ttl === "0"
                    ? "This key will keep working until you revoke it. Use an expiry for temporary jobs."
                    : `The new key expires ${calendarDate(new Date(now + Number(ttl) * 86_400_000).toISOString())}.`
                }
              >
                <Segments
                  label="Expires"
                  fill
                  value={ttl}
                  options={EXPIRY}
                  disabled={busy}
                  onChange={setTtl}
                />
              </Field>
              {deploying ? (
                <FormNote>
                  A deploy key works only while your account is an administrator: if it is demoted
                  or disabled, the key goes with it. Every change it makes is in the audit log under
                  its name.
                </FormNote>
              ) : (
                <FormNote>
                  A key can do at most what your role can, and never more than it could at the time
                  — if your account is demoted or disabled, every key it made goes with it. Keys
                  cannot change passwords, make other keys or manage accounts; those need a real
                  sign-in.
                  {replacement && " A replacement can keep or narrow the previous key’s role."}
                </FormNote>
              )}
              {refused && (
                <Notice tone="danger" live="alert" title="Could not create the key">
                  {refused}
                </Notice>
              )}
            </div>
          </fieldset>
        )}
      </Modal>
      {dialog}
    </>
  )
}

type KeyKind = "api" | "deploy"

/** The two kinds of key an administrator may make, as the sentence each one means. */
const KINDS: { value: KeyKind; title: string; hint: string; Mark: typeof Key }[] = [
  {
    value: "api",
    title: "API key",
    hint: "Scripts and tools get the permissions of the role you choose.",
    Mark: Key,
  },
  {
    value: "deploy",
    title: "Deploy key",
    hint: "Only deploy and configure the projects you allow.",
    Mark: Rocket,
  },
]

/**
 * Which kind of key, drawn as `RoleChoice` draws a role: cards with their
 * sentence, since the difference is the sentence.
 */
function KindChoice({ value, onChange }: { value: KeyKind; onChange: (kind: KeyKind) => void }) {
  const name = useId()
  return (
    // A group rather than a fieldset: inside one, Chromium gives the cards no
    // height when something beside it leaves, as the roles do for a deploy key.
    <div role="group" aria-labelledby={name} className="min-w-0 space-y-1.5">
      <p id={name} className="text-body font-medium">
        Kind
      </p>
      <ChoiceGrid mode="single" join="always" label="Kind">
        {KINDS.map(({ value: kind, title, hint, Mark }) => (
          <ChoiceCard
            key={kind}
            selected={value === kind}
            onClick={() => onChange(kind)}
            title={title}
            verb={title}
            description={hint}
            mark={Mark}
          />
        ))}
      </ChoiceGrid>
    </div>
  )
}

/**
 * Which deployments a deploy key reaches, or an MCP key's deployment grant:
 * all of them, the ones made later included, or the ones ticked — a key for
 * one repository's pipeline that leaks then reaches that one application, not
 * the server's every one. The list is the fleet the deployment pages read,
 * drawn as each project draws itself there.
 */
export function DeploymentChoice({
  every,
  onEvery,
  chosen,
  onChosen,
  label = "Deployments",
  idPrefix = "deploy-key",
}: {
  every: boolean
  onEvery: (every: boolean) => void
  chosen: ReadonlySet<number>
  onChosen: (chosen: ReadonlySet<number>) => void
  label?: string
  idPrefix?: string
}) {
  const projects = useProjects()
  const [query, setQuery] = useState("")
  const fleet = [...projects.values()].sort((a, b) => a.name.localeCompare(b.name))
  const words = query.trim().toLocaleLowerCase()
  const shown = words ? fleet.filter((d) => d.name.toLocaleLowerCase().includes(words)) : fleet
  const toggle = (id: number, on: boolean) => {
    const next = new Set(chosen)
    if (on) next.add(id)
    else next.delete(id)
    onChosen(next)
  }
  return (
    <Field
      label={label}
      hint={
        every
          ? "Every deployment on this server, including the ones made after the key."
          : chosen.size === 0
            ? "Tick at least one. A key limited to some deployments also reaches the ones it creates."
            : `Only ${plural(chosen.size, "deployment")}, and the ones the key creates from its own drafts.`
      }
    >
      <div className="min-w-0 space-y-2">
        <Segments
          label="Which deployments the key reaches"
          fill
          value={every ? "every" : "some"}
          onChange={(next) => onEvery(next === "every")}
          options={[
            { value: "every", label: "Every deployment" },
            { value: "some", label: "Only these" },
          ]}
        />
        {!every &&
          (fleet.length === 0 ? (
            <EmptyNote>There are no deployments to choose from yet.</EmptyNote>
          ) : (
            <>
              {fleet.length > 6 && (
                <SearchInput
                  aria-label="Search deployments"
                  clearable
                  clearLabel="Clear the deployment filter"
                  stopEscape
                  placeholder="Search deployments…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
              <ul
                aria-label="Deployments"
                className="max-h-64 divide-y divide-hairline overflow-y-auto rounded-lg bg-surface-sunken"
              >
                {shown.map((deployment) => {
                  const id = `${idPrefix}-${deployment.id}`
                  return (
                    <li key={deployment.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
                      <Checkbox
                        id={id}
                        checked={chosen.has(deployment.id)}
                        onCheckedChange={(checked) => toggle(deployment.id, checked === true)}
                      />
                      <label
                        htmlFor={id}
                        className="flex min-w-0 flex-1 items-center gap-2 text-body"
                      >
                        <ProjectMark deployment={deployment} size="xs" />
                        <span className="truncate font-medium">{deployment.name}</span>
                        <span className="truncate text-hint text-muted-foreground">
                          {deployment.environmentName}
                        </span>
                      </label>
                    </li>
                  )
                })}
                {shown.length === 0 && (
                  <li className="px-3 py-2.5">
                    <EmptyNote>No deployment matches this search.</EmptyNote>
                  </li>
                )}
              </ul>
            </>
          ))}
      </div>
    </Field>
  )
}

/**
 * What a deploy key does and never does, as two short lists rather than a
 * paragraph: the second list is the one read when deciding whether to put
 * the key in a pipeline at all, so it is not a clause at the end of the first.
 */
function DeployKeyReach() {
  return (
    <div className="min-w-0 space-y-3">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <ReachList title="It can" items={DEPLOY_KEY_CAN} mark={Check} />
        <ReachList title="It can’t" items={DEPLOY_KEY_CANNOT} mark={Slash} />
      </div>
      <FormNote>{DEPLOY_KEY_HOST_RULE}</FormNote>
    </div>
  )
}

function ReachList({
  title,
  items,
  mark: Mark,
}: {
  title: string
  items: string[]
  mark: typeof Check
}) {
  return (
    <section className="min-w-0 space-y-1.5" aria-label={title}>
      <h3 className="text-body font-medium">{title}</h3>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item} className="flex min-w-0 gap-2 text-hint text-muted-foreground">
            <Mark aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * `jd` for another machine: the dashboard serves the build it ships for its
 * own Linux, so the link is only as wide as that. Any other system builds it
 * from the repository.
 */
function CliDownload() {
  return (
    <FormNote>
      On Linux with the same architecture as this server,{" "}
      <a href={CLI_DOWNLOAD} download="jd" className={INLINE_LINK}>
        download jd
      </a>
      . Otherwise, run <code>go build ./cmd/jd</code> in the repository’s <code>backend</code>{" "}
      directory. To generate a deployment API client, use the{" "}
      {/* A new tab: following it here would leave the dialog that shows the
          secret once. */}
      <a
        href={OPENAPI_DESCRIPTION}
        target="_blank"
        rel="noopener noreferrer"
        className={INLINE_LINK}
      >
        OpenAPI description
      </a>
      .
    </FormNote>
  )
}
