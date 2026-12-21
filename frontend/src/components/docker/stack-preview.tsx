"use client"

import { splitImage } from "@/components/docker/container"
import { diffCounts } from "@/lib/line-diff"
import {
  ArrowRight,
  CheckCircle,
  Play,
  Plus,
  RefreshClockwise,
  Trash,
  Warning,
} from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { DeployPreview, DiffLine, ServiceChange } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Explain } from "@/components/explain"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { Button } from "@/components/ui/button"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ComposeDiff, ServiceLabel } from "@/components/docker/stack-diff"
import { DiffCount } from "@/components/diff-count"
import { bucketTone, type ServiceReading } from "@/components/docker/stack-service-readings"
import { composeFileLabel } from "@/components/docker/stack-views"

type Kind = ServiceChange["change"]

/**
 * What each change is called, the ink it is drawn in and its mark. The ink
 * says what it costs: a removal destroys, a recreate interrupts, a create or
 * a start only adds, and unchanged is the quiet rest.
 */
const KIND: Record<
  Kind,
  { word: string; text: string; icon: React.ComponentType<{ className?: string }> }
> = {
  remove: { word: "Remove", text: "text-destructive", icon: Trash },
  recreate: { word: "Recreate", text: "text-warning", icon: RefreshClockwise },
  create: { word: "Create", text: "text-chart-2", icon: Plus },
  start: { word: "Start", text: "text-success", icon: Play },
  unchanged: { word: "Unchanged", text: "text-muted-foreground", icon: CheckCircle },
}

/** Most consequential first: what is removed, then replaced, created, started, and the rest. */
const ORDER: Kind[] = ["remove", "recreate", "create", "start", "unchanged"]

/**
 * The sentence the view opens on, built from the counts rather than taken
 * from the server's summary: that one also lists what stays and what
 * survives, which the rows and the volumes already say.
 */
export function headline(preview: DeployPreview) {
  const parts = [
    preview.remove > 0 && `remove ${plural(preview.remove, "service")}`,
    preview.recreate > 0 && `recreate ${plural(preview.recreate, "service")}`,
    preview.create > 0 &&
      `create ${preview.recreate > 0 ? preview.create : plural(preview.create, "service")}`,
    preview.start > 0 &&
      `start ${preview.recreate + preview.create > 0 ? preview.start : plural(preview.start, "service")}`,
  ].filter(Boolean) as string[]
  if (parts.length === 0) return "Deploy would change nothing"
  const last = parts.pop()
  return `Deploy will ${parts.length ? `${parts.join(", ")} and ${last}` : last}`
}

/** Whether Deploy would do anything at all: the one case its command is offered here. */
export function previewChanges(preview: DeployPreview | undefined) {
  return Boolean(preview && preview.remove + preview.recreate + preview.create + preview.start > 0)
}

/**
 * A plan applies to the file on disk. Returning from an edit must never
 * offer Deploy for the plan from before the save, even for a frame.
 */
export function useStackPreview(stack: string, epoch: number, enabled = true) {
  return usePoll<DeployPreview>(
    (signal) =>
      get<DeployPreview>(`/docker/stacks/${encodeURIComponent(stack)}/preview`, undefined, signal),
    0,
    [stack, epoch, enabled],
    { enabled },
  )
}

export type StackPreviewState = ReturnType<typeof useStackPreview>

/**
 * What pressing Deploy is going to do, before it does it.
 *
 * A compose deploy is the most consequential button on this page and the
 * least predictable: `up` recreates whatever it decides has changed, and
 * what it decides is invisible until afterwards. So the view opens on that
 * decision as one sentence, with the volumes — the one number that means
 * data is destroyed — on the line under it whether or not it is zero; lists
 * each service as a row of one height with what happens to it, what changed,
 * the image it moves to and what it is doing now; and closes on the file's
 * changes, headed by the service each one changes.
 *
 * The bar of coloured segments that drew the same list a second time is gone:
 * the sentence says the counts, and the rows say which.
 *
 * Deploy and a fresh read are the tab strip's.
 */
