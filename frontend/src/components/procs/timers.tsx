"use client"

import { useMemo } from "react"
import { Lightning, Play, Slash, StopCircle, Stopwatch } from "@/components/icons"
import { post } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import { clockLabel, describeTimer, longClock } from "@/lib/schedule"
import { notify } from "@/lib/toast"
import type { SystemdTimer, SystemdUnit } from "@/lib/types"
import { SCHEDULE_SCROLL, SCHEDULE_TABLE } from "@/components/procs/reading-layout"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { useArrivals } from "@/hooks/use-arrivals"
import { useSessionState } from "@/lib/view-state"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo, unitProduct } from "@/components/product-logo"
import { EmptyNote } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { PendingStatus } from "@/components/pending-status"
import { Status, StatusDot } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { VerbActions, type Verb } from "@/components/verbs"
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
import { canStartUnit } from "@/components/procs/units"
import { useUnitControl } from "@/components/procs/unit-actions"
import { useNow } from "@/hooks/use-now"
import { Countdown } from "@/components/procs/schedule-band"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { NoSystemd, NoSystemdOrError } from "@/components/procs/no-systemd"

type ConfirmFn = (request: ConfirmRequest) => void

export type TimerList = { available: boolean; timers: SystemdTimer[] }

/** Which timers the head's chips narrow the table to. */
type TimerState = "" | "armed" | "running" | "stopped"

function stateOf(timer: SystemdTimer): Exclude<TimerState, ""> {
  if (timer.activeState !== "active") return "stopped"
  return timer.subState === "running" ? "running" : "armed"
}

/**
 * systemd timers, beside cron, because on a modern host they are where half
 * of the scheduled work lives — apt, logrotate, certbot and fstrim all run
 * from one — and a page that showed only crontabs answered "what runs at
 * night" with half an answer. Soonest first; a timer with nothing scheduled
 * sinks to the bottom. The list is polled by the page, whose band draws the
 * next day of these and the cron jobs together; each timer is drawn as the
 * product its unit runs (§14).
 *
 * The head counts what the Timers armed tile used to — armed, running now,
 * stopped — as chips that narrow the table to what they count, and how many
 * start on boot beside them. A row opens the timer's own page
 * (`schedule-page.tsx`): its calendar in words, what it runs, how the last run
 * ended and every run before it. A timer whose service is running says so as
 * it happens.
 */
