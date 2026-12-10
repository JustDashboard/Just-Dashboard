import { describe, expect, test } from "bun:test"
import { maskComposeLines } from "./container-settings"
import { networkExcerpt, readNetworkSettings } from "./network-settings"

const ID = "4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e6f4d5e"

/** A network's inspect as Engine 29 writes it, with what a spec changes over it. */
const inspect = (over = {}) => ({
  Name: "shop_default",
  Id: ID,
  Created: "2026-11-28T10:00:00Z",
  Scope: "local",
  Driver: "bridge",
  EnableIPv4: true,
  EnableIPv6: false,
  IPAM: {
    Driver: "default",
    Options: null,
    Config: [{ Subnet: "172.18.0.0/16", Gateway: "172.18.0.1" }],
  },
  Internal: false,
  Attachable: false,
  Ingress: false,
  ConfigFrom: { Network: "" },
  ConfigOnly: false,
  Containers: {},
  Options: {},
  Labels: {},
  ...over,
})

const said = (facts) => facts.map((fact) => [fact.label, fact.value])

describe("readNetworkSettings", () => {
  test("the default bridge says its pool and nothing else", () => {
    const read = readNetworkSettings(
      inspect({
        Name: "bridge",
        Options: {
          "com.docker.network.bridge.default_bridge": "true",
          "com.docker.network.bridge.enable_icc": "true",
          "com.docker.network.bridge.enable_ip_masquerade": "true",
          "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0",
          "com.docker.network.bridge.name": "docker0",
          "com.docker.network.driver.mtu": "1500",
        },
        IPAM: {
          Driver: "default",
          Options: null,
          Config: [{ Subnet: "172.17.0.0/16", Gateway: "172.17.0.1" }],
        },
      }),
    )
    expect(said(read.addresses)).toEqual([
      ["Subnet", "172.17.0.0/16"],
      ["Gateway", "172.17.0.1"],
    ])
    expect(read.behaviour).toEqual([])
    expect(read.options).toEqual([])
    expect(read.labels).toEqual([])
  })

  test("a user bridge says each option that is not the default, in words", () => {
    const read = readNetworkSettings(
      inspect({
        Options: {
          "com.docker.network.bridge.name": "br-shop",
          "com.docker.network.driver.mtu": "1450",
          "com.docker.network.bridge.enable_icc": "false",
          "com.docker.network.bridge.enable_ip_masquerade": "false",
          "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1",
          "com.docker.network.bridge.gateway_mode_ipv4": "routed",
          "com.docker.network.bridge.gateway_mode_ipv6": "isolated",
          "com.docker.network.bridge.inhibit_ipv4": "true",
          "com.docker.network.container_iface_prefix": "shop",
          "com.docker.network.enable_ipv6": "false",
          "com.example.plugin.zone": "eu-1",
        },
      }),
    )
    expect(said(read.options)).toEqual([
      ["Device", "br-shop"],
      ["MTU", "1450"],
      ["Between members", "Blocked"],
      ["NAT", "Off"],
      ["Ports published on", "127.0.0.1"],
      ["IPv4 gateway mode", "Routed, no NAT"],
      ["IPv6 gateway mode", "Isolated, no gateway"],
      ["Bridge address", "None on the host"],
      ["Interface prefix", "shop"],
      ["com.example.plugin.zone", "eu-1"],
    ])
    // An unknown option is drawn as it is written.
    expect(read.options.at(-1)).toMatchObject({ rawLabel: true, mono: true })
    // Each that only restates the reasoning keeps it for its tooltip.
    expect(read.options.find((fact) => fact.label === "Between members").hint).toMatch(
      /cannot reach each other/,
    )
  })

  test("a user bridge's own device, Docker's defaults and the two switches say nothing", () => {
    const read = readNetworkSettings(
      inspect({
        Options: {
          "com.docker.network.bridge.name": `br-${ID.slice(0, 12)}`,
          "com.docker.network.driver.mtu": "1500",
          "com.docker.network.bridge.enable_icc": "true",
          "com.docker.network.bridge.enable_ip_masquerade": "true",
          "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0",
          "com.docker.network.bridge.gateway_mode_ipv4": "nat",
          "com.docker.network.enable_ipv4": "true",
        },
      }),
    )
    expect(read.options).toEqual([])
  })

  test("a macvlan says its driver and the interface it rides on", () => {
    const read = readNetworkSettings(
      inspect({
        Name: "lan",
        Driver: "macvlan",
        Options: { parent: "enp3s0", macvlan_mode: "bridge" },
        IPAM: {
          Driver: "default",
          Config: [
            {
              Subnet: "192.0.2.0/24",
              Gateway: "192.0.2.1",
              IPRange: "192.0.2.192/27",
              AuxiliaryAddresses: { router: "192.0.2.2" },
            },
          ],
        },
      }),
    )
    expect(said(read.behaviour)).toEqual([["Driver", "macvlan"]])
    expect(said(read.options)).toEqual([["Parent", "enp3s0"]])
    expect(said(read.addresses)).toEqual([
      ["Subnet", "192.0.2.0/24"],
      ["Gateway", "192.0.2.1"],
      ["Range", "192.0.2.192/27"],
      ["Reserved", "router 192.0.2.2"],
    ])
    const vepa = readNetworkSettings(
      inspect({ Driver: "macvlan", Options: { parent: "eth0", macvlan_mode: "vepa" } }),
    )
    expect(said(vepa.options)).toEqual([
      ["Parent", "eth0"],
      ["Mode", "vepa"],
    ])
    const ipvlan = readNetworkSettings(
      inspect({
        Driver: "ipvlan",
        Options: { parent: "eth0", ipvlan_mode: "l3", ipvlan_flag: "private" },
      }),
    )
    expect(said(ipvlan.options)).toEqual([
      ["Parent", "eth0"],
      ["Mode", "L3"],
      ["Flag", "private"],
    ])
  })

  test("an internal network says it reaches no internet", () => {
    const read = readNetworkSettings(inspect({ Internal: true }))
    expect(said(read.behaviour)).toEqual([["Internet", "None (internal)"]])
  })

  test("an IPv6 network says each family's pool, numbered only within a family of several", () => {
    const read = readNetworkSettings(
      inspect({
        EnableIPv6: true,
        IPAM: {
          Driver: "default",
          Config: [
            { Subnet: "fd00:dead:beef::/48", Gateway: "fd00:dead:beef::1" },
            { Subnet: "172.21.0.0/16", Gateway: "172.21.0.1" },
            { Subnet: "172.31.0.0/16" },
          ],
        },
      }),
    )
    expect(said(read.addresses)).toEqual([
      ["Subnet 1", "172.21.0.0/16"],
      ["Gateway 1", "172.21.0.1"],
      ["Subnet 2", "172.31.0.0/16"],
      ["IPv6 subnet", "fd00:dead:beef::/48"],
      ["IPv6 gateway", "fd00:dead:beef::1"],
    ])
    // On with no pool of its own to say so, and IPv4 turned off (Engine 28).
    const bare = readNetworkSettings(
      inspect({ EnableIPv6: true, EnableIPv4: false, IPAM: { Driver: "default", Config: [] } }),
    )
    expect(said(bare.addresses)).toEqual([
      ["IPv6", "On"],
      ["IPv4", "Off"],
    ])
  })

  test("the address driver and its options when not Docker's own", () => {
    const read = readNetworkSettings(
      inspect({ IPAM: { Driver: "infoblox", Options: { view: "default" }, Config: [] } }),
    )
    expect(said(read.addresses)).toEqual([
      ["IPAM driver", "infoblox"],
      ["IPAM options", "view=default"],
    ])
  })

  test("the host and none networks, a swarm overlay and a config-only template", () => {
    const host = readNetworkSettings(
      inspect({ Name: "host", Driver: "host", IPAM: { Driver: "default", Config: [] } }),
    )
    expect(host.addresses).toEqual([])
    expect(said(host.behaviour)).toEqual([["Driver", "host"]])
    expect(said(readNetworkSettings(inspect({ Driver: "null" })).behaviour)).toEqual([
      ["Driver", "none"],
    ])
    const overlay = readNetworkSettings(
      inspect({
        Driver: "overlay",
        Scope: "swarm",
        Ingress: true,
        Options: { "com.docker.network.driver.overlay.vxlanid_list": "4097", encrypted: "" },
      }),
    )
    expect(said(overlay.behaviour)).toEqual([
      ["Driver", "overlay"],
      ["Scope", "swarm"],
      ["Attachable", "Swarm services only"],
      ["Ingress", "The swarm's routing mesh"],
    ])
    expect(said(overlay.options)).toEqual([
      ["VXLAN ids", "4097"],
      ["Encrypted", "Yes"],
    ])
    const template = readNetworkSettings(inspect({ ConfigOnly: true }))
    expect(said(template.behaviour)).toEqual([["Config only", "A template"]])
    const made = readNetworkSettings(
      inspect({ Driver: "macvlan", ConfigFrom: { Network: "lan-config" } }),
    )
    expect(said(made.behaviour)).toEqual([
      ["Driver", "macvlan"],
      ["Settings from", "lan-config"],
    ])
  })

  test("labels are the operator's own: Compose's and this dashboard's are left to Inspect", () => {
    const read = readNetworkSettings(
      inspect({
        Labels: {
          "com.docker.compose.project": "shop",
          "com.docker.compose.network": "default",
          "io.just-dashboard.managed": "true",
          team: "payments",
          "com.example.owner": "ops",
        },
      }),
    )
    expect(read.labels).toEqual([
      ["com.example.owner", "ops"],
      ["team", "payments"],
    ])
  })

  test("a document missing every field reads as nothing to say", () => {
    expect(readNetworkSettings({})).toEqual({
      addresses: [],
      behaviour: [],
      options: [],
      labels: [],
    })
  })
})

