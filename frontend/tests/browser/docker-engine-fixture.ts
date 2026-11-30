import type { Page } from "@playwright/test"
import { DOCKER_EVENTS, mockDockerHost, type DockerHost } from "./docker-fixture"

/**
 * The host's events, with the worker's kill for memory noted where Docker
 * notes it: a moment before the exit it caused. `docker-fixture` puts the two
 * two seconds apart, which the overview's Activity reads as one and the
 * Containers table as a stop — and the overview's verdict opens that table.
 */
export const ENGINE_EVENTS = DOCKER_EVENTS.map((event, index, all) =>
  event.action === "oom"
    ? { ...event, time: new Date(Date.parse(all[index - 1].time) - 300).toISOString() }
    : event,
)

/** `mockDockerHost` with the events the overview reads, the kill for memory where Docker puts it. */
export async function mockDockerEngine(page: Page, host: DockerHost = {}) {
  return mockDockerHost(page, { ...host, events: host.events ?? ENGINE_EVENTS })
}
