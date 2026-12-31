"use client"

import { useMemo } from "react"
import { coverageCounts, coverageReading, currentBackup } from "./coverage-model"
import type {
  BackupResource,
  BackupResourceKind,
  BackupResourceReport,
  Container,
} from "@/lib/types"
import { Panel, PanelBody, PanelHeader, PanelToolbar } from "@/components/panel"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Status } from "@/components/status-dot"
import { ChipStrip, FilterChip } from "@/components/chips"
import { EmptyNote } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Skeleton } from "@/components/ui/skeleton"
import { FormNote } from "@/components/form"
import { buttonVariants } from "@/components/ui/button"
import {
  emptyMountpointWhy,
  KEPT_ELSEWHERE,
  RESOURCE_KIND_GROUP,
  RESOURCE_KIND_LABEL,
  RESOURCE_KIND_ORDER,
  whyTitle,
} from "@/components/backups/shared"
import { ResourceMark, resourceProducts } from "@/components/backups/marks"
import { cn } from "@/lib/utils"

export type CoverageFilter = "unprotected" | "all"

/** The kind chips while the kinds are unknown: all of them, as most servers have. */
const FILTER_GHOSTS = RESOURCE_KIND_ORDER.map((kind) => `${RESOURCE_KIND_GROUP[kind]} 0`)

/**
 * What this server has and whether a backup covers it: every Docker volume,
 * compose stack, deployment, repository, saved database, the proxy's
 * configuration and the dashboard itself. Gaps in scheduled backups first, because that is
 * the list this block exists to empty.
 *
 * Every one of them is taken rather than read (§16): a thing a job covers
 * opens that job, and a thing nothing covers opens a new backup with it
 * already picked (`/backups/new?resource=`), which brings its paths, its
 * SQLite file, its native dump and the containers to pause. So they are lit
 * cards, two to a row where there is the width.
 *
 * No card ends in an arrow (the operator's decision, 11 Dec 2026). A card
 * that opens a job says so with the job's name; a card nothing covers says
 * what pressing it does, as the face of a button: Back up.
 */
