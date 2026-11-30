import type { Page } from "@playwright/test"
import { DOCKER_EVENTS, mockDockerHost, type DockerHost } from "./docker-fixture"

/**
 * The host's events, with the worker's kill for memory noted where Docker
 * notes it: a moment before the exit it caused. `docker-fixture` puts the two
 * two seconds apart, which the overview's Activity reads as one and the
 * Containers table as a stop — and the overview's verdict opens that table.
 *
 * Its death before that, a 137 too, was the kernel's as well, so an OOM kill
 * stands beside it: a 137 alone is `docker stop`'s SIGKILL, which Activity
 * reads as a stop. So the worker's line says it crashed twice in the hour.
 */
export const ENGINE_EVENTS = DOCKER_EVENTS.flatMap((event, index, all) => {
  if (event.action === "oom") {
    return [{ ...event, time: new Date(Date.parse(all[index - 1].time) - 300).toISOString() }]
  }
  if (event.action === "die" && event.name === "shop-worker" && index > 0) {
    const oom = { ...all[1], time: new Date(Date.parse(event.time) - 300).toISOString() }
    return [event, oom]
  }
  return [event]
})

/**
 * `mockDockerHost` with the events the overview reads, the kill for memory
 * where Docker puts it, and the containers feed beating every two seconds as
 * the backend's does: the overview reads a silent feed as stopped.
 */
export async function mockDockerEngine(page: Page, host: DockerHost = {}) {
  return mockDockerHost(page, {
    ...host,
    events: host.events ?? ENGINE_EVENTS,
    beat: host.beat ?? 2_000,
  })
}
