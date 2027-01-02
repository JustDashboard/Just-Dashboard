"use client"

import { useMemo } from "react"
import { useReadSession } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { recall } from "@/lib/recall"

/** Draw the last window at once, but even a just-landed answer cannot enable a new decision. */
export function useReleaseWindow<T>(base: string, interval: number, enabled = true) {
  const session = useReadSession()
  const seed = useMemo(
    () =>
      enabled && !session.aborted
        ? recall((signal) => get<T>(base, undefined, signal), [base, interval]).data
        : undefined,
    [base, interval, enabled, session],
  )
  const read = usePoll(
    (signal) => get<T>(base, undefined, signal),
    interval,
    [base, interval, enabled],
    { enabled, seed, remember: false },
  )
  return {
    data: read.data,
    ready: enabled && !read.loading && !read.error,
    refresh: read.refresh,
  }
}
