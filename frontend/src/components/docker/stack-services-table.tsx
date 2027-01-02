"use client"

import { Cross, Play } from "@/components/icons"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { surfacePress } from "@/lib/choice-press"
import { bytes, percent } from "@/lib/format"
import { cn } from "@/lib/utils"
import { HUE } from "@/components/live-figure"
import { RowLink } from "@/components/row-link"
import { ProductLogo, containerProduct, imageProduct } from "@/components/product-logo"
import { Section } from "@/components/section"
import { PanelBody } from "@/components/panel"
import { BLED_LINES } from "@/components/docker/owned-row"
import { ROW_BLEED } from "@/components/row-list"
import { Status, StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { VerbActions, type Verb } from "@/components/verbs"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  ROW_NAME,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Meter } from "@/components/meter"
import {
  bucketTone,
  stateDetail,
  waysIn,
  wayRuns,
  type ServiceChip,
  type ServiceReading,
} from "@/components/docker/stack-service-readings"

/** The share of a limit past which a reading is amber: the containers page's line. */
const NEAR_LIMIT = 85

/** The chips, in the order they are asked about. */
export const STATES: { value: ServiceChip; label: string }[] = [
  { value: "failing", label: "Failing" },
  { value: "starting", label: "Starting" },
  { value: "missing", label: "Not created" },
  { value: "running", label: "Running" },
  { value: "stopped", label: "Stopped" },
  { value: "finished", label: "Finished" },
  { value: "paused", label: "Paused" },
]

export type ServiceRowsProps = {
  rows: ServiceReading[]
  /** The compose verb in flight, and the service it is for: that row says so. */
  pending?: { service?: string; label: string }
  verbsFor: (reading: ServiceReading) => Verb[]
  /** Compose can create a service the file declares; undefined where the reader may not. */
  onCreate?: (reading: ServiceReading) => void
  onOpen: (reading: ServiceReading) => void
  /** Why Create has to wait, when it does. */
  holdReason?: string
  /** Wide enough for the table; narrower, each service is drawn down its row. */
  wide: boolean
}

/**
 * The stack's services, the reason the page is opened: which of them is in
 * trouble. A table in a group of its own under its head, as the container
 * page's Ports are.
 *
 * The head counts them, and the state chips stand on it only while the
 * services are in more than one state: a stack whose six services all run
 * has nothing to narrow. The failing chip takes its tone. The footer that
 * said the order and that the verbs wait went: the order is worst first, a
 * held verb says on its title why it waits.
 */
export function ServicesPanel({
  readings,
  all,
  counts,
  state,
  setState,
  ...rows
}: Omit<ServiceRowsProps, "rows"> & {
  readings: ServiceReading[]
  all: number
  counts: Record<ServiceChip, number>
  state: ServiceChip | ""
  setState: (next: ServiceChip | "") => void
}) {
  const present = STATES.filter(({ value }) => counts[value] > 0)
  const chips = present.length > 1 || state !== ""
  return (
    <Section
      grouped
      label="Services"
      title="Services"
      count={all}
      strip={
        chips && (
          // On a phone the strip scrolls rather than wraps, on a line of its
          // own under the title, and its box stops short of the header's width
          // so the count stays beside it (its bleed margins give back 2.5rem):
          // at 320px a strip as wide as its chips put the count on a third line.
          // Wider, it takes the head's free width and wraps its chips inside
          // it: at 820px beside the sidebar four states' chips sent the count
          // down to a line of its own.
          <ChipStrip
            role="group"
            aria-label="State"
            className="mr-auto max-sm:basis-[calc(100%-0.5rem)] sm:flex-1"
          >
            {STATES.map(({ value, label }) => {
              const count = counts[value]
              if (count === 0 && state !== value) return null
              // Done, not down: the stopped grey, as its rows draw it.
              const tone = value === "finished" ? "stopped" : bucketTone(value)
              return (
                <FilterChip
                  key={value}
                  selected={state === value}
                  onClick={() => setState(state === value ? "" : value)}
                >
                  <StatusDot tone={tone} />
                  {label}
                  <ChipCount className={cn(value === "failing" && "text-destructive")}>
                    {count}
                  </ChipCount>
                </FilterChip>
              )
            })}
            {state && (
              <FilterChip
                selected
                aria-label="Show services in every state"
                onClick={() => setState("")}
              >
                <Cross aria-hidden className="size-3" />
              </FilterChip>
            )}
          </ChipStrip>
        )
      }
    >
      <PanelBody flush>
        {readings.length === 0 ? (
          <EmptyNote
            className="px-5 py-4"
            action={{ label: "Show all", onClick: () => setState("") }}
          >
            No services match this filter.
          </EmptyNote>
        ) : (
          <ServiceRows rows={readings} {...rows} />
        )}
      </PanelBody>
    </Section>
  )
}

