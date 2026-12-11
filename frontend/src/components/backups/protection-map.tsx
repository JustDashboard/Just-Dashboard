"use client"

import { useRef, type RefObject } from "react"
import { Database, FolderOpen } from "@/components/icons"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { BackupJob, BackupResource, Container } from "@/lib/types"
import { cn } from "@/lib/utils"
import { AnimatedBeam } from "@/components/ui/animated-beam"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { ProductLogo } from "@/components/product-logo"
import { WireHost, WireMark, WireNode } from "@/components/wire/wire"
import { LastRun } from "@/components/backups/job-card"
import {
  DestinationGlyph,
  ResourceMark,
  destinations,
  resourceProducts,
  type Destination,
} from "@/components/backups/marks"
import { RESOURCE_KIND_LABEL, scheduleLabel } from "@/components/backups/shared"
import { useBreakpoint } from "@/lib/breakpoints"

type Line = { still: boolean; dashed?: boolean; tone: "default" | "success" | "warning" | "danger" }

/**
 * The layout of a job's picture: a column of things on the left wired into
 * this server, and this server wired out to where the job writes. The list
 * page drew every job this way too (`ProtectionMap`) until the operator had
 * that picture removed on 11 Dec 2026.
 *
 * Wide, the three balance around the lines across the page. Narrow, the words
 * go over the marks and the two columns become rows above and below this
 * server, so the lines run downwards over nothing but the page's own ground.
 */
function Picture({
  wide,
  containerRef,
  hubRef,
  title,
  hint,
  from,
  fromLabel,
  to,
  toLabel,
}: {
  wide: boolean
  containerRef: RefObject<HTMLDivElement | null>
  hubRef: RefObject<HTMLDivElement | null>
  /** What this server is doing or is set to do; nothing while there is nothing to say. */
  title?: React.ReactNode
  hint?: React.ReactNode
  from: React.ReactNode
  fromLabel: string
  to: React.ReactNode
  toLabel: string
}) {
  return (
    <div ref={containerRef} className="relative mx-auto max-w-6xl">
      {wide ? (
        // The gaps have a floor wide enough that a wire from the bottom of
        // the column has turned level before it reaches the words under
        // this server's mark; and the row is tall enough for those words,
        // which hang beneath the mark rather than sharing its line, when
        // the columns either side are short.
        <div className="grid min-h-44 grid-cols-[minmax(0,1fr)_minmax(6rem,0.45fr)_auto_minmax(6rem,0.45fr)_minmax(0,1.3fr)] items-center">
          <div role="group" aria-label={fromLabel} className="flex flex-col items-end gap-3">
            {from}
          </div>
          <div aria-hidden />
          <WireNode
            nodeRef={hubRef}
            align="center"
            mark={<WireHost />}
            eyebrow="This server"
            title={title}
            hint={hint}
          />
          <div aria-hidden />
          <div role="group" aria-label={toLabel} className="flex flex-col gap-5">
            {to}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center text-center">
          <p className="eyebrow">This server</p>
          {title && <p className="text-body leading-snug font-medium">{title}</p>}
          {hint && <p className="text-hint leading-snug text-muted-foreground">{hint}</p>}
          <div
            role="group"
            aria-label={fromLabel}
            className="mt-5 flex flex-wrap justify-center gap-3"
          >
            {from}
          </div>
          <div ref={hubRef} className="relative z-raised mt-10 flex">
            <WireHost />
          </div>
          <div
            role="group"
            aria-label={toLabel}
            className="mt-10 flex flex-wrap justify-center gap-4"
          >
            {to}
          </div>
        </div>
      )}
    </div>
  )
}

function destinationLine(place: Destination): Line {
  const jobs = place.jobs
  if (jobs.some((job) => job.lastRun?.status === "running"))
    return { still: false, tone: "default" }
  const active = jobs.filter((job) => job.enabled || !job.schedule)
  if (active.length === 0) return { still: true, tone: "default" }
  if (active.some((job) => job.lastRun?.status === "failed")) return { still: true, tone: "danger" }
  if (active.every((job) => !job.lastRun)) return { still: true, dashed: true, tone: "default" }
  return { still: true, tone: "success" }
}

