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

/** The default bridge's own options, as the Engine writes them: every one Docker's default. */
const BRIDGE_OPTIONS = {
  "com.docker.network.bridge.default_bridge": "true",
  "com.docker.network.bridge.enable_icc": "true",
  "com.docker.network.bridge.enable_ip_masquerade": "true",
  "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0",
  "com.docker.network.bridge.name": "docker0",
  "com.docker.network.driver.mtu": "1500",
}

/**
 * A network's inspect document as the Engine writes it
 * (`GET /docker/networks/{id}/raw`), from the same host: its pools with
 * their gateways, its members by id, its options and labels.
 */
export function rawOf(key: string): Record<string, unknown> | undefined {
  const net = NETS.find((n) => n.name === key || n.id === key)
  if (!net) return undefined
  const detail = networkDetail(net)
  const v6 = (subnet: string) => subnet.includes(":")
  return {
    Name: net.name,
    Id: net.id,
    Created: detail.created,
    Scope: "local",
    Driver: detail.driver,
    EnableIPv4: true,
    EnableIPv6: detail.ipv6,
    IPAM: {
      Driver: "default",
      Options: null,
      Config: (net.subnets ?? []).map((subnet) => ({
        Subnet: subnet,
        Gateway: v6(subnet) ? subnet.replace(/::\/\d+$/, "::1") : net.gateway,
      })),
    },
    Internal: detail.internal,
    Attachable: detail.attachable,
    Ingress: false,
    ConfigFrom: { Network: "" },
    ConfigOnly: false,
    Containers: Object.fromEntries(
      detail.members
        .filter((member) => member.ipv4)
        .map((member) => [
          member.id,
          {
            Name: member.name,
            EndpointID: member.id.split("").reverse().join(""),
            MacAddress: member.mac ?? "",
            IPv4Address: member.ipv4 ?? "",
            IPv6Address: member.ipv6 ?? "",
          },
        ]),
    ),
    Options: net.name === "bridge" ? BRIDGE_OPTIONS : (net.options ?? {}),
    Labels: net.labels ?? {},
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
    /** Replaces a network's raw inspect document, by its name. */
    raw?: Record<string, object>
    /** A compose project's file, by the project's name; any other project has none. */
    stackConfig?: Record<string, { path: string; content: string }>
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
  await page.route(/\/api\/v1\/docker\/networks\/[^/?]+\/raw$/, (route) => {
    const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2)!)
    const raw = rawOf(key)
    if (!raw) {
      return route.fulfill(
        fulfil({ error: { code: "not_found", message: "Docker does not have that object." } }, 404),
      )
    }
    return route.fulfill(fulfil(options.raw?.[raw.Name as string] ?? raw))
  })
  await page.route(/\/api\/v1\/docker\/stacks\/[^/?]+\/config$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const project = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2)!)
    const file = options.stackConfig?.[project]
    return file
      ? route.fulfill(fulfil({ ...file, revision: "r1" }))
      : route.fulfill(fulfil({ error: { code: "not_found", message: "Not found" } }, 404))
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

type Inspect = NonNullable<ReturnType<typeof inspectOf>>
type Member = Inspect["members"][number] & {
  dnsNames?: string[]
  unread?: boolean
  ingress?: boolean
  dashboard?: boolean
}

/**
 * A network's inspect with each member changed: for the Members view's
 * states (unread, the shared ingress, the dashboard's own) without a
 * fixture host of their own.
 */
export function inspectWith(
  name: string,
  change: (member: Member) => Partial<Member> | undefined,
  extra: Record<string, unknown> = {},
) {
  const detail = inspectOf(name)!
  return {
    ...detail,
    ...extra,
    members: detail.members.map((member) => ({ ...member, ...change(member) })),
  }
}

/**
 * The inspect as Docker 25 and later make it: each member's DNS names, its
 * name first, then its aliases and its short id, as the Engine says them.
 */
export function withDnsNames(name: string) {
  return inspectWith(name, (member) => ({
    dnsNames: [
      member.name,
      ...member.aliases.filter((alias) => alias !== member.name),
      member.id.slice(0, 12),
    ].filter((n, i, all) => all.indexOf(n) === i),
  }))
}

/**
 * A network with many members, as a busy default bridge has: enough rows
 * to scroll under the table's heading. None of them is a listed container.
 */
export function crowded(name: string, count: number) {
  const detail = inspectOf(name)!
  const members = Array.from({ length: count }, (_, i) => ({
    id: `${String(i).padStart(2, "0")}`.repeat(32),
    name: `job-${String(i + 1).padStart(2, "0")}`,
    ipv4: i % 7 === 3 ? undefined : `172.19.1.${i + 2}/16`,
    aliases: [`job-${String(i + 1).padStart(2, "0")}`],
    state: i % 7 === 3 ? "exited" : "running",
    networks: [],
  }))
  return {
    ...detail,
    containers: count,
    usedBy: members.map((m) => m.name),
    members,
  }
}