export function StackPreviewView({
  preview,
  readings,
  productOf,
  onEdit,
  unsaved = false,
  filePath,
  workingDir,
}: {
  preview: StackPreviewState
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  /** Opens the File view. */
  onEdit: () => void
  /** The stack's first file, which the File view edits, and its folder. */
  filePath?: string
  workingDir?: string
  /** The File view holds an edit not saved: Deploy runs the file on disk, without it. */
  unsaved?: boolean
}) {
  const { data, error, loading, refresh } = preview
  if (error && !data)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-(--focus-inset) py-6">
        <ErrorState what="the deploy preview" error={error} onRetry={refresh} />
      </div>
    )

  const services = data
    ? [...data.services].sort(
        (a, b) => ORDER.indexOf(a.change) - ORDER.indexOf(b.change) || a.name.localeCompare(b.name),
      )
    : []
  const reading = (name: string) => readings.find((r) => r.key === name)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-slot="stack-preview">
      <Stale form="strip" subject="the deploy preview" error={error} onRetry={refresh} />
      <div className="flex w-full min-w-0 flex-col gap-6 px-(--focus-inset) py-5">
        <Headline preview={data} loading={loading && !data} unsaved={unsaved} />

        {/* A framed panel bleeds past the phone's gutters. The embedded
            scroller ends there, so only the desktop table gets an edge. */}
        <Panel plain aria-label="Services">
          <PanelHeader title="Services" count={data ? services.length : undefined} />
          <PanelBody flush>
            {!data ? (
              <div className="p-3">
                <LoadingRows rows={6} />
              </div>
            ) : services.length === 0 ? (
              <EmptyNote dense>No services in this preview.</EmptyNote>
            ) : (
              <>
                <Table
                  className="table-fixed"
                  containerClassName="rounded-xl border @max-4xl/tool:hidden"
                >
                  <TableHeader className={stickyTableHeader}>
                    <TableRow>
                      {/* Shares, not widths: beside the rail the table is narrow, and
                          fixed widths left Why a few letters. */}
                      <TableHead className="w-[18%] pl-5">Service</TableHead>
                      <TableHead className="w-[13%]">Change</TableHead>
                      <TableHead>Why</TableHead>
                      <TableHead className="w-[27%]">Image</TableHead>
                      <TableHead className="w-[14%] pr-5">Now</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {services.map((change) => (
                      <ChangeRow
                        key={change.name}
                        change={change}
                        reading={reading(change.name)}
                        product={productOf(change.name)}
                      />
                    ))}
                  </TableBody>
                </Table>
                <ul className="divide-y divide-hairline @4xl/tool:hidden">
                  {services.map((change) => (
                    <ChangeItem
                      key={change.name}
                      change={change}
                      reading={reading(change.name)}
                      product={productOf(change.name)}
                    />
                  ))}
                </ul>
              </>
            )}
          </PanelBody>
        </Panel>

        {data && (
          <div className="grid min-w-0 gap-6 @4xl/tool:grid-cols-[minmax(0,1fr)_20rem]">
            <FileChanges
              preview={data}
              productOf={productOf}
              onEdit={onEdit}
              filePath={filePath}
              workingDir={workingDir}
            />
            <Panel plain aria-label="Volumes">
              <PanelHeader
                title="Volumes"
                count={data.volumesKept.length + data.volumesRemoved.length}
              />
              <PanelBody className="pt-2">
                <Volumes preview={data} />
              </PanelBody>
            </Panel>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The decision as one sentence, then one line: what it is read against, and
 * whether a volume goes. What the preview cannot know is behind the mark.
 */
function Headline({
  preview,
  loading,
  unsaved,
}: {
  preview?: DeployPreview
  loading: boolean
  unsaved: boolean
}) {
  if (loading || !preview)
    return (
      <section aria-label="What Deploy will do" className="flex min-h-14 flex-col gap-1.5">
        <span className="h-6 w-80 max-w-full rounded-md bg-muted" />
        <span className="h-4 w-56 max-w-full rounded-md bg-muted" />
      </section>
    )
  const destroys = preview.volumesRemoved.length > 0
  const danger = destroys || preview.remove > 0
  // The server's "the last deployment recorded by this dashboard, 2 days ago".
  const when = preview.diffAgainst?.split(", ").at(-1)
  return (
    <section aria-label="What Deploy will do" className="flex min-h-14 min-w-0 flex-col gap-1.5">
      <h2
        className={cn(
          "flex min-w-0 items-center gap-2 text-title leading-tight font-semibold tracking-tight",
          danger && "text-destructive",
        )}
      >
        <span className="min-w-0">{headline(preview)}</span>
        {preview.caveats.length > 0 && (
          <Explain label="What this cannot know" side="bottom">
            {preview.caveats.map((caveat, i) => (
              <p key={i} className={cn(i > 0 && "mt-2")}>
                {caveat}
              </p>
            ))}
          </Explain>
        )}
      </h2>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-hint text-muted-foreground">
        <span>{when ? `Against the last deploy, ${when}` : "Against what runs now"}</span>
        <span className="text-faint">·</span>
        {destroys ? (
          <span className="flex items-center gap-1 font-medium text-destructive">
            <Warning aria-hidden className="size-3.5" />
            {plural(preview.volumesRemoved.length, "volume")} destroyed
          </span>
        ) : (
          <span>No volume removed</span>
        )}
        {unsaved && (
          <>
            <span className="text-faint @max-split/tool:hidden">·</span>
            <span className="text-warning @max-split/tool:basis-full">
              The file on disk, not your unsaved draft
            </span>
          </>
        )}
      </p>
    </section>
  )
}

/**
 * What changed in the files since the last deploy. A stack started from
 * several files runs all of them, so each file that changed is headed by its
 * name; a stack of one file, or one where only the first changed, reads as
 * the one diff it always was.
 */
function FileChanges({
  preview,
  productOf,
  onEdit,
  filePath,
  workingDir,
}: {
  preview: DeployPreview
  productOf: (service: string) => string | undefined
  onEdit: () => void
  filePath?: string
  workingDir?: string
}) {
  const others = preview.files ?? []
  const counts = [preview.diff, ...others.map((file) => file.diff)]
    .map(diffCounts)
    .reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }))
  const changed = preview.diff.length > 0 || others.length > 0
  return (
    <Panel plain aria-label="Compose file changes">
      <PanelHeader
        title="File changes"
        actions={
          <span className="flex items-center gap-2">
            {changed && <DiffCount added={counts.added} removed={counts.removed} />}
            <Button size="xs" variant="outline" onClick={onEdit} aria-label="Open compose file">
              Open
            </Button>
          </span>
        }
      />
      <PanelBody className="pt-2">
        {!changed ? (
          <EmptyNote className="px-0 py-2 text-left">
            {preview.diffAgainst ? "The file the last deploy ran." : "No earlier file recorded."}
          </EmptyNote>
        ) : others.length === 0 ? (
          <ComposeDiff lines={preview.diff} productOf={productOf} />
        ) : (
          <div className="flex min-w-0 flex-col gap-6">
            {preview.diff.length > 0 && (
              <FileDiff
                label={filePath ? composeFileLabel(filePath, workingDir) : "The first file"}
                path={filePath}
                lines={preview.diff}
                productOf={productOf}
              />
            )}
            {others.map((file) => (
              <FileDiff
                key={file.path}
                label={composeFileLabel(file.path, workingDir)}
                path={file.path}
                lines={file.diff}
                productOf={productOf}
              />
            ))}
          </div>
        )}
      </PanelBody>
    </Panel>
  )
}

