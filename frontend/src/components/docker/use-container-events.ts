"use client"

import { get } from "@/lib/api"
import type { DockerEventFeed } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"

/**
 * A container's own event feed (`GET /docker/events?container=…`), as its
 * page reads it: the identity line for a kill for memory, the Overview's
 * Recent and Usage's exits. One keyed request every thirty seconds however
 * many of them are on screen, where each asked for the same two hundred
 * events on its own timer. Nothing is asked until the id is known.
 */
export function useContainerEvents(id: string | undefined) {
  return usePoll<DockerEventFeed>(
    (signal) => get<DockerEventFeed>("/docker/events", { container: id!, limit: 200 }, signal),
    30_000,
    [id],
    {
      enabled: Boolean(id),
      key: id ? `/docker/events?container=${encodeURIComponent(id)}&limit=200` : undefined,
    },
  )
}
