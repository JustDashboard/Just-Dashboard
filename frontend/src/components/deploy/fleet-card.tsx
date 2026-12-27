"use client"

import Link from "next/link"
import { duration, percent, plural, relativeTime, timestamp } from "@/lib/format"
import { perMinute } from "@/lib/requests"
import { cn } from "@/lib/utils"
import type {
  DeploymentActiveWork,
  DeploymentEngineRun,
  DeploymentSummary,
  TrafficPulse,
} from "@/lib/types"
import type { useConfirm } from "@/components/confirm-dialog"
import { useChoicePress } from "@/components/choice-row"
import { BranchChip } from "@/components/git/marks"
import { ProductGlyph, ProductGlyphs, imageProducts } from "@/components/product-logo"
import { Status, StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { VerbActions } from "@/components/verbs"
import { BlurFade } from "@/components/ui/blur-fade"
import { BorderBeam } from "@/components/ui/border-beam"
import { SpotlightBorder } from "@/components/ui/spotlight-border"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { ProjectMark } from "@/components/project-mark"
import { useProjectStart, useProjectVerbs } from "@/components/deploy/project-verbs"
import { MiniReleasePath } from "@/components/deploy/run-pipeline"
import { RunActorMark, DeploymentRuns } from "@/components/deploy/run-marks"
import {
  ProjectStatus,
  RUN_LABELS,
  WORKLOAD_LABELS,
  deploymentURL,
  hostOf,
  operationLabel,
  projectState,
  reachableAt,
  runDurationSeconds,
  runTriggerLine,
  shortRevision,
  sourceProduct,
  stepName,
} from "@/components/deploy/vocabulary"
import { useNow } from "@/hooks/use-now"
import { FAILING_NOTICE, failingTone } from "@/components/deploy/fleet"

/**
 * One project in the fleet, as a card in the grid. The fleet has no list
 * layout: the operator asked for cards only (25 Nov 2026).
 *
 * A card is a destination — it opens the project — so it carries the lit edge
 * §16 gives to things you take, and draws the project as what it is, in the
 * colours that are the data's own: the product it runs, where its source
 * lives, how many requests a minute it is taking and what share of them fails,
 * the last fourteen runs as a strip and, while one is in flight, the release
 * path sweeping and the stage it is at lit.
 *
 * Three weights, read in this order: the name, then the traffic figure, both
 * in the title's size; everything else is the muted hint. The card does not
 * draw the last commit (who wrote what, under its subject), the open pull
 * requests or a chart of the hour: the commit line was a sentence nobody read
 * on a card, a count of pull requests is the project's Overview's to say, and
 * the chart was a spike nobody read either (25 Nov 2026, the operator's word),
 * so the hour is said in words. The Pull requests chip above the grid still
 * narrows the fleet to the projects that have one.
 *
 * The verbs are the project page's own (`useProjectVerbs`), so the card and
 * the project header cannot disagree about what can be done to a project. The
 * card's host line is already the link to the site, so Visit heads the menu's
 * Project group rather than drawing a glyph of its own. There is no arrow:
 * the whole card and its name open the project.
 */

/**
 * A card's height, which every card keeps whatever it says. The card is drawn
 * at it, and its placeholder, on the fleet and on the Overview, takes the
 * same, so a card lands where its ghost stood (§11). On touch the name and
 * the external address each need their own 44px line. Some of that room
 * comes from the padding and gaps between the other lines. Below 16rem
 * the failure rate and the run stage each get another line.
 */
export const PROJECT_CARD_HEIGHT = "h-42 pointer-coarse:h-46 @max-3xs/project:min-h-56"

type Confirm = ReturnType<typeof useConfirm>["confirm"]

type ProjectProps = {
  deployment: DeploymentSummary
  /** The last hour at the ingress, from the fleet-wide pulse. */
  pulse?: TrafficPulse
  /** The fleet's own line for the run in flight: its stage and place in the queue. */
  work?: DeploymentActiveWork
  confirm: Confirm
  refresh: () => void
}

/**
 * The project's verbs, and the word its state reads while one of them is on
 * its way to the server — "Starting…" rather than a card that sat still and
 * then jumped (§13).
 *
 * Only what can be done now. The project's own header keeps a disabled verb
 * in its place, where the page around it says why; on a card in flight, four
 * greyed verbs with no reason each made a menu taller than a laptop's window.
 */
function useFleetVerbs(deployment: DeploymentSummary, confirm: Confirm, refresh: () => void) {
  // The check the project page last made, when it made one: a card asks
  // "Ready to deploy?" on what that page found, and otherwise builds at once.
  const { start, starting, gate } = useProjectStart(deployment, refresh)
  const all = useProjectVerbs(deployment, {
    confirm,
    refresh,
    start,
    starting,
    navigation: true,
  })
  const progressive = starting ? all.find((verb) => verb.key === starting)?.progressive : undefined
  return { verbs: all.filter((verb) => !verb.disabled), progressive, gate }
}

/**
 * The project's state under its name. Ready is the expected answer, so it is
 * the dot alone, named for a screen reader and the pointer: "Ready" on every
 * card was a word nobody read, and it took the room the host needs. Any other
 * state, and a verb on its way, says its word.
 */
function CardState({
  deployment,
  progressive,
}: {
  deployment: DeploymentSummary
  progressive?: string
}) {
  if (progressive) return <Status tone="warning" label={progressive} className="shrink-0" />
  if (projectState(deployment) === "ready")
    return (
      <span data-slot="project-state" title="Ready" className="flex shrink-0">
        <StatusDot tone="running" label="Ready" />
      </span>
    )
  return <ProjectStatus summary={deployment} className="shrink-0" />
}

/**
 * The run in flight, drawn the way its own page draws it: the release path's
 * seven segments with the current one sweeping, the stage it is at lit, and
 * how long it has taken — or its place in the queue before it has begun.
 */
function InFlight({
  deployment,
  work,
  now,
}: {
  deployment: DeploymentSummary
  work?: DeploymentActiveWork
  now: number
}) {
  const run = deployment.activeRun
  if (!run) return null
  return (
    <>
      <MiniReleasePath
        currentStep={work?.currentStep ?? run.currentStep?.key}
        currentStatus={work?.currentStatus ?? run.currentStep?.state}
      />
      <TextShimmer className="min-w-0 truncate text-hint font-medium @max-3xs/project:order-last @max-3xs/project:w-full">
        {stageOf(run, work)}
      </TextShimmer>
      <span className="numeric shrink-0">{runClock(run, work, now)}</span>
    </>
  )
}

/** The stage a run is at, in the engine's own label, or the run's state before it has one. */
export function stageOf(run: DeploymentEngineRun, work?: DeploymentActiveWork) {
  if (run.cancelRequested) return "Cancelling…"
  if (run.currentStep?.label) return run.currentStep.label
  if (work?.currentStep) return stepName(work.currentStep)
  return RUN_LABELS[run.state]
}

/** How long a run has taken, or its place in the queue before it has begun. */
export function runClock(
  run: DeploymentEngineRun,
  work: DeploymentActiveWork | undefined,
  now: number,
) {
  return work?.queuePosition
    ? `Queue ${work.queuePosition}`
    : duration(runDurationSeconds(run, now))
}

/**
 * Where the project answers, when it answers anywhere: its host as the link
 * to the site, its port, or that it is private. Mono only for the literal the
 * host gave — "Private" is a word. A project that has never been deployed
 * says so in its state, so it has no second line saying it again.
 */
function Address({ deployment }: { deployment: DeploymentSummary }) {
  const url = deploymentURL(deployment.endpoint)
  if (url)
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="min-w-0 truncate rounded-sm font-mono focus-ring hover:text-foreground pointer-coarse:-mb-4 pointer-coarse:h-11 pointer-coarse:content-center pointer-coarse:pb-4 pointer-fine:-my-1 pointer-fine:min-w-6 pointer-fine:py-1"
      >
        {hostOf(url)}
      </a>
    )
  if (!deployment.liveReleaseId) return null
  const literal = deployment.endpoint || deployment.hostPort || deployment.internalPort
  return (
    <span className={cn("min-w-0 truncate", literal && "font-mono")}>
      {reachableAt(deployment)}
    </span>
  )
}

