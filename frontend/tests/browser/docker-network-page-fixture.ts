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
  return mocks
}