/**
 * One place archives land, drawn as the service that holds them, with the
 * jobs that write there and what they keep. Its last outcome sits at the far
 * end of the column, in the colour of how it went — the worst of its jobs',
 * since the jobs come worst first.
 */
function DestinationNode({
  destination,
  compact,
  containerRef,
  hubRef,
  outcome = true,
}: {
  destination: Destination
  compact: boolean
  containerRef: RefObject<HTMLDivElement | null>
  hubRef: RefObject<HTMLDivElement | null>
  /** The last run at the column's far end; a job's own page has it on its identity line. */
  outcome?: boolean
}) {
  const mark = useRef<HTMLDivElement>(null)
  const line = destinationLine(destination)
  const { jobs } = destination
  const held = jobs.reduce((sum, job) => sum + job.stored.bytes, 0)
  const drawn = (
    <WireMark tone="logo" size={compact ? "sm" : "md"}>
      <DestinationGlyph destination={destination} />
    </WireMark>
  )
  const beam = (
    <AnimatedBeam
      containerRef={containerRef}
      fromRef={hubRef}
      toRef={mark}
      shape="s"
      still={line.still}
      dashed={line.dashed}
      tone={line.tone}
      duration={2.2}
      delay={0.4}
    />
  )
  const writers = jobs.length === 1 ? jobs[0].name : plural(jobs.length, "job")
  if (compact)
    return (
      <div className="min-w-0">
        {beam}
        <div ref={mark} className="relative z-raised flex">
          {drawn}
        </div>
        <span className="sr-only">{`${destination.service}: ${destination.place} · ${writers}`}</span>
      </div>
    )
  return (
    <div className="min-w-0">
      {beam}
      <WireNode
        nodeRef={mark}
        mark={drawn}
        eyebrow={destination.service}
        title={<span className="block truncate font-mono">{destination.place}</span>}
        hint={
          <span className="block truncate">
            {writers} · <span className="numeric">{bytes(held)}</span>
          </span>
        }
        aside={outcome ? <LastRun job={jobs[0]} /> : undefined}
      />
    </div>
  )
}

/** One thing a job takes, as the job's picture draws it. */
type Source = {
  key: string
  /** What kind of capture it is: a volume, a native dump, a SQLite snapshot. */
  eyebrow: string
  name: string
  detail: string
  mono: boolean
  mark: React.ReactNode
}

/**
 * One job's picture: what it takes — each path as the thing on the server it
 * is, each native dump as its database's engine, each SQLite snapshot as
 * SQLite — wired into this server, and this server wired out to where the job
 * writes. The page's own picture, narrowed to one job.
 *
 * The middle is when it runs: its schedule over its next run.
 *
 * The wire to the destination is the last run's: green when it landed, red
 * when it did not, still and grey while the job is paused. The wires in are
 * grey, because a failed run says the archive did not arrive and not which of
 * the things going into it broke — the log says that. Everything pulses while
 * a backup is being taken.
 */
export function JobMap({
  job,
  resources,
  containers,
}: {
  job: BackupJob
  resources: BackupResource[]
  containers: Container[]
}) {
  const wide = useBreakpoint("lg")
  const container = useRef<HTMLDivElement>(null)
  const hub = useRef<HTMLDivElement>(null)
  const sources = jobSources(job, resources, containers)
  const shown = sources.slice(0, 6)
  const rest = sources.length - shown.length
  const running = job.lastRun?.status === "running"
  const place = destinations([job])[0]

  const title = running ? (
    <TextShimmer>Backing up now</TextShimmer>
  ) : job.imported ? (
    "Imported"
  ) : (
    scheduleLabel(job.schedule)
  )
  // When it runs next, always: the containers it pauses stood here in place
  // of that, which left a job that pauses any with nowhere on its page saying
  // when it runs again once the Next run tile went. They are the identity
  // line's now, beside what the job takes.
  const hint = job.imported
    ? `from ${job.origin?.host || "another server"}; it never runs or prunes here`
    : !job.schedule
      ? "runs by hand"
      : job.enabled && job.nextRun
        ? `next ${relativeTime(job.nextRun)}`
        : "schedule paused"

  const from = (
    <>
      {shown.map((source) => (
        <SourceNode
          key={source.key}
          source={source}
          compact={!wide}
          running={running}
          containerRef={container}
          hubRef={hub}
        />
      ))}
      {rest > 0 && (
        <p className="text-hint text-muted-foreground lg:pr-12">{`and ${plural(rest, "more")}`}</p>
      )}
    </>
  )
  return (
    <Picture
      wide={wide}
      containerRef={container}
      hubRef={hub}
      title={title}
      hint={hint}
      from={from}
      fromLabel={`What ${job.name} takes`}
      to={
        <DestinationNode
          destination={place}
          compact={!wide}
          containerRef={container}
          hubRef={hub}
          outcome={false}
        />
      }
      toLabel="Where its archives go"
    />
  )
}