export function TimersPanel({
  timers,
  confirm,
  onOpen,
  detailOpen = false,
  zone,
}: {
  /** The host's zone, which a run's clock time is written in. */
  zone?: string
  timers: PollState<TimerList>
  confirm: ConfirmFn
  onOpen: (unit: string) => void
  detailOpen?: boolean
}) {
  const { pending, act } = useUnitControl(timers.refresh)
  const list = useMemo(() => timers.data?.timers ?? [], [timers.data])
  const [state, setState] = useSessionState<TimerState>("processes.timers.state", "")
  const counts = useMemo(() => {
    const out = { armed: 0, running: 0, stopped: 0 }
    for (const timer of list) out[stateOf(timer)]++
    return out
  }, [list])
  const onBoot = list.filter((timer) => timer.enabled).length
  const matching = state ? list.filter((timer) => stateOf(timer) === state) : list
  const inspection = useInspectionOrder(matching, (timer) => timer.unit, state, detailOpen)
  const shown = inspection.rows
  const arrived = useArrivals(list.map((timer) => timer.unit))

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <PanelHeader
        plain
        className="pb-0"
        title="Timers"
        advanced
        count={list.length > 0 && `${onBoot} start on boot`}
      >
        {list.length > 0 && (
          <ChipStrip aria-label="Timer state" className="mr-auto">
            <FilterChip selected={state === ""} onClick={() => setState("")}>
              All <ChipCount>{list.length}</ChipCount>
            </FilterChip>
            {(
              [
                ["armed", "Armed", "bg-success"],
                ["running", "Running now", "bg-success"],
                ["stopped", "Stopped", "bg-muted-foreground/50"],
              ] as const
            ).map(([value, label, dot]) =>
              counts[value] === 0 && state !== value ? null : (
                <FilterChip
                  key={value}
                  selected={state === value}
                  onClick={() => setState(state === value ? "" : value)}
                >
                  <span aria-hidden className={cn("size-1.5 rounded-full", dot)} />
                  {label}
                  <ChipCount>{counts[value]}</ChipCount>
                </FilterChip>
              ),
            )}
          </ChipStrip>
        )}
      </PanelHeader>
      {/* The timers table has its own scroll area below the jobs. */}
      <Panel framed={list.length > 0} {...inspection.bindings}>
        <PanelBody flush>
          {timers.loading && !timers.data && <LoadingRows rows={3} className="pt-3" />}
          {timers.error && !timers.data && (
            <NoSystemdOrError
              error={timers.error}
              reader="timers"
              size="block"
              errorClassName="mt-3"
            />
          )}
          {timers.data && !timers.data.available && <NoSystemd reader="timers" size="block" />}
          {timers.data?.available && list.length === 0 && <EmptyNote>No timers.</EmptyNote>}
          {list.length > 0 && shown.length === 0 && <EmptyNote>No timer is {state}.</EmptyNote>}
          {shown.length > 0 && (
            <Table className={SCHEDULE_TABLE} containerClassName={SCHEDULE_SCROLL}>
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead>Timer</TableHead>
                  <TableHead className="hidden w-[30%] @4xl/schedules:table-cell">
                    Schedule
                  </TableHead>
                  <TableHead className="hidden w-36 @2xl/schedules:table-cell">Next run</TableHead>
                  <TableHead className="hidden w-28 @5xl/schedules:table-cell">Last run</TableHead>
                  <TableHead className="w-24 @2xl/schedules:w-32">State</TableHead>
                  {/* Two 40px targets under a finger, so the ⋯ is not cut off. */}
                  <TableHead
                    label="Actions"
                    className="w-20 @2xl/schedules:w-24 pointer-coarse:w-32"
                  />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((timer) => (
                  <TimerRow
                    key={timer.unit}
                    timer={timer}
                    zone={zone}
                    arrived={arrived.has(timer.unit)}
                    busy={pending[timer.unit] ?? pending[timer.activates]}
                    confirm={confirm}
                    act={act}
                    onChanged={timers.refresh}
                    onOpen={() => onOpen(timer.unit)}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </PanelBody>
      </Panel>
    </section>
  )
}

function asUnit(timer: SystemdTimer): SystemdUnit {
  return {
    name: timer.unit,
    description: "",
    loadState: "loaded",
    activeState: timer.activeState,
    subState: timer.subState,
    unitFileState: timer.unitFileState,
    enabled: timer.enabled,
  }
}

/**
 * Every verb this operator may use on a timer, for its row and its page
 * alike: Run now starts the service the way the timer would, Start and Stop
 * arm and disarm the timer itself, and Enable and Disable say whether it is
 * armed again at boot.
 */
export function useTimerVerbs({
  timer,
  confirm,
  act,
  onChanged,
}: {
  timer: SystemdTimer
  confirm: ConfirmFn
  act: ReturnType<typeof useUnitControl>["act"]
  onChanged: () => void
}) {
  const { can } = useAuth()
  return useMemo<Verb[]>(() => {
    const list: Verb[] = []
    const unit = asUnit(timer)
    const active = timer.activeState === "active"
    if (can("service.control") && timer.activates) {
      list.push({
        key: "run",
        label: "Run now",
        icon: Lightning,
        inline: true,
        run: () =>
          confirm({
            title: "Run now",
            confirmLabel: "Run",
            description: (
              <p>
                <b>{timer.activates}</b> starts immediately, as it would when the timer fires. The
                timer&apos;s own schedule is unchanged.
              </p>
            ),
            action: async () => {
              await post(`/systemd/${encodeURIComponent(timer.activates)}/start`)
              notify.success(`${timer.activates} started`)
              onChanged()
            },
          }),
      })
    }
    if (can("service.control") && canStartUnit(unit)) {
      list.push({
        key: "start",
        progressive: "Starting",
        label: "Start timer",
        icon: Play,
        run: () => void act(unit, "start", "Starting").catch(() => undefined),
      })
    }
    if (can("destructive") && active) {
      list.push({
        key: "stop",
        progressive: "Stopping",
        label: "Stop timer",
        icon: StopCircle,
        run: () =>
          confirm({
            title: "Stop timer",
            confirmLabel: "Stop",
            description: (
              <p>
                <b>{timer.unit}</b> stops firing until it is started again. A running{" "}
                {timer.activates} is left to finish.
              </p>
            ),
            action: (phrase) => act(unit, "stop", "Stopping", phrase),
          }),
      })
    }
    if (
      can("system.admin") &&
      ["enabled", "enabled-runtime", "disabled"].includes(timer.unitFileState)
    ) {
      list.push(
        timer.enabled
          ? {
              key: "disable",
              label: "Disable on boot",
              icon: Slash,
              run: () => void act(unit, "disable", "Disabling").catch(() => undefined),
            }
          : {
              key: "enable",
              label: "Enable on boot",
              icon: Lightning,
              run: () => void act(unit, "enable", "Enabling").catch(() => undefined),
            },
      )
    }
    return list
  }, [timer, can, confirm, act, onChanged])
}

/** A timer's state as a word: what a row and the page's line both say. */
export function TimerState({ timer, busy }: { timer: SystemdTimer; busy?: string }) {
  if (busy) {
    return <PendingStatus verb={busy} />
  }
  // A timer's `running` is its service, started by it and not yet done: the
  // work is happening now, so it is said as it happens.
  if (stateOf(timer) === "running") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
        <StatusDot tone="running" live />
        <TextShimmer>running now</TextShimmer>
      </span>
    )
  }
  return (
    <Status
      state={timer.activeState}
      label={timer.activeState === "active" ? "armed" : "stopped"}
    />
  )
}

function TimerRow({
  timer,
  zone,
  arrived,
  busy,
  confirm,
  act,
  onChanged,
  onOpen,
}: {
  timer: SystemdTimer
  zone?: string
  arrived: boolean
  busy?: string
  confirm: ConfirmFn
  act: ReturnType<typeof useUnitControl>["act"]
  onChanged: () => void
  onOpen: () => void
}) {
  const verbs = useTimerVerbs({ timer, confirm, act, onChanged })
  const next = timer.next ? new Date(timer.next).getTime() : undefined
  const schedule = describeTimer(timer)

  return (
    <TableRow
      data-process-row={timer.unit}
      className={cn("group", arrived && "animate-rise")}
      onActivate={onOpen}
    >
      <TableCell className="whitespace-normal">
        <div className="flex min-w-0 items-center gap-3">
          <ProductLogo id={unitProduct(timer.unit)} size="sm" fallback={Stopwatch} />
          <div className="min-w-0">
            <button
              type="button"
              {...ROW_NAME}
              onClick={onOpen}
              aria-label={timer.unit}
              title={timer.unit}
              className="block max-w-full truncate rounded-sm text-left text-body font-medium focus-ring hover:underline @max-lg/schedules:wrap-anywhere @max-lg/schedules:whitespace-normal"
            >
              {timer.unit.replace(/\.timer$/, "")}
            </button>
            <p className="truncate text-hint text-muted-foreground">
              {timer.description || (timer.activates ? `runs ${timer.activates}` : "runs nothing")}
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden whitespace-normal @4xl/schedules:table-cell">
        <p className="line-clamp-2 text-xs" title={(timer.calendar ?? []).join(", ")}>
          {schedule ?? <span className="text-muted-foreground">—</span>}
        </p>
      </TableCell>
      <TableCell className="hidden @2xl/schedules:table-cell">
        {next !== undefined ? (
          <RunAt at={next} zone={zone} />
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell
        className="hidden text-muted-foreground @5xl/schedules:table-cell"
        title={timer.last ? timestamp(timer.last) : undefined}
      >
        {timer.last ? relativeTime(timer.last) : "never"}
      </TableCell>
      {/* On a compact row this becomes the first cell on the actions line.
          Match the panel gutter even when toolbar spacing stays fixed. */}
      <TableCell className="@max-lg/schedules:self-center @max-lg/schedules:pr-0 @max-lg/schedules:pl-[1.25rem]">
        <div className="space-y-0.5">
          <TimerState timer={timer} busy={busy} />
          {/* Armed again at boot is what a timer is expected to be; only
              the exception is said. */}
          {!timer.enabled && timer.activeState === "active" && (
            <p className="text-hint text-muted-foreground">off after a reboot</p>
          )}
        </div>
      </TableCell>
      <TableCell>
        <VerbActions dim verbs={verbs} />
      </TableCell>
    </TableRow>
  )
}

/**
 * When a run falls, for a table's Next column: its countdown, with its clock
 * time on the host's clock under it — "in 2h 23m" over "Tue 00:59" — where the
 * column used to print the whole date and seconds of it.
 */
export function RunAt({ at, zone }: { at: number; zone?: string }) {
  const now = useNow(1000)
  const label = clockLabel(at, now, zone)
  return (
    <div title={longClock(at, zone)}>
      <p className="numeric">
        <Countdown at={at} />
      </p>
      <p className="numeric text-hint text-muted-foreground">
        {label.day ? `${label.day} ` : "today "}
        {label.time}
      </p>
    </div>
  )
}
