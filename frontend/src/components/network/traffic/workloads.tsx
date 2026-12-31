"use client"

import { TextLink } from "@/components/inline-link"
import { StaleNotice } from "@/components/stale"
import { Explain } from "@/components/explain"
import { InOut } from "@/components/in-out"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { Cpu } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, compactCount, plural, rate } from "@/lib/format"
import type { ContainerTraffic, ProcessTraffic } from "@/lib/types"

import { usePoll, type PollState } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useBelow } from "@/lib/breakpoints"
import { LiveBytes } from "@/components/live-figure"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { ProductGlyph, imageProduct, processProduct } from "@/components/product-logo"
import { RankList, type RankItem } from "@/components/rank-list"
import { Row, RowList } from "@/components/row-list"
import { SearchInput } from "@/components/search-input"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { latencyWords } from "@/lib/latency-words"
import { millis } from "@/lib/network/traffic"
import { useSessionState } from "@/lib/view-state"
import { containerHref } from "./address"
import { WINDOW_WORDS, isRange, type RecordedWindow, type TrafficSpan } from "./span"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { MenuItemText } from "@/components/ui/menu-item-text"

/** How many programs and containers each reading names; the rest are behind its menu. */
const SHOWN = 5

const sum = <T,>(list: T[], value: (item: T) => number) =>
  list.reduce((total, item) => total + value(item), 0)

/**
 * Who is moving the bytes, as two ranked lists: the programs by what they
 * move right now, and the containers by what they moved over the window the
 * charts above are set to. Each row's share is of what moved rather than of
 * the link: a program moving two megabytes a second on a gigabit uplink would
 * be nothing of it, and the question is *who*, which the link's speed cannot
 * rank. They were two `BarReading`s until December 2026, when `BarReading`
 * was retired (#722).
 *
 * Programs are read from `ss` on the host every three seconds and are the
 * administrators' to see — they name who connects. The first read has nothing
 * to difference against, so it says it is measuring rather than drawing zeros.
 * Pressing a program opens the peers it talks to under the lists, UDP ones
 * included and marked as having no byte counters; the line under it says what
 * the read could not see — connections born and gone between two reads, sockets
 * that closed with their last bytes uncounted — and where the history before
 * this page opened is kept. Containers are the recorder's samples over the
 * window, with the live window mapped to the last hour because a container has
 * no two-second ring of its own, and a typed range to the named window that
 * covers it; every container can be listed from the menu under it, and pressing
 * one opens its own page: its chart, its service and the peers its socket
 * history attributes to it. The containers are read by the page, which says
 * from the same answer whether any history is kept at all.
 *
 * Both are polled, so neither is marked live. A failed read of data already on
 * screen says so under the lists rather than in them, because it is several
 * lines and a list keeps one height.
 */
