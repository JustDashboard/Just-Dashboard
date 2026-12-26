"use client"

import { useCallback, useMemo, useState } from "react"
import Link from "next/link"
import { NetworkDevice, Warning } from "@/components/icons"
import { get } from "@/lib/api"
import { clock, rate, relativeTime, timestamp } from "@/lib/format"
import type {
  Container,
  DockerEvent,
  DockerEventFeed,
  DockerNetwork,
  NetworkDetail,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { Explain } from "@/components/explain"
import { Section } from "@/components/section"
import { EmptyNote, ErrorState } from "@/components/state"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { TileTrend } from "@/components/sparkline"
import { LiveBytes, SeriesKey } from "@/components/live-figure"
import { Panel } from "@/components/panel"
import { ProductLogo, containerProduct } from "@/components/product-logo"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { RX, TX } from "@/components/in-out"
import { observationAge } from "@/lib/network/traffic"
import { useLiveTraffic } from "@/components/network/use-live-traffic"
import { deviceHref } from "@/components/network/interfaces/device-facts"
import { EventWho, HAPPENED } from "@/components/docker/event-marks"
import { listeningAgo } from "@/components/docker/words"
import { spanWords } from "@/lib/docker-events"
import { networkHref, type MemberReading } from "@/components/docker/networks"
import {
  RECENT_SHOWN,
  addressReading,
  joinedRows,
  namesWarning,
  networkRecent,
  shortId,
  wayOutLine,
  type AddressReading,
  type Mover,
  type RecentEntry,
} from "@/components/docker/network-overview-model"

/** The Overview's shape while the network is read, so the first block lands where it stands. */
export const NETWORK_OVERVIEW_WAITING = "flex min-w-0 flex-col gap-10"

/** Of the bridge's two-second readings, the last two minutes. */
const TREND_POINTS = 60

/**
 * What a network is doing, read top down in the order it is asked about:
 * what it is carrying now, what just happened to it, and where it leads.
 *
 * Until 10 Dec 2026 it opened on a wiring picture (where it leads on the
 * left, the network in the middle, each member on the right) over four
 * reading lines with glyph tiles. The operator had pictures taken out across
 * the dashboard: every fact the picture drew is said here as words and a
 * table, and the members it drew are the Members view, one press away.
 *
 * Each block shows only where it has something to say: a network with no
 * bridge on this server has no traffic to count, a user network's names work
 * as expected and are not mentioned, and a plain bridge's way out through
 * this server goes without saying.
 */
export function NetworkOverview({
  network,
  detail,
  members,
  containers,
  active,
  loading,
  named,
}: {
  /** The network as the list or the inspect has it; undefined while neither has landed. */
  network?: DockerNetwork
  /** The inspect: its driver options name a macvlan's card. */
  detail?: NetworkDetail
  members: MemberReading[]
  /** The live containers by id, to name who joined and left. */
  containers: Map<string, Container>
  /** Whether the Overview is on screen, so its traffic poll and event socket run only then. */
  active: boolean
  loading: boolean
  /** The name or id in the address, known before the network is read. */
  named?: string
}) {
  if (loading || !network) return <OverviewWaiting named={named} />
  const addresses = addressReading(network, members)
  return (
    <div data-slot="network-overview" className={NETWORK_OVERVIEW_WAITING}>
      {network.bridge && <Traffic device={network.bridge} active={active} addresses={addresses} />}
      <Notes network={network} addresses={network.bridge ? undefined : addresses} />
      {/* By its id: compose recreates a network under its name, and the old
          one's live events are not the new one's record. */}
      <Recent
        key={network.id}
        network={network}
        members={members}
        containers={containers}
        active={active}
      />
      <Leads network={network} options={detail?.options} members={members} />
    </div>
  )
}

/**
 * In and out on the network's bridge now, each a reading line with its last
 * two minutes at its end. They were `StatTile`s, a figure over a unit; a
 * reading page carries no row of tiles (§15 pass 2).
 *
 * The subnet's addresses, where that count is worth reading
 * (`addressReading`), are a count at the head's far end beside Live. They
 * were a third line under these two, which the waiting Overview could not
 * reserve, since the subnet is not known until the network is read: the
 * page grew by that line as it landed and moved Recent under the reader.
 */
function Traffic({
  device,
  active,
  addresses,
}: {
  device: string
  active: boolean
  addresses?: AddressReading
}) {
  const traffic = useLiveTraffic(active)
  const points = traffic.series[device]?.slice(-TREND_POINTS)
  const now = useNow(2000, active)
  const newest = points?.at(-1)
  const stale = observationAge(newest?.t, now / 1000, traffic.stepSeconds).stale
  const waiting = !traffic.lastSuccess && !traffic.error
  return (
    <Section
      title="Traffic"
      actions={
        <span className="flex min-w-0 items-center gap-4">
          {addresses && <AddressCount addresses={addresses} />}
          {waiting ? (
            <Status tone="notice" label="Connecting…" />
          ) : !newest ? (
            <Status tone="warning" label="Unavailable" />
          ) : stale || traffic.error ? (
            <Status tone="warning" label="Not updating" />
          ) : (
            <Status live tone="running" label="Live" />
          )}
        </span>
      }
    >
      {traffic.error && !newest ? (
        <ErrorState what="bridge traffic" error={traffic.error} onRetry={traffic.refresh} />
      ) : (
        <ReadingLines data-testid="network-traffic">
          {(["rx", "tx"] as const).map((direction) => {
            const incoming = direction === "rx"
            const values = points?.map((point) => point[direction])
            return (
              <ReadingLine
                key={direction}
                mark={null}
                name={<TrafficKey way={incoming ? "in" : "out"} />}
                hint={
                  values && values.length > 1 ? (
                    <span className="numeric">
                      Peak {rate(Math.max(...values))} in the last 2 min
                    </span>
                  ) : undefined
                }
                trend={
                  values &&
                  values.length > 1 && (
                    <TileTrend
                      values={values}
                      color={incoming ? RX : TX}
                      label={
                        incoming ? "In over the last two minutes" : "Out over the last two minutes"
                      }
                    />
                  )
                }
              >
                {newest ? (
                  <span className="numeric">
                    <LiveBytes value={newest[direction]} suffix="/s" />
                  </span>
                ) : (
                  <NoReading>{waiting ? "Reading the bridge" : "No bridge samples"}</NoReading>
                )}
              </ReadingLine>
            )
          })}
        </ReadingLines>
      )}
    </Section>
  )
}

/**
 * How many of a small or nearly spent subnet's addresses are taken, as a
 * count at the Traffic head's end: amber with its mark once four-fifths are.
 */
function AddressCount({ addresses }: { addresses: AddressReading }) {
  return (
    <span
      className={cn(
        "numeric flex min-w-0 items-center gap-1.5 text-hint",
        addresses.full ? "text-warning" : "text-muted-foreground",
      )}
    >
      {addresses.full && <Warning aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">
        {addresses.taken.toLocaleString()} of {addresses.capacity.toLocaleString()} addresses taken
      </span>
    </span>
  )
}

/**
 * In or out's name with the key to its line at the line's end, the dot a
 * chart's legend draws. No glyph on a mark before it: the operator had the
 * glyph-marked reading lines taken out of this page with its picture (10 Dec
 * 2026), so the lines here lead with their words.
 */
function TrafficKey({ way }: { way: "in" | "out" }) {
  return (
    <>
      <SeriesKey color={way === "in" ? RX : TX} />
      {way === "in" ? "In" : "Out"}
    </>
  )
}

/**
 * The facts that are not the expected answer, one line each: members of the
 * default bridge cannot call each other by name, and a network with no bridge
 * to count says its addresses here where they are worth a word.
 */
function Notes({ network, addresses }: { network: DockerNetwork; addresses?: AddressReading }) {
  const names = namesWarning(network)
  if (!names && !addresses) return null
  return (
    <ul className="flex flex-col gap-2" aria-label="Notes">
      {names && <NamesNote />}
      {addresses && (
        <li
          className={cn(
            "numeric flex items-center gap-2 text-body",
            addresses.full ? "text-warning" : "text-foreground",
          )}
        >
          {addresses.full && <Warning aria-hidden className="size-4 shrink-0" />}
          {addresses.taken.toLocaleString()} of {addresses.capacity.toLocaleString()} addresses
          taken
        </li>
      )}
    </ul>
  )
}

/** The default bridge's note: its members have no names to call each other by. */
function NamesNote() {
  return (
    <li className="flex items-center gap-2 text-body text-warning">
      <Warning aria-hidden className="size-4 shrink-0" />
      No names on the default bridge
      <Explain label="Why members have no names here">
        Docker&apos;s default bridge gives its containers no names to call each other by, so a
        connection string has to carry an address, which changes when the container is recreated. On
        a network of its own a container answers by its name, its service and any alias.
      </Explain>
    </li>
  )
}

/**
 * What just happened to the network: Docker's events for it, newest first —
 * made, who joined, who left — with who did it where the audit log can say.
 * Read by its id, so a network compose recreated under the same name starts
 * its own record, and followed live, so an attach while the page is open
 * rises into the list.
 */
function Recent({
  network,
  members,
  containers,
  active,
}: {
  network: DockerNetwork
  members: MemberReading[]
  containers: Map<string, Container>
  active: boolean
}) {
  const scope = useMemo(() => ({ network: network.id }), [network.id])
  const feed = usePoll<DockerEventFeed>(
    (signal) => get<DockerEventFeed>("/docker/events", { network: network.id, limit: 200 }, signal),
    30_000,
    [network.id],
    { enabled: active },
  )
  const [live, setLive] = useState<DockerEvent[]>([])
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    setLive((prev) => [...(envelope.data as DockerEvent[])].concat(prev).slice(0, 200))
  }, [])
  useSocket("/docker/events/stream", { query: scope, onMessage, enabled: active })

  const names = useMemo(() => {
    const out = new Map<string, string>()
    for (const member of members) out.set(member.id, member.name)
    for (const [id, container] of containers) out.set(id, container.name)
    return out
  }, [members, containers])
  // The polled copy first: it is the one the server laid against the audit log.
  const entries = useMemo(
    () => networkRecent([...(feed.data?.events ?? []), ...live], names, RECENT_SHOWN),
    [feed.data?.events, live, names],
  )
  const arrived = useArrivals(entries.map((entry) => entry.key))
  const now = useNow(30_000)

  return (
    <Section title="Recent">
      {feed.error && (feed.data || entries.length > 0) ? (
        <Stale form="strip" subject="events" error={feed.error} onRetry={feed.refresh} />
      ) : feed.data && !feed.data.listening && entries.length > 0 ? (
        <p role="status" className="text-hint text-warning">
          The Docker event stream is not connected.
        </p>
      ) : null}
      {feed.error && !feed.data && entries.length === 0 ? (
        <ErrorState error={feed.error} onRetry={feed.refresh} what="its recent events" />
      ) : !feed.data && entries.length === 0 ? (
        <RecentWaiting />
      ) : entries.length === 0 && feed.data && !feed.data.listening ? (
        // Not following Docker is not the same as nothing having happened.
        <EmptyNote>The Docker event stream is not connected.</EmptyNote>
      ) : entries.length === 0 ? (
        <EmptyNote>
          Nothing has happened to it since the dashboard began listening
          {feed.data?.since && Date.parse(feed.data.since) > 0
            ? `, ${listeningAgo(Date.parse(feed.data.since), now)}`
            : ""}
          .
        </EmptyNote>
      ) : (
        <ul className="-mt-2 divide-y divide-hairline" aria-label="Recent events">
          {entries.map((entry) => (
            <RecentRow
              key={entry.key}
              entry={entry}
              containers={containers}
              arrived={arrived.has(entry.key)}
            />
          ))}
        </ul>
      )}
    </Section>
  )
}

