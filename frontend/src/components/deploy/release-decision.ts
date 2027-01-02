import { fetchResponse, get, readResponse } from "@/lib/api"
import { answers } from "@/lib/answers"
import { writes } from "@/lib/in-turn"
import type {
  DeploymentCanary,
  DeploymentCanaryResponse,
  RollbackWatch,
  RollbackWatchResponse,
} from "@/lib/types"
import { canaryOpen } from "@/components/deploy/canary-model"

type ReleaseWindow = RollbackWatch | DeploymentCanary

/** Counts and timings can move without changing which releases the operator is deciding on. */
export function decisionTarget(window: ReleaseWindow) {
  return JSON.stringify([
    window.projectId,
    window.environmentId,
    window.id,
    window.runId,
    window.releaseId,
    window.releaseNumber,
    ...("warmReleaseId" in window
      ? [window.warmReleaseId, window.warmReleaseNumber, window.warmRuntimeId, !!window.warmRunning]
      : [window.liveReleaseId, window.liveReleaseNumber]),
  ])
}

export function awaitingDecision(window: ReleaseWindow) {
  if (!Number.isSafeInteger(window.id) || window.id <= 0) return false
  return "warmReleaseId" in window
    ? window.state === "watching" && !window.rollbackRunId
    : canaryOpen(window) && !window.decision
}

/**
 * Ask at the press, even if the poll just landed. The POST names only an environment, so
 * the header also binds it to the window in case a new one opens after that last read.
 */
export async function decideRelease<T>(
  base: string,
  window: ReleaseWindow,
  verb: "keep" | "rollback" | "promote" | "abort",
  session: AbortSignal,
) {
  const current = await writes.inTurn(
    [base],
    async (signal) =>
      "warmReleaseId" in window
        ? (await get<RollbackWatchResponse>(base, undefined, signal)).watch
        : (await get<DeploymentCanaryResponse>(base, undefined, signal)).canary,
    { session, mark: answers.mark },
  )
  if (
    !awaitingDecision(window) ||
    !current ||
    !awaitingDecision(current) ||
    decisionTarget(current) !== decisionTarget(window)
  ) {
    throw new Error("The release window changed. Review the current release before deciding.")
  }
  const path = `${base}/${verb}`
  const response = await fetchResponse(path, {
    method: "POST",
    signal: session,
    headers: { "X-JD-Expected-Window-Id": String(window.id) },
  })
  return readResponse<T>(response, path)
}
