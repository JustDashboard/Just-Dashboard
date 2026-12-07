"use client"

import { useCallback } from "react"
import { del, get, post } from "@/lib/api"
import type { TailnetShare, TailnetShares } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"

/**
 * The container ports shared on the tailnet (`/docker/tailnet-shares`).
 *
 * Every port tag on a page reads it, so it is one shared poll under one key:
 * a table of forty containers asks once. A share follows its container on the
 * server, which a minute's cadence is enough to show; a change made here
 * refreshes at once.
 */

const KEY = "/docker/tailnet-shares"
const POLL = 60_000

export function useTailnetShares({ enabled = true }: { enabled?: boolean } = {}) {
  const read = useCallback((signal: AbortSignal) => get<TailnetShares>(KEY, undefined, signal), [])
  const poll = usePoll(read, POLL, [], { enabled, key: KEY })
  const { refresh } = poll

  const share = useCallback(
    async (containerId: string, hostPort: number) => {
      try {
        return await post<TailnetShare>(KEY, { containerId, hostPort })
      } finally {
        refresh()
      }
    },
    [refresh],
  )

  const unshare = useCallback(
    async (id: number) => {
      try {
        await del(`${KEY}/${id}`)
      } finally {
        refresh()
      }
    },
    [refresh],
  )

  return { ...poll, share, unshare }
}

/** The share of one loopback publication, by the container that holds it now and its port. */
export function shareOf(
  shares: TailnetShare[] | undefined,
  containerId: string | undefined,
  hostPort: number | undefined,
): TailnetShare | undefined {
  if (!shares || !containerId || !hostPort) return undefined
  return shares.find((s) => s.containerId === containerId && s.upstreamPort === hostPort)
}

/**
 * Whether this page was opened on the server itself — directly, or through an
 * SSH tunnel to its loopback — where a link to 127.0.0.1 reaches the port.
 */
export function onThisServer(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "")
  return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)
}