export function TrafficWorkloads({
  span,
  range,
  containers,
}: {
  span: TrafficSpan
  /** The named window the containers were read over. */
  range: RecordedWindow
  containers: PollState<ContainerTraffic>
}) {
  const [open, setOpen] = useState<string>()
  const { can } = useAuth()
  const admin = can("system.admin")
  const programs = usePoll<ProcessTraffic>(
    (signal) => get("/network/traffic/processes", undefined, signal),
    3000,
    [],
    { enabled: admin },
  )
  const peers = programs.data?.programs.find((p) => p.name === open)
  // Both lists hold five rows' room. A server often has just two busy
  // programs, so one above the other they come last, where the room left
  // over opens no hole in the page.
  const stacked = useBelow("lg")
  const programReading = (
    <ProgramReading
      key="programs"
      data={programs.data}
      admin={admin}
      error={programs.error}
      refresh={programs.refresh}
      open={open}
      onOpen={setOpen}
    />
  )
  const containerReading = (
    <ContainerReading
      key="containers"
      data={containers.data}
      error={containers.error}
      refresh={containers.refresh}
      words={
        <span>
          in {WINDOW_WORDS[range]}
          {/* Beside the head there is no room for it on a phone. */}
          {isRange(span) && <span className="max-sm:sr-only"> (covers the range)</span>}
        </span>
      }
      range={range}
      span={span}
    />
  )

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <div data-slot="workloads" className="grid min-w-0 gap-x-10 gap-y-8 lg:grid-cols-2">
        {stacked ? [containerReading, programReading] : [programReading, containerReading]}
      </div>
      <StaleNotice
        error={programs.error && programs.data ? programs.error : undefined}
        refresh={programs.refresh}
        lastSuccess={programs.lastSuccess}
        reading="program traffic"
      />
      <StaleNotice
        error={containers.error && containers.data ? containers.error : undefined}
        refresh={containers.refresh}
        lastSuccess={containers.lastSuccess}
        reading="container traffic"
      />

      {peers && (
        <GroupSection
          aria-label={`Who ${peers.name} talks to`}
          title={
            <span>
              <span className="font-id">{peers.name}</span> talks to
            </span>
          }
          actions={
            <span className="numeric text-hint text-muted-foreground">
              {plural(peers.connections, "connection")} ·{" "}
              {plural(peers.pids.length, "process", "processes")}
              {peers.medianRttMs !== undefined &&
                ` · round trips ${latencyWords("p50", millis(peers.medianRttMs))}`}
              {(peers.segmentsOut ?? 0) > 0 &&
                ` · resent ${peers.retransmitted ?? 0} of ${peers.segmentsOut} segments`}
              {(peers.udpConnected ?? 0) + (peers.udpUnconnected ?? 0) > 0 &&
                ` · ${plural((peers.udpConnected ?? 0) + (peers.udpUnconnected ?? 0), "UDP socket")}`}
            </span>
          }
          flush
        >
          <RowList>
            {peers.peers.map((peer) => (
              <Row
                key={`${peer.protocol ?? "tcp"}:${peer.address}:${peer.port}`}
                title={
                  <span className="font-id">
                    {peer.address}
                    <span className="text-muted-foreground">:{peer.port}</span>
                  </span>
                }
                subtitle={`${(peer.protocol ?? "tcp").toUpperCase()} · ${plural(peer.connections, "connection")}`}
                trailing={
                  peer.bytesKnown === false ? (
                    <span className="text-hint text-muted-foreground">no byte counters</span>
                  ) : (
                    <InOut rx={peer.rxBytes} tx={peer.txBytes} unit="bytes" />
                  )
                }
              />
            ))}
          </RowList>
          {(peers.udpUnconnected ?? 0) > 0 && (
            <p className="px-5 pt-1 pb-4 text-hint text-muted-foreground">
              {plural(peers.udpUnconnected ?? 0, "unconnected UDP socket")} — listeners and servers
              such as HTTP/3 — whose peers the socket table cannot name.
            </p>
          )}
        </GroupSection>
      )}
    </div>
  )
}

/** What one program read could not see, and where what came before it is kept. */
function readLimits(data: ProcessTraffic) {
  const parts: string[] = []
  if (data.missedOpens !== undefined && data.missedOpens > 0) {
    parts.push(
      `${plural(data.missedOpens, "TCP connection")} opened and closed between two reads. Rates exclude those bytes`,
    )
  } else if (data.missedOpens === undefined && !data.warming) {
    parts.push("The number of short connections between reads is unknown")
  }
  if ((data.closed ?? 0) > 0)
    parts.push(`${plural(data.closed ?? 0, "socket")} closed since the last read`)
  if (data.udpError) parts.push(data.udpError)
  return [
    data.truncated && "The host has more sockets than are read each time.",
    ...parts,
    data.note,
    data.history?.recording
      ? `Socket history records earlier traffic${data.history.kernelObserver ? " with the kernel observer" : ""}.`
      : "Nothing before this page opened is kept. Turn on socket history to record it.",
  ]
    .filter((line): line is string => Boolean(line))
    .map((line) => (/[.?!]$/.test(line) ? line : `${line}.`))
    .join(" ")
}

