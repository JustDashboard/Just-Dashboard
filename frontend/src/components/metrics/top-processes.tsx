"use client"

import { useCallback, useSyncExternalStore } from "react"
import { Cpu } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, clockAt, percent, rate } from "@/lib/format"
import { getCrosshair, subscribeCrosshair } from "@/lib/metrics/crosshair"
import { rangeSpec, type MetricsWindow } from "@/lib/metrics/range"
import {
  rankReadings,
  resourceOfSort,
  resourceSpec,
  workloadName,
  type ResourceSpec,
} from "@/lib/metrics/workloads"
import type { ProcessGroup, ProcessRow, WorkloadName } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { useIsPhone } from "@/hooks/use-mobile"
import { usePoll } from "@/hooks/use-poll"
import { useWorkloadHistory, useWorkloadMoments, type WorkloadWindow } from "@/hooks/use-workloads"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { RankList, RankSkeleton, type RankItem } from "@/components/rank-list"
import { ProductGlyph, hasProductLogo, processProduct } from "@/components/product-logo"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { groupProduct } from "@/components/procs/shared"

type Sort = "cpu" | "memory" | "io"

const SHOWN = 8

const pinnedTs = () => {
  const c = getCrosshair()
  return c.pinned ? c.ts : null
}
const noPin = () => null

/**
 * Who is spending the machine — now, over the window on screen, or at the
 * pinned moment.
 *
 * Every utilisation chart raises the same next question — "busy doing what?"
 * — and the answer is a process, not a percentage. On the Live range it is
 * the top eight processes now by whichever resource the reader picks. On a
 * recorded range it is the eight workloads heaviest over that range (the
 * recorder keeps workloads, not PIDs), and with a moment pinned it is the
 * workloads the recorder kept at that moment, so the panel answers the
 * question the charts beside it are asking rather than always the present.
 * Where history is not recorded it stays on now.
 *
 * A `RankList`: the figure the list is ordered by in the last
 * column and the other resource before it. The block is eight rows tall
 * waiting, empty and failed alike, so what is under it does not move.
 */
export function TopProcesses({
  win = { key: "live" },
  live = true,
  className,
}: {
  /** The window on screen; without one the panel answers for now. */
  win?: MetricsWindow
  live?: boolean
  className?: string
}) {
  // Persisted: somebody chasing a memory leak wants the memory order every
  // time they open the page.
  const [sort, setSort] = useViewState<Sort>("metrics.processes.sort", "cpu")
  const phone = useIsPhone()
  const spec = resourceSpec(resourceOfSort(sort))
  const pinned = useSyncExternalStore(subscribeCrosshair, pinnedTs, noPin)
  const span: WorkloadWindow | null =
    pinned !== null || live
      ? null
      : win.from !== undefined && win.to !== undefined
        ? { from: win.from, to: win.to, points: 2 }
        : {
            range: rangeSpec(win.key).query ?? "1h",
            points: 2,
            refreshMs: rangeSpec(win.key).refreshMs,
          }
  const over = useWorkloadHistory(span, spec.measure, SHOWN)
  const at = useWorkloadMoments(pinned === null ? [] : [pinned], spec.measure)
  const recorded = pinned !== null ? at.data?.recording : span ? over.data?.recording : false
  const now = useNow(sort, recorded === false)

  let items: RankItem[] | undefined
  let loading = false
  let failed = false
  let retry: (() => void) | undefined
  let when = "now"
  if (pinned !== null && recorded !== false) {
    const moment = at.data?.moments[0]
    items = moment
      ? rankReadings(moment.workloads, spec)
          .filter((w) => !w.other)
          .slice(0, SHOWN)
          .map((w) =>
            workloadItem(w, spec, `/processes?at=${Math.floor(pinned / 1000)}`, w.count, {
              cpuPercent: w.cpuPercent,
              memory: w.memory,
              ioRate: w.diskRate,
            }),
          )
      : undefined
    loading = !at.data && at.loading
    failed = !at.data && !!at.error
    retry = at.refresh
    when = moment?.ts ? `at ${clockAt(Date.parse(moment.ts))}` : `at ${clockAt(pinned)}`
  } else if (span && recorded !== false) {
    items = over.data?.workloads
      .filter((w) => !w.other)
      .map((w) => workloadItem(w, spec, "/processes", undefined, undefined, w.mean))
    loading = !over.data && over.loading
    failed = !over.data && !!over.error
    retry = over.refresh
    when = "over the window"
  } else {
    items = now.data?.slice(0, SHOWN).map((p) => item(p, sort))
    loading = !now.data && now.loading
    failed = !now.data && !!now.error
  }

  return (
    <Panel className={className}>
      <PanelHeader
        title="Top processes"
        count={when}
        link={{ href: "/processes", label: "Processes" }}
      >
        {/* The words and the way on keep the title's line. On a phone the
            order takes the next one, as a range does under every other head. */}
        <span className="flex min-w-0 max-sm:order-last max-sm:w-full sm:ml-auto">
          <Segments
            label="Order processes by"
            scrollable
            fill={phone}
            value={sort}
            onChange={setSort}
            options={[
              { value: "cpu", label: "CPU" },
              { value: "memory", label: "Memory" },
              { value: "io", label: "I/O" },
            ]}
          />
        </span>
      </PanelHeader>
      <PanelBody flush className="min-h-66 pointer-coarse:min-h-90">
        {loading ? (
          <RankSkeleton rows={SHOWN} />
        ) : failed ? (
          // A failed read of the record is not "nothing recorded", so it does
          // not fall back to now: it says which read failed, and asks again.
          <p className="flex items-center gap-2 py-3 text-hint text-muted-foreground">
            {retry
              ? "The recorded workloads could not be read."
              : "The process table could not be read."}
            {retry && (
              <Button size="xs" variant="ghost" onClick={retry}>
                Try again
              </Button>
            )}
          </p>
        ) : (
          <RankList
            key={`${sort}:${when}`}
            className="animate-rise"
            emptyLabel={when === "now" ? "No processes reported." : "Nothing was recorded then."}
            items={items ?? []}
          />
        )}
      </PanelBody>
    </Panel>
  )
}