/**
 * A site's failing share, in the colour the fleet's Failing requests tile
 * gives the same share: amber from 1%, red from 5%. Drawn only from 1%.
 */
export function FailingShare({ rate, className }: { rate: number; className?: string }) {
  return (
    <span
      className={cn(
        "numeric",
        failingTone(rate) === "danger" ? "text-destructive" : "text-warning",
        className,
      )}
    >
      {percent(rate * 100, 1)} failing
    </span>
  )
}

/**
 * The last thing that happened to the project: who or what did it, as their
 * face or product, and when. A project with no runs says when it was last
 * changed instead.
 */
function LastActivity({ deployment }: { deployment: DeploymentSummary }) {
  const last = deployment.lastRun
  if (!last) return <span className="truncate">Updated {relativeTime(deployment.updatedAt)}</span>
  const at = last.endedAt ?? last.requestedAt
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 @max-3xs/project:flex-1"
      title={runTriggerLine(last)}
    >
      <RunActorMark run={last} remote={deployment.sourceRemote} size="xs" />
      <time dateTime={at} title={timestamp(at)} className="truncate">
        {operationLabel(last.operation)} {relativeTime(at)}
      </time>
    </span>
  )
}

/** The image an image project pulls, as it was configured. */
function imageReference(d: DeploymentSummary) {
  return d.sourceRepository || d.sourceRef || shortRevision(d.sourceRevision)
}

