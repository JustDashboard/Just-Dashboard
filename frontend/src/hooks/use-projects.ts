"use client"

import { useCallback, useSyncExternalStore } from "react"
import { useReadSession } from "@/hooks/use-auth"
import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import type { DeploymentFleet, DeploymentSummary } from "@/lib/types"
import { onWorkingStateCleared } from "@/lib/view-state"
import { createFleetStore, EMPTY_FLEET } from "@/hooks/fleet-store"

/**
 * The deployment fleet by project id, read once for every mark on the page.
 *
 * A database's readers, a site's upstream, a backup's source and an activity
 * row know a project only by its id, and a list of them would otherwise ask
 * for the fleet once per row. One shared read is asked again only when a mark
 * mounts after it is a minute old: what it answers — the website and whether
 * a release serves it — changes with a deploy, not from second to second.
 * How a failed read is tried again, and when, is `fleet-store.ts`'s.
 *
 * The tab's working state can survive a change of role or a new Hub session.
 * Its remembered fleet cannot. A new reader joins only after the session is known.
 */
const store = createFleetStore(() =>
  get<DeploymentFleet>("/deploy/", { view: "fleet" }, answers.session()).then(
    (fleet) => fleet.deployments,
  ),
)
onWorkingStateCleared(store.forget)
answers.onDropped((_, session) => {
  if (session) store.forget()
})

/**
 * Asks for the fleet again unless it was read in the last few seconds: for a
 * page that has met a deployment the fleet it holds does not list, one made
 * in another tab since.
 */
export function readProjectsAgain() {
  store.readAgain()
}

const idle = () => () => {}
const empty = () => EMPTY_FLEET

/** The fleet's summaries by project id; `enabled` false asks for nothing. */
export function useProjects(enabled = true): ReadonlyMap<number, DeploymentSummary> {
  const session = useReadSession()
  const subscribe = useCallback(
    (notify: () => void) => (session.aborted ? idle() : store.subscribe(notify)),
    [session],
  )
  return useSyncExternalStore(enabled ? subscribe : idle, store.get, empty)
}