/** The processes now, polled while the panel answers for now. */
function useNow(sort: Sort, enabled: boolean) {
  const fetcher = useCallback(
    (signal: AbortSignal) =>
      enabled
        ? get<ProcessRow[]>("/processes/", { sort, limit: 50 }, signal)
        : Promise.resolve(undefined),
    [sort, enabled],
  )
  return usePoll<ProcessRow[] | undefined>(fetcher, enabled ? 10_000 : 0, [sort, enabled])
}

/**
 * A recorded workload as a rank row: its mark, its name, how many processes
 * it was, and the figure the list is ordered by. Its name opens Processes,
 * at the pinned moment where there is one.
 */
function workloadItem(
  w: WorkloadName,
  spec: ResourceSpec,
  href: string,
  count?: number,
  readings?: Pick<ProcessGroup, "cpuPercent" | "memory" | "ioRate">,
  mean?: number | null,
): RankItem {
  const product = groupProduct(w as unknown as ProcessGroup)
  const name = workloadName(w)
  const value = mean ?? (readings ? spec.ofGroup(readings) : null)
  const other = readings && spec.key !== "memory" ? bytes(readings.memory, 0) : undefined
  return {
    key: w.key,
    href,
    // Named by the workload it shows, then where it goes (WCAG 2.5.3).
    title: `Open ${name} on Processes${href.includes("?at=") ? " at this moment" : ""}`,
    mark:
      product && hasProductLogo(product) ? (
        <ProductGlyph id={product} />
      ) : (
        <Cpu className="size-3.5 text-muted-foreground" />
      ),
    label: name,
    hint: count && count > 1 ? `×${count}` : undefined,
    trailing: other ? (
      <span className="numeric w-16 text-right text-hint text-muted-foreground">{other}</span>
    ) : undefined,
    value: value === null ? "—" : spec.format(value),
  }
}

/**
 * One process as a rank row: the product it is where it is one, its name, and
 * after it what manages it, its pid, its account and its command line, which
 * give way before the name does. The figure the list is ordered by is the
 * value; the other resource stands in the column before it, so a process high
 * on both is findable.
 */
function item(p: ProcessRow, sort: Sort): RankItem {
  const product = processProduct(p.name)
  const cpu = percent(p.cpuPercent, 1)
  const mem = bytes(p.rss, 0)
  const io = rate((p.ioReadRate ?? 0) + (p.ioWriteRate ?? 0))
  const managed = p.manager !== "unmanaged" && p.manager !== "kernel"
  const facts = [managed && (p.managerName ?? p.manager), p.pid, p.username, p.cmdline]
    .filter(Boolean)
    .join(" · ")
  return {
    key: String(p.pid),
    href: `/processes/${p.pid}`,
    title: `Open ${p.name}, process ${p.pid}`,
    // The facts are cut short on the row; under the press that covers them,
    // its tip is where the whole command line is read.
    tip: `Open ${p.name}, process ${p.pid}\n${facts}`,
    mark: hasProductLogo(product) ? (
      <ProductGlyph id={product} />
    ) : (
      <Cpu className="size-3.5 text-muted-foreground" />
    ),
    label: p.name,
    hint: <span title={facts}>{facts}</span>,
    trailing: (
      <span className="numeric w-16 text-right text-hint text-muted-foreground">
        {sort === "cpu" ? mem : cpu}
      </span>
    ),
    value: sort === "cpu" ? cpu : sort === "memory" ? mem : io,
  }
}