export function CoveragePanel({
  report,
  containers,
  loading,
  canCreate,
  filter,
  onFilter,
  kind,
  onKind,
}: {
  report: BackupResourceReport | undefined
  /** For the marks: a volume or a stack is drawn as the images its containers run. */
  containers: Container[]
  loading: boolean
  canCreate: boolean
  filter: CoverageFilter
  onFilter: (filter: CoverageFilter) => void
  kind: BackupResourceKind | "all"
  onKind: (kind: BackupResourceKind | "all") => void
}) {
  const resources = useMemo(() => report?.resources ?? [], [report])
  const counts = coverageCounts(resources)
  const kinds = RESOURCE_KIND_ORDER.filter((k) => resources.some((r) => r.kind === k))
  const inFilter = (r: BackupResource) => filter === "all" || (!r.elsewhere && !currentBackup(r))
  const visible = resources.filter((r) => inFilter(r) && (kind === "all" || r.kind === kind))
  const unavailable = Object.entries(report?.unavailable ?? {})

  return (
    <Panel id="coverage" data-section-pending={loading || undefined} className="scroll-mt-6">
      <PanelHeader
        title="Coverage"
        count={
          counts.total > 0 ? (
            <CoverageCount {...counts} />
          ) : (
            loading &&
            !report && (
              // The line the reading will take, held while the report is read.
              <span aria-hidden className="invisible">
                0 of 0 current
              </span>
            )
          )
        }
      />
      {loading && !report && (
        // The filters at their own widths, so the row takes as many lines
        // while it waits as it will once the kinds are known, and the list
        // under it lands where it stood.
        <PanelToolbar aria-hidden>
          <ChipStrip>
            {["Needs attention 0", "Everything 0", "All kinds", ...FILTER_GHOSTS].map((label) => (
              <Skeleton key={label} className="h-7 shrink-0 rounded-full px-2.5 text-hint">
                <span className="invisible whitespace-nowrap">{label}</span>
              </Skeleton>
            ))}
          </ChipStrip>
        </PanelToolbar>
      )}
      {resources.length > 0 && (
        <PanelToolbar>
          <ChipStrip>
            <FilterChip selected={filter === "unprotected"} onClick={() => onFilter("unprotected")}>
              Needs attention
              <span className="numeric text-warning">{counts.needs}</span>
            </FilterChip>
            <FilterChip selected={filter === "all"} onClick={() => onFilter("all")}>
              Everything
              <span className="numeric text-muted-foreground">{resources.length}</span>
            </FilterChip>
            {kinds.length > 1 && (
              <>
                <span
                  className="box-content h-4 w-px shrink-0 bg-hairline bg-clip-content px-1"
                  aria-hidden
                />
                <FilterChip selected={kind === "all"} onClick={() => onKind("all")}>
                  All kinds
                </FilterChip>
                {kinds.map((k) => (
                  <FilterChip key={k} selected={kind === k} onClick={() => onKind(k)}>
                    {RESOURCE_KIND_GROUP[k]}
                    <span className="numeric text-muted-foreground">
                      {resources.filter((r) => r.kind === k && inFilter(r)).length}
                    </span>
                  </FilterChip>
                ))}
              </>
            )}
          </ChipStrip>
        </PanelToolbar>
      )}
      <PanelBody flush>
        {loading && !report && <LoadingRows rows={4} />}
        {report && visible.length === 0 && (
          <EmptyNote>
            {filter === "unprotected" && counts.total > 0 && counts.needs === 0
              ? "All listed resources that can be backed up here have a current backup on a schedule."
              : "Nothing matches these filters."}
          </EmptyNote>
        )}
        {visible.length > 0 && (
          <ChoiceList className="grid gap-2 space-y-0 xl:grid-cols-2">
            {visible.map((res, index) => (
              <CoverageCard
                key={`${res.kind}:${res.id}`}
                resource={res}
                index={index}
                ids={resourceProducts(res, containers, resources)}
                canCreate={canCreate}
              />
            ))}
          </ChoiceList>
        )}
        {unavailable.length > 0 && (
          <FormNote className="pt-3">
            {unavailable.map(([owner, reason]) => `${owner}: ${reason}`).join(" · ")}
          </FormNote>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * One thing on the server, drawn as its product, with the job that covers it
 * — named, with when it last took it — or the word for nothing covering it.
 * A volume kept where no backup here reaches says so, quietly, the reason on
 * hover, and is not pressable: a job here would archive an empty folder.
 */
function CoverageCard({
  resource,
  ids,
  index,
  canCreate,
}: {
  resource: BackupResource
  ids: string[]
  index: number
  canCreate: boolean
}) {
  const [job, ...others] = resource.coveredBy
  const reading = job && coverageReading(job)
  const history = resource.coveredBy
    .map((entry) => {
      const { word, detail } = coverageReading(entry)
      return `${entry.jobName} · ${word} · ${detail}`
    })
    .join("\n")
  const path = resource.paths?.[0]
  const kept = resource.elsewhere ? KEPT_ELSEWHERE[resource.elsewhere] : undefined
  // A job made for the volume that takes its empty mountpoint, named on hover.
  const empty = emptyMountpointWhy(resource.emptyBy?.map((c) => c.jobName))
  return (
    <ChoiceRow
      index={index}
      leading={
        <ResourceMark
          kind={resource.kind}
          ids={ids}
          project={resource.projectId}
          ring="ring-card"
        />
      }
      title={resource.name}
      verb={
        kept
          ? `${resource.name}: ${kept.word}`
          : job
            ? `${resource.name}: open ${job.jobName}`
            : `Back up ${resource.name}`
      }
      href={
        job
          ? `/backups/${job.jobId}`
          : kept
            ? undefined
            : `/backups/new?resource=${encodeURIComponent(`${resource.kind}:${resource.id}`)}`
      }
      disabled={Boolean(kept) || (!job && !canCreate)}
      description={
        <>
          {/* A phone's line holds one of these whole: how old the copy is
              where there is one, and what kind of thing it is where there is
              none. The rest is a press away. */}
          {reading && <span className="sm:hidden">{reading.detail}</span>}
          {job && (
            <span title={history} className="max-sm:hidden">
              {job.jobName}
              {others.length > 0 && ` +${others.length}`} ·{" "}
            </span>
          )}
          <span className={cn(reading && "max-sm:hidden")}>
            {RESOURCE_KIND_LABEL[resource.kind]}
          </span>
          {(path ?? resource.detail) && (
            <span className="max-sm:hidden">
              {" · "}
              <span className={path ? "font-id" : undefined}>{path ?? resource.detail}</span>
            </span>
          )}
        </>
      }
      trailing={
        kept ? (
          <Status
            tone="notice"
            label={kept.word}
            title={whyTitle(kept.why, empty)}
            data-kept={resource.elsewhere}
          />
        ) : reading ? (
          <span className="flex max-w-40 flex-col items-end" title={history}>
            <Status tone={reading.tone} label={reading.word} />
            <span className="max-w-full truncate text-hint text-muted-foreground max-sm:hidden">
              {reading.detail}
            </span>
          </span>
        ) : canCreate ? (
          <span className="flex shrink-0 items-center gap-3">
            <Status tone="warning" label="not backed up" title={empty} className="max-sm:hidden" />
            <span
              aria-hidden
              data-slot="coverage-verb"
              className={buttonVariants({ size: "xs", variant: "outline" })}
            >
              Back up
            </span>
          </span>
        ) : (
          <Status tone="warning" label="not backed up" title={empty} />
        )
      }
    />
  )
}

/**
 * How much of the server is covered, as the head's count: a reading in words,
 * not a bar that grows (BarReading is retired, and a reading goes in a
 * section head's count, standard.md). What only a paused job covers is said
 * after it in the warning ink, and only when there is any.
 */
function CoverageCount({
  total,
  current,
  paused,
}: {
  total: number
  current: number
  paused: number
}) {
  return (
    <>
      <span title="A current backup has a matching archive on an active schedule with no overdue or failed run.">
        <span className="font-medium text-foreground">{current}</span> of {total} current
      </span>
      {paused > 0 && <span className="text-warning"> · {paused} paused</span>}
    </>
  )
}
