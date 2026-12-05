import { isTransient, waitAfterFailure } from "@/lib/backoff"
import type { DeploymentSummary } from "@/lib/types"

/**
 * The deployment fleet by project id, held for the tab (`use-projects.ts`),
 * as a store apart from React and the network so its rules can be tested
 * without either.
 *
 * One shared read is asked again only when a subscriber arrives after it is
 * `FRESH_MS` old. A read that failed on the way (a 502 while the backend
 * restarts, the rate limit) is tried again by itself while anything still
 * subscribes, waiting longer each time, up to `RETRIES` times; after that a
 * server that is down for longer is asked again by the next subscriber or
 * the next `readAgain`, which start the count again. A refusal is the
 * server's answer, and is not tried again; a 401 is the session gone rather
 * than an answer, not tried again and not held either, so the next
 * subscriber asks. `forget` drops it all, an answer still on its way
 * included, when the tab's account signs out.
 */
export const FRESH_MS = 60_000
/** The soonest `readAgain` asks once more. */
const AGAIN_MS = 10_000
const RETRY_BASE_MS = 5_000
/** Reads tried again by themselves after one failed, before the next caller is waited for. */
export const RETRIES = 5

export const EMPTY_FLEET: ReadonlyMap<number, DeploymentSummary> = new Map()

type Timers = {
  now: () => number
  setTimeout: (run: () => void, ms: number) => unknown
  clearTimeout: (timer: unknown) => void
}

const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

export function createFleetStore(
  fetchFleet: () => Promise<DeploymentSummary[]>,
  timers: Timers = realTimers,
) {
  let projects = EMPTY_FLEET
  let readAt = 0
  let reading = false
  let failures = 0
  let retry: unknown
  // Bumped by `forget`, so an answer asked for by the last account is dropped.
  let generation = 0
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener())

  function read(within = FRESH_MS, again = false) {
    if (reading || timers.now() - readAt < within) return
    // A caller rather than the retry timer: a new round of retries.
    if (!again && failures >= RETRIES) failures = 0
    reading = true
    const asked = generation
    // A 401 is the session gone (a sign-out racing the read `forget` sent),
    // not this account's answer: the fleet stays unread for whoever signs in.
    let signedOut = false
    fetchFleet()
      .then((deployments) => {
        if (asked !== generation) return
        failures = 0
        projects = new Map(deployments.map((deployment) => [deployment.id, deployment]))
        notify()
      })
      // A reader without Deploy's read is refused, and every mark keeps the
      // product or glyph it draws without the fleet.
      .catch((error) => {
        signedOut = (error as { status?: unknown } | null)?.status === 401
        if (asked !== generation || !isTransient(error) || retry !== undefined) return
        failures += 1
        if (failures > RETRIES) return
        retry = timers.setTimeout(
          () => {
            retry = undefined
            if (listeners.size > 0) read(0, true)
          },
          waitAfterFailure(error, failures, RETRY_BASE_MS),
        )
      })
      .finally(() => {
        if (asked !== generation) return
        readAt = signedOut ? 0 : timers.now()
        reading = false
      })
  }

  return {
    read,
    /** Asks again unless it was asked in the last `AGAIN_MS`. */
    readAgain: () => read(AGAIN_MS),
    subscribe(listener: () => void) {
      listeners.add(listener)
      read()
      return () => {
        listeners.delete(listener)
      }
    },
    get: () => projects,
    /** Nothing of the last account's fleet is kept, nor answered to it; whoever still shows it asks again. */
    forget() {
      generation += 1
      projects = EMPTY_FLEET
      readAt = 0
      reading = false
      failures = 0
      if (retry !== undefined) timers.clearTimeout(retry)
      retry = undefined
      notify()
      if (listeners.size > 0) read()
    },
  }
}