/**
 * Where the project comes from, on one line: the forge, the repository and
 * the branch; the image it pulls; or the Compose stack and how many services
 * it runs. What several services run is drawn as their products. The line is
 * a fixed height on every card, so a row of them keeps one height whatever
 * each was deployed from.
 */
function SourceLine({ deployment: d }: { deployment: DeploymentSummary }) {
  const services = (d.serviceCount ?? 0) > 1 ? plural(d.serviceCount ?? 0, "service") : undefined
  const runs = imageProducts(d.images ?? []).filter((id) => id !== "docker")
  let line: React.ReactNode
  switch (d.sourceKind) {
    case "git":
    case "local": {
      const host = sourceProduct(d)
      line = (
        <>
          {host && <ProductGlyph id={host} />}
          {d.sourceRepository && (
            <span className="min-w-0 truncate font-mono">{d.sourceRepository}</span>
          )}
          <BranchChip
            branch={d.sourceRef || "main"}
            className={cn(
              "max-w-[10rem] shrink-0 @max-3xs/project:max-w-1/2",
              services && "@max-3xs/project:shrink",
            )}
          />
          {services && <span className="shrink-0">{services}</span>}
          {services && <ProductGlyphs ids={runs} max={3} />}
        </>
      )
      break
    }
    case "image": {
      const product = sourceProduct(d)
      line = (
        <>
          <ProductGlyph id={product ?? "docker"} />
          <span className="min-w-0 truncate font-mono">{imageReference(d) || "Docker image"}</span>
        </>
      )
      break
    }
    case "compose":
      // The file's name is not worth a glance once several services run
      // from it; how many, and what they are, is.
      line = (
        <>
          <span className="min-w-0 truncate">
            Compose stack{services ? ` · ${services}` : d.sourceRef ? ` · ${d.sourceRef}` : ""}
          </span>
          <ProductGlyphs ids={runs} max={3} />
        </>
      )
      break
    case "blueprint":
      line = (
        <>
          <span className="shrink-0">Template</span>
          {/* The tag is a flex box, which text-overflow does not reach, so
              the reference inside it is what truncates. */}
          {(d.sourceRepository || d.sourceRef) && (
            <Tag mono className="min-w-0 shrink">
              <span className="truncate">{d.sourceRepository || d.sourceRef}</span>
            </Tag>
          )}
        </>
      )
      break
    default:
      line = <span className="min-w-0 truncate">{WORKLOAD_LABELS[d.profile]}</span>
  }
  return (
    <p
      data-slot="project-source"
      className="flex h-4.5 min-w-0 items-center gap-1.5 overflow-hidden text-hint text-muted-foreground @max-3xs/project:gap-1 @max-3xs/project:[&>span[aria-hidden]]:hidden"
    >
      {line}
    </p>
  )
}