const COMPOSE = `services:
  web:
    image: nginx:alpine
    networks: [front, back]

networks:
  front:
    driver: bridge
    driver_opts:
      com.docker.network.driver.mtu: "1450"
    labels:
      vault.token: s3cret-label
  # the database's own
  back:
    internal: true
    name: shop-back
  proxy:
    external: true
    name: "traefik_proxy"  # made by the proxy stack
  legacy:
    external:
      name: old_net
  flow: { external: true }

volumes:
  data: {}
`

describe("networkExcerpt", () => {
  test("a network's block by its compose key, at the file's line numbers", () => {
    const front = networkExcerpt(COMPOSE, "front")
    expect(front).toEqual({
      lines: [
        "  front:",
        "    driver: bridge",
        "    driver_opts:",
        '      com.docker.network.driver.mtu: "1450"',
        "    labels:",
        "      vault.token: s3cret-label",
      ],
      start: 7,
      external: false,
    })
    // The comment before the next block belongs to neither: it ends where the values end.
    expect(networkExcerpt(COMPOSE, "back")).toEqual({
      lines: ["  back:", "    internal: true", "    name: shop-back"],
      start: 14,
      external: false,
    })
  })

  test("a network made under another name is found by the name inside its block", () => {
    expect(networkExcerpt(COMPOSE, "shop-back", "shop-back")?.start).toBe(14)
    expect(networkExcerpt(COMPOSE, "nope", "nope")).toBeUndefined()
  })

  test("a network declared external says so, in each way compose writes it", () => {
    const proxy = networkExcerpt(COMPOSE, "traefik_proxy", "traefik_proxy")
    expect(proxy).toMatchObject({ start: 17, external: true })
    expect(proxy.lines).toHaveLength(3)
    expect(networkExcerpt(COMPOSE, "legacy")).toMatchObject({ external: true, start: 20 })
    expect(networkExcerpt(COMPOSE, "flow")).toEqual({
      lines: ["  flow: { external: true }"],
      start: 23,
      external: true,
    })
  })

  test("compose's implicit default network, never written, has no block", () => {
    expect(networkExcerpt(COMPOSE, "default")).toBeUndefined()
    expect(networkExcerpt("services:\n  web:\n    image: nginx\n", "default")).toBeUndefined()
    // Written, it is a block like any other.
    const written =
      "services:\n  web:\n    image: nginx\nnetworks:\n  default:\n    name: shop_net\n"
    expect(networkExcerpt(written, "default")).toEqual({
      lines: ["  default:", "    name: shop_net"],
      start: 5,
      external: false,
    })
  })

  test("a service's own networks list is not the file's networks", () => {
    expect(
      networkExcerpt("services:\n  web:\n    networks:\n      front: {}\n", "front"),
    ).toBeUndefined()
  })

  test("its lines mask as a service's do", () => {
    const front = networkExcerpt(COMPOSE, "front")
    const masked = maskComposeLines(front.lines)
    expect(masked.masked).toBe(1)
    expect(masked.lines.join("\n")).not.toContain("s3cret-label")
    expect(masked.lines[3]).toBe('      com.docker.network.driver.mtu: "1450"')
  })

  test("a long file and a long line cost their length", () => {
    const many = Array.from({ length: 20000 }, (_, i) => `  net${i}:\n    driver: bridge`).join(
      "\n",
    )
    const long = `networks:\n${many}\n  last:\n    name: ${" ".repeat(200000)}x\n    external: ${"{ ".repeat(50000)}\n`
    const began = performance.now()
    expect(networkExcerpt(long, "nope", "nope")).toBeUndefined()
    expect(networkExcerpt(long, "last")?.external).toBe(true)
    expect(networkExcerpt(`networks:\n  x: ${": {".repeat(100000)}\n`, "x")?.external).toBe(false)
    expect(performance.now() - began).toBeLessThan(1500)
  })
})
