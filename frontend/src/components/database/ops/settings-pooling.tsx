"use client"

import { Explain } from "@/components/explain"
import { useId, useState } from "react"
import { Plus, Trash } from "@/components/icons"
import { del, errorMessage, put } from "@/lib/api"
import { Answered } from "@/components/answered"
import { notify } from "@/lib/toast"
import type { DbPooler, DbPoolerChange, DbPoolerStats } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { useEdits } from "@/hooks/use-edits"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { Segments } from "@/components/segments"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { Field, FieldRow, FormFact, FormNote } from "@/components/form"
import { CopyAction } from "@/components/copy"
import { Detail, DetailList } from "@/components/detail-list"
import { SETTING_FACTS } from "@/components/database/ops/fact-columns"
import { ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { read, record } from "@/components/database/home/read"
import { EngineMark } from "@/components/database/kit"
import { firewallOutcome } from "@/components/database/ops/settings-model"
import {
  AUTH_MODES,
  POOL_MODES,
  draftOfPooling,
  micros,
  poolerAddresses,
  poolerCaptions,
  poolerReading,
  poolingChanges,
  poolingProblems,
  poolingSettings,
  restartsPooler,
  statTotals,
  type PoolingDraft,
} from "@/components/database/ops/settings-pooling-model"
import { usePendingReport } from "@/components/database/ops/settings-pending"
import { useDatabase } from "@/components/database/shell/database-context"
import { plural } from "@/lib/format"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * The pooler in front of a PostgreSQL server: PgBouncer, run by the dashboard
 * beside the database. One section turns it on and says how it behaves, with
 * its figures as a few facts; one lists where it is reached; and one reads
 * its pools, each on a line.
 *
 * The figures are read once for the page (`SHOW POOLS` and `SHOW STATS`, while
 * it is open) and said in four rows: who is connected and who waits, the
 * server connections, how long a client waits at the pooler itself. They were
 * a list of six facts and two tables under a heading of their own, and the
 * second table repeated the list.
 *
 * Anyone may read it. Turning it on, changing it and turning it off are an
 * administrator's, because each one runs or replaces a container; turning it
 * off also needs the destructive capability, since it drops the connections
 * going through it.
 */
export function PoolingSections({ confirm }: { confirm: (request: ConfirmRequest) => void }) {
  const { id } = useDatabase()
  const poll = usePoll(
    (signal) =>
      read<DbPooler>(
        `/databases/${id}/pooler`,
        (answer) => record(answer.settings) && record(answer.limits),
        undefined,
        signal,
      ),
    5000,
    [id],
  )
  const pooler = poll.data
  const running = Boolean(pooler?.enabled && pooler.state === "running")
  const figures = usePoll(
    (signal) =>
      read<DbPoolerStats>(
        `/databases/${id}/pooler/stats`,
        (answer) => Array.isArray(answer.pools) && Array.isArray(answer.stats),
        undefined,
        signal,
      ),
    5000,
    [id],
    { enabled: running },
  )
  if (!pooler) {
    return (
      <SettingSection id="pooler" title="Connection pooler">
        {poll.error ? (
          <ErrorState what="the pooler" error={poll.error} onRetry={poll.refresh} />
        ) : (
          <LoadingRows rows={3} />
        )}
      </SettingSection>
    )
  }
  const stats = running ? figures.data : undefined
  return (
    <>
      <Answered by={poll}>
        <PoolerSection
          pooler={pooler}
          asked={poll.asked}
          stats={stats}
          statsError={running && !stats ? figures.error : undefined}
          onStatsRetry={figures.refresh}
          refresh={poll.refresh}
          confirm={confirm}
        />
      </Answered>
      {pooler.enabled && <AddressesSection pooler={pooler} />}
      {pooler.enabled && stats && <PoolsSection stats={stats} />}
    </>
  )
}

function PoolerSection({
  pooler,
  asked,
  stats,
  statsError,
  onStatsRetry,
  refresh,
  confirm,
}: {
  pooler: DbPooler
  /** When it was asked for (`PollState.asked`). */
  asked?: number
  /** What the running pooler reports; nothing while it is off, stopped or being read. */
  stats: DbPoolerStats | undefined
  statsError: Error | undefined
  onStatsRetry: () => void
  refresh: () => void
  confirm: (request: ConfirmRequest) => void
}) {
  const { id, conn, engine, status } = useDatabase()
  const { can } = useAuth()
  const admin = can("system.admin")
  // A protected connection refuses every change to its pooler (one mode of it
  // writes to the database), for every role: the controls are not drawn.
  const locked = Boolean(conn.readOnly)
  const editable = admin && !locked
  const field = useId()
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  const {
    saved,
    draft,
    next,
    set: type,
    discard,
    settle,
  } = useEdits<PoolingDraft>(
    draftOfPooling(pooler.enabled ? pooler.settings : pooler.defaults),
    asked,
  )
  const problems = poolingProblems(draft, pooler.limits)
  const invalid = Boolean(problems.poolSize || problems.maxClientConn)
  const changes = pooler.enabled ? poolingChanges(saved, next) : 0
  const set = (patch: Partial<PoolingDraft>) => {
    type(patch)
    setRefusal(undefined)
  }
  const reading = poolerReading(pooler)
  usePendingReport("pooler", {
    edits: changes > 0 ? [{ name: "Pooler", state: "changed" }] : [],
  })

  const apply = async () => {
    const settings = poolingSettings(next, pooler.limits)
    if (!settings) return false
    setSaving(true)
    setRefusal(undefined)
    try {
      const done = await put<DbPoolerChange>(`/databases/${id}/pooler`, settings)
      settle()
      const said = done.firewall ? firewallOutcome(done.firewall, done.pooler.port) : ""
      if (done.firewallError) {
        notify.warning(`Pooling is on, and the firewall was not changed`, {
          description: done.firewallError,
        })
      } else {
        notify.success(
          pooler.enabled ? `Saved the pooler of ${conn.name}` : `Pooling is on for ${conn.name}`,
          { description: said || undefined },
        )
      }
      for (const warning of done.warnings) notify.warning(warning)
      refresh()
      status.refresh()
      return true
    } catch (err) {
      setRefusal(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const turnOff = () =>
    confirm({
      title: `Turn off pooling for ${conn.name}`,
      confirmLabel: "Turn off",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: conn.name,
        facts: (
          <FormFact label="Container" mono>
            {pooler.container}
          </FormFact>
        ),
      },
      description: (
        <>
          <p>
            Removes {pooler.container} and the private network it shares with the database. Every
            connection going through it is dropped, and a deployment that reads{" "}
            <span className="font-id">{pooler.reference}</span> stops reaching the database until it
            is pointed at the plain reference.
          </p>
          <p>
            The database, its data and this connection are left as they are.
            {pooler.settings.authMode === "auth_query"
              ? " The account and function auth_query added to the database are removed."
              : ""}
          </p>
        </>
      ),
      action: async () => {
        await del(`/databases/${id}/pooler`)
        discard()
        notify.success(`Pooling is off for ${conn.name}`)
        refresh()
        status.refresh()
      },
    })

  const state = pooler.enabled ? (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Status tone={reading.tone} label={reading.word} />
      <MonoValue value={pooler.image} className="min-w-0 text-hint text-muted-foreground" />
      {pooler.state !== "running" && pooler.state !== "missing" && (
        <span>starts with its database</span>
      )}
    </span>
  ) : (
    <span className="flex">
      <Status tone="unknown" label="Off" />
    </span>
  )

  const fields = (
    <PoolerFields
      field={field}
      draft={draft}
      problems={problems}
      editable={editable}
      onChange={set}
    />
  )

  if (!pooler.enabled && !pooler.available) {
    return (
      <SettingSection id="pooler" title="Connection pooler" state={state}>
        <Notice tone="default" title="A pooler cannot be run for this connection">
          {pooler.reason}
        </Notice>
      </SettingSection>
    )
  }

  if (!pooler.enabled) {
    return (
      <SettingSection
        id="pooler"
        title="Connection pooler"
        state={state}
        actions={
          editable && (
            <Button
              size="sm"
              variant="outline"
              pending={saving}
              disabled={invalid}
              onClick={() => void apply()}
            >
              <Plus />
              Turn on
            </Button>
          )
        }
      >
        <p className="text-body leading-relaxed text-muted-foreground">
          PgBouncer shares a few server connections between many clients, in a container of its own
          beside the database.
        </p>
        {fields}
        {refusal && (
          <FormNote tone="danger" role="alert">
            It was not turned on. {refusal}
          </FormNote>
        )}
        {locked && <ProtectedNotice />}
        {!locked && !admin && <FormNote>Turning it on is an administrator&rsquo;s to do.</FormNote>}
      </SettingSection>
    )
  }

  return (
    <SettingForm
      name="Connection pooler"
      onSave={apply}
      dirty={changes > 0}
      changes={changes}
      saving={saving}
      invalid={invalid}
      canEdit={editable}
      applies="immediately"
      onDiscard={() => {
        discard()
        setRefusal(undefined)
      }}
      error={refusal && `It was not saved. ${refusal}`}
      note={
        restartsPooler(saved, next) &&
        "Changing how clients authenticate restarts the pooler, which drops the connections going through it. Every other change is reloaded without dropping any."
      }
    >
      <SettingSection
        id="pooler"
        title="Connection pooler"
        state={state}
        status={settingStatus({ dirty: changes > 0, refused: changes > 0 && Boolean(refusal) })}
        actions={
          editable &&
          can("destructive") && (
            <Button size="sm" variant="outline" onClick={turnOff}>
              <Trash />
              Turn off
            </Button>
          )
        }
      >
        <PoolerFacts pooler={pooler} stats={stats} failed={Boolean(statsError)} />
        {statsError && (
          <ErrorState what="the pooler's statistics" error={statsError} onRetry={onStatsRetry} />
        )}
        {pooler.state === "missing" && (
          <Notice tone="warning" title="The pooler's container is gone">
            Something removed {pooler.container}.
            {editable && (
              <Button
                size="xs"
                variant="outline"
                className="mt-2 block"
                pending={saving}
                disabled={invalid}
                onClick={() => void apply()}
              >
                Build it again
              </Button>
            )}
          </Notice>
        )}
        {!pooler.inSync && pooler.state !== "missing" && (
          <Notice tone="warning" title="The pooler holds an old password">
            The connection&rsquo;s password has changed since the pooler was given it. It is written
            again within a minute.
            {editable && (
              <Button
                size="xs"
                variant="outline"
                className="mt-2 block"
                pending={saving}
                disabled={invalid}
                onClick={() => void apply()}
              >
                Write it now
              </Button>
            )}
          </Notice>
        )}
        {fields}
        {editable && !can("destructive") && (
          <FormNote>
            Turning it off drops the connections through it, which your role may not do.
          </FormNote>
        )}
        {locked && <ProtectedNotice />}
        {!locked && !admin && (
          <FormNote>Changing the pooler or turning it off is an administrator&rsquo;s.</FormNote>
        )}
      </SettingSection>
    </SettingForm>
  )
}

function ProtectedNotice() {
  return (
    <FormNote data-slot="pooler-protected">
      <span className="font-medium text-foreground">This connection is protected.</span> Its pooler
      is turned on, changed or turned off once the protection is taken off under General; its
      figures are still read.
    </FormNote>
  )
}

/** The four settings. Read-only text for a role that may not change them. */
function PoolerFields({
  field,
  draft,
  problems,
  editable,
  onChange,
}: {
  field: string
  draft: PoolingDraft
  problems: ReturnType<typeof poolingProblems>
  editable: boolean
  onChange: (patch: Partial<PoolingDraft>) => void
}) {
  const mode = POOL_MODES.find((one) => one.value === draft.poolMode)
  const auth = AUTH_MODES.find((one) => one.value === draft.authMode)
  if (!editable) {
    return (
      <DetailList stackOnNarrow className={SETTING_FACTS}>
        <Detail label="Pool mode">{mode?.label}</Detail>
        <Detail label="Pool size" className="numeric">
          {draft.poolSize} per database and account
        </Detail>
        <Detail label="Clients" className="numeric">
          up to {draft.maxClientConn}
        </Detail>
        <Detail label="Authentication">{auth?.label}</Detail>
      </DetailList>
    )
  }
  return (
    <>
      <Field label="Pool mode" hint={mode?.line} info={mode?.hint}>
        <Segments
          scrollable
          label="Pool mode"
          value={draft.poolMode}
          onChange={(poolMode) => onChange({ poolMode })}
          options={POOL_MODES.map(({ value, label }) => ({ value, label }))}
        />
      </Field>
      <FieldRow>
        <Field
          label="Pool size"
          htmlFor={`${field}-size`}
          info={
            <>
              Server connections kept for each database and account. The server&rsquo;s own limit is
              shared by every pool, so a pool size larger than{" "}
              <span className="font-id">max_connections</span> divided by the number of pools only
              queues the difference.
            </>
          }
          error={problems.poolSize}
        >
          <Input
            id={`${field}-size`}
            inputMode="numeric"
            value={draft.poolSize}
            onChange={(event) => onChange({ poolSize: event.target.value })}
            autoComplete="off"
            className="numeric"
          />
        </Field>
        <Field
          label="Max clients"
          htmlFor={`${field}-clients`}
          info="Clients that may be connected to the pooler at once."
          error={problems.maxClientConn}
        >
          <Input
            id={`${field}-clients`}
            inputMode="numeric"
            value={draft.maxClientConn}
            onChange={(event) => onChange({ maxClientConn: event.target.value })}
            autoComplete="off"
            className="numeric"
          />
        </Field>
      </FieldRow>
      <Field label="Authentication" info={auth?.hint}>
        <Segments
          scrollable
          label="Authentication"
          value={draft.authMode}
          onChange={(authMode) => onChange({ authMode })}
          options={AUTH_MODES.map(({ value, label }) => ({
            value,
            label,
            mono: value === "auth_query",
          }))}
        />
      </Field>
    </>
  )
}

/**
 * The running pooler's figures as four facts: the pooler itself and where it
 * listens, its clients and the work they send, the server connections it
 * holds and what a query costs there, and how long a client waits for one.
 * The rows stand from the first paint, grey until the figures land, so their
 * landing moves nothing. Off, the sentence under the head says what it is.
 */
function PoolerFacts({
  pooler,
  stats,
  failed,
}: {
  pooler: DbPooler
  stats?: DbPoolerStats
  /** The figures could not be read: the error says so above, and the rows stop waiting. */
  failed: boolean
}) {
  const running = pooler.state === "running"
  const bind = pooler.port
    ? `${pooler.exposure === "public" ? "0.0.0.0" : pooler.exposure === "private" ? "one address" : "127.0.0.1"}:${pooler.port}`
    : `:${pooler.linkedPort}`
  const says = stats ? poolerCaptions(stats) : undefined
  const unused = running && stats !== undefined && !says
  const pending =
    running && !stats && !failed ? (
      <Skeleton className="inline-block h-3 w-40 max-w-full align-middle" />
    ) : (
      <span className="text-muted-foreground">not read</span>
    )
  return (
    <DetailList
      stackOnNarrow
      aria-label="The pooler's figures"
      data-slot="pooler-facts"
      className={SETTING_FACTS}
    >
      <Detail label="Pooler" className="wrap-anywhere">
        <span className="font-id">{pooler.container ?? "not running"}</span>
        <span className="text-muted-foreground">
          {" "}
          · {stats?.version ? `PgBouncer ${stats.version}` : "PgBouncer"} ·{" "}
          <span className="font-id">{bind}</span>
        </span>
      </Detail>
      <Detail label="Clients">
        <span className="numeric" data-slot="pooler-work">
          {says ? (
            <>
              {says.clients}
              {says.waiting && <span className="text-warning">, {says.waiting}</span>}
              {" · "}
              {says.work}
            </>
          ) : unused ? (
            "nothing has gone through it yet"
          ) : (
            pending
          )}
        </span>
      </Detail>
      <Detail label="Server connections">
        <span className="numeric" data-slot="pooler-cost">
          {says
            ? `${says.active}, ${says.idle} · ${says.cost}`
            : unused
              ? "no client yet"
              : pending}
        </span>
      </Detail>
      <Detail label="Wait">
        <span className={cn("numeric", says?.waiting && "text-warning")} data-slot="pooler-wait">
          {says ? (
            <>
              {says.wait}
              {says.longest && `, ${says.longest}`}
            </>
          ) : unused ? (
            "nobody has waited"
          ) : (
            pending
          )}
        </span>
      </Detail>
    </DetailList>
  )
}

/** Where the pooler is reached, and the reference a deployment holds for it. */
function AddressesSection({ pooler }: { pooler: DbPooler }) {
  const { conn } = useDatabase()
  const rows = poolerAddresses(pooler, conn.host || "127.0.0.1")
  const anywhere = pooler.exposure === "public"
  return (
    <SettingSection
      id="addresses"
      title="Where it is reached"
      state={
        <span className="flex items-center gap-1.5">
          {anywhere ? (
            <Status verdict="warning" label="Published to anywhere" />
          ) : (
            "Published on this server only"
          )}
          <Explain label="Why it is published there">
            {anywhere
              ? "The pooler is published on every interface because the database was opened to anywhere under Network. Restricting it there brings the pooler back to this server."
              : "Opening the database to anywhere under Network moves the pooler with it; nothing else does. A database that refuses unencrypted connections keeps its pooler on this server."}
          </Explain>
        </span>
      }
    >
      <div className="divide-y divide-hairline" role="list" aria-label="Pooler addresses">
        {rows.map((row) => (
          <AddressRow
            key={row.id}
            label={row.label}
            caption={
              row.id === "host"
                ? "the direct string with this address; Connect shows it with the password"
                : undefined
            }
            value={row.address}
          />
        ))}
        <AddressRow label="Deployment reference" value={pooler.reference} />
      </div>
      {anywhere && (
        <FormNote tone="warning">
          The pooler does not encrypt: what is sent through it can be read and changed on the way.
        </FormNote>
      )}
    </SettingSection>
  )
}

function AddressRow({ label, caption, value }: { label: string; caption?: string; value: string }) {
  return (
    <div role="listitem" className="flex min-w-0 items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-hint wrap-anywhere text-muted-foreground">
          {label}
          {caption && ` · ${caption}`}
        </p>
        <p className="font-id text-body wrap-anywhere">
          <MonoValue value={value} />
        </p>
      </div>
      <CopyAction text={value} label={`Copy ${label.toLowerCase()}`} />
    </div>
  )
}

/** The columns of a pool's line from `sm`, where there is room to read down them. */
const POOL_COLUMNS = "sm:grid sm:grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_5.5rem] sm:gap-x-4"

/**
 * One reading of a pool: a cell of its column on a desk, a fact of the line
 * under the pool's name on a phone, where the dot before a line's first fact
 * falls outside the frame.
 */
function PoolFact({ children }: { children: React.ReactNode }) {
  return (
    <span className="numeric relative text-hint text-muted-foreground max-sm:pl-4 sm:text-right sm:text-body sm:text-foreground">
      <span aria-hidden className="absolute inset-y-0 left-0 w-4 text-center text-faint sm:hidden">
        ·
      </span>
      {children}
    </span>
  )
}

/**
 * The pools, one a line: the database and the account, its clients, its
 * server connections, the longest a client has waited. Read down their
 * columns from `sm`; on a phone each line says its three readings in words
 * under its name, where a table lost two of its columns off the edge.
 *
 * The lifetime total stays here even if every pool has since closed.
 * When several databases use the pooler, each has its own count below.
 */
function PoolsSection({ stats }: { stats: DbPoolerStats }) {
  const { queries } = statTotals(stats.stats)
  if (stats.pools.length === 0 && queries === 0) return null
  return (
    <SettingSection
      id="pools"
      title="Pools"
      state={
        <span className="numeric">
          {plural(stats.pools.length, "pool")} · {plural(queries, "query", "queries")} so far
        </span>
      }
    >
      {stats.pools.length > 0 && (
        <div>
          <div
            aria-hidden
            className={cn("eyebrow hidden border-b border-hairline pb-2 text-right", POOL_COLUMNS)}
          >
            <span className="text-left">Database · Account</span>
            <span>Clients</span>
            <span>Servers</span>
            <span>Longest wait</span>
          </div>
          <ul aria-label="Pools" className="@container/pools divide-y divide-hairline">
            {stats.pools.map((pool) => (
              <li
                key={`${pool.database}:${pool.user}`}
                data-pool={`${pool.database}:${pool.user}`}
                className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 py-2.5", POOL_COLUMNS)}
              >
                <span className="w-full min-w-0 truncate font-id text-body sm:w-auto @max-3xs/pools:wrap-anywhere @max-3xs/pools:whitespace-normal">
                  {pool.database}
                  <span className="text-muted-foreground"> · {pool.user}</span>
                </span>
                {/* Columns on a desk; on a phone a line of facts, its dots drawn as a `FactLine`'s. */}
                <span className="block w-full min-w-0 overflow-hidden sm:contents">
                  <span className="-ml-4 flex flex-wrap sm:contents">
                    <PoolFact>
                      {pool.clActive} active
                      {pool.clWaiting > 0 && (
                        <span className="text-warning">, {pool.clWaiting} waiting</span>
                      )}
                      <span className="sm:hidden"> clients</span>
                    </PoolFact>
                    <PoolFact>
                      {pool.svActive} active, {pool.svIdle + pool.svUsed} idle
                      <span className="sm:hidden"> servers</span>
                    </PoolFact>
                    <PoolFact>
                      <span className="sm:hidden">waited </span>
                      {pool.maxWaitSec} s
                    </PoolFact>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {stats.stats.length > 1 && (
        <ul aria-label="Databases through the pooler" className="divide-y divide-hairline">
          {stats.stats.map((stat) => (
            <li
              key={stat.database}
              className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5"
            >
              <span className="min-w-0 truncate font-id text-body">{stat.database}</span>
              <span className="numeric text-hint text-muted-foreground">
                {stat.avgQueryCount} queries a second · {micros(stat.avgQueryTime)} a query · waits{" "}
                {micros(stat.avgWaitTime)} · {plural(stat.totalQueryCount, "query", "queries")} so
                far
              </span>
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  )
}
