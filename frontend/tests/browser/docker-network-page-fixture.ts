import type { Page, WebSocketRoute } from "@playwright/test"
import {
  CTS,
  EVENTS,
  NETS,
  mockNetworks,
  networkDetail,
  user,
  type NetworkMocks,
} from "./docker-networks-fixture"

/**
 * The server behind a network's own page: `docker-networks-fixture`'s host
 * (eleven networks, sixteen containers), with a network's inspect answered by
 * its name as well as its id, as the Engine resolves either, and each member's
 * other networks listed as the backend lists them.
 */

const fulfil = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
})

export const netId = (name: string) => NETS.find((n) => n.name === name)!.id
export const ctId = (name: string) => CTS.find((c) => c.name === name)!.id

/** A network's inspect as the backend writes it: its members with the other networks each is on. */
export function inspectOf(key: string) {
  const net = NETS.find((n) => n.name === key || n.id === key)
  if (!net) return undefined
  const detail = networkDetail(net)
  return {
    ...detail,
    members: detail.members.map((member) => ({
      ...member,
      networks: Object.keys(CTS.find((c) => c.id === member.id)!.on)
        .filter((name) => name !== net.name)
        .sort(),
    })),
  }
}

export const readOnly = {
  ...user,
  capabilities: ["read"],
  user: { ...user.user, role: "readonly" },
}

type Event = { type?: string; name?: string; id?: string }

/** Whether an event answers `?network=`, as the backend's filter reads it: by id, twelve characters of one, or name. */
function aboutNetwork(event: Event, key: string) {
  if (event.type !== "network") return false
  const byId = event.id === key || (key.length >= 12 && (event.id ?? "").startsWith(key))
  return byId || event.name === key
}

export type NetworkPageMocks = NetworkMocks & {
  /** Sends events down every open events stream that asks for their network, as the daemon would. */
  emit: (...events: object[]) => void
}

export async function mockNetworkPage(
  page: Page,
  options: Parameters<typeof mockNetworks>[1] & {
    session?: object
    /** Replaces a network's inspect, by its name. */
    inspect?: Record<string, object>
    /** Holds `GET /docker/events` until this settles, for a page read mid-flight. */
    eventsHeld?: Promise<void>
  } = {},
): Promise<NetworkPageMocks> {
  const mocks = await mockNetworks(page, options)
  const events = (options.events ?? EVENTS) as Event[]
  // A network's page asks for its own events, which the host's fixture
  // answers with every network's; these answer by the network, as the
  // backend does, on the feed and on its stream.
  const streams: { socket: WebSocketRoute; network: string | null }[] = []
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, (socket) => {
    const network = new URL(socket.url()).searchParams.get("network")
    streams.push({ socket, network })
    const past = network ? events.filter((event) => aboutNetwork(event, network)) : events
    socket.send(JSON.stringify({ type: "events", data: past }))
  })
  await page.route(/\/api\/v1\/docker\/events(\?.*)?$/, async (route) => {
    const network = new URL(route.request().url()).searchParams.get("network")
    if (!network) return route.fallback()
    if (options.eventsHeld) await options.eventsHeld
    return route.fulfill(
      fulfil({
        listening: true,
        since: new Date(Date.now() - 41 * 24 * 3600_000).toISOString(),
        buffered: events.length,
        events: events.filter((event) => aboutNetwork(event, network)),
      }),
    )
  })
  if (options.session) {
    await page.route("**/api/v1/auth/session", (route) => route.fulfill(fulfil(options.session)))
  }
  await page.route(/\/api\/v1\/docker\/networks\/[^/?]+$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!)
    if (key === "prune" || key === "drivers") return route.fallback()
    const detail = inspectOf(key)
    if (!detail) {
      return route.fulfill(
        fulfil({ error: { code: "not_found", message: `network ${key} not found` } }, 404),
      )
    }
    return route.fulfill(fulfil(options.inspect?.[detail.name] ?? detail))
  })
  return {
    ...mocks,
    emit: (...sent) => {
      for (const { socket, network } of streams) {
        const kept = (sent as Event[]).filter((event) => !network || aboutNetwork(event, network))
        if (kept.length === 0) continue
        try {
          socket.send(JSON.stringify({ type: "events", data: kept }))
        } catch {
          // A stream the page has closed since.
        }
      }
    },
  }
}
