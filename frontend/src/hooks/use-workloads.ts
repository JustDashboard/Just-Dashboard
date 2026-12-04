"use client"

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import { get } from "@/lib/api"
import { usePoll } from "@/hooks/use-poll"
import {
  getCrosshair,
  pinCrosshair,
  subscribeCrosshair,
  unpinCrosshair,
} from "@/lib/metrics/crosshair"
import type { WorkloadMeasure, WorkloadMoments, WorkloadSeries } from "@/lib/types"

/** A window of the workload history: a range back from now, or a fixed span. */
export type WorkloadWindow =
  | { range: string; points: number; refreshMs: number }
  | { from: number; to: number; points: number }

/**
 * The heaviest workloads over a window by one measure (`GET
 * /system/metrics/workloads`). With recording off the answer says so
 * (`recording: false`) rather than failing.
 */
export function useWorkloadHistory(
  win: WorkloadWindow | null,
  measure: WorkloadMeasure,
  limit = 5,
) {
  const params = win
    ? {
        by: measure,
        limit,
        points: win.points,
        ...("range" in win
          ? { range: win.range }
          : { from: Math.floor(win.from / 1000), to: Math.floor(win.to / 1000) }),
      }
    : null
  const signature = params ? JSON.stringify(params) : ""
  const fetcher = useCallback(
    (signal: AbortSignal) =>
      params
        ? get<WorkloadSeries>("/system/metrics/workloads", params, signal).then(series)
        : Promise.resolve(undefined),
    // Compared by value, as the metrics history's reads are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  )
  return usePoll<WorkloadSeries | undefined>(
    fetcher,
    win && "refreshMs" in win ? win.refreshMs : 0,
    [signature],
  )
}

/**
 * The recorded workloads at each of several moments, in one read (`GET
 * /system/metrics/workloads/at`). Nothing is asked for an empty list.
 */
export function useWorkloadMoments(instants: number[], measure: WorkloadMeasure) {
  const at = instants.map((ts) => Math.floor(ts / 1000)).join(",")
  const fetcher = useCallback(
    (signal: AbortSignal) =>
      at
        ? get<WorkloadMoments>("/system/metrics/workloads/at", { at, by: measure }, signal).then(
            moments,
          )
        : Promise.resolve(undefined),
    [at, measure],
  )
  return usePoll<WorkloadMoments | undefined>(fetcher, 0, [at, measure])
}

// An answer without its list (a server from before the recorder, a proxy's
// page) reads as nothing recorded rather than breaking the picture.
function series(read: WorkloadSeries): WorkloadSeries {
  return Array.isArray(read?.workloads) ? read : { ...read, recording: false, workloads: [] }
}
function moments(read: WorkloadMoments): WorkloadMoments {
  return Array.isArray(read?.moments) ? read : { ...read, recording: false, moments: [] }
}

const pinnedTs = () => {
  const c = getCrosshair()
  return c.pinned ? c.ts : null
}
const noPin = () => null

/**
 * The instant pinned on the page's chart, kept in the address as `?at=` (unix
 * seconds) so a moment somebody found is a link. A pin in the address on
 * arrival is pinned once; the page releases it when it goes.
 *
 * The address is written only when the pin changes, never on the way out: a
 * history write while a navigation is pending cancels it.
 */
export function usePinnedInstant(): number | null {
  const pinned = useSyncExternalStore(subscribeCrosshair, pinnedTs, noPin)
  // The first render's answer is the store's before the address was read, so
  // it is not written back: that would drop the `?at=` about to be pinned.
  const first = useRef(true)
  useEffect(() => {
    const at = Number(new URLSearchParams(globalThis.location.search).get("at"))
    if (Number.isFinite(at) && at > 0) pinCrosshair(at * 1000)
    return () => unpinCrosshair()
  }, [])
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const url = new URL(globalThis.location.href)
    if (pinned === null) url.searchParams.delete("at")
    else url.searchParams.set("at", String(Math.floor(pinned / 1000)))
    if (url.href !== globalThis.location.href) {
      globalThis.history.replaceState(globalThis.history.state, "", url)
    }
  }, [pinned])
  return pinned
}
