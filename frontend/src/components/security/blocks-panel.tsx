"use client"

import { useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Globe, Inspect, LockOpen, Slash } from "@/components/icons"
import { post } from "@/lib/api"
import { plural, relativeTime, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { BlockEngine, BlockedEntry, BlocksView } from "@/lib/types"
import type { useConfirm } from "@/components/confirm-dialog"
import { Explain } from "@/components/explain"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { VerbMenu, type Verb } from "@/components/verbs"
import { blockAddress, toolHref } from "@/components/security/address-verbs"
import { covers, sourceLabel } from "@/components/security/blocks"
import { releaseDecisions } from "@/components/security/crowdsec-tables"
import { holderWords } from "@/components/security/intrusion-model"
import { AddressLine, HOLD_ROW, HOLD_TABLE } from "@/components/security/line-list"
import { YOUR_ADDRESS } from "@/components/security/logins-reading"

/** Rows drawn before "Show all": a campaign leaves thousands. */
const SHOWN = 50

const HOLDERS: { value: "all" | BlockEngine; label: string }[] = [
  { value: "all", label: "All" },
  { value: "fail2ban", label: "fail2ban" },
  { value: "crowdsec", label: "CrowdSec" },
  { value: "firewall", label: "Firewall" },
]

/** Why and Until as columns of their own only where the table has the width (`@container/blocks`). */
const OWN_COLUMN = "hidden @3xl/blocks:table-cell"
const SECOND_LINE = "@3xl/blocks:hidden"
const WIDE_ONLY = "hidden @3xl/blocks:inline-flex"

type Confirm = ReturnType<typeof useConfirm>["confirm"]

/**
 * Every address anything refuses, once: fail2ban's bans, CrowdSec's decisions
 * and the firewall's denies folded by address (`/security/blocks`).
 *
 * It is the Overview's main table, which is what this page is opened for:
 * "who is kept out, by what, and until when". It was the page's fourth view
 * behind a tab, as a line list whose second column was tags; `?tab=blocked`
 * lands here now. A table read down its columns (D7): the address, who holds
 * it, why, until when, and the row's verbs behind one `⋯` — Release from the
 * engine that holds it, Look up, Block for good at the firewall. The reader's
 * own address is marked and is never offered a block.
 */
export function BlocksPanel({
  data,
  error,
  loading,
  onRetry,
  client,
  admin,
  destroy,
  confirm,
  onChanged,
}: {
  data?: BlocksView
  error?: Error
  loading: boolean
  onRetry: () => void
  /** The address this browser reaches the dashboard from. */
  client?: string
  /** May release from fail2ban and block. */
  admin: boolean
  /** May delete a CrowdSec decision, which is a destructive route. */
  destroy: boolean
  confirm: Confirm
  onChanged: () => void
}) {
  const router = useRouter()
  const [query, setQuery] = useState("")
  const [holder, setHolder] = useState<"all" | BlockEngine>("all")
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState<string>()

  const entries = useMemo(() => data?.entries ?? [], [data])
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return entries.filter(
      (entry) =>
        (holder === "all" || entry.engines.includes(holder)) &&
        (!needle ||
          entry.value.toLowerCase().includes(needle) ||
          entry.sources.some((source) =>
            `${source.ref} ${source.detail ?? ""}`.toLowerCase().includes(needle),
          )),
    )
  }, [entries, holder, query])
  const rows = all ? shown : shown.slice(0, SHOWN)
  const unread = data?.engines.filter((e) => !e.read && e.note === "not read") ?? []
  // The controls are drawn only for a list long enough to want them, and
  // stay once drawn while the list is filtered down.
  const filtered = Boolean(query || holder !== "all")
  const showFilters = entries.length > 8 || filtered

  const act = async (key: string, run: () => Promise<unknown>, done: string, fail: string) => {
    setBusy(key)
    try {
      await run()
      notify.success(done)
      onChanged()
    } catch (err) {
      notify.error(fail, err)
    } finally {
      setBusy(undefined)
    }
  }

  const verbsFor = (entry: BlockedEntry): Verb[] => {
    const mine = Boolean(client && covers(entry.value, client))
    const verbs: Verb[] = []
    if (admin) {
      for (const source of entry.sources) {
        if (source.engine === "fail2ban")
          verbs.push({
            key: `release-${source.ref}`,
            label: `Release from ${source.ref}`,
            icon: LockOpen,
            disabled: busy === entry.value,
            run: () =>
              void act(
                entry.value,
                () =>
                  post(`/fail2ban/${encodeURIComponent(source.ref)}/unban`, { ip: entry.value }),
                `${entry.value} released from ${source.ref}`,
                "Could not release",
              ),
          })
        else if (source.engine === "crowdsec" && destroy)
          verbs.push({
            key: `release-crowdsec-${source.ref}`,
            label: "Release from CrowdSec",
            icon: LockOpen,
            disabled: busy === entry.value,
            run: () =>
              confirm({
                title: `Release ${entry.value}`,
                confirmLabel: "Release",
                description: (
                  <p>
                    CrowdSec decision #{source.ref} is deleted and the address may connect again at
                    the next pull.
                  </p>
                ),
                action: async (c) => {
                  try {
                    return await releaseDecisions([source.ref], entry.value, c)
                  } finally {
                    onChanged()
                  }
                },
              }),
          })
        else if (source.engine === "firewall")
          verbs.push({
            key: `rule-${source.ref}`,
            label: `Open firewall rule ${source.ref}`,
            icon: LockOpen,
            run: () => router.push("/network/firewall"),
          })
      }
    }
    if (!entry.range)
      verbs.push(
        {
          key: "owner",
          label: "Who owns it",
          icon: Globe,
          run: () => router.push(toolHref("asn", entry.value)),
        },
        {
          key: "ptr",
          label: "Reverse lookup",
          icon: Inspect,
          run: () => router.push(toolHref("dns", entry.value, "PTR")),
        },
      )
    if (admin && !mine && !entry.engines.includes("firewall"))
      verbs.push({
        key: "block",
        label: "Block for good",
        icon: Slash,
        danger: true,
        disabled: busy === entry.value,
        run: () =>
          void act(
            entry.value,
            () => blockAddress(entry.value, "blocked from the intrusion list"),
            `${entry.value} blocked at the firewall`,
            "Could not add the rule",
          ),
      })
    return verbs
  }

  return (
    <Section
      title="Blocked now"
      count={filtered ? `${shown.length} matching` : undefined}
      actions={
        showFilters ? (
          <span className="flex max-w-full min-w-0 flex-wrap items-center gap-2 pointer-coarse:gap-y-4">
            <SearchInput
              dense
              clearable
              stopEscape
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Address or jail"
              aria-label="Search the blocked addresses"
              containerClassName="w-44 max-w-full max-md:w-full"
            />
            <Segments
              label="Held by"
              value={holder}
              options={HOLDERS.filter(
                (option) =>
                  option.value === "all" ||
                  option.value === holder ||
                  data?.engines.some((e) => e.engine === option.value && e.count > 0),
              )}
              onChange={setHolder}
              fill="auto"
              className="min-w-0 md:w-auto"
            />
          </span>
        ) : undefined
      }
    >
      {unread.length > 0 && (
        <p className="text-hint text-warning">
          {unread.map((e) => HOLDERS.find((h) => h.value === e.engine)?.label).join(" and ")} could
          not be read, so its blocks are missing here.
        </p>
      )}
      {error && !data ? (
        <ErrorState error={error} onRetry={onRetry} retryable />
      ) : loading && !data ? (
        <LoadingRows rows={4} hold />
      ) : entries.length === 0 ? (
        // An engine that was not read, or community decisions left out, is
        // not an engine holding nothing: the note says only what was listed.
        <EmptyNote>
          {unread.length > 0 || data?.communityOnly
            ? [
                "No blocked addresses are listed in this reading.",
                data?.communityOnly &&
                  `${plural(data.communityOnly, "community decision")} that touch nothing else are not listed.`,
              ]
                .filter(Boolean)
                .join(" ")
            : "Nothing is blocked right now."}
        </EmptyNote>
      ) : (
        <div className="@container/blocks flex min-w-0 flex-col gap-3">
          <Panel framed>
            <Table
              containerClassName="@container/holds"
              className={HOLD_TABLE}
              aria-label="Blocked addresses"
            >
              <TableHeader className="@max-3xs/holds:sr-only">
                <TableRow>
                  <TableHead className="pl-5">Address</TableHead>
                  <TableHead>Held by</TableHead>
                  <TableHead className={OWN_COLUMN}>Why</TableHead>
                  <TableHead className={OWN_COLUMN}>Until</TableHead>
                  <TableHead className="pr-5">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="@max-3xs/holds:block">
                {rows.map((entry) => (
                  <BlockRow
                    key={entry.value}
                    entry={entry}
                    mine={Boolean(client && covers(entry.value, client))}
                    verbs={verbsFor(entry)}
                  />
                ))}
                {rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-3 pl-5 text-muted-foreground">
                      Nothing matches.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Panel>
          {(shown.length > rows.length || data?.communityOnly || data?.truncated) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="numeric text-hint text-muted-foreground">
                {[
                  shown.length > rows.length &&
                    `${rows.length} of ${shown.length.toLocaleString()}`,
                  data?.truncated && "the list stops at 500",
                  data?.communityOnly &&
                    `${plural(data.communityOnly, "community decision")} that touch nothing else are not listed`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {shown.length > rows.length && (
                <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
                  Show all
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

type BlockSource = BlockedEntry["sources"][number]

function sourceReason(source: BlockSource) {
  if (source.engine === "firewall")
    return source.detail && source.detail !== "deny" ? source.detail : "deny rule"
  return source.detail || (source.engine === "crowdsec" ? "decision" : "repeated failures")
}

/** Why an entry is held, in a few words: a scenario, a deny rule, a jail's ban. */
function whyWords(entry: BlockedEntry): string {
  const words = entry.sources.map(sourceReason)
  const why = [...new Set(words)].join(", ")
  const inside = entry.coveredBy?.length ? `inside ${entry.coveredBy.join(", ")}` : ""
  return [why, inside].filter(Boolean).join(" · ")
}

const permanent = (source: BlockSource) => source.engine === "firewall" || source.permanent

/**
 * When the last hold on an entry ends: the latest of its holders' ends, or
 * "for good" where any of them never ends (a firewall rule, a permanent ban).
 * Nothing where no holder said.
 */
function untilWords(entry: BlockedEntry): { text: string; title?: string } {
  let latest = 0
  let forever = false
  let since: string | undefined
  for (const source of entry.sources) {
    if (permanent(source)) forever = true
    if (source.until) latest = Math.max(latest, new Date(source.until).getTime())
    if (source.since && (!since || source.since < since)) since = source.since
  }
  const title = since ? `since ${relativeTime(since)}` : undefined
  if (forever) return { text: "for good", title }
  if (latest > 0) return { text: relativeTime(new Date(latest).toISOString()), title }
  return { text: "—", title }
}

/** A shared block's latest expiry belongs to the row. Each source keeps its own here. */
function BlockSources({ entry }: { entry: BlockedEntry }) {
  return (
    <>
      <ul className="divide-y divide-hairline">
        {entry.sources.map((source) => (
          <li key={`${source.engine}:${source.ref}`} className="py-2 first:pt-0 last:pb-0">
            <p className="font-medium text-foreground">{sourceLabel(source)}</p>
            <p>{sourceReason(source)}</p>
            <p className="numeric">
              {permanent(source) ? (
                "No expiry"
              ) : source.until ? (
                <>
                  Until <time dateTime={source.until}>{timestamp(source.until)}</time>
                </>
              ) : (
                "Expiry unknown"
              )}
            </p>
          </li>
        ))}
      </ul>
      {entry.coveredBy?.length ? (
        <p className="mt-2">
          Also inside <span className="font-mono">{entry.coveredBy.join(", ")}</span>
        </p>
      ) : null}
    </>
  )
}

function BlockRow({ entry, mine, verbs }: { entry: BlockedEntry; mine: boolean; verbs: Verb[] }) {
  const holders = entry.sources.map(holderWords).join(", ")
  const why = whyWords(entry)
  const until = untilWords(entry)
  return (
    <TableRow className={HOLD_ROW} data-slot="blocked-row" data-value={entry.value}>
      {/* The reader's own mark leads the second line on a phone. From
          `@3xl` it stands beside the address where they fit together. */}
      <TableCell className="w-[60%] max-w-0 py-2.5 pl-5 @3xl/blocks:w-[28%] @5xl/blocks:w-[22%]">
        <span className="flex min-h-[1lh] min-w-0 flex-wrap items-center gap-x-2">
          <AddressLine value={entry.value} />
          {mine && (
            <Tag tone="danger" className={cn("shrink-0", WIDE_ONLY)}>
              {YOUR_ADDRESS}
            </Tag>
          )}
        </span>
        <span className={cn("block truncate text-hint text-muted-foreground", SECOND_LINE)}>
          {mine && <span className="text-destructive">{YOUR_ADDRESS} · </span>}
          {until.text === "—" ? why : `${until.text} · ${why}`}
        </span>
      </TableCell>
      <TableCell className="w-full max-w-0 py-2.5 @3xl/blocks:w-[20%] @5xl/blocks:w-[22%]">
        <Explain
          face="term"
          label={`Block sources for ${entry.value}`}
          className="block w-full text-left decoration-muted-foreground"
          entry={{
            title: <span className="font-mono">{entry.value}</span>,
            body: <BlockSources entry={entry} />,
          }}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="block min-w-0 truncate">{holders}</span>
            {entry.sources.length > 1 && (
              <span className={cn("numeric shrink-0 text-hint text-warning", WIDE_ONLY)}>
                {entry.sources.length} sources
              </span>
            )}
          </span>
          <span
            className={cn(
              "block truncate text-hint",
              entry.sources.length > 1 ? "text-warning" : "text-muted-foreground",
              SECOND_LINE,
            )}
          >
            {entry.sources.length > 1 ? `held ${entry.sources.length} times` : " "}
          </span>
          <span className="sr-only"> holding {entry.value}</span>
        </Explain>
      </TableCell>
      {/* Why is the widest column: a scenario's name is the longest thing a
          row says, and the address and holders are short. */}
      <TableCell
        className={cn("max-w-0 py-2.5 text-muted-foreground @3xl/blocks:w-full", OWN_COLUMN)}
      >
        <span className="block truncate font-mono text-hint" title={why}>
          {why}
        </span>
      </TableCell>
      <TableCell
        className={cn("numeric py-2.5 whitespace-nowrap text-muted-foreground", OWN_COLUMN)}
        title={until.title}
      >
        {until.text}
      </TableCell>
      <TableCell className="py-2 pr-5 text-right">
        {verbs.length > 0 && <VerbMenu verbs={verbs} label={`Actions for ${entry.value}`} />}
      </TableCell>
    </TableRow>
  )
}
