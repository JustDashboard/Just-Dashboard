"use client"

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react"
import { get } from "@/lib/api"
import type { HostInfo, Snapshot } from "@/lib/types"
import {
  flush,
  getServerState,
  getState,
  pushSnapshot,
  reader,
  seed,
  setConnection,
  setError,
  setHost,
  subscribe,
  type MetricsState,
} from "@/lib/metrics/store"
import { useSocket, type Envelope } from "@/hooks/use-socket"

/** Reads the live metrics store. Re-renders only on a new frame. */
export function useMetrics(): MetricsState {
  return useSyncExternalStore(subscribe, getState, getServerState)
}

/**
 * One value out of the live metrics store, for a component that draws one
 * reading and not the frame: it re-renders when `same` says the value changed,
 * not every two seconds. `select` and `same` are part of the subscription, so
 * give it functions that keep their identity (a module's own, or `useCallback`).
 */
export function useMetricsValue<T>(
  select: (state: MetricsState) => T,
  same?: (a: T, b: T) => boolean,
): T {
  const read = useMemo(() => reader(select, same), [select, same])
  const onServer = useMemo(() => reader(select, same, getServerState), [select, same])
  return useSyncExternalStore(subscribe, read, onServer)
}

/**
 * This server's description (`HostInfo`: its name, platform, kernel), for a page that names or
 * draws the server rather than its live numbers. It re-renders when the stream reads the host again,
 * not on every frame as `useMetrics()` does: a page that took `host` out of the whole state used to
 * redraw every two seconds for a value that had not changed.
 */
export function useHost(): HostInfo | undefined {
  return useMetricsValue(selectHost)
}

function selectHost(state: MetricsState): HostInfo | undefined {
  return state.host
}

/**
 * This server's host name, as the dashboard reads it for its own pages (`/system/host`, the
 * Overview's title): `undefined` until the shell's metrics stream has it, `null` once its first
 * read failed with nothing to show. It re-renders on a new name, not on every frame.
 *
 * It is this server's own word for itself, which is why the shell names the server with it rather
 * than with the name a hub lists it under: that one is the hub's text (hub-link-protocol §8.10).
 */
export function useHostName(): string | null | undefined {
  return useSyncExternalStore(subscribe, hostNameSnapshot, noHostName)
}

function hostNameSnapshot(): string | null | undefined {
  const { host, error } = getState()
  return host?.hostname?.trim() || (error ? null : undefined)
}

function noHostName(): undefined {
  return undefined
}

/**
 * Runs the metrics stream for as long as it is mounted.
 *
 * Mounted once in the dashboard shell rather than on the Overview page, which
 * is the whole point: the history keeps filling while you are reading logs or
 * in a shell, so the chart you come back to covers the time you were away
 * instead of starting from nothing. It renders nothing, and its own state
 * changes only when the socket opens or closes.
 */
export function MetricsStream() {
  useMetricsStream()
  return null
}

function useMetricsStream() {
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "host") {
      setHost(envelope.data as HostInfo)
      return
    }
    if (envelope.type === "metrics") pushSnapshot(envelope.data as Snapshot)
  }, [])

  const { state } = useSocket("/system/stream", { onMessage, query: { interval: 2000 } })

  useEffect(() => {
    setConnection(state)
  }, [state])

  // pagehide rather than beforeunload: it is the one that fires for a tab
  // going into the back/forward cache, which beforeunload does not.
  useEffect(() => {
    window.addEventListener("pagehide", flush)
    return () => window.removeEventListener("pagehide", flush)
  }, [])

  // The socket carries everything once connected; this single fetch only
  // avoids an empty screen during the handshake, and is skipped entirely when
  // the store already holds a snapshot from earlier in the session.
  useEffect(() => {
    if (getState().snapshot) return
    let cancelled = false
    // A page naming the host can use its answer while the first sample is pending,
    // even if sampling fails. A newer identity from the socket always wins.
    const identity = get<HostInfo>("/system/host").then((host) => {
      if (!cancelled && !getState().host) setHost(host)
      return host
    })
    Promise.all([identity, get<Snapshot>("/system/metrics")])
      .then(([host, snapshot]) => {
        if (cancelled) return
        seed(host, snapshot)
        setError(undefined)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])
}
