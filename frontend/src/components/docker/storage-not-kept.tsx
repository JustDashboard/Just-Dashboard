"use client"

import { useState } from "react"
import { notify } from "@/lib/toast"
import { get } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { MigrationPlan, WritableLayerReport } from "@/lib/types"
import { Explain } from "@/components/explain"
import { CopyButton } from "@/components/copy"
import { Modal } from "@/components/modal"
import { PaneFooter, PaneHeader, Well } from "@/components/panel"
import { Button } from "@/components/ui/button"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { joinReports, measureGroups, type NotKept } from "@/components/docker/storage"

const WHAT =
  "Written into the container's own filesystem, with nothing mounted there: not backed up, and lost the next time the container is recreated — which every image update does."

/**
 * The paths a container has written where nothing keeps them, as a place of
 * the Storage workbench: read-only rows, the layer's size on request, and per
 * row the one thing to do about it — a plan for moving it onto a volume.
 *
 * The size is measured by running `du` inside the container on these very
 * paths (`writable-layer?path=`), so it is asked for rather than read with the
 * tab, and a container that is stopped or ships no `du` says so in place of
 * the figure. The layer's fixed roots (`/var/lib`, `/home`) are almost never
 * the paths listed, so measuring them left every row without one.
 */
export function NotKeptView({ containerId, paths }: { containerId: string; paths: NotKept[] }) {
  const [report, setReport] = useState<WritableLayerReport | null>(null)
  const [measuring, setMeasuring] = useState(false)
  const [planFor, setPlanFor] = useState<string | null>(null)
  const [plans, setPlans] = useState<Record<string, MigrationPlan | Error>>({})
  const openPlan = (path: string) => {
    setPlanFor(path)
    if (plans[path] && !(plans[path] instanceof Error)) return
    get<MigrationPlan>(`/docker/containers/${containerId}/migration-plan`, { path })
      .then((answer) => setPlans((all) => ({ ...all, [path]: answer })))
      .catch((err: Error) => setPlans((all) => ({ ...all, [path]: err })))
  }
  const sizes = new Map(
    report?.state === "measured" ? report.entries.map((e) => [e.path, e.size]) : [],
  )

  const measure = async () => {
    setMeasuring(true)
    try {
      // One `du` per group, in turn: a long list would not fit one address.
      const reports: WritableLayerReport[] = []
      for (const group of measureGroups(paths.map((item) => item.path))) {
        reports.push(
          await get<WritableLayerReport>(`/docker/containers/${containerId}/writable-layer`, {
            path: group,
          }),
        )
      }
      setReport(joinReports(reports))
    } catch (err) {
      notify.error("Could not measure the layer", err)
    } finally {
      setMeasuring(false)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-not-kept>
      <PaneHeader className="gap-2 px-(--tool-inset) py-1.5">
        <h2 className="text-body font-medium">Not kept</h2>
        <Explain label="What is not kept">{WHAT}</Explain>
        <span className="flex-1" />
        <Button size="sm" variant="outline" pending={measuring} onClick={() => void measure()}>
          Measure
        </Button>
      </PaneHeader>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <Table containerClassName="h-full" aria-label="Paths not kept">
          <TableHeader className={stickyTableHeader}>
            <TableRow>
              <TableHead className="w-full pl-(--tool-inset)">Path</TableHead>
              <TableHead className="max-md:hidden">Change</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead label="Actions" className="w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {paths.map((item) => (
              <TableRow key={item.path}>
                <TableCell
                  className="max-w-0 truncate pl-(--tool-inset) font-id text-body"
                  title={item.path}
                >
                  {item.path}
                </TableCell>
                <TableCell className="text-hint text-muted-foreground max-md:hidden">
                  {item.kind === "added" ? "Added" : "Changed"}
                </TableCell>
                <TableCell className="numeric text-right text-hint text-muted-foreground">
                  {sizes.has(item.path) ? bytes(sizes.get(item.path)!) : ""}
                </TableCell>
                <TableCell>
                  <Button size="xs" variant="ghost" onClick={() => openPlan(item.path)}>
                    Plan
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <PaneFooter className="justify-between gap-3 px-(--tool-inset) text-hint text-muted-foreground">
        <span className="numeric">{plural(paths.length, "path")}</span>
        {report && <LayerSize report={report} />}
      </PaneFooter>
      <PlanDialog
        path={planFor}
        plan={planFor ? plans[planFor] : undefined}
        onClose={() => setPlanFor(null)}
      />
    </div>
  )
}

/** Docker's figure for the whole layer, or why the breakdown could not be had. */
function LayerSize({ report }: { report: WritableLayerReport }) {
  if (report.state !== "measured") {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">
          {report.total > 0 ? `${bytes(report.total)} in all` : "Not measured"}
        </span>
        {report.reason && <Explain label="Why it was not measured">{report.reason}</Explain>}
      </span>
    )
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="numeric truncate">
        {bytes(report.total)} in all · {relativeTime(report.measuredAt)}
      </span>
      {/* Two measurements that agree only roughly: Docker's diff accounting
          and `du` counting allocated blocks. Said where it is asked about. */}
      <Explain label="How it was measured">
        Docker counts {bytes(report.total)} for the whole layer; {report.method} counts{" "}
        {bytes(report.accounted)} in the paths listed. The two count differently, so they agree only
        roughly.
      </Explain>
    </span>
  )
}

/**
 * How to move one path onto a volume — described, never performed. The safe
 * version stops the service, copies data the operator cannot afford to lose,
 * edits the compose file and starts it again; that is not a thing to do
 * behind a button, so the plan is the steps and the exact commands.
 */
function PlanDialog({
  path,
  plan,
  onClose,
}: {
  path: string | null
  plan: MigrationPlan | Error | undefined
  onClose: () => void
}) {
  return (
    <Modal
      open={path !== null}
      onOpenChange={(open) => !open && onClose()}
      title={path ? `Move ${path} to a volume` : "Move to a volume"}
      description="The steps and commands to keep this path on a volume."
      size="lg"
    >
      {!plan ? (
        <p className="text-body text-muted-foreground">Working it out…</p>
      ) : plan instanceof Error ? (
        <p className="text-body text-destructive">{plan.message}</p>
      ) : (
        <div className="space-y-4">
          <ol className="space-y-2 text-body">
            {plan.steps.map((step, i) => (
              <li key={i}>
                <span className="font-medium">
                  {i + 1}. {step.title}
                </span>
                <span className="block text-hint text-muted-foreground">{step.detail}</span>
              </li>
            ))}
          </ol>
          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="eyebrow">Commands</h3>
              <CopyButton text={plan.commands.join("\n")} label="Copy the commands" />
            </div>
            <Well className="max-h-56 overflow-auto font-mono text-micro wrap-anywhere whitespace-pre-wrap">
              {plan.commands.join("\n")}
            </Well>
          </section>
          {plan.composePatch && (
            <section className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="eyebrow">Compose file</h3>
                <CopyButton text={plan.composePatch} label="Copy the compose lines" />
              </div>
              <Well className="overflow-auto font-mono text-micro whitespace-pre">
                {plan.composePatch}
              </Well>
            </section>
          )}
          {plan.warnings.length > 0 && (
            <ul className="space-y-1 text-hint text-warning">
              {plan.warnings.map((warning, i) => (
                <li key={i}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}
