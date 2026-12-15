"use client"

import Link from "next/link"
import { CheckCircle, Globe, LockClosed, Logs, SettingsSliders } from "@/components/icons"
import { duration, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type {
  DeploymentEngineRun,
  DeploymentFailureCause,
  DeploymentRelease,
  DeploymentStep,
} from "@/lib/types"
import { StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TranscriptRow } from "@/components/transcript-line"
import { Button } from "@/components/ui/button"
import { stepName, stepOperation, stepSeconds } from "@/components/deploy/vocabulary"
import { causeHeadline, causeTitle } from "@/components/deploy/failure-cause"
import type { ConsoleRow } from "@/components/deploy/build-console"
import { failureExcerpt } from "@/components/deploy/failure-excerpt"

/** How many lines of the failing step's output stand under the failure. */
const EXCERPT = 6

/**
 * How a run that failed or rolled back ended, said once and in the order it
 * is read: what broke; where in the run, how far it got and when; the
 * engine's reason in its own words; the lines of the step's output that say
 * why (`failureExcerpt`), so "nothing is clear" is answered on the page
 * rather than three presses away; and what to do — the fix where the
 * evidence names one, the line in the build logs, the step's whole record.
 *
 * The step it broke in was drawn as its tile beside the headline, a 40px
 * Docker logo the step's name in the line under it already said; the
 * operator asked for the words alone. And the lines were the step's last
 * four, which for a Docker build are BuildKit's recap of the Dockerfile, not
 * the program's error.
 *
 * It was a banner of a title, a sentence and one button, and the sentence was
 * the engine's message at the size of a hint. A failure is the one thing on
 * the page that needs a decision, so it keeps the danger wash (§14) — amber
 * for a rollback, which left a release serving — and spends it on the parts
 * that say what happened.
 */
export function RunFailure({
  run,
  step,
  steps,
  cause,
  kept,
  rows,
  now,
  changedSince,
  fix,
  fixIsCommand,
  onShowOutput,
  onShowStep,
}: {
  run: DeploymentEngineRun
  /** The step the run stopped on, when one failed. */
  step?: DeploymentStep
  /** Every step, for how far the run got. */
  steps: DeploymentStep[]
  cause?: DeploymentFailureCause
  /** The release that stayed live when the run rolled back. */
  kept?: DeploymentRelease
  rows: ConsoleRow[]
  now: number
  /** What changed in the settings since the run, when they did. */
  changedSince?: string
  fix?: { href: string; label: string }
  /** The fix is the way forward rather than a place to check. */
  fixIsCommand: boolean
  /**
   * The build console on the failing step, at the line the excerpt is about
   * where it found one (the cause's own line where the diagnosis named it).
   */
  onShowOutput: (seq?: number) => void
  onShowStep: () => void
}) {
  const rolledBack = run.state === "rolled_back"
  const headline = rolledBack
    ? `Rolled back — ${kept ? `release #${kept.number}` : "the previous release"} stayed live`
    : cause
      ? causeHeadline(cause)
      : causeTitle(run.terminalCode || "deployment_failed")
  const excerpt = step ? failureExcerpt(rows, step.id, cause?.lineSeq, EXCERPT) : undefined
  const tail = excerpt?.rows ?? []
  const seconds = step ? stepSeconds(step, now) : undefined
  const reached = step ? steps.findIndex((candidate) => candidate.id === step.id) + 1 : 0
  return (
    <section
      aria-label={rolledBack ? "Why this deployment rolled back" : "Why this deployment failed"}
      className={cn(
        "min-w-0 animate-rise overflow-hidden rounded-lg border",
        rolledBack ? "border-rule-warning bg-wash-warning" : "border-rule-danger bg-wash-danger",
      )}
    >
      <div className="flex min-w-0 flex-col gap-4 p-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-title leading-tight font-semibold tracking-tight">
              {headline}
            </span>
            {run.terminalCode && <Tag mono>{run.terminalCode}</Tag>}
          </p>
          {step && (
            <p className="numeric text-xs text-muted-foreground">
              {rolledBack ? "Stopped at " : "Failed at "}
              <span className="font-medium text-foreground">
                {stepName(step.key, stepOperation(run))}
              </span>
              {` · step ${reached} of ${steps.length}`}
              {seconds !== undefined && ` · after ${duration(Math.max(0, Math.round(seconds)))}`}
              {run.endedAt && ` · ${relativeTime(run.endedAt)}`}
            </p>
          )}
          {cause?.subjects && cause.subjects.length > 0 && (
            <p className="flex flex-wrap gap-1.5 pt-0.5" aria-label="Named by the failure">
              {cause.subjects.map((subject) => (
                <Tag key={subject} mono>
                  {subject}
                </Tag>
              ))}
            </p>
          )}
          {run.terminalReason && (
            <p className="pt-0.5 text-body leading-relaxed text-foreground">{run.terminalReason}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {fix && (
            <Button size="sm" variant={fixIsCommand ? "default" : "outline"} asChild>
              <Link href={fix.href}>{fix.label}</Link>
            </Button>
          )}
          {step && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onShowOutput(tail.find((row) => row.id === excerpt?.marked)?.seq)}
            >
              <Logs className="size-3.5" />
              {cause?.lineSeq ? "Show the line" : "Show in build logs"}
            </Button>
          )}
          {step && (
            <Button variant="ghost" size="sm" onClick={onShowStep}>
              Step details
            </Button>
          )}
        </div>
      </div>
      {(tail.length > 0 || changedSince) && (
        <div className="space-y-3 px-4 pb-4">
          {tail.length > 0 && (
            <ol
              aria-label={`Output from ${step ? stepName(step.key, stepOperation(run)) : "the run"}`}
              className="overflow-hidden rounded-md border border-hairline bg-surface-sunken py-1.5 font-mono text-xs leading-6"
            >
              {tail.map((row) => (
                <TranscriptRow
                  key={row.id}
                  line={row.line}
                  wrap
                  needle=""
                  tokens
                  stepClock={false}
                  stepNumber={false}
                  marked={row.id === excerpt?.marked}
                />
              ))}
            </ol>
          )}
          {changedSince && (
            <p className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
              <SettingsSliders aria-hidden className="mt-px size-3.5 shrink-0" />
              <span>{changedSince}</span>
            </p>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * How a run that succeeded stands now: the release it made is live, at its
 * address, since when — or another has replaced it, and which. A Stop leaves
 * its release the live one but not serving, until a newer run starts it again.
 */
export function RunReady({
  live,
  stopped,
  startedSince,
  stoppedAt,
  url,
  release,
  liveRelease,
  projectId,
  ungated = false,
}: {
  live: boolean
  /** The run was a Stop that succeeded. */
  stopped: boolean
  /** A newer run has started the stopped release again. */
  startedSince: boolean
  /** When the Stop finished. */
  stoppedAt?: string
  url?: string
  release?: DeploymentRelease
  liveRelease?: DeploymentRelease
  projectId: number
  /** The run's activation recorded that no readiness check gated the cutover. */
  ungated?: boolean
}) {
  const serving = live && (!stopped || startedSince)
  return (
    <section
      aria-label="Outcome"
      className="flex min-w-0 animate-rise flex-wrap items-center justify-between gap-4"
    >
      <div className="flex min-w-0 items-center gap-3.5">
        <span
          aria-hidden
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-lg border",
            serving ? "border-rule-success bg-wash-success" : "border-hairline",
          )}
        >
          {serving ? <CheckCircle className="size-5 text-success" /> : <StatusDot tone="stopped" />}
        </span>
        <div className="min-w-0 space-y-1">
          <p className="text-title leading-tight font-semibold tracking-tight">
            {!live
              ? `Superseded — release #${liveRelease?.number ?? "—"} is live now`
              : !stopped
                ? "Your release is ready"
                : startedSince
                  ? `Started again since — release #${release?.number ?? "—"} is running`
                  : "Your release is stopped"}
          </p>
          {live && stopped && !startedSince && (
            <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {release && <span className="numeric">Release #{release.number}</span>}
              {stoppedAt && <span>stopped {relativeTime(stoppedAt)}</span>}
              <span>visitors get an error until it is started</span>
            </p>
          )}
          {serving && (
            <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm font-mono text-foreground focus-ring hover:text-foreground hover:underline"
                >
                  {url.startsWith("https:") ? (
                    <LockClosed aria-hidden className="size-3.5 shrink-0 text-success" />
                  ) : (
                    <Globe aria-hidden className="size-3.5 shrink-0" />
                  )}
                  <span className="truncate">{url}</span>
                </a>
              ) : (
                <span className="font-mono">Private service on your server</span>
              )}
              {release && <span className="numeric">Release #{release.number}</span>}
              {release?.activatedAt && <span>live since {relativeTime(release.activatedAt)}</span>}
            </p>
          )}
          {serving && ungated && (
            <p className="text-xs text-warning">
              Went live without a readiness check: nothing verified it before the cutover.{" "}
              <Link
                href={`/deploy/${projectId}/settings/runtime#health-checks`}
                className="rounded-sm underline underline-offset-2 focus-ring"
              >
                Add one
              </Link>
            </p>
          )}
        </div>
      </div>
      {!live && (
        <Button variant="outline" size="sm" asChild className="max-sm:w-full">
          <Link href={`/deploy/${projectId}`}>Open project</Link>
        </Button>
      )}
    </section>
  )
}
