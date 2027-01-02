export const FAILING_SHARE = 0.05

import type { DeploymentSummary, FleetPullRequests, TrafficPulse } from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import type { Tone } from "@/components/tone"
import { plural } from "@/lib/format"
import { imageProducts } from "@/components/product-logo"
import {
  RECIPE_SHORT,
  frameworkLabel,
  projectProduct,
  projectState,
  type ProjectState,
} from "@/components/deploy/vocabulary"

/**
 * What the fleet page decides about its projects, kept apart from how it draws
 * them so each decision can be tested on its own: which chip a project falls
 * under, the order the cards are read in, what needs somebody, and the four
 * readings across the top.
 */

/** Every project's last hour at the ingress, keyed by project id as `/deploy/traffic` answers. */
export type FleetPulses = Record<string, TrafficPulse> | undefined

/** Every GitHub project's open pull requests and previews, keyed by project id as `/deploy/pull-requests` answers. */
export type FleetPulls = FleetPullRequests["projects"]

/** Below this a site's failures are noise, and its share is not drawn at all. */
export const FAILING_NOTICE = 0.01

/**
 * The one colour a failing share is drawn in, wherever it is drawn — the
 * fleet's tile, the worst site under it, a card and a row — so the same 1.0%
 * cannot be amber in one place and red a hand's width below it (§3).
 */
export function failingTone(rate: number): Tone {
  return rate >= FAILING_SHARE ? "danger" : rate >= FAILING_NOTICE ? "warning" : "default"
}

export type FleetFilter = "all" | "deploying" | "failed" | "pending" | "pulls"

export const FLEET_FILTERS: { key: FleetFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "deploying", label: "Deploying" },
  { key: "failed", label: "Failed" },
  { key: "pending", label: "Changes pending" },
  { key: "pulls", label: "Pull requests" },
]

/**
 * `pulls` is the fleet's pull-request read, which arrives on its own clock
 * and only for GitHub projects: a project it has no entry for has none open,
 * and until it answers no project has, so the chip stays hidden rather than
 * counting a read that has not landed.
 */
export function matchesFilter(
  deployment: DeploymentSummary,
  filter: FleetFilter,
  pulses: FleetPulses,
  pulls: FleetPulls = {},
) {
  switch (filter) {
    case "deploying":
      return Boolean(deployment.activeRun)
    case "failed":
      return projectState(deployment) === "failed"
    case "pending":
      return deployment.pendingChanges
    case "pulls":
      return (pulls[String(deployment.id)]?.open ?? 0) > 0
    default:
      return true
  }
}

/** How many projects each chip would leave, for the count it carries. */
export function fleetCounts(
  deployments: DeploymentSummary[],
  pulses: FleetPulses,
  pulls: FleetPulls = {},
) {
  return Object.fromEntries(
    FLEET_FILTERS.map(({ key }) => [
      key,
      deployments.filter((deployment) => matchesFilter(deployment, key, pulses, pulls)).length,
    ]),
  ) as Record<FleetFilter, number>
}

/** Whether the project's live release is up: a newer run, in flight or failed, leaves it so. */
function isRunning(deployment: DeploymentSummary) {
  return Boolean(deployment.liveReleaseId) && !deployment.stopped && !deployment.asleepSince
}

/**
 * The fleet in one state, beside the page's name: what is broken, then what is
 * on its way, then how much of it is up.
 */
export function fleetState(deployments: DeploymentSummary[]): { tone: DotTone; label: string } {
  const count = (state: ProjectState) =>
    deployments.filter((deployment) => projectState(deployment) === state).length
  const failed = count("failed")
  if (failed > 0) return { tone: "danger", label: `${failed} failed` }
  const unhealthy = count("unhealthy")
  if (unhealthy > 0) return { tone: "danger", label: `${unhealthy} unhealthy` }
  const deploying = count("deploying")
  if (deploying > 0) return { tone: "warning", label: `${deploying} deploying` }
  const running = deployments.filter(isRunning).length
  if (running === 0) return { tone: "stopped", label: "None running" }
  return {
    tone: "running",
    label: running === deployments.length ? "All running" : `${running} running`,
  }
}

/** The fleet's figures under its name, without the one its state already says. */
export function fleetFacts(deployments: DeploymentSummary[]): string[] {
  const running = deployments.filter(isRunning).length
  const pending = deployments.filter((deployment) => deployment.pendingChanges).length
  const said = fleetState(deployments).label
  return [
    plural(deployments.length, "project"),
    running > 0 && !said.endsWith("running") ? `${running} running` : "",
    pending > 0 ? `${pending} with changes pending` : "",
  ].filter(Boolean)
}

const RANK: Record<ProjectState, number> = {
  failed: 0,
  unhealthy: 1,
  deploying: 2,
  ready: 4,
  asleep: 4,
  stopped: 5,
  not_deployed: 6,
  archived: 7,
}

/**
 * Where a project sits in the fleet: what is broken first, then what is
 * moving, then what is waiting to be deployed, then the rest. The order is the
 * page's answer to "which of these needs me", the way the Git page orders its
 * checkouts; ties go by name, so a card moves only when its state does.
 */
export function fleetRank(deployment: DeploymentSummary) {
  const state = projectState(deployment)
  return state === "ready" && deployment.pendingChanges ? 3 : RANK[state]
}

export function sortFleet(deployments: DeploymentSummary[]) {
  return [...deployments].sort(
    (a, b) => fleetRank(a) - fleetRank(b) || a.name.localeCompare(b.name),
  )
}

/**
 * Everything a project is findable by: what its card draws, its product and
 * the products of its images, so "postgres" or "next" find the project they
 * are drawn on. The last commit is not on the card, so it is not searched.
 */
export function fleetHaystack(deployment: DeploymentSummary) {
  const images = deployment.images ?? []
  return [
    deployment.name,
    deployment.endpoint,
    deployment.sourceRef,
    deployment.sourceRepository,
    deployment.framework && frameworkLabel(deployment.framework),
    deployment.recipe && RECIPE_SHORT[deployment.recipe],
    projectProduct(deployment),
    ...imageProducts(images),
    ...images,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
}