/**
 * The last hour at the ingress, said in words (D4): how many requests a
 * minute, with the figure in the name's size and weight so the eye goes from
 * the name to it; the share that failed, from 1%, attached to the figure in
 * the colour the fleet's Failing requests tile gives it (§3); then how many
 * pages were viewed. The views give way first on a narrow card. There is no
 * chart of the hour (25 Nov 2026): a line of sixty minutes on a card was a
 * spike over a flat rule, and the figure is what was read.
 *
 * The line is drawn on every card at one height, so a row of cards keeps one
 * height. A project with no address on the web — a worker, a game server —
 * says so; one with an address and no hour yet says the figure is not in.
 */
function CardTraffic({
  deployment,
  pulse,
}: {
  deployment: DeploymentSummary
  pulse?: TrafficPulse
}) {
  // A flex line lays out no space between its parts, so the spaces between
  // them are there for the words alone: a screen reader and a copy read
  // "0.05 requests a minute", not "0.05requests".
  const line =
    "flex h-5 min-w-0 items-baseline gap-1 text-hint leading-5 text-muted-foreground @max-3xs/project:h-auto @max-3xs/project:flex-wrap @max-3xs/project:gap-y-0"
  const unit = <span className="shrink-0">requests a minute</span>
  if (pulse?.status !== "available")
    return (
      <p data-slot="project-traffic" className={line}>
        {deploymentURL(deployment.endpoint) ? (
          <>
            <Figure muted>—</Figure> {unit}
          </>
        ) : (
          "No web traffic"
        )}
      </p>
    )
  return (
    <p data-slot="project-traffic" className={cn(line, "animate-rise")}>
      <Figure>{perMinute(pulse.perMinute)}</Figure> {unit}{" "}
      <span className="contents @max-3xs/project:flex @max-3xs/project:w-full @max-3xs/project:min-w-0 @max-3xs/project:gap-1">
        <span aria-hidden className="@max-3xs/project:hidden">
          ·
        </span>{" "}
        {pulse.errorRate >= FAILING_NOTICE && (
          <>
            <FailingShare rate={pulse.errorRate} className="shrink-0" />{" "}
            <span aria-hidden>·</span>{" "}
          </>
        )}
        <span className="numeric min-w-0 truncate">{plural(pulse.pages, "view")}</span>
      </span>
    </p>
  )
}

