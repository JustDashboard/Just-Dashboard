/**
 * Capture the release IDs when a menu is drawn. "Live" and "previous" describe
 * the choice there. Neither is a stable address for the evidence it opens.
 */
export type ComparisonAddress = {
  projectId: number
  environmentId: number
  fromReleaseId: number
  releaseId: number
  runId?: number
}

export function comparisonHref(pair: ComparisonAddress): string {
  const search = new URLSearchParams({
    environment: String(pair.environmentId),
    from: String(pair.fromReleaseId),
    to: String(pair.releaseId),
  })
  if (pair.runId) search.set("run", String(pair.runId))
  return `/deploy/${pair.projectId}/deployments/compare?${search}`
}

function id(value: string): number | undefined {
  const parsed = Number(value)
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(parsed) ? parsed : undefined
}

/** Never let a malformed link fall back to the server's default predecessor. */
export function comparisonAddress(
  project: string,
  search: Pick<URLSearchParams, "getAll">,
): ComparisonAddress | null {
  const read = (key: string) => {
    const values = search.getAll(key)
    return values.length === 1 ? id(values[0]) : undefined
  }
  const projectId = id(project)
  const environmentId = read("environment")
  const fromReleaseId = read("from")
  const releaseId = read("to")
  if (!projectId || !environmentId || !fromReleaseId || !releaseId || fromReleaseId === releaseId)
    return null
  return { projectId, environmentId, fromReleaseId, releaseId, runId: read("run") }
}
