"use client"

import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { networkOf } from "@/lib/clients"
import { useBreakpoint } from "@/lib/breakpoints"
import { calendarDate, plural, relativeTime, timestamp } from "@/lib/format"
import type { AttackSummary, Attacker, BlocksView, TriedAccount } from "@/lib/types"
import { cn } from "@/lib/utils"
import type { PollState } from "@/hooks/use-poll"
import { Section } from "@/components/section"
import { Segments } from "@/components/segments"
import { addressVerbs } from "@/components/security/address-verbs"
import { useBlockAddress } from "@/components/security/logins-actions"
import {
  FAILED_WINDOWS,
  attemptsWords,
  blockedBy,
  failedSourceWords,
  triedAccountWords,
  triedWords,
  windowWords,
} from "@/components/security/logins-reading"
import {
  WaitingItems,
  WaitingRows,
  LARGE_ROW,
  LIST_ROW,
  LoginList,
  LoginTable,
  NothingRow,
  TABLE_ROW,
  noRecord,
} from "@/components/security/logins-table"
import { Address } from "@/components/security/marks"
import { EmptyState, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"

// The address keeps the width an IPv4 one takes with its mark: it is what the
// row is about, and the words beside it are the ones that may be cut.
const ADDRESS_COLUMNS =
  "grid-cols-[minmax(9rem,1.1fr)_5.5rem_4.5rem_minmax(0,1fr)_5.5rem_5.5rem_minmax(0,1.15fr)_6.5rem]"
const ACCOUNT_COLUMNS = "grid-cols-[minmax(0,1fr)_6rem_6rem_minmax(0,1fr)_7rem]"
const ROW_HEIGHT = "h-12"
const ITEM_HEIGHT = "h-16"
// At large text the address reads whole: its verbs go under it, and a fact that
// has no room beside another takes the next line.
const LARGE_ITEM = cn(
  LARGE_ROW,
  "@max-3xs/logins:flex-wrap @max-3xs/logins:justify-end @max-3xs/logins:gap-y-1",
)
const LARGE_FACTS =
  "@max-3xs/logins:flex-wrap @max-3xs/logins:justify-between @max-3xs/logins:gap-x-3 @max-3xs/logins:gap-y-0"

const ADDRESS_HEADING = [
  { label: "Address" },
  { label: "Network" },
  { label: "Attempts", right: true },
  { label: "Accounts tried" },
  { label: "First seen" },
  { label: "Last seen" },
  { label: "Blocked" },
  { label: "Actions", hidden: true },
]

const ACCOUNT_HEADING = [
  { label: "Account tried" },
  { label: "Attempts", right: true },
  { label: "Addresses", right: true },
  { label: "On this server" },
  { label: "Last tried" },
]

/**
 * Who is trying: the failed attempts in the chosen window folded by address
 * (the ranking a firewall rule answers), then by the account name tried (a
 * wordlist of root and admin is noise; a real account's name in it is not).
 * Each address says whether something already refuses it, from the firewall,
 * fail2ban or CrowdSec, and offers Block where nothing does.
 */
export function FailedView({
  summary,
  blocks,
  denied,
  hours,
  onHours,
  onBlocked,
}: {
  summary: PollState<AttackSummary>
  blocks: PollState<BlocksView>
  denied: string[]
  hours: number
  onHours: (hours: number) => void
  onBlocked: () => void
}) {
  const { data, error, refresh } = summary
  const blocking = useBlockAddress(() => {
    onBlocked()
    refresh()
  })

  if (noRecord(error) && !data) {
    return (
      <EmptyState
        data-slot="no-record"
        title="No failed-login record can be read on this server"
        description={error?.message}
        action={
          <Button asChild size="xs" variant="outline">
            <Link href="/packages">Packages</Link>
          </Button>
        }
      />
    )
  }

  const blockedOf = (address: string) =>
    blocking.blocked.includes(address) ? ["firewall"] : blockedBy(address, blocks.data, denied)
  const none = data && data.attempts === 0
  return (
    <>
      <WindowLine summary={data} hours={hours} onHours={onHours} />
      {error && !data ? (
        <ErrorState error={error} onRetry={refresh} retryable what="failed attempts" />
      ) : none ? (
        <p data-slot="no-failed" className="text-body text-muted-foreground">
          No failed attempt in the last {windowWords(data.windowHours)}.
        </p>
      ) : (
        <>
          <Section
            title="By address"
            count={
              data &&
              `${attemptsWords(data)} ${data.attempts === 1 ? "attempt" : "attempts"} from ${plural(data.addresses, "address", "addresses")}`
            }
          >
            <AddressTable attackers={data?.attackers} blockedOf={blockedOf} blocking={blocking} />
          </Section>
          {(!data || (data.accounts?.length ?? 0) > 0) && (
            <Section title="By account" count={data?.accounts?.length}>
              <AccountTable accounts={data?.accounts} />
            </Section>
          )}
        </>
      )}
    </>
  )
}

/**
 * The window the attempts are counted over, and where they were read from
 * when that is not the journal, or when the source begins inside the window
 * (a journal kept in memory starts at the last boot).
 */
function WindowLine({
  summary,
  hours,
  onHours,
}: {
  summary: AttackSummary | undefined
  hours: number
  onHours: (hours: number) => void
}) {
  const facts = [
    summary && failedSourceWords(summary),
    summary?.begins && `the record begins ${calendarDate(summary.begins)}`,
    summary?.capped && "the read stopped early, so every count is a floor",
  ].filter(Boolean)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <Segments
        label="Window"
        scrollable
        value={String(hours)}
        onChange={(value) => onHours(Number(value))}
        options={FAILED_WINDOWS.map((h) => ({
          value: String(h),
          label: h === 24 ? "24 hours" : windowWords(h),
        }))}
      />
      {facts.length > 0 && (
        <span data-slot="failed-source" className="min-w-0 text-hint text-muted-foreground">
          {facts.join(" · ")}
        </span>
      )}
    </div>
  )
}