function jobSources(
  job: BackupJob,
  resources: BackupResource[],
  containers: Container[],
): Source[] {
  const mark = (resource: BackupResource) => (
    <ResourceMark
      kind={resource.kind}
      ids={resourceProducts(resource, containers, resources)}
      project={resource.projectId}
    />
  )
  const paths: Source[] = job.sources.map((path) => {
    // The thing on the server whose directory this is, or that it is inside.
    const resource = resources.find(
      (r) =>
        r.kind !== "database" &&
        r.paths?.some((root) => path === root || path.startsWith(`${root.replace(/\/$/, "")}/`)),
    )
    return {
      key: `path:${path}`,
      eyebrow: resource ? RESOURCE_KIND_LABEL[resource.kind] : "Directory",
      name: resource?.name ?? basename(path),
      detail: path,
      mono: true,
      mark: resource ? mark(resource) : <ProductLogo size="sm" fallback={FolderOpen} />,
    }
  })
  const dumps: Source[] = (job.databaseDumps ?? []).map((id) => {
    const resource = resources.find((r) => r.kind === "database" && r.connectionId === id)
    return {
      key: `dump:${id}`,
      eyebrow: "Native dump",
      name: resource?.name ?? `Connection ${id}`,
      detail: resource?.detail ?? "a saved connection",
      mono: false,
      mark: resource ? mark(resource) : <ProductLogo size="sm" fallback={Database} />,
    }
  })
  const snapshots: Source[] = (job.sqlitePaths ?? []).map((path) => ({
    key: `sqlite:${path}`,
    eyebrow: "SQLite snapshot",
    name: basename(path),
    detail: path,
    mono: true,
    mark: <ProductLogo id="sqlite" size="sm" />,
  }))
  return [...dumps, ...paths, ...snapshots]
}

function basename(path: string) {
  return path.replace(/\/+$/, "").split("/").pop() || path
}

function SourceNode({
  source,
  compact,
  running,
  containerRef,
  hubRef,
}: {
  source: Source
  compact: boolean
  running: boolean
  containerRef: RefObject<HTMLDivElement | null>
  hubRef: RefObject<HTMLDivElement | null>
}) {
  const mark = useRef<HTMLDivElement>(null)
  const beam = (
    <AnimatedBeam
      containerRef={containerRef}
      fromRef={mark}
      toRef={hubRef}
      shape="s"
      still={!running}
      duration={2.4}
    />
  )
  if (compact)
    return (
      <div className="min-w-0">
        {beam}
        <div ref={mark} className="relative z-raised flex">
          {source.mark}
        </div>
        <span className="sr-only">{`${source.eyebrow}: ${source.name}, ${source.detail}`}</span>
      </div>
    )
  return (
    <div className="max-w-full min-w-0">
      {beam}
      <WireNode
        nodeRef={mark}
        align="end"
        mark={source.mark}
        eyebrow={source.eyebrow}
        title={source.name}
        hint={
          <span className={cn("block truncate", source.mono && "font-mono")} title={source.detail}>
            {source.detail}
          </span>
        }
      />
    </div>
  )
}