/** A first read that failed, in the one line a block has for it. */
function ReadFailed({ error, refresh }: { error: Error; refresh: () => void }) {
  return (
    <span role="alert">
      {error.message}{" "}
      <Button size="xs" variant="outline" onClick={refresh}>
        Try again
      </Button>
    </span>
  )
}

/**
 * One of the two readings: a head with its total, the five that moved the
 * most as a ranked list with their share of what moved, or the one sentence
 * that stands for them, and a line of notes under it. The list holds five
 * rows' room in every state, so a reading landing moves nothing under it.
 */
function Reading({
  label,
  title,
  figure,
  message,
  items,
  note,
}: {
  label: string
  title: string
  figure?: React.ReactNode
  message?: React.ReactNode
  items: RankItem[]
  note?: React.ReactNode
}) {
  return (
    <Panel aria-label={label}>
      <PanelHeader
        level={3}
        title={title}
        className="h-10 flex-nowrap"
        actions={figure || undefined}
      />
      <PanelBody>
        {/* Held at five rows, so the blocks below stand still between readings.
            The line under a short list follows it on a phone; side by side the
            two lists' lines stay level. */}
        <div
          className={cn(
            "flex min-w-0 flex-col",
            note ? "min-h-49 pointer-coarse:min-h-68" : "min-h-40 pointer-coarse:min-h-55",
          )}
        >
          {message ? (
            <p className="py-2 text-hint text-muted-foreground">{message}</p>
          ) : (
            <RankList items={items} />
          )}
          {note && (
            <div className="@container/note mt-2 flex min-h-7 min-w-0 items-center gap-3 text-hint text-muted-foreground sm:mt-auto pointer-coarse:min-h-11">
              {note}
            </div>
          )}
        </div>
      </PanelBody>
    </Panel>
  )
}

function ProgramReading({
  data,
  admin,
  error,
  refresh,
  open,
  onOpen,
}: {
  data?: ProcessTraffic
  admin: boolean
  error?: Error
  refresh: () => void
  open?: string
  onOpen: (name: string | undefined) => void
}) {
  const ranked = [...(data?.programs ?? [])]
    .filter((p) => p.rxRate + p.txRate > 0)
    .sort((a, b) => b.rxRate + b.txRate - (a.rxRate + a.txRate))
  const named = ranked.slice(0, SHOWN)
  const moving = sum(ranked, (p) => p.rxRate + p.txRate)
  const limits = data && readLimits(data)
  return (
    <Reading
      title="Programs"
      label="Traffic by program"
      figure={
        data &&
        !data.warming && (
          <span className="numeric flex items-center gap-1 text-hint text-muted-foreground">
            <span className="font-medium text-foreground">
              <LiveBytes value={sum(data.programs, (p) => p.rxRate + p.txRate)} suffix="/s" />
            </span>
            {error ? "at the last read" : "right now"}
          </span>
        )
      }
      message={
        !admin ? (
          "Which programs connect is an administrator’s to see."
        ) : error && !data ? (
          <ReadFailed error={error} refresh={refresh} />
        ) : !data || data.warming ? (
          <TextShimmer>Measuring the first interval…</TextShimmer>
        ) : named.length === 0 ? (
          "No program is moving anything."
        ) : undefined
      }
      note={
        <>
          {data && limits && (
            <Explain
              face="term"
              label="What the program read could not see"
              entry={{ title: "Sampling limits", body: limits }}
              align="start"
              className="min-w-0 text-left"
            >
              {data.missedOpens
                ? `${compactCount(data.missedOpens)} missed`
                : data.truncated || data.udpError
                  ? "Partial data"
                  : "Sampling limits"}
            </Explain>
          )}
          {ranked.length > named.length && (
            <span className="numeric shrink-0">
              {plural(ranked.length - named.length, "other program")}
            </span>
          )}
          <TextLink href="/network/flows" className="hit-area ml-auto shrink-0">
            Socket history
          </TextLink>
        </>
      }
      items={named.map((p) => {
        const product = processProduct(p.name)
        const pressed = open === p.name
        return {
          key: p.name,
          label: p.name,
          mark: product ? (
            <ProductGlyph id={product} className="size-3.5" />
          ) : (
            <Cpu aria-hidden className="size-3.5 text-muted-foreground" />
          ),
          hint: plural(p.connections, "connection"),
          value: <LiveBytes value={p.rxRate + p.txRate} suffix="/s" />,
          share: moving > 0 ? (p.rxRate + p.txRate) / moving : undefined,
          title: `${p.name}: who it talks to`,
          pressed,
          onClick: () => onOpen(pressed ? undefined : p.name),
        }
      })}
    />
  )
}

