"use client"

import {
  CheckCircle,
  ChevronDown,
  CrossCircle,
  External,
  Information,
  RotateCounterClockwise,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { duration, relativeTime } from "@/lib/format"
import { transcriptLines } from "@/lib/transcript"
import type { DashboardConfigRun } from "@/lib/types"
import { configPhaseLabel } from "@/hooks/use-self-config"
import { Disclosure } from "@/components/form"
import { RunPhases, phaseStates, type RunPhase } from "@/components/run-phases"
import { RunTranscript } from "@/components/run-transcript"
import { Spinner } from "@/components/loading"
import { SettingSection } from "@/components/settings/setting-card"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

/**
 * A restart, watched rather than waited for — and watched across the moment
 * the thing serving this page is replaced.
 *
 * Polled rather than streamed, for the reason the update panel is: a socket to
 * a backend that is about to be destroyed and recreated cannot survive the one
 * event the operator most wants to see. The record is on disk, written by a
 * container that outlives the restart.
 *
 * The state this component exists for is the fourth one. A restart can succeed,
 * fail, or be *rolled back* — the new configuration did not come up, the
 * previous one was put back, and the dashboard is running exactly as it was.
 * That is a failure of the change and a success of the safety net, and showing
 * it as either alone would misreport what happened.
 *
 * It used to say all of that in tinted banners — an amber one while it ran, a
 * green one when the address moved, amber again for a caveat and red for the
 * error — four boxes stacked over a 256px well, none of which asked the reader
 * to decide anything (§14). A state is now a mark beside the headline, what the
 * reader should know is one line under it, where the run is is a bar of its
 * stages, and why it failed is the line in the transcript that failed, washed
 * where it sits.
 */
export function RestartProgress({
  run,
  log,
  restarting,
  onDismiss,
  className,
}: {
  run: DashboardConfigRun
  log?: string
  restarting?: boolean
  onDismiss?: () => void
  className?: string
}) {
  const running = run.status === "running" || run.status === "pending"
  const moved = run.endpoint && run.changes?.some((c) => c.key === "JD_PORT" || c.key === "JD_SITE")
  const took =
    run.finishedAt &&
    duration((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000)

  const stages = (
    <>
      {run.changes && run.changes.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-xs">
          {run.changes.map((change) => (
            <li key={change.key} className="flex min-w-0 items-baseline gap-1.5">
              <span className="text-muted-foreground">{change.label}</span>
              <span className="truncate font-mono text-hint text-muted-foreground line-through">
                {change.from || "—"}
              </span>
              <span className="text-muted-foreground">→</span>
              <span className="truncate font-mono text-hint">{change.to || "—"}</span>
            </li>
          ))}
        </ul>
      )}

      <RunPhases phases={phases(run, log)} />
    </>
  )
  const transcript = log && (
    <RunTranscript
      text={log}
      live={running}
      source="/dashboard/config/log"
      label={transcriptLabel(run)}
    />
  )

  const timing = (
    <p className="text-hint wrap-anywhere text-muted-foreground">
      started {relativeTime(run.startedAt)}
      {run.actor ? ` by ${run.actor}` : ""}
      {took ? ` · took ${took}` : ""}
    </p>
  )
  const dismiss = !running && onDismiss && (
    <Button variant="ghost" size="sm" onClick={onDismiss}>
      Dismiss
    </Button>
  )
  const outcome = <Outcome run={run} running={running} moved={Boolean(moved)} />

  // A past success can coexist with a new .env change waiting to be applied.
  // Date the result and fold its history, never a changed address or caveat.
  if (run.status === "success") {
    return (
      <Collapsible asChild>
        <section
          aria-label="Last restart"
          className={cn("@container/restart min-w-0 space-y-3 pb-4", className)}
        >
          <div className="flex min-w-0 items-center gap-2 @max-3xs/restart:flex-wrap @max-3xs/restart:justify-end">
            <CollapsibleTrigger className="group/restart -ml-3 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-1 text-left focus-ring transition-colors hover:bg-row-hover @max-3xs/restart:ml-0 @max-3xs/restart:basis-full @max-3xs/restart:px-0 sm:pointer-fine:min-h-9">
              <ChevronDown
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/restart:rotate-180"
              />
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="text-hint text-muted-foreground">
                  <span>Last restart</span> · {relativeTime(run.finishedAt ?? run.startedAt)}
                </span>
                <span className="text-body font-medium">
                  <CheckCircle aria-hidden className="message-mark text-success" />
                  {headline(run)}
                </span>
              </span>
              <span className="ml-auto text-hint text-muted-foreground max-sm:sr-only">
                {log ? "Transcript" : "Restart details"}
              </span>
            </CollapsibleTrigger>
            {dismiss}
          </div>
          {outcome}
          {/* Keep the full log and search when closing and reopening the history. */}
          <CollapsibleContent forceMount className="min-w-0 space-y-4 data-[state=closed]:hidden">
            {timing}
            {stages}
            {transcript}
          </CollapsibleContent>
        </section>
      </Collapsible>
    )
  }

  return (
    <SettingSection title={running ? "Restarting" : "Last restart"}>
      <div className={cn("min-w-0 space-y-4", className)}>
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
            <p className="text-sm leading-tight font-semibold tracking-tight">
              {running && <Spinner className="message-mark text-primary" />}
              {run.status === "failed" && (
                <CrossCircle aria-hidden className="message-mark text-destructive" />
              )}
              {run.status === "rolled_back" && (
                <RotateCounterClockwise aria-hidden className="message-mark text-warning" />
              )}
              {running
                ? restarting
                  ? "Restarting the dashboard"
                  : configPhaseLabel(run)
                : run.status === "rolled_back"
                  ? "Change undone — the dashboard is as it was"
                  : `${headline(run)} failed`}
            </p>
            {timing}
          </div>
          {dismiss}
        </div>
        {outcome}
        {stages}
        {log &&
          (running || run.status === "failed" ? (
            transcript
          ) : (
            <Disclosure quiet summary="Transcript">
              {transcript}
            </Disclosure>
          ))}
      </div>
    </SettingSection>
  )
}

/** What the reader should know about this run, in a line rather than a banner. */
function Outcome({
  run,
  running,
  moved,
}: {
  run: DashboardConfigRun
  running: boolean
  moved: boolean
}) {
  if (running) {
    return (
      <Line>
        {moved ? (
          <>
            It comes back at <code className="font-mono text-foreground">{run.endpoint}</code> —
            open that when this finishes rather than reloading here.
          </>
        ) : (
          <>
            Keep this tab open: it follows the stack across the restart, its own server included,
            and a reload is the one thing that cannot recover itself.
          </>
        )}
      </Line>
    )
  }
  if (run.status === "success" && moved && run.endpoint) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Line>
          Now answering at <code className="font-mono text-foreground">{run.endpoint}</code>; this
          tab is still on the old address.
        </Line>
        <Button size="sm" asChild>
          <a href={run.endpoint}>
            <External className="size-3.5" />
            Open the new address
          </a>
        </Button>
        {run.note && <Detail tone="warning">{run.note}</Detail>}
      </div>
    )
  }
  if (run.status === "rolled_back") {
    return (
      <div className="space-y-1">
        <Line>
          The new configuration did not answer, so the previous one was put back. Nothing about how
          you reach the dashboard has changed.
        </Line>
        {run.error && <Detail tone="warning">{run.error}</Detail>}
      </div>
    )
  }
  if (run.status === "failed" && run.error) return <Detail tone="danger">{run.error}</Detail>
  // A caveat on a run that otherwise worked — today, a Tailscale certificate
  // that could not be issued, so the address moved but the padlock has not
  // arrived yet.
  if (run.note) return <Detail tone="warning">{run.note}</Detail>
  return null
}

