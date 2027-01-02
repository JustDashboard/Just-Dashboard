"use client"

import { get } from "@/lib/api"
import type { GitHubConnection } from "@/lib/github-types"
import { usePoll } from "@/hooks/use-poll"
import { useReadAgain } from "@/components/github/repo/shared"

/** Use the same connection as the API call, even when a different account
 * is first in the list. */
export function useConnectedLogin(connection: number, round = 0) {
  const connections = usePoll(
    (signal) => get<GitHubConnection[]>("/github/connections", undefined, signal),
    0,
    [],
    { key: "/github/connections" },
  )
  useReadAgain(round, connections.refresh)
  if (connections.loading || connections.error) return undefined
  return connections.data?.find((c) => c.id === connection)?.login
}