/**
 * A stack's services, one row each: the service as the product its image is,
 * the name the button that opens its container, its state and how long it
 * has been in it or how it went down, its current processor use,
 * its memory against its limit, its published ports and its
 * verbs. A row is one height in every state: the state's second line holds
 * its place with a space when there is nothing to say.
 *
 * Wide, the columns are fixed and the service takes what is left, so a long
 * image reference never pushes the readings or the verbs past the edge;
 * narrow, the same row is drawn down instead of across with nothing dropped
 * (§12).
 */
export function ServiceRows({ rows, wide, ...rest }: ServiceRowsProps) {
  // A service is the row's identity: a container replaced by a deploy is the
  // same row changing, not a new one arriving.
  const arrived = useArrivals(rows.map((r) => r.key))
  // Memory with no limit is drawn against the heaviest in the stack, as the
  // process table's bars are; against the host, five 1% services are five
  // empty tracks.
  const heaviest = rows.reduce((top, r) => Math.max(top, r.stat?.memUsage ?? 0), 0)
  if (!wide) {
    return (
      <ul className={cn("@container/services", BLED_LINES)}>
        {rows.map((reading) => (
          <ServiceNarrowRow
            key={reading.key}
            reading={reading}
            arrived={arrived.has(reading.key)}
            {...rest}
          />
        ))}
      </ul>
    )
  }
  return (
    <Table className="table-fixed @max-5xl/reading:[&_tr>:is(th,td):not(:first-child,:last-child)]:px-2">
      <TableHeader className={stickyTableHeader}>
        <TableRow>
          <TableHead className="pl-5">Service</TableHead>
          <TableHead className="w-46 @4xl/reading:w-52 @5xl/reading:w-56">State</TableHead>
          <TableHead className="w-24 text-right">CPU</TableHead>
          <TableHead className="w-42 text-right @4xl/reading:w-52">Memory</TableHead>
          <TableHead className="hidden w-40 pl-6 @5xl/reading:table-cell">Ports</TableHead>
          <TableHead className="w-32 pr-5 pointer-coarse:w-38">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((reading) => (
          <ServiceTableRow
            key={reading.key}
            reading={reading}
            heaviest={heaviest}
            arrived={arrived.has(reading.key)}
            {...rest}
          />
        ))}
      </TableBody>
    </Table>
  )
}

/**
 * Keep comparable readings side by side after the view list takes its
 * share. Below 64rem the bindings live in Ports alone. At 48rem the other
 * columns still leave 176px for the service and its mark.
 */
export const SERVICE_TABLE_REM = 48

type RowProps = Omit<ServiceRowsProps, "rows" | "wide"> & {
  reading: ServiceReading
  arrived: boolean
}

function productOf(reading: ServiceReading) {
  if (reading.container) return containerProduct(reading.container)
  return reading.service.image ? imageProduct(reading.service.image) : undefined
}

/** The service as its product; one never created is drawn faint, as what is not there yet. */
function ServiceMark({ reading }: { reading: ServiceReading }) {
  return (
    <span className={cn("flex shrink-0", reading.bucket === "missing" && "opacity-50 grayscale")}>
      <ProductLogo id={productOf(reading)} size="sm" />
    </span>
  )
}

/** The name, the button that opens the container, over the image it runs. */
function ServiceName({ reading, onOpen }: { reading: ServiceReading; onOpen: RowProps["onOpen"] }) {
  const name = reading.key
  return (
    <div className="min-w-0">
      <span className="flex min-w-0 items-center gap-2 @max-3xs/services:flex-wrap">
        {reading.containerId ? (
          <RowLink
            {...ROW_NAME}
            title={name}
            onClick={() => onOpen(reading)}
            className="@max-3xs/services:hit-area @max-3xs/services:overflow-visible"
          >
            {name}
          </RowLink>
        ) : (
          <span className="min-w-0 truncate text-body font-medium text-muted-foreground">
            {name}
          </span>
        )}
        {reading.orphan && (
          <Tag
            tone="warning"
            title="Running under this project, but the compose file no longer declares it"
          >
            not in file
          </Tag>
        )}
      </span>
      <p className="truncate font-id text-hint text-muted-foreground" title={reading.service.image}>
        {reading.service.image || "built here"}
      </p>
    </div>
  )
}

