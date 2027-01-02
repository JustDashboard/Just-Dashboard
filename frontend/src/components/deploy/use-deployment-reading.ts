"use client"

import { useState } from "react"
import { usePoll } from "@/hooks/use-poll"
import { isRecalling } from "@/lib/recall"
import { get } from "@/lib/api"

/**
 * The page keeps the last successful summary and operations while refreshing.
 * Rollback needs the latest request to have succeeded, even on a refresh of
 * the same resource, which usePoll does not report as loading.
 */
export function useDeploymentReading<T>(
  path: string,
  environment: number | null | undefined,
  intervalMs: number,
  {
    enabled,
    liveReleaseId,
    log,
    remember = true,
  }: { remember?: boolean; enabled: boolean; liveReleaseId?: number; log?: false },
) {
  const [latest, setLatest] = useState<symbol>()
  const poll = usePoll(
    async (signal) => {
      const request = Symbol()
      if (!isRecalling(signal)) setLatest(request)
      const data = await get<T>(path, { environment: environment ?? undefined, log }, signal)
      return { request, data }
    },
    intervalMs,
    [path, environment, liveReleaseId, enabled, log, remember],
    { enabled, remember },
  )
  const data = poll.data?.data
  const confirmed =
    enabled && !poll.error && !poll.loading && latest !== undefined && poll.data?.request === latest
      ? data
      : undefined
  return { data, confirmed, error: poll.error, loading: poll.loading, refresh: poll.refresh }
}