function RecentRow({
  entry,
  containers,
  arrived,
}: {
  entry: RecentEntry
  containers: Map<string, Container>
  arrived: boolean
}) {
  const event = entry.kind === "event" ? entry.event : undefined
  const at = entry.kind === "cycle" ? entry.until : entry.event.time
  return (
    <li className={cn("flex min-w-0 items-center gap-3 py-2.5", arrived && "animate-rise")}>
      <RecentMark
        mover={entry.mover}
        containers={containers}
        action={entry.kind === "cycle" ? "connect" : entry.event.action}
      />
      <div className="min-w-0 flex-1">
        <p className="flex h-5 min-w-0 items-baseline gap-1 text-body leading-5 font-medium">
          {entry.kind === "cycle" ? (
            <>
              <MoverName mover={entry.mover} containers={containers} />
              <span className="shrink-0"> left and rejoined ×{entry.times}</span>
              <span className="truncate font-normal text-muted-foreground">
                {" "}
                in {spanWords(Date.parse(entry.until) - Date.parse(entry.since))}
              </span>
            </>
          ) : entry.mover ? (
            <>
              <MoverName mover={entry.mover} containers={containers} />
              <span className="shrink-0"> {entry.words}</span>
            </>
          ) : (
            entry.words
          )}
        </p>
        <p className="flex h-4.5 min-w-0 items-center gap-1.5 text-hint leading-4.5 text-muted-foreground">
          <span className="numeric" title={timestamp(at)}>
            {entry.kind === "cycle" ? `${clock(entry.since)}–${clock(entry.until)}` : clock(at)}
          </span>
          <span className="text-faint">·</span>
          <span className="truncate">{relativeTime(at)}</span>
        </p>
      </div>
      {/* Who did it only when somebody here did: Docker acting for compose
          or a container's start is every other row. */}
      {event?.trigger && (
        <span className="shrink-0 max-sm:hidden">
          <EventWho event={event} />
        </span>
      )}
    </li>
  )
}

