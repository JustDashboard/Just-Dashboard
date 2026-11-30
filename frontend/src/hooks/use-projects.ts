"use client"

import { useSyncExternalStore } from "react"
import { get } from "@/lib/api"
import { isTransient, waitAfterFailure } from "@/lib/backoff"
import type { DeploymentFleet, DeploymentSummary } from "@/lib/types"

/**
 * The deployment fleet by project id, read once for every mark on the page.
 *
 * A database's readers, a site's upstream, a backup's source and an activity
 * row know a project only by its id, and a list of them would otherwise ask
 * for the fleet once per row. One shared read is asked again only when a mark
 * mounts after it is a minute old: what it answers — the website and whether
 * a release serves it — changes with a deploy, not from second to second.
 *
 * A read that failed on the way (a 502 while the backend restarts, the rate
 * limit) is tried again by itself while anything still shows the fleet,
 * waiting longer each time, up to `RETRIES` times; after that, a server that
 * is down for longer is asked again by the next mark that mounts or the next
 * `readProjectsAgain`, which start the count again. A refusal is the
 * server's answer, and is not tried again.
 */
const FRESH_MS = 60_000
/** The soonest `readProjectsAgain` asks once more. */
const AGAIN_MS = 10_000
const RETRY_BASE_MS = 5_000
/** Reads tried again by themselves after one failed, before the next caller is waited for. */
const RETRIES = 5
const EMPTY = new Map<number, DeploymentSummary>()

let projects = EMPTY
let readAt = 0
let reading = false
let failures = 0
let retry: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function read(within = FRESH_MS, again = false) {
  if (reading || Date.now() - readAt < within) return
  // A caller rather than the retry timer: a new round of retries.
  if (!again && failures >= RETRIES) failures = 0
  reading = true
  get<DeploymentFleet>("/deploy/", { view: "fleet" })
    .then((fleet) => {
      failures = 0
      projects = new Map(fleet.deployments.map((deployment) => [deployment.id, deployment]))
      listeners.forEach((listener) => listener())
    })
    // A reader without Deploy's read is refused, and every mark keeps the
    // product or glyph it draws without the fleet.
    .catch((error) => {
      if (!isTransient(error) || retry) return
      failures += 1
      if (failures > RETRIES) return
      retry = setTimeout(
        () => {
          retry = undefined
          if (listeners.size > 0) read(0, true)
        },
        waitAfterFailure(error, failures, RETRY_BASE_MS),
      )
    })
    .finally(() => {
      readAt = Date.now()
      reading = false
    })
}

/**
 * Asks for the fleet again unless it was read in the last few seconds: for a
 * page that has met a deployment the fleet it holds does not list, one made
 * in another tab since.
 */
export function readProjectsAgain() {
  read(AGAIN_MS)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  read()
  return () => {
    listeners.delete(listener)
  }
}

const idle = () => () => {}

/** The fleet's summaries by project id; `enabled` false asks for nothing. */
export function useProjects(enabled = true): ReadonlyMap<number, DeploymentSummary> {
  return useSyncExternalStore(
    enabled ? subscribe : idle,
    () => projects,
    () => EMPTY,
  )
}