type Blocking = ReturnType<typeof useBlockAddress>

function AddressTable({
  attackers,
  blockedOf,
  blocking,
}: {
  attackers: Attacker[] | undefined
  blockedOf: (address: string) => string[]
  blocking: Blocking
}) {
  const wide = useBreakpoint("lg")
  if (!wide) {
    return (
      <LoginList label="Failed attempts by address">
        {!attackers ? (
          <WaitingItems rows={4} height={ITEM_HEIGHT} />
        ) : (
          attackers.map((attacker) => (
            <AddressItem
              key={attacker.address}
              attacker={attacker}
              blocked={blockedOf(attacker.address)}
              blocking={blocking}
            />
          ))
        )}
      </LoginList>
    )
  }
  return (
    <LoginTable
      label="Failed attempts by address"
      columns={ADDRESS_COLUMNS}
      heading={ADDRESS_HEADING}
      busy={!attackers}
    >
      {!attackers ? (
        <WaitingRows rows={4} height={ROW_HEIGHT} columns={ADDRESS_COLUMNS} cells={7} />
      ) : attackers.length === 0 ? (
        <NothingRow height={ROW_HEIGHT}>No attempt named an address.</NothingRow>
      ) : (
        <div role="rowgroup">
          {attackers.map((attacker) => (
            <AddressRow
              key={attacker.address}
              attacker={attacker}
              blocked={blockedOf(attacker.address)}
              blocking={blocking}
            />
          ))}
        </div>
      )}
    </LoginTable>
  )
}

function Tried({ attacker }: { attacker: Attacker }) {
  const { head, more } = triedWords(attacker)
  if (!head) return <span className="text-faint">none recorded</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={attacker.users.join(", ")}>
      <span className="truncate font-id">{head}</span>
      {more > 0 && <span className="numeric shrink-0 text-muted-foreground">+{more}</span>}
    </span>
  )
}

function AddressActions({
  attacker,
  blocked,
  blocking,
}: {
  attacker: Attacker
  blocked: string[]
  blocking: Blocking
}) {
  const router = useRouter()
  const busy = blocking.blocking === attacker.address
  return (
    <span className="flex items-center justify-end gap-1">
      {blocking.may && blocked.length === 0 && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          aria-label={`Block ${attacker.address}`}
          onClick={() => void blocking.block(attacker.address)}
        >
          {busy ? "Blocking…" : "Block"}
        </Button>
      )}
      <VerbMenu
        label={`Actions for ${attacker.address}`}
        verbs={addressVerbs({ ip: attacker.address, navigate: (href) => router.push(href) })}
      />
    </span>
  )
}

function BlockedWords({ blocked }: { blocked: string[] }) {
  if (blocked.length === 0) return <span className="text-faint">—</span>
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      data-slot="blocked"
      title={blocked.join(", ")}
    >
      <span className="text-foreground">blocked</span>
      <span className="truncate text-muted-foreground">{blocked.join(", ")}</span>
    </span>
  )
}