function ServiceTableRow({
  reading,
  heaviest,
  arrived,
  pending,
  holdReason,
  verbsFor,
  onCreate,
  onOpen,
}: RowProps & { heaviest: number }) {
  const acting = pending && pending.service === reading.service.name ? pending.label : undefined
  return (
    <TableRow
      data-workspace-item={reading.key}
      data-workspace-name={reading.key}
      className={cn("group", arrived && "animate-rise")}
      onActivate={reading.containerId ? () => onOpen(reading) : undefined}
    >
      <TableCell className="py-2 pl-5">
        <div className="flex w-full min-w-0 items-center gap-3">
          <ServiceMark reading={reading} />
          <ServiceName reading={reading} onOpen={onOpen} />
        </div>
      </TableCell>
      <TableCell className="py-2">
        <ServiceState reading={reading} acting={acting} />
      </TableCell>
      <TableCell className="py-2">
        <CpuCell reading={reading} />
      </TableCell>
      <TableCell className="py-2">
        <MemoryCell reading={reading} heaviest={heaviest} />
      </TableCell>
      <TableCell className="hidden py-2 pl-6 @5xl/reading:table-cell">
        <Ports reading={reading} />
      </TableCell>
      <TableCell className="py-2 pr-5">
        <RowVerbs
          reading={reading}
          verbsFor={verbsFor}
          onCreate={onCreate}
          holdReason={holdReason}
        />
      </TableCell>
    </TableRow>
  )
}

/**
 * A row drawn down rather than across, for a narrow page and a phone. Still a
 * row, not a card: no frame, a hairline to the next, a wash under the
 * pointer. The name is the real button; the press around it is the larger
 * target, and skips a press that lands on a control of its own.
 */
function ServiceNarrowRow({
  reading,
  arrived,
  pending,
  holdReason,
  verbsFor,
  onCreate,
  onOpen,
}: RowProps) {
  const acting = pending && pending.service === reading.service.name ? pending.label : undefined
  const { stat } = reading
  const limit = reading.container?.memoryLimit || (stat?.memLimited ? stat.memLimit : 0)
  const near = Boolean(stat && limit && stat.memPercent >= NEAR_LIMIT)
  const cpu = stat && stat.cpuReady !== false ? `${percent(stat.cpuPercent)} CPU` : undefined
  const memory = stat && bytes(stat.memUsage)
  const ports = published(reading)
  // Down, with no figure to show: the reason has their line, whole.
  const down = reading.state !== "running" && !cpu && !memory && ports.length === 0
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the button a keyboard opens it by
    <li
      data-workspace-item={reading.key}
      data-workspace-name={reading.key}
      className={cn(
        "group grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 py-3 transition-colors hover:bg-row-hover",
        "@max-3xs/services:grid-cols-main-end @max-3xs/services:items-center @max-3xs/services:gap-x-1 @max-3xs/services:gap-y-1",
        ROW_BLEED,
        arrived && "animate-rise",
      )}
      onClick={(event) =>
        surfacePress(event, () => onOpen(reading), { disabled: !reading.containerId })
      }
    >
      <ServiceMark reading={reading} />
      <div className="col-start-2 row-start-1 min-w-0 @max-3xs/services:col-span-full @max-3xs/services:row-auto @max-3xs/services:wrap-anywhere @max-3xs/services:[&_.truncate]:whitespace-normal">
        <ServiceName reading={reading} onOpen={onOpen} />
      </div>
      <div className="col-start-3 row-start-1 @max-3xs/services:col-start-2 @max-3xs/services:compact-toolbar">
        <RowVerbs
          reading={reading}
          verbsFor={verbsFor}
          onCreate={onCreate}
          holdReason={holdReason}
        />
      </div>
      {/* At large type the mark and verbs share the top line. The name
          and readings then have the whole row, including on a narrow phone. */}
      <div className="col-span-2 col-start-2 mt-1.5 min-w-0 @max-3xs/services:col-span-full @max-3xs/services:mt-0 @max-3xs/services:[&>div]:flex-wrap @max-3xs/services:[&>div]:gap-y-0">
        <ServiceState reading={reading} acting={acting} inline bare={down} />
      </div>
      {/* In the compact row every port is also in the Ports table. At
          large type wrap between readings so the units stay with their numbers. */}
      {down ? (
        <StateDetail
          reading={reading}
          className="col-span-2 col-start-2 mt-0.5 min-h-[1lh] @max-3xs/services:col-span-full @max-3xs/services:whitespace-normal"
        />
      ) : (
        <p
          className="numeric col-span-2 col-start-2 mt-0.5 min-h-[1lh] truncate font-id text-hint text-muted-foreground @max-3xs/services:col-span-full @max-3xs/services:flex @max-3xs/services:flex-wrap @max-3xs/services:gap-x-2 @max-3xs/services:whitespace-normal [&>span+span]:ml-2.5 @max-3xs/services:[&>span+span]:ml-0"
          title={
            [cpu, memory, ...ports.map((port) => port.label)].filter(Boolean).join(" · ") ||
            undefined
          }
        >
          {cpu && <span>{cpu}</span>}
          {memory && (
            <span className={cn(near && "text-warning")}>
              <span>{memory}</span>
              {near && <span> / {bytes(limit, 0)}</span>}
            </span>
          )}
          {ports.map(({ key, label }) => (
            <span key={key}>{label}</span>
          ))}
        </p>
      )}
    </li>
  )
}

