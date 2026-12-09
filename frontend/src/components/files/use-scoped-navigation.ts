"use client"

import { useCallback, useState } from "react"
import { leaveScoped, settleScoped, trailFor, visitScoped, type ScopedTrail } from "./scope"

/**
 * The embedded file manager's way about: the same answer as
 * `useFolderNavigation` (the folder open, a way to another, Back and
 * Forward), kept in memory and held inside one place.
 *
 * The page's own hook is the address bar: it writes `?path=`, pushes a
 * history entry per folder, patches `history.replaceState` and keeps its trail
 * in `/files`' session keys. Inside another page every one of those is
 * somebody else's — the host page's `?tab=`, its Back button, the Files tab's
 * remembered folder — so the embed walks a trail of its own and leaves the
 * address alone. A new place starts a fresh trail.
 *
 * `settle` is handed what the server listed the place's top as; `real` is
 * that, when it is somewhere else than the place's own path (`scope.ts`).
 * `leave` takes a folder the server listed outside the place off the trail.
 */
export function useScopedNavigation(root: string | null) {
  // Started from no place, so a place known on the first render opens at its top.
  const [held, setHeld] = useState<ScopedTrail>(() =>
    trailFor({ root: null, paths: [], index: 0 }, root),
  )
  const trail = trailFor(held, root)
  const path = trail.paths[trail.index] ?? null

  const navigate = useCallback(
    (destination: string) =>
      setHeld((previous) => visitScoped(trailFor(previous, root), destination)),
    [root],
  )
  const step = useCallback(
    (by: number) =>
      setHeld((previous) => {
        const current = trailFor(previous, root)
        const index = current.index + by
        return index < 0 || index >= current.paths.length ? current : { ...current, index }
      }),
    [root],
  )
  const settle = useCallback(
    (listed: string) => setHeld((previous) => settleScoped(trailFor(previous, root), listed)),
    [root],
  )
  const leave = useCallback(
    (at: string) => setHeld((previous) => leaveScoped(trailFor(previous, root), at)),
    [root],
  )
  const back = useCallback(() => step(-1), [step])
  const forward = useCallback(() => step(1), [step])

  return {
    path,
    navigate,
    back,
    forward,
    canBack: trail.index > 0,
    canForward: trail.index < trail.paths.length - 1,
    real: trail.real,
    settle,
    leave,
  }
}