function AddressRow({
  attacker,
  blocked,
  blocking,
}: {
  attacker: Attacker
  blocked: string[]
  blocking: Blocking
}) {
  return (
    <div
      role="row"
      data-workspace-item={attacker.address}
      data-workspace-name={attacker.address}
      className={cn(
        TABLE_ROW,
        ROW_HEIGHT,
        ADDRESS_COLUMNS,
        "hover:bg-row-hover has-aria-expanded:bg-row-hover",
      )}
    >
      <div role="cell" className="flex min-w-0 items-center">
        <Address ip={attacker.address} className="max-w-full text-foreground" />
      </div>
      <div role="cell" className="min-w-0 truncate text-muted-foreground">
        {networkOf(attacker.address).label}
      </div>
      <div role="cell" className="numeric text-right text-foreground">
        {attacker.attempts.toLocaleString()}
      </div>
      <div role="cell" className="min-w-0 text-muted-foreground">
        <Tried attacker={attacker} />
      </div>
      <div
        role="cell"
        className="numeric min-w-0 truncate text-muted-foreground"
        title={timestamp(attacker.first)}
      >
        {relativeTime(attacker.first)}
      </div>
      <div role="cell" className="numeric min-w-0 truncate" title={timestamp(attacker.last)}>
        {relativeTime(attacker.last)}
      </div>
      <div role="cell" className="min-w-0">
        <BlockedWords blocked={blocked} />
      </div>
      <div role="cell" className="min-w-0">
        <AddressActions attacker={attacker} blocked={blocked} blocking={blocking} />
      </div>
    </div>
  )
}

function AddressItem({
  attacker,
  blocked,
  blocking,
}: {
  attacker: Attacker
  blocked: string[]
  blocking: Blocking
}) {
  return (
    <li
      data-workspace-item={attacker.address}
      data-workspace-name={attacker.address}
      className={cn(LIST_ROW, ITEM_HEIGHT, LARGE_ITEM)}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1 @max-3xs/logins:basis-full">
        <span className={cn("flex min-w-0 items-center gap-2", LARGE_FACTS)}>
          <Address ip={attacker.address} className="min-w-0 text-foreground" />
          <span className="flex-1 @max-3xs/logins:hidden" />
          <span className="numeric shrink-0 text-body">{attacker.attempts.toLocaleString()}</span>
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-2 text-hint text-muted-foreground",
            LARGE_FACTS,
          )}
        >
          <span className="min-w-0 flex-1 @max-3xs/logins:flex-initial">
            <Tried attacker={attacker} />
          </span>
          {blocked.length > 0 ? (
            <span className="shrink-0 text-foreground" data-slot="blocked">
              blocked
            </span>
          ) : (
            <span className="numeric shrink-0">{relativeTime(attacker.last)}</span>
          )}
        </span>
      </span>
      <AddressActions attacker={attacker} blocked={blocked} blocking={blocking} />
    </li>
  )
}

function AccountTable({ accounts }: { accounts: TriedAccount[] | undefined }) {
  const wide = useBreakpoint("lg")
  if (!wide) {
    return (
      <LoginList label="Failed attempts by account">
        {!accounts ? (
          <WaitingItems rows={3} height="h-12" />
        ) : (
          accounts.map((account) => (
            <li key={account.user} className={cn(LIST_ROW, "h-12")}>
              <span className="min-w-0 flex-1 truncate font-id text-body">{account.user}</span>
              <Here account={account} />
              <span className="numeric w-16 shrink-0 text-right">
                {account.attempts.toLocaleString()}
              </span>
            </li>
          ))
        )}
      </LoginList>
    )
  }
  return (
    <LoginTable
      label="Failed attempts by account"
      columns={ACCOUNT_COLUMNS}
      heading={ACCOUNT_HEADING}
      busy={!accounts}
    >
      {!accounts ? (
        <WaitingRows rows={3} height="h-11" columns={ACCOUNT_COLUMNS} cells={5} />
      ) : (
        <div role="rowgroup">
          {accounts.map((account) => (
            <div
              key={account.user}
              role="row"
              data-account={account.user}
              className={cn(TABLE_ROW, "h-11", ACCOUNT_COLUMNS, "hover:bg-row-hover")}
            >
              <div role="cell" className="min-w-0 truncate font-id text-foreground">
                {account.user}
              </div>
              <div role="cell" className="numeric text-right">
                {account.attempts.toLocaleString()}
              </div>
              <div role="cell" className="numeric text-right text-muted-foreground">
                {account.addresses.toLocaleString()}
              </div>
              <div role="cell" className="min-w-0">
                <Here account={account} />
              </div>
              <div
                role="cell"
                className="numeric min-w-0 truncate text-muted-foreground"
                title={account.last ? timestamp(account.last) : undefined}
              >
                {account.last ? relativeTime(account.last) : "—"}
              </div>
            </div>
          ))}
        </div>
      )}
    </LoginTable>
  )
}

/** Whether the name tried is an account on this server: the one fact worth a second look. */
function Here({ account }: { account: TriedAccount }) {
  const words = triedAccountWords(account)
  if (!words) return <span className="text-faint">—</span>
  return (
    <span className={words.tone === "warning" ? "text-warning" : "text-faint"}>{words.label}</span>
  )
}