function Line({ children }: { children: React.ReactNode }) {
  return (
    <p className="min-w-0 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
      <Information aria-hidden className="message-mark" />
      {children}
    </p>
  )
}

/** The runner's own sentence about an outcome, coloured by it — text, not a box. */
function Detail({ tone, children }: { tone: "warning" | "danger"; children: React.ReactNode }) {
  return (
    <p
      className={cn(
        "font-mono text-hint leading-relaxed break-words whitespace-pre-wrap",
        tone === "danger" ? "text-destructive" : "text-warning",
      )}
    >
      {children}
    </p>
  )
}

function headline(run: DashboardConfigRun) {
  switch (run.action) {
    case "rebuild":
      return "Rebuilt and restarted"
    case "apply":
      return "New settings applied"
    default:
      return "Restarted"
  }
}

function transcriptLabel(run: DashboardConfigRun) {
  switch (run.action) {
    case "rebuild":
      return "Rebuild transcript"
    case "apply":
      return "Apply transcript"
    default:
      return "Restart transcript"
  }
}

/**
 * The run's stages. The record says only which phase it is in, and a rebuild
 * spends one phase on two jobs — compiling the images, then recreating the
 * containers — so the transcript says which: the `compose up` command is the
 * line between them. A finished run that failed failed at the last stage its
 * transcript reached.
 */
function phases(run: DashboardConfigRun, log: string | undefined) {
  const labels = [
    ...(run.action === "rebuild" ? ["Build the images"] : []),
    ...(run.action === "apply" ? ["Write the settings"] : []),
    "Recreate the containers",
    "Wait for an answer",
    ...(run.status === "rolled_back" || run.phase === "rollback" ? ["Put the previous back"] : []),
  ]
  const lines = log ? transcriptLines(log) : []
  const upAt = lines.some((line) => line.kind === "command" && / up\b/.test(line.text))
  const waited = lines.some((line) => line.text.startsWith("waiting for the dashboard to answer"))
  const recreate = labels.indexOf("Recreate the containers")
  // Where the applying phase is: an apply has written its settings before the
  // runner starts, a rebuild is compiling until compose is asked to come up.
  const applying = run.action === "rebuild" && !upAt ? 0 : recreate
  const last = labels.length - 1
  // The stage the change was undone after reads as a warning, not a failure:
  // the safety net did what it is for.
  const undone = (states: RunPhase[]) =>
    states.map((phase, index) =>
      index === last - 1 ? { ...phase, state: "warning" as const } : phase,
    )

  switch (run.status) {
    case "success":
      return phaseStates(labels, labels.length, "success")
    case "rolled_back":
      return undone(phaseStates(labels, labels.length, "success"))
    case "failed":
      return phaseStates(labels, waited ? recreate + 1 : applying, "failed")
  }
  switch (run.phase) {
    case "queued":
      return phaseStates(labels, 0, "running")
    case "waiting":
      return phaseStates(labels, recreate + 1, "running")
    case "rollback":
      return undone(phaseStates(labels, last, "running"))
    default:
      return phaseStates(labels, applying, "running")
  }
}