/** The card's one figure, in the name's size and weight. */
function Figure({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return (
    <span
      className={cn(
        "numeric shrink-0 text-title leading-5 font-semibold tracking-tight",
        muted ? "text-muted-foreground" : "text-foreground",
      )}
    >
      {children}
    </span>
  )
}

/**
 * A card in the grid.
 *
 * Built the way `git/repo-card.tsx` builds a destination rather than as a
 * `ChoiceRow`: a card is taller than a row and lays its readings out in
 * lines, not in a row's trailing measures. The press anywhere on it opens the
 * project, except on a control of its own — the name, the address, the verbs
 * (`useChoicePress`, the rule `ChoiceRow` keeps) — and the name is the real link a
 * keyboard reaches. While a run is in flight a light runs round the edge.
 */
export function ProjectCard({
  deployment,
  pulse,
  work,
  confirm,
  refresh,
  index,
}: ProjectProps & { index: number }) {
  const { verbs, progressive, gate } = useFleetVerbs(deployment, confirm, refresh)
  // The address under the name is already the way to the site, so a card
  // keeps Visit in its menu, first of the ways into the project, rather than
  // drawing a glyph for it beside the menu.
  const visit = verbs.find((verb) => verb.key === "visit")
  const menu = verbs.filter((verb) => verb !== visit)
  if (visit)
    menu.splice(
      menu.findIndex((verb) => verb.key === "open"),
      0,
      { ...visit, inline: false, group: "Project" },
    )
  const active = Boolean(deployment.activeRun)
  const now = useNow(1000, active)
  const base = `/deploy/${deployment.id}`
  const press = useChoicePress({ href: base })
  const recent = deployment.recentRuns ?? []

  return (
    <li className="@container/project min-w-0" data-slot="project-card">
      {/* Each card lands a beat after the one before it, capped so a fleet
          of forty does not take three seconds. */}
      <BlurFade delay={Math.min(index, 11) * 0.045} className={PROJECT_CARD_HEIGHT}>
        <SpotlightBorder className="h-full">
          {active && (
            <span aria-hidden className="pointer-events-none absolute -inset-px rounded-xl">
              <BorderBeam size={80} duration={4} />
            </span>
          )}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the pointer's larger target: the card's name is the link or button a keyboard opens it by */}
          <div
            onClick={press.onClick}
            className="group group/choice flex h-full min-w-0 cursor-pointer flex-col rounded-xl"
          >
            {/* Every part of the card is drawn at a fixed height and every
                card draws every part, so a row of them is one height with
                nothing stretched and no gap opened where one project has
                less to say than its neighbour. */}
            <div className="flex min-w-0 flex-col gap-3 p-3.5 @max-3xs/project:px-1.5 pointer-coarse:gap-1.5 pointer-coarse:pt-0.5 pointer-coarse:pb-1">
              {/* The state sits under the name rather than beside it: four
                  cards to a row leave a name beside a state and two verbs
                  about a hundred pixels, and the name is what is read. The
                  verbs take the name's line only, so the state and the host
                  run on under them to the card's edge. */}
              <div className="grid h-10 min-w-0 grid-cols-start-main-end items-center gap-x-3 gap-y-1 @max-3xs/project:h-auto @max-3xs/project:gap-x-1 pointer-coarse:h-auto pointer-coarse:grid-rows-2 pointer-coarse:gap-y-0.5">
                <ProjectMark
                  deployment={deployment}
                  size="md"
                  className="row-span-2 @max-3xs/project:row-span-1"
                />
                <Link
                  href={base}
                  className="block max-w-full min-w-0 self-end truncate rounded-sm text-title leading-tight font-semibold tracking-tight focus-ring pointer-coarse:h-11 pointer-coarse:content-center @3xs/project:pointer-coarse:pt-4 pointer-fine:-mt-1 pointer-fine:pt-1"
                >
                  {deployment.name}
                </Link>
                {/* No arrow at the head (25 Nov 2026, the operator's word, as on
                    the Databases cards): the whole card and its name open it. */}
                <span className="-my-2 -mr-1.5 flex items-center self-end @max-3xs/project:compact-toolbar pointer-coarse:self-center">
                  <VerbActions dim verbs={menu} menuLabel={`Actions for ${deployment.name}`} />
                </span>
                {/* Under a mouse the 20px name takes 4px above. The 16px
                    address takes the 4px gap and 4px below, keeping it
                    centred beside the state and clear of the name. */}
                <div className="col-span-2 col-start-2 flex min-w-0 items-center gap-2 self-start text-hint text-muted-foreground @max-3xs/project:col-span-full @max-3xs/project:gap-1 pointer-coarse:h-7">
                  <CardState deployment={deployment} progressive={progressive} />
                  <Address deployment={deployment} />
                </div>
              </div>
              <SourceLine deployment={deployment} />
              <CardTraffic deployment={deployment} pulse={pulse} />
            </div>
            {/* Reserve a second line for the stage or pending changes when
                the strip and clock need a line of their own. */}
            <div className="mt-auto flex h-9 min-w-0 items-center gap-3 border-t border-hairline px-3.5 text-hint whitespace-nowrap text-muted-foreground @max-3xs/project:h-14 @max-3xs/project:flex-wrap @max-3xs/project:gap-1 @max-3xs/project:px-1.5 @max-3xs/project:[&>[role=img]]:max-w-1/2">
              {active ? (
                <InFlight deployment={deployment} work={work} now={now} />
              ) : (
                <>
                  {recent.length > 0 && <DeploymentRuns runs={recent.slice(0, 14)} />}
                  <LastActivity deployment={deployment} />
                </>
              )}
              {deployment.pendingChanges && !active && (
                <Status
                  tone="warning"
                  label="Changes pending"
                  className="ml-auto shrink-0 @max-3xs/project:w-full"
                />
              )}
            </div>
          </div>
        </SpotlightBorder>
      </BlurFade>
      {gate}
    </li>
  )
}