/**
 * The state as a word, and under it how long the service has been in it or
 * how it went down. A running service's dot breathes, because the row is fed
 * by the containers socket; a service on its way somewhere, or one a verb is
 * acting on, shimmers, because it is happening.
 */
function ServiceState({
  reading,
  acting,
  inline,
  bare,
}: {
  reading: ServiceReading
  acting?: string
  inline?: boolean
  /** The word alone: the row says the rest on a line of its own. */
  bare?: boolean
}) {
  const tone = bucketTone(reading.bucket)
  const changing = reading.bucket === "starting" || reading.state === "restarting"
  const status = acting ? (
    <Status tone="notice" label={<TextShimmer>{`${acting}…`}</TextShimmer>} />
  ) : (
    // In the compact row its details stand beside it, on the same baseline.
    <span className={cn(inline && "inline-flex")} title={reading.service.status || reading.state}>
      <Status
        tone={reading.finished ? "stopped" : tone}
        live={reading.state === "running" && reading.container !== undefined}
        label={changing ? <TextShimmer>{reading.word}</TextShimmer> : reading.word}
      />
    </span>
  )
  return (
    <div
      className={cn(
        "flex min-w-0",
        inline ? "items-center gap-2 [&>span]:shrink-0" : "flex-col items-start",
      )}
    >
      {status}
      {!bare && <StateDetail reading={reading} />}
    </div>
  )
}

/** How long a service has been in its state, or how it went down. */
function StateDetail({ reading, className }: { reading: ServiceReading; className?: string }) {
  const now = useNow(1000, reading.state === "running")
  const detail = stateDetail(reading, now)
  return (
    <p
      title={detail?.text}
      className={cn(
        "numeric max-w-full truncate text-hint",
        detail?.tone === "danger"
          ? "text-destructive"
          : detail?.tone === "warning"
            ? "text-warning"
            : "text-muted-foreground",
        className,
      )}
    >
      {/* A non-breaking space keeps a row with no second line as tall as its neighbours. */}
      {detail?.text || "\u00a0"}
    </p>
  )
}

/** Nothing to read: a service that is not running, or whose first frame is on its way. */
function Unread() {
  return <p className="text-right font-id text-faint">—</p>
}

/** Docker counts one core as 100%. Only a configured quota can put the figure in warning. */
function CpuCell({ reading }: { reading: ServiceReading }) {
  const { stat } = reading
  if (!stat || stat.cpuReady === false) return <Unread />
  const limit = reading.container?.cpuLimit ?? stat.cpuLimit ?? 0
  const near = limit > 0 && stat.cpuPercent / limit >= NEAR_LIMIT
  return (
    <div
      className={cn("numeric text-right font-id", near && "text-warning")}
      title={
        limit > 0
          ? `${percent(stat.cpuPercent)} of one core, limited to ${limit} core${limit === 1 ? "" : "s"}`
          : `${percent(stat.cpuPercent)} of one core`
      }
    >
      {percent(stat.cpuPercent)}
    </div>
  )
}

