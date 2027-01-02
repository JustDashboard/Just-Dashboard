import type { DeploymentEnvironment, DeploymentOperations } from "@/lib/types"
import type { ProjectDetail } from "@/components/deploy/project-context"

export function matchingDeployment(
  detail: ProjectDetail | undefined,
  projectId: number,
  environmentId: number,
  kind: DeploymentEnvironment["kind"],
) {
  const summary = detail?.deployment
  return detail?.project.id === projectId &&
    summary?.id === projectId &&
    summary.environmentId === environmentId &&
    summary.environmentKind === kind
    ? summary
    : undefined
}

/**
 * The summary's endpoint can be a saved change that has never been deployed.
 * Only operations observes the live release, and even an unavailable proxy
 * can return its planned hostnames or an empty list.
 */
export function rollbackDomains(
  liveReleaseId: number | undefined,
  operations: DeploymentOperations | undefined,
) {
  if (
    !liveReleaseId ||
    operations?.evidence !== "release" ||
    operations.releaseId !== liveReleaseId ||
    operations.domains?.status !== "available"
  )
    return undefined

  const routes = operations.domains.domains
  // A partial inventory would make an unconfirmed route look absent.
  if (
    !Array.isArray(routes) ||
    routes.some((route) => route?.route !== "served" || !route.hostname?.trim())
  )
    return undefined
  return routes.map((route) => route.hostname)
}