/**
 * Who joined or left, by name where the page knows it, linked to its page
 * while it is still there; a container gone since is its short id.
 */
function MoverName({ mover, containers }: { mover: Mover; containers: Map<string, Container> }) {
  if (!mover.name) return <span className="truncate font-mono">{shortId(mover.id)}</span>
  if (!containers.has(mover.id))
    return (
      <span className="truncate" title={mover.name}>
        {mover.name}
      </span>
    )
  return (
    <Link
      href={`/docker/containers/${encodeURIComponent(mover.id)}`}
      title={mover.name}
      className="hit-area min-w-0 rounded-sm focus-ring-inset hover:underline"
    >
      <span className="block truncate">{mover.name}</span>
    </Link>
  )
}

/** The container as the product it runs, or the network's glyph, with what happened in its corner. */
function RecentMark({
  mover,
  containers,
  action,
}: {
  mover?: Mover
  containers: Map<string, Container>
  action: string
}) {
  const container = mover ? containers.get(mover.id) : undefined
  const badge = HAPPENED[action]
  const Glyph = badge?.[0]
  return (
    <span className="relative z-raised flex shrink-0">
      <ProductLogo
        id={container ? containerProduct(container) : mover ? "docker" : undefined}
        size="sm"
        fallback={NetworkDevice}
      />
      {Glyph && (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-sm border border-hairline bg-background"
        >
          <Glyph className={cn("size-2.5", badge[1])} />
        </span>
      )}
    </span>
  )
}

