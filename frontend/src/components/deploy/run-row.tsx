"use client"

import { duration, relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { DeploymentEngineRun, DeploymentRelease, DeploymentSummary } from "@/lib/types"
import { Fact, FactLine } from "@/components/fact-line"
import { ChoiceRow } from "@/components/choice-row"
import { Status } from "@/components/status-dot"
import { ProductGlyph, imageProduct } from "@/components/product-logo"
import { AuthorMark, BranchChip, ShortSha } from "@/components/git/marks"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { RunActorMark } from "@/components/deploy/run-marks"
import { MiniReleasePath } from "@/components/deploy/run-pipeline"
import { failureLabel } from "@/components/deploy/failure-cause"
import {
  RunStatus,
  isActiveRun,
  runCommit,
  runDurationSeconds,
  runFailed,
  runRef,
  runRevision,
  runStopped,
  runSubject,
  runTitle,
  runTriggerLine,
  shortRevision,
} from "@/components/deploy/vocabulary"
import { useNow } from "@/hooks/use-now"

type RunSource = Pick<
  DeploymentSummary,
  "sourceKind" | "sourceRef" | "sourceRepository" | "sourceRemote"
>

/**
 * One run, as a thing you open.
 *
 * The Overview's recent deployments, the Deployments list and the wiring's
 * history each drew a run their own way — a status dot in front of "#4
 * Deploy", a grey line of `main · sha · by operator · 3h ago` — and every one
 * of them was a row with an `href` drawn as a row you read (§15 pass 3). This
 * is the one shape: who or what started it as their face or product, the run's
 * name with its commit's subject, where it came from, and how it went, with the
 * lit edge of a destination and a light running round it while it is in
 * flight.
 *
 * The readings at the right sit in fixed measures, so a column of runs is a
 * column: the state, how long it took (ticking while it goes), and when. On a
 * narrow column they go under the name instead. The list measures the room
 * once for all of its rows, so every reading appears only once.
 *
 * A run in flight carries the stage it is at, in the run page's own bar with
 * the stage at work lit, so it reads the same wherever the run is listed.
 * `tags` are the run's standing beside those readings — the live release, a
 * pinned one, a preview's pull request — and `actions` its verbs, laid out in
 * the row's own slot (`VerbActions dim`).
 *
 * `release` is the release the run made, whose commit names a run that did
 * not record its own; `live` says that release is the one serving now, which
 * the state column reads in place of "Ready" — one state, not two dots.
 * `slow` draws the run's time in amber: the one that took twice as long as
 * most is the one worth a second look. The time is said once, in words; a bar
 * of it against the longest under every row was a bar per row.
 */
export function RunRow({
  run,
  deployment,
  release,
  index,
  tags,
  actions,
  width,
  slow,
  live,
}: {
  run: DeploymentEngineRun
  /** Where the project's source lives, for the provenance line and a push's host. */
  deployment: RunSource
  release?: Pick<DeploymentRelease, "sourceRevision">
  /** Position in the list, for the arrival stagger. */
  index?: number
  tags?: React.ReactNode
  actions?: React.ReactNode
  /** Available space in rem, including a narrower column beside pull requests. */
  width: number
  /** It took far longer than most of the runs listed with it. */
  slow?: boolean
  /** The release this run made is the live one. */
  live?: boolean
}) {
  const active = isActiveRun(run.state)
  // The live stage and the release menu cost more than a completed run.
  const wide = width >= (actions ? 56 : active ? 48 : 38)
  const now = useNow(1000, active)
  const subject = runSubject(run)
  // Under a status that already says it failed, the code names only where —
  // or, for a cause the output proved, what.
  const failure =
    runFailed(run.state) && run.terminalCode ? failureLabel(run.terminalCode) : undefined
  // A Stop's release is still the live one, but it is not serving.
  const state =
    live && !runStopped(run) ? (
      <Status tone="running" label="Live" />
    ) : (
      <RunStatus state={run.state} operation={run.operation} />
    )
  const stage = active && run.currentStep && (
    <span className="flex items-center gap-2 @max-3xs/choice:flex-wrap @max-3xs/choice:gap-y-1 @max-3xs/choice:wrap-anywhere">
      <MiniReleasePath currentStep={run.currentStep.key} currentStatus={run.currentStep.state} />
      <TextShimmer className="text-hint">{run.currentStep.label}</TextShimmer>
    </span>
  )
  const seconds = runDurationSeconds(run, now)
  const elapsed = duration(seconds === undefined ? undefined : Math.round(seconds))
  const when = (
    <time dateTime={run.requestedAt} title={timestamp(run.requestedAt)}>
      {relativeTime(run.requestedAt)}
    </time>
  )

  return (
    <ChoiceRow
      verb={`Open ${runTitle(run)}`}
      href={`/deploy/${run.projectId}/runs/${run.id}`}
      busy={active}
      wrapTitle={!wide}
      index={index}
      leading={<RunActorMark run={run} remote={deployment.sourceRemote} />}
      title={
        <span className={cn("flex min-w-0 items-baseline gap-x-2", !wide && "flex-wrap")}>
          <span className="shrink-0 @max-3xs/choice:max-w-full">{runTitle(run)}</span>
          {subject && (
            <span
              className={cn(
                "min-w-0 font-normal text-muted-foreground",
                wide ? "truncate" : "wrap-anywhere whitespace-normal",
              )}
            >
              {subject}
            </span>
          )}
        </span>
      }
      description={
        <Provenance
          run={run}
          deployment={deployment}
          release={release}
          wide={wide}
          face={!actions}
        />
      }
      trailing={
        wide ? (
          <>
            {(stage || tags) && (
              // Further from the state than the columns are from each other:
              // "2 to fix" beside a green dot reads as one reading.
              <span className="mr-2 flex items-center gap-2 empty:hidden">
                {stage}
                {tags}
              </span>
            )}
            <span className="flex w-36 min-w-0 flex-col">
              {state}
              {failure && (
                <span title={failure} className="truncate text-hint text-destructive">
                  {failure}
                </span>
              )}
            </span>
            <span
              title={slow ? SLOW : undefined}
              className={cn(
                "numeric w-16 text-right text-hint",
                slow ? "text-warning" : "text-muted-foreground",
              )}
            >
              {elapsed}
            </span>
            <span className="numeric w-22 text-right text-hint whitespace-nowrap text-muted-foreground">
              {when}
            </span>
          </>
        ) : undefined
      }
      actions={actions}
    >
      {wide ? undefined : (
        <FactLine className="text-hint text-muted-foreground">
          <Fact>
            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 align-top">
              {state}
              {failure && <span className="text-destructive">{failure}</span>}
            </span>
          </Fact>
          <Fact>
            <span title={slow ? SLOW : undefined} className={cn("numeric", slow && "text-warning")}>
              {elapsed}
            </span>
          </Fact>
          <Fact>
            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 align-top">
              <span className="numeric">{when}</span>
              {!stage && tags}
            </span>
          </Fact>
          {/* The stage is a fact of its own, so it is what wraps to the second
              line: in one fact with the age, it took the age down with it. */}
          {stage && (
            <Fact>
              <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 align-top @max-3xs/choice:max-w-full">
                {stage}
                {tags}
              </span>
            </Fact>
          )}
        </FactLine>
      )}
    </ChoiceRow>
  )
}

const SLOW = "More than twice as long as most of the runs listed"

/**
 * Where the run's source came from, in the order a forge writes a commit
 * line: the branch, the commit, its author, then who asked for the run. An
 * image or a template has no branch, and is drawn as its product with the
 * digest it resolved to.
 */
function Provenance({
  run,
  deployment,
  release,
  wide,
  face,
}: {
  run: DeploymentEngineRun
  deployment: RunSource
  release?: Pick<DeploymentRelease, "sourceRevision">
  wide: boolean
  /** Whether a narrow row has room for the commit author's face. */
  face: boolean
}) {
  const commit = runCommit(run)
  // Who wrote the commit, unless it is who ran it: one person is one mark in
  // one hue, and the row already leads with theirs and ends "by mira".
  const author =
    commit?.author && commit.author.toLowerCase() !== run.actor?.toLowerCase()
      ? commit.author
      : undefined
  const reference = deployment.sourceRepository || deployment.sourceRef || ""
  const revision = shortRevision(runRevision(run, release))
  const trigger = (
    <span className="truncate @max-3xs/choice:whitespace-normal">{runTriggerLine(run)}</span>
  )
  switch (deployment.sourceKind) {
    case "git":
    case "local":
      return (
        <FactLine nowrap={wide} className="@max-3xs/choice:*:flex-wrap">
          <Fact>
            <span className="inline-flex max-w-full min-w-0 items-center gap-x-1.5 align-top @max-3xs/choice:flex-wrap @max-3xs/choice:gap-0.5">
              <BranchChip
                branch={runRef(run, deployment.sourceRef)}
                className="max-w-28 shrink-0 sm:max-w-40 @max-3xs/choice:max-w-full"
              />
              <ShortSha sha={shortRevision(runRevision(run, release))} />
              {/* On a phone the author's face stands by their commit, without a
                  dot of its own, so what started the run keeps the line.
                  Beside a menu there is no room for it. */}
              {author && !wide && face && <AuthorMark name={author} />}
            </span>
          </Fact>
          {author && wide && (
            <Fact>
              <span className="flex min-w-0 shrink items-center gap-1">
                <AuthorMark name={author} />
                <span className="truncate">{author}</span>
              </span>
            </Fact>
          )}
          <Fact>{trigger}</Fact>
        </FactLine>
      )
    case "image":
    case "compose":
    case "blueprint":
      return (
        <span className="flex min-w-0 items-center gap-1.5 @max-3xs/choice:flex-wrap">
          <ProductGlyph
            id={
              deployment.sourceKind === "image"
                ? imageProduct(reference)
                : deployment.sourceKind === "compose"
                  ? "docker-compose"
                  : reference.split("@")[0]
            }
          />
          {revision && <span className="shrink-0 font-mono">{revision}</span>}
          {trigger}
        </span>
      )
    default:
      return trigger
  }
}