function ContainerReading({
  data,
  error,
  refresh,
  words,
  range,
  span,
}: {
  data?: ContainerTraffic
  error?: Error
  refresh: () => void
  /** The window the total covers, as the head says it. */
  words: React.ReactNode
  range: RecordedWindow
  span: TrafficSpan
}) {
  const router = useRouter()
  const [query, setQuery] = useSessionState("network.traffic.containers.query", "")
  const needle = query.trim().toLowerCase()
  const all = data?.containers ?? []
  // Search includes quiet containers. The total and the shares always
  // describe the whole window, even when a single name matches.
  const total = sum(all, (c) => c.rxBytes + c.txBytes)
  const ranked = all
    .filter((c) => c.name.toLowerCase().includes(needle))
    .sort((a, b) => b.rxBytes + b.txBytes - (a.rxBytes + a.txBytes))
  const named = (needle ? ranked : ranked.filter((c) => c.rxBytes + c.txBytes > 0)).slice(0, SHOWN)
  // Any number of containers fits a menu; a list of five holds a handful.
  const listing = ranked.length > named.length && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="xs" variant="outline" data-workspace-item="container-menu">
          Show all {ranked.length}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        phoneTitle="Container traffic"
        align="end"
        className="[--menu-limit:--spacing(72)] [--menu-min:--spacing(56)]"
      >
        {ranked.map((c) => (
          <DropdownMenuItem
            key={c.name}
            onSelect={() => router.push(containerHref(c.name, range, span))}
          >
            <ProductGlyph id={imageProduct(c.name)} className="size-3.5" />
            <MenuItemText inlineHint hint={bytes(c.rxBytes + c.txBytes)}>
              {c.name}
            </MenuItemText>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <Reading
      title="Containers"
      label="Traffic by container"
      figure={
        data?.recording && (
          <span className="numeric flex items-center gap-1 text-hint text-muted-foreground">
            <span className="font-medium text-foreground">{bytes(total)}</span>
            {words}
          </span>
        )
      }
      message={
        error && !data ? (
          <ReadFailed error={error} refresh={refresh} />
        ) : !data ? (
          <TextShimmer>Reading the recorded traffic…</TextShimmer>
        ) : !data.recording ? (
          "Nothing is recorded: the metrics retention is zero (JD_METRICS_RETENTION), so no container’s traffic is kept."
        ) : needle && named.length === 0 ? (
          "No container matches."
        ) : named.length === 0 ? (
          "No container moved anything."
        ) : undefined
      }
      note={
        <div className="contents @max-3xs/note:flex @max-3xs/note:w-full @max-3xs/note:compact-toolbar @max-3xs/note:flex-col @max-3xs/note:gap-2 @max-3xs/note:self-start">
          {data?.recording && (all.length > 0 || query) && (
            <SearchInput
              dense
              containerClassName="@max-3xs/note:w-full"
              clearable
              data-workspace-search=""
              aria-label="Search containers"
              placeholder="Container name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {listing && <span className="ml-auto shrink-0">{listing}</span>}
        </div>
      }
      items={named.map((c) => ({
        key: c.name,
        workspaceItem: `container:${c.name}`,
        label: c.name,
        mark: <ProductGlyph id={imageProduct(c.name)} className="size-3.5" />,
        hint: `↓ ${rate(c.rxRate)} ↑ ${rate(c.txRate)}`,
        value: bytes(c.rxBytes + c.txBytes),
        share: total > 0 ? (c.rxBytes + c.txBytes) / total : undefined,
        href: containerHref(c.name, range, span),
      }))}
    />
  )
}
