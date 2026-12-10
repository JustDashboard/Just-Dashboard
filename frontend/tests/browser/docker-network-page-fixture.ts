import type { Page } from "@playwright/test"
import {
  CTS,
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

export async function mockNetworkPage(
  page: Page,
  options: Parameters<typeof mockNetworks>[1] & {
    session?: object
    /** Replaces a network's inspect, by its name. */
    inspect?: Record<string, object>
  } = {},
): Promise<NetworkMocks> {
  const mocks = await mockNetworks(page, options)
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
  return mocks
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