/**
 * Where the network leads, as the picture drew it: how its members leave it
 * where that is not a bridge's way out through this server, and the other
 * networks its members are on — a container on two networks is the only
 * thing that joins them, so "can the proxy reach the database" is whether
 * that network is a row here, and through whom.
 */
function Leads({
  network,
  options,
  members,
}: {
  network: DockerNetwork
  options?: Record<string, string>
  members: MemberReading[]
}) {
  const way = wayOutLine(network, options)
  const rows = joinedRows(members)
  if (!way && rows.length === 0) return null
  return (
    <Section title="Where it leads">
      {way && (
        <p className="flex min-w-0 items-center gap-2 text-body" data-testid="network-way-out">
          {way.kind === "parent" && way.device ? (
            <>
              {way.words}
              <Link
                href={deviceHref(way.device)}
                className="rounded-sm font-mono focus-ring hover:underline"
              >
                {way.device}
              </Link>
            </>
          ) : (
            way.words
          )}
        </p>
      )}
      {rows.length > 0 && (
        <Panel
          // Framed: a table: the frame is the edge of its scroll (§2).
          framed
        >
          <Table aria-label="Joined to" className="max-sm:table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5 max-sm:w-2/5">Joined to</TableHead>
                <TableHead className="pr-5">Through</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.name}>
                  <TableCell className="max-w-48 py-2.5 pl-5 font-medium sm:max-w-72">
                    <Link
                      href={networkHref(row.name)}
                      className="block truncate rounded-sm focus-ring hover:underline max-sm:wrap-anywhere max-sm:whitespace-normal"
                      title={row.name}
                    >
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell className="py-2.5 pr-5 text-muted-foreground sm:w-full sm:max-w-0">
                    <span
                      className="block truncate max-sm:wrap-anywhere max-sm:whitespace-normal"
                      title={row.through.join(", ")}
                    >
                      {row.through.join(", ")}
                      {row.more > 0 && <span className="numeric"> +{row.more}</span>}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Section>
  )
}

/** A Recent row's place while the feed is read: the mark and its two lines. */
function RecentWaiting({ rows = 3 }: { rows?: number }) {
  return (
    <ul className="-mt-2 divide-y divide-hairline" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 py-2.5">
          <Skeleton className="size-8 rounded-md" />
          {/* The two lines' own boxes, so a row is a row's height before it lands. */}
          <div className="min-w-0 flex-1">
            <div className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-40" />
            </div>
            <div className="flex h-4.5 items-center">
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * The Overview while the network is read: a bridge's, the commonest shape —
 * its traffic and its recent events — so the blocks land where they stand.
 */
function OverviewWaiting({ named }: { named?: string }) {
  return (
    <div data-slot="network-overview" className={NETWORK_OVERVIEW_WAITING} aria-busy="true">
      <Section title="Traffic" actions={<Status tone="notice" label="Connecting…" />}>
        <ReadingLines>
          <ReadingLine mark={null} name={<TrafficKey way="in" />}>
            <NoReading>Reading the bridge</NoReading>
          </ReadingLine>
          <ReadingLine mark={null} name={<TrafficKey way="out" />}>
            <NoReading>Reading the bridge</NoReading>
          </ReadingLine>
        </ReadingLines>
      </Section>
      {/* Docker's default bridge is the one network named "bridge" (Docker
          refuses the name to any other), so its note is known from the
          address alone and is drawn as itself while the rest is read. */}
      {named === "bridge" && (
        <ul className="flex flex-col gap-2" aria-label="Notes">
          <NamesNote />
        </ul>
      )}
      <Section title="Recent">
        <RecentWaiting />
      </Section>
    </div>
  )
}
