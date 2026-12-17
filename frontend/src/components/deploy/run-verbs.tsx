"use client"

import {
  ArrowCircleUp,
  ArrowLeftRight,
  ArrowRight,
  Database,
  External,
  Notes,
  Pin,
  RefreshClockwise,
  RotateCounterClockwise,
  StopCircle,
} from "@/components/icons"
import type { Capability, DeploymentEngineRun, DeploymentRelease } from "@/lib/types"
import type { Verb, VerbSpec } from "@/components/verbs"
import { comparisonHref } from "@/components/deploy/comparison-address"
import { isCancellable, isRetryable } from "@/components/deploy/vocabulary"

/** What pressing each of a run's own verbs does, supplied by the surface that draws them. */
export type RunVerbHandlers = {
  open: () => void
  visit: () => void
  /** Absent on a preview's run, whose pull request is tested again instead. */
  redeploy?: () => void
  retry: () => void
  cancel: () => void
  /** Deploy again with the settings saved now, for a run whose plan they replaced. */
  deploy?: () => void
}

/** What pressing each of a release's verbs does. */
export type ReleaseVerbHandlers = {
  onCompare?: () => void
  rollback: (release: DeploymentRelease) => void
  pin: (release: DeploymentRelease) => void
  /** Offered for a staging release: into production, as the same image. */
  promote?: (release: DeploymentRelease) => void
  /**
   * Each linked database as it was when the release went live, into a side
   * copy. Offered where the server says the release has a point to restore.
   */
  restoreData?: (release: DeploymentRelease) => void
}

/**
 * What can be done to one run, declared once (§13), and — in `releaseVerbs` —
 * to the release it made.
 *
 * The Deployments list draws both behind each row's menu and the run's own
 * page draws the release's behind its header's, its own verbs being the
 * header's buttons — two surfaces that had begun to disagree about which of
 * them a run offered, and under which capability. The release's verbs sit
 * under the release's own name, because "Pin" and "Roll back" act on release
 * #3 and not on run #7, and a menu that says so needs no sentence to explain
 * it.
 *
 * `working` is the verb whose request is in flight: it is disabled until the
 * answer lands, and the surface carries its present participle meanwhile.
 */
export function runVerbs({
  run,
  liveReleaseId,
  url,
  can,
  working,
  stale,
  on,
}: {
  run: DeploymentEngineRun
  /** The live release of the run's own environment — a preview's, for a preview's run. */
  liveReleaseId?: number
  /** That environment's address, for Visit on the live release's run. */
  url?: string
  can: (capability: Capability) => boolean
  working?: RunVerbKey
  /**
   * The settings were saved again since this run was planned, so a retry
   * would replay what it failed with: the current settings come first.
   */
  stale?: boolean
  on: RunVerbHandlers
}): Verb[] {
  const isLive = Boolean(run.releaseId) && run.releaseId === liveReleaseId
  const verbs: Verb[] = [
    {
      key: "open",
      label: "Open deployment",
      icon: ArrowRight,
      run: on.open,
    },
  ]
  if (isLive && url) {
    verbs.push({
      key: "visit",
      label: "Visit",
      icon: External,
      run: on.visit,
    })
  }
  if (isLive && on.redeploy && can("service.control")) {
    verbs.push({
      key: "redeploy",
      label: "Redeploy",
      icon: RefreshClockwise,
      run: on.redeploy,
    })
  }
  if (isRetryable(run.state) && can("service.control")) {
    if (stale && on.deploy) {
      verbs.push({
        key: "deploy",
        label: "Deploy with current settings",
        icon: RefreshClockwise,
        progressive: "Starting…",
        disabled: working === "deploy",
        run: on.deploy,
      })
    }
    verbs.push({
      key: "retry",
      label: stale ? "Retry with the settings it used" : "Retry",
      icon: RefreshClockwise,
      progressive: "Starting…",
      disabled: working === "retry",
      run: on.retry,
    })
  }
  if (isCancellable(run.state) && !run.cancelRequested && can("service.control")) {
    verbs.push({
      key: "cancel",
      label: "Cancel",
      icon: StopCircle,
      progressive: "Cancelling…",
      disabled: working === "cancel",
      run: on.cancel,
    })
  }
  return verbs
}

/** The verbs of the release a run made, under that release's name. */
export function releaseVerbs({
  release,
  runId,
  liveReleaseId,
  can,
  working,
  on,
}: {
  release?: DeploymentRelease
  /** Set only on a run page, for the comparison’s way back. */
  runId?: number
  liveReleaseId?: number
  can: (capability: Capability) => boolean
  working?: RunVerbKey
  on: ReleaseVerbHandlers
}): VerbSpec[] {
  if (!release) return []
  const isLive = release.id === liveReleaseId
  const group = `Release #${release.number}`
  const verbs: VerbSpec[] = []
  const scope = { projectId: release.projectId, environmentId: release.environmentId, runId }
  if (release.predecessorReleaseId) {
    verbs.push({
      key: "changes",
      label: "What changed in this release",
      icon: Notes,
      group,
      href: comparisonHref({
        ...scope,
        fromReleaseId: release.predecessorReleaseId,
        releaseId: release.id,
      }),
      internal: true,
      onNavigate: on.onCompare,
    })
  }
  if (!isLive && liveReleaseId) {
    verbs.push({
      key: "compare",
      label: "Compare with live",
      icon: ArrowLeftRight,
      group,
      href: comparisonHref({ ...scope, fromReleaseId: release.id, releaseId: liveReleaseId }),
      internal: true,
      onNavigate: on.onCompare,
    })
  }
  // Promoting changes production, so it takes what deploying production takes.
  if (
    on.promote &&
    (release.state === "live" || release.state === "retained") &&
    can("service.control")
  ) {
    const promote = on.promote
    verbs.push({
      key: "promote",
      label: "Promote to production…",
      icon: ArrowCircleUp,
      group,
      run: () => promote(release),
    })
  }
  if (release.state === "retained" && !isLive && can("destructive")) {
    verbs.push({
      key: "rollback",
      label: "Roll back to this release",
      icon: RotateCounterClockwise,
      group,
      run: () => on.rollback(release),
    })
  }
  // A copy beside production changes nothing there, but it holds
  // production's data and its credentials are an administrator's to read.
  if (on.restoreData && release.dataCopy?.eligible && can("system.admin")) {
    const restoreData = on.restoreData
    verbs.push({
      key: "restore-data",
      label: "Restore data as of this release…",
      icon: Database,
      group,
      run: () => restoreData(release),
    })
  }
  if (can("system.admin")) {
    verbs.push({
      key: "pin",
      label: release.pinned ? "Unpin release" : "Pin release",
      icon: Pin,
      progressive: release.pinned ? "Unpinning…" : "Pinning…",
      disabled: working === "pin",
      group,
      run: () => on.pin(release),
    })
  }
  return verbs
}

export type RunVerbKey =
  | "open"
  | "visit"
  | "redeploy"
  | "retry"
  | "deploy"
  | "cancel"
  | "changes"
  | "compare"
  | "rollback"
  | "promote"
  | "restore-data"
  | "pin"