/**
 * Memory against the service's limit where somebody set one, amber past 85%
 * because the kernel kills it at the limit, and against the heaviest service
 * in the stack where nobody did, which is a comparison rather than a budget,
 * so it carries no tone.
 */
function MemoryCell({ reading, heaviest }: { reading: ServiceReading; heaviest: number }) {
  const { stat } = reading
  if (!stat) return <Unread />
  const limited = stat.memLimited || (reading.container?.memoryLimit ?? 0) > 0
  const limit = reading.container?.memoryLimit || stat.memLimit
  const share = limited ? stat.memPercent : heaviest > 0 ? (stat.memUsage / heaviest) * 100 : 0
  const near = limited && stat.memPercent >= NEAR_LIMIT
  return (
    <div
      className="flex items-center justify-end gap-2"
      title={
        limited
          ? `${percent(stat.memPercent)} of its ${bytes(limit)} limit`
          : "No memory limit: the kernel decides what to kill when the server runs out"
      }
    >
      <Meter
        size="cell"
        className="hidden shrink @4xl/reading:block"
        decorative
        value={share}
        color={near ? "var(--warning)" : limited ? HUE.mem : "var(--muted-foreground)"}
      />
      <span className={cn("numeric text-right font-id whitespace-nowrap", near && "text-warning")}>
        {bytes(stat.memUsage)}
        {limited && <span className="text-muted-foreground"> / {bytes(limit, 0)}</span>}
      </span>
    </div>
  )
}

/**
 * A service's published ports, each once: the IPv4 and IPv6 halves of one
 * binding are one, and a run of ports is one word (`wayRuns`).
 */
function published(reading: ServiceReading) {
  return wayRuns(waysIn([{ key: reading.service.name, service: reading.service }])).map(
    ({ key, label, ways }) => {
      const way = ways[0]
      const host = portList(ways.map((w) => w.hostPort))
      const inside = [...new Set(ways.flatMap((w) => w.targets.map((t) => t.port)))]
      return {
        key,
        label,
        title: `${host}/${way.protocol} on ${
          way.binding === "all"
            ? "every interface"
            : way.binding === "loopback"
              ? "this server only"
              : way.ip
        }, ${inside.length === 1 ? "port" : "ports"} ${portList(inside)} inside`,
      }
    },
  )
}

/** Ports in order, a run of them said once: `80, 8000–8002`. */
function portList(ports: number[]) {
  const sorted = [...ports].sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    out.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]))
    i = j
  }
  return out.join(", ")
}

function Ports({ reading }: { reading: ServiceReading }) {
  const ports = published(reading)
  if (ports.length === 0) return <span className="text-hint text-faint">—</span>
  return (
    <span className="numeric block truncate font-id text-muted-foreground">
      {ports.map((port, index) => (
        <span key={port.key} title={port.title}>
          {index > 0 && ", "}
          {port.label}
        </span>
      ))}
    </span>
  )
}

function RowVerbs({
  reading,
  verbsFor,
  onCreate,
  holdReason,
}: {
  reading: ServiceReading
  verbsFor: ServiceRowsProps["verbsFor"]
  onCreate?: ServiceRowsProps["onCreate"]
  holdReason?: string
}) {
  if (reading.bucket === "missing") {
    return onCreate ? (
      <Button
        size="xs"
        variant="outline"
        disabled={Boolean(holdReason)}
        title={holdReason}
        aria-description={holdReason}
        onClick={() => onCreate(reading)}
        className="ml-auto flex disabled:pointer-events-auto"
      >
        <Play className="size-3" />
        Create
      </Button>
    ) : null
  }
  const verbs = verbsFor(reading)
  if (verbs.length === 0) return null
  // Always drawn, quiet until the row is hovered: these own their column, and
  // a reserved column left empty reads as a layout bug.
  return (
    <VerbActions
      dim
      verbs={verbs}
      menuLabel={`More actions for ${reading.key}`}
      className="justify-end"
    />
  )
}
