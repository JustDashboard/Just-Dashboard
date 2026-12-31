"use client"

import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { get } from "@/lib/api"
import { bytes, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { BackupJob, BackupRun } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { ChoiceRow } from "@/components/choice-row"
import { Fact, FactLine } from "@/components/fact-line"
import { RunStrip } from "@/components/outcome-strip"
import { Status } from "@/components/status-dot"
import { VerbActions, VerbMenu, type Verb } from "@/components/verbs"
import { jobTiming } from "@/components/backups/readings"
import { contentsLabel, scheduleLabel, targetLabel } from "@/components/backups/shared"
import { JobMark, destinationProduct } from "@/components/backups/marks"

type RunMark = Pick<BackupRun, "id" | "startedAt" | "status" | "sizeBytes">
const RECENT_RUNS = "/backups/runs/recent"

/**
 * One backup job, as the thing it is: what it protects, drawn as those
 * products; how its last run went, in the colour of the outcome; where it
 * writes, as the service it writes to; and its last runs as a strip, so a job
 * that has been failing every other night reads as that before its name is
 * read.
 *
 * The job page carries the full cadence and storage totals. Repeating them
 * here cut off destinations and left sizes without units on smaller laptops.
 * A narrow card gives the next run its own line and the destination the
 * whole width. A deployment's extra reading shares that layout.
 */
export function JobCard({
  job,
  products,
  project,
  verbs,
  verb = job.name,
  note,
  working,
  index,
}: {
  job: BackupJob
  /** The products of what the job covers, from the coverage report. */
  products: string[]
  /** The project of a deployment it covers (`jobProject`), which leads its mark. */
  project?: number
  verbs: Verb[]
  /**
   * The card's accessible name where the page around it says more than the
   * job's name does — a deployment's settings open "the backup job" a release
   * gates on, not one job among many.
   */
  verb?: string
  /**
   * A reading the surface adds beside the last run — the live release's view
   * of the job — or under the name with it where the card is narrow.
   */
  note?: React.ReactNode
  /** The job is running now, so a light runs round the card (§11 *live*). */
  working?: boolean
  /** Position in the list, for the arrival stagger (§11 *arrived*). */
  index?: number
}) {
  // All cards share a single refresh. A job's full run log stays on its own page.
  const recent = usePoll(
    (signal) => get<Record<string, RunMark[]>>(RECENT_RUNS, undefined, signal),
    60_000,
    [],
    { key: RECENT_RUNS },
  )
  const runs = recent.data?.[job.id] ?? []
  const [mark, width] = useCardWidth()
  // Leave room for the outcome, fourteen attempts and the row's controls
  // before putting both the destination and the next run under the name.
  const wide = width >= 896 && !note
  // One folder can name several products. Reserve two overlapping tiles
  // (32 + 20px), or three for a wide card with many sources. The job
  // already tells us that much before coverage or Docker answers.
  const sources = (job.sources?.length ?? 0) + (job.databaseDumps?.length ?? 0)
  const room = wide && sources > 2 ? 3 : 2

  const contents = contentsLabel(job)
  const timing = jobTiming(job)
  const facts = (
    <FactLine className="wrap-anywhere whitespace-normal">
      {contents && <Fact>{contents}</Fact>}
      {wide && <Fact>{timing}</Fact>}
      <Fact product={destinationProduct(job)} mono={job.targetKind === "local"}>
        {targetLabel(job)}
      </Fact>
      {job.encrypt && <Fact>encrypted</Fact>}
    </FactLine>
  )
  const outcome = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      {!job.imported && <LastRun job={job} />}
      {/* Reserve the strip before the shared history arrives. */}
      <span className="flex min-h-3 w-27.5 justify-end">
        <RunStrip
          items={runs.map((run) => ({
            key: String(run.id),
            tone:
              run.status === "success" ? "success" : run.status === "failed" ? "danger" : "running",
            title: `${run.status} · ${relativeTime(run.startedAt)}${run.sizeBytes ? ` · ${bytes(run.sizeBytes)}` : ""}`,
          }))}
        />
      </span>
    </span>
  )
  const menuLabel = `More actions for ${job.name}`

  return (
    <ChoiceRow
      workspaceItem={{ id: String(job.id), name: job.name }}
      verb={verb}
      href={`/backups/${job.id}`}
      busy={working}
      index={index}
      leading={
        <span ref={mark} className={cn("flex justify-center", room === 3 ? "w-18" : "w-13")}>
          <JobMark products={products} project={project} room={room} ring="ring-choice-surface" />
        </span>
      }
      title={job.name}
      description={wide ? facts : <span className="wrap-anywhere whitespace-normal">{timing}</span>}
      trailing={wide && outcome}
      actions={
        verbs.length > 0 &&
        (width < 448 && verbs.length > 1 ? (
          <VerbMenu verbs={verbs} label={menuLabel} />
        ) : (
          <VerbActions
            mode="dim"
            verbs={verbs}
            menuLabel={menuLabel}
            className="pointer-coarse:gap-1"
          />
        ))
      }
    >
      {!wide && (
        <div className="min-w-0 space-y-2 text-hint text-muted-foreground sm:pl-16">
          {facts}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {outcome}
            {note}
          </div>
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * The card's own width. A job is drawn across /backups, in one half of a
 * project's runtime and in a settings page's 48rem column, so the window says
 * nothing about the room beside its name: at 1280 the runtime's half is about
 * 470px wide. The row is `ChoiceRow`'s list item, found from the mark inside
 * it, and measured before the paint so a card never lands in one shape and
 * flips to the other.
 *
 * Measured on every commit, not only the first. A card is mounted while the
 * page above it is still held (`Hold`: not displayed, so nothing wide), and
 * the commit that lets the page go is the first in which it has a width. Left
 * to the observer alone, that width arrived a frame late: the cards were drawn
 * in their narrow shape, then flipped, and every card under the first moved
 * up by a line (design-system.spec.ts caught it on about one load in seven).
 * The observer stays for what no commit announces, a window being resized.
 */
function useCardWidth() {
  const ref = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  const measure = useCallback(() => {
    const card = ref.current?.closest("[data-slot=choice-row]")
    if (card) setWidth(contentWidth(card))
  }, [])
  useLayoutEffect(() => {
    const card = ref.current?.closest("[data-slot=choice-row]")
    if (!card) return
    const observer = new ResizeObserver(measure)
    observer.observe(card)
    return () => observer.disconnect()
  }, [measure])
  // No dependencies on purpose. A width that has not changed is the same
  // state, so the render this asks for ends the chain.
  useLayoutEffect(() => measure())
  return [ref, width] as const
}

/** The room inside a card's padding and border: one measure for both readers, so they cannot disagree. */
function contentWidth(card: Element) {
  const style = getComputedStyle(card)
  const frame =
    parseFloat(style.paddingLeft) +
    parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.borderRightWidth)
  return Math.max(0, card.getBoundingClientRect().width - frame)
}

/**
 * The last run's outcome, in its colour, beside the name. Exported for the
 * other surfaces that draw a backup job — a project's runtime, its database
 * settings — so the words and colours are this card's rather than a copy.
 */
export function LastRun({ job }: { job: BackupJob }) {
  if (job.imported) return <Status state="stopped" label="imported" />
  const paused = !job.enabled && job.schedule && <Status state="stopped" label="paused" />
  if (paused && (!job.lastRun || job.lastRun.status === "success")) return paused
  if (!job.lastRun) return <span className="text-xs text-muted-foreground">never run</span>
  const { status, startedAt } = job.lastRun
  return (
    <>
      <Status
        state={status}
        tone={status === "failed" ? "danger" : undefined}
        live={status === "running"}
        label={
          status === "running"
            ? "running now"
            : `${status === "success" ? "backed up" : "failed"} ${relativeTime(startedAt)}`
        }
      />
      {/* A paused schedule can still have a failed or active manual run. */}
      {paused}
    </>
  )
}

/** The host Overview keeps its schedule summary in place of a destination. */
export function nextLabel(job: BackupJob): string {
  const next = jobTiming(job)
  if (job.imported || !job.schedule || !job.enabled) return next
  return `${next} · ${scheduleLabel(job.schedule).toLowerCase()}`
}