function FileDiff({
  label,
  path,
  lines,
  productOf,
}: {
  label: string
  path?: string
  lines: DiffLine[]
  productOf: (service: string) => string | undefined
}) {
  return (
    <section aria-label={label} className="min-w-0">
      <h3 className="mb-2 min-w-0 truncate font-mono text-hint text-muted-foreground" title={path}>
        {label}
      </h3>
      <ComposeDiff lines={lines} productOf={productOf} />
    </section>
  )
}

function ChangeWord({ kind }: { kind: Kind }) {
  const { word, text, icon: Icon } = KIND[kind]
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-body font-medium", text)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {word}
    </span>
  )
}

/**
 * Why, on one line: the keys that changed as the tags they are, or, where
 * none did, the server's reason cut to the line. The whole reason is the
 * line's title.
 */
function Why({ change }: { change: ServiceChange }) {
  if (change.fields.length > 0) {
    return (
      <span className="flex min-w-0 items-center gap-1 overflow-hidden" title={change.reason}>
        {change.fields.map((field) => (
          <Tag key={field} mono tone={change.change === "recreate" ? "warning" : "default"}>
            {field}
          </Tag>
        ))}
      </span>
    )
  }
  return (
    <span className="block min-w-0 truncate text-hint text-muted-foreground" title={change.reason}>
      {change.reason}
    </span>
  )
}

/**
 * The image a service moves to. On a phone the row has under half its width
 * for it, so the old tag gives way (the row's Why already says the image
 * changed) and the repository and the new tag stay readable.
 */
