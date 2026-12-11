"use client"

import { useMemo } from "react"
import { relativeTime } from "@/lib/format"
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
import { FormNote } from "@/components/form"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  emptyMountpointWhy,
  KEPT_ELSEWHERE,
  RESOURCE_KIND_GROUP,
  RESOURCE_KIND_LABEL,
  RESOURCE_KIND_ORDER,
  whyTitle,
} from "@/components/backups/shared"
import { ResourceMark, resourceProducts } from "@/components/backups/marks"

export type CoverageFilter = "unprotected" | "all"

/**
 * What this server has and whether a backup covers it: every Docker volume,
 * compose stack, deployment, repository, saved database, the proxy's
 * configuration and the dashboard itself. Unprotected first, because that is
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
  // A volume kept where no backup here reaches (a share, memory, another
  // driver) is listed under Everything with why, and counted in neither the
  // protected nor the not backed up: no job here could change it.
  const coverable = resources.filter((r) => !r.elsewhere)
  const unprotected = coverable.filter((r) => !r.protected)
  const paused = unprotected.filter((r) => r.coveredBy.some((c) => !c.enabled)).length
  const kinds = RESOURCE_KIND_ORDER.filter((k) => resources.some((r) => r.kind === k))
  const inFilter = (r: BackupResource) => filter === "all" || (!r.protected && !r.elsewhere)
  const visible = resources.filter((r) => inFilter(r) && (kind === "all" || r.kind === kind))
  const unavailable = Object.entries(report?.unavailable ?? {})

  return (
    <Panel plain id="coverage" className="scroll-mt-6">
      <PanelHeader
        title="Coverage"
        actions={
          coverable.length > 0 && (
            <CoverageMeter
              total={coverable.length}
              protectedCount={coverable.length - unprotected.length}
              paused={paused}
            />
          )
        }
      />
      {resources.length > 0 && (
        <PanelToolbar>
          <ChipStrip>
            <FilterChip selected={filter === "unprotected"} onClick={() => onFilter("unprotected")}>
              Not backed up
              <span className="numeric text-warning">{unprotected.length}</span>
            </FilterChip>
            <FilterChip selected={filter === "all"} onClick={() => onFilter("all")}>
              Everything
              <span className="numeric text-muted-foreground">{resources.length}</span>
            </FilterChip>
            {kinds.length > 1 && (
              <>
                <span className="mx-1 h-4 shrink-0 border-l border-hairline" aria-hidden />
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
      <PanelBody flush className="pt-3">
        {loading && !report && <LoadingRows rows={4} />}
        {report && visible.length === 0 && (
          <EmptyNote>
            {filter === "unprotected" && unprotected.length === 0
              ? "Everything the dashboard knows about is covered by an enabled job."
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
  const covering = resource.coveredBy.find((c) => c.enabled)
  const paused = resource.coveredBy.find((c) => !c.enabled)
  const job = covering ?? paused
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
          ring="ring-choice-surface"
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
      arrow={false}
      description={
        <>
          {RESOURCE_KIND_LABEL[resource.kind]}
          {(path ?? resource.detail) && (
            <>
              {" · "}
              <span className={path ? "font-mono" : undefined}>{path ?? resource.detail}</span>
            </>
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
        ) : covering && resource.lastBackupAt ? (
          <Status
            state="success"
            label={`${covering.jobName} · ${relativeTime(resource.lastBackupAt)}`}
          />
        ) : covering ? (
          // A job that has never landed protects nothing yet: green here said
          // a thing was safe on the strength of a schedule.
          <Status tone="warning" label={`${covering.jobName} · no backup yet`} />
        ) : paused ? (
          <Status tone="warning" label={`${paused.jobName} is paused`} />
        ) : canCreate ? (
          <span className="flex shrink-0 items-center gap-3">
            <Status tone="warning" label="not backed up" title={empty} className="max-sm:hidden" />
            <span
              aria-hidden
              data-slot="coverage-verb"
              className={cn(
                buttonVariants({ size: "xs", variant: "outline" }),
                "text-foreground group-hover/choice:bg-accent",
              )}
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
 * How much of the server is covered, as a bar split the way the list is: what
 * an enabled job protects in green, what only a paused job covers in amber,
 * and the rest the empty track — the list below exists to fill that track.
 */
function CoverageMeter({
  total,
  protectedCount,
  paused,
}: {
  total: number
  protectedCount: number
  paused: number
}) {
  return (
    <span className="flex items-center gap-3">
      <span
        aria-hidden
        className="flex h-1.5 w-32 overflow-hidden rounded-full bg-meter-track sm:w-48"
      >
        <span
          className="bg-success transition-[width] duration-500"
          style={{ width: `${(protectedCount / total) * 100}%` }}
        />
        <span
          className="bg-warning transition-[width] duration-500"
          style={{ width: `${(paused / total) * 100}%` }}
        />
      </span>
      <span className="numeric text-hint text-muted-foreground">
        <span className="font-medium text-foreground">{protectedCount}</span> of {total} protected
      </span>
    </span>
  )
}