function ImageCell({ change, reading }: { change: ServiceChange; reading?: ServiceReading }) {
  if (change.imageBefore && change.imageAfter) {
    const [beforeRepo, beforeTag = "latest"] = splitImage(change.imageBefore)
    const [afterRepo, afterTag = "latest"] = splitImage(change.imageAfter)
    const title = `${change.imageBefore} → ${change.imageAfter}`
    if (beforeRepo === afterRepo) {
      return (
        <span
          className="flex min-w-0 items-center gap-1.5 overflow-hidden font-mono text-hint"
          title={title}
        >
          <span className="min-w-0 shrink-[2] truncate">{afterRepo}</span>
          <span className="min-w-0 truncate text-muted-foreground line-through decoration-1 @max-4xl/tool:hidden">
            {beforeTag}
          </span>
          <ArrowRight aria-hidden className="size-3 shrink-0 text-faint" />
          <span className="min-w-0 truncate text-success">{afterTag}</span>
        </span>
      )
    }
    return (
      <span
        className="flex min-w-0 items-center gap-1.5 overflow-hidden font-mono text-hint"
        title={title}
      >
        <span className="min-w-0 truncate text-muted-foreground line-through @max-4xl/tool:hidden">
          {change.imageBefore}
        </span>
        <ArrowRight aria-hidden className="size-3 shrink-0 text-faint" />
        <span className="truncate text-success">{change.imageAfter}</span>
      </span>
    )
  }
  const image = reading?.service.image
  return (
    <span className="block truncate font-mono text-hint text-muted-foreground" title={image}>
      {image || "built here"}
    </span>
  )
}

/** What the service is doing now, so "recreate" reads as "interrupt this running one". */
function NowCell({ change, reading }: { change: ServiceChange; reading?: ServiceReading }) {
  if (!reading) return <span className="text-hint text-faint">Not here</span>
  const up = reading.state === "running"
  return (
    <span
      className="block min-w-0"
      title={up && change.change === "recreate" ? "Down while it is replaced" : undefined}
    >
      <Status truncate tone={bucketTone(reading.bucket)} label={reading.word} live={up} />
    </span>
  )
}

function ChangeRow({
  change,
  reading,
  product,
}: {
  change: ServiceChange
  reading?: ServiceReading
  product?: string
}) {
  const quiet = change.change === "unchanged"
  return (
    <TableRow data-change={change.change} className="h-11">
      <TableCell className="py-0 pl-5">
        <ServiceLabel name={change.name} product={product} muted={quiet} />
      </TableCell>
      <TableCell className="py-0">
        <ChangeWord kind={change.change} />
      </TableCell>
      <TableCell className="py-0">
        <Why change={change} />
      </TableCell>
      <TableCell className="py-0">
        <ImageCell change={change} reading={reading} />
      </TableCell>
      <TableCell className="py-0 pr-5">
        <NowCell change={change} reading={reading} />
      </TableCell>
    </TableRow>
  )
}

/** A phone's row: two lines of one height, the service and its change, then why and the image. */
function ChangeItem({
  change,
  reading,
  product,
}: {
  change: ServiceChange
  reading?: ServiceReading
  product?: string
}) {
  const quiet = change.change === "unchanged"
  return (
    <li data-change={change.change} className="flex h-16 min-w-0 flex-col justify-center gap-1">
      <span className="flex min-w-0 items-center justify-between gap-3">
        <ServiceLabel name={change.name} product={product} muted={quiet} />
        <span className="inline-flex shrink-0 items-center gap-2 pr-4">
          <ChangeWord kind={change.change} />
          <Explain
            label={`Why ${change.name}`}
            align="end"
            contentClassName="wrap-anywhere"
            entry={{
              title: change.name,
              body: (
                <>
                  <p>{change.reason}</p>
                  {(change.imageAfter || reading?.service.image) && (
                    <p className="mt-1 font-mono">{change.imageAfter || reading?.service.image}</p>
                  )}
                </>
              ),
            }}
          />
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1">
          <Why change={change} />
        </span>
        <span className="max-w-[45%] min-w-0">
          <ImageCell change={change} reading={reading} />
        </span>
      </span>
    </li>
  )
}

/** Every named volume, kept or destroyed — the destroyed ones first and in red. */
function Volumes({ preview }: { preview: DeployPreview }) {
  const rows = [
    ...preview.volumesRemoved.map((name) => ({ name, removed: true })),
    ...preview.volumesKept.map((name) => ({ name, removed: false })),
  ]
  if (rows.length === 0)
    return <EmptyNote className="px-0 py-2 text-left">No named volumes.</EmptyNote>
  return (
    <ul className="divide-y divide-hairline">
      {rows.map((row) => (
        <li key={row.name} className="flex h-9 min-w-0 items-center gap-2.5">
          <span className="min-w-0 flex-1 truncate font-mono text-hint">{row.name}</span>
          {row.removed ? (
            <span className="text-hint font-medium text-destructive">destroyed</span>
          ) : (
            <span className="text-hint text-muted-foreground">kept</span>
          )}
        </li>
      ))}
    </ul>
  )
}
