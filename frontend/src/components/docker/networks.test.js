import { describe, expect, test } from "bun:test"
import {
  addressPlan,
  answersTo,
  attachRefusal,
  endpointsByContainer,
  filterNetworks,
  findNetwork,
  hostCapacity,
  isDashboardOwn,
  isUnused,
  joinedNetworks,
  filterMembers,
  memberCount,
  memberNames,
  memberReadings,
  networkChanges,
  networkHref,
  networkHue,
  networkOrder,
  networkOwner,
  networkStanding,
  ownerLabel,
  parseV4,
  refusesAttach,
  removeRefusal,
  resolvesNames,
  shelfOf,
  wayOut,
} from "./networks"

const net = (over) => ({
  id: over.name,
  driver: "bridge",
  scope: "local",
  internal: false,
  attachable: false,
  ipv6: false,
  created: "",
  labels: {},
  subnets: [],
  containers: 0,
  usedBy: [],
  ...over,
})

describe("networkOwner", () => {
  test("names Docker's own three, a compose project, this dashboard and the rest", () => {
    expect(networkOwner(net({ name: "bridge" })).kind).toBe("docker")
    expect(
      networkOwner(net({ name: "shop_default", labels: { "com.docker.compose.project": "shop" } })),
    ).toEqual({ kind: "compose", label: "compose · shop", project: "shop" })
    expect(
      networkOwner(
        net({
          name: "jd-e6-db",
          labels: {
            "io.just-dashboard.managed": "true",
            "io.just-dashboard.database-network": "X",
          },
        }),
      ),
    ).toEqual({ kind: "dashboard", label: "a deployment's database network" })
    expect(networkOwner(net({ name: "proxy" })).kind).toBe("standalone")
  })
})

test("the backend's reading of the owner wins over the labels, and a deployment is the dashboard's work", () => {
  const labelled = { "com.docker.compose.project": "shop" }
  expect(networkOwner(net({ name: "lab", labels: labelled, owner: { kind: "manual" } }))).toEqual({
    kind: "standalone",
    label: "standalone",
    project: undefined,
  })
  expect(
    networkOwner(
      net({ name: "jd-e7-db", owner: { kind: "database-link", deployment: "shop · production" } }),
    ),
  ).toMatchObject({ kind: "dashboard", label: "database link · shop · production" })
  expect(ownerLabel({ kind: "deployment" })).toBe("deployment · gone")
  expect(ownerLabel({ kind: "deployment", deployment: "blog · production" })).toBe(
    "deployment · blog · production",
  )
  expect(ownerLabel({ kind: "compose", project: "shop" })).toBe("compose · shop")
  expect(isDashboardOwn(net({ name: "x", owner: { kind: "dashboard" } }))).toBe(true)
  expect(isDashboardOwn(net({ name: "x", owner: { kind: "database-link" } }))).toBe(false)
})

test("a network whose members could not be read is never unused, nor ranked as unused", () => {
  const unread = net({ name: "lab", membersKnown: false })
  expect(isUnused(unread)).toBe(false)
  expect(isUnused(net({ name: "spare" }))).toBe(true)
  expect(isUnused(net({ name: "bridge" }))).toBe(false)
  const list = [net({ name: "spare" }), unread, net({ name: "alpha", usedBy: ["a"] })]
  expect(list.sort(networkOrder).map((n) => n.name)).toEqual(["alpha", "lab", "spare"])
})

test("Docker's own take slate and every other network keeps one lane hue", () => {
  expect(networkHue("bridge")).toBe("var(--tag-slate)")
  expect(networkHue("proxy")).toBe(networkHue("proxy"))
  expect(networkHue("proxy")).not.toMatch(/red|amber/)
})

test("networks in use come first, then the unused, then Docker's own", () => {
  const list = [
    net({ name: "none" }),
    net({ name: "zeta", usedBy: ["a"] }),
    net({ name: "old" }),
    net({ name: "alpha", usedBy: ["b"] }),
    net({ name: "bridge", usedBy: ["c"] }),
  ]
  expect(list.sort(networkOrder).map((n) => n.name)).toEqual([
    "alpha",
    "zeta",
    "old",
    "bridge",
    "none",
  ])
})

describe("parseV4", () => {
  test("reads a network as the range it spans, aligned to its prefix", () => {
    expect(parseV4("172.18.0.0/16")).toEqual({ start: 2886860800, end: 2886926335, bits: 16 })
    expect(parseV4("10.0.5.9/24")?.start).toBe(parseV4("10.0.5.0/24")?.start)
    expect(parseV4("fd00::/64")).toBeNull()
    expect(parseV4("300.1.1.1/8")).toBeNull()
  })

  test("a subnet's capacity leaves out the network, the broadcast and the gateway", () => {
    expect(hostCapacity("172.18.0.0/16")).toBe(65_533)
    expect(hostCapacity("10.0.5.0/24")).toBe(253)
    expect(hostCapacity("fd00::/64")).toBe(0)
  })
})

describe("addressPlan", () => {
  const taken = ["172.17.0.0/16", "172.18.0.0/16", "172.19.0.0/16", "172.20.0.0/16"]

  test("falls back to Docker's built-in pools: thirty-one networks", () => {
    const plan = addressPlan(
      { DefaultAddressPools: null },
      taken.map((cidr, i) => net({ name: `n${i}`, subnets: [cidr] })),
    )
    expect(plan.builtin).toBe(true)
    expect(plan.total).toBe(31)
    expect(plan.used).toBe(4)
    expect(plan.blocks).toHaveLength(31)
    expect(plan.blocks[0]).toEqual({ cidr: "172.17.0.0/16", network: "n0" })
    expect(plan.blocks[4]).toEqual({ cidr: "172.21.0.0/16", network: undefined })
    expect(plan.blocks[15].cidr).toBe("192.168.0.0/20")
    expect(plan.firstFree).toBe("172.21.0.0/16")
    expect(plan.pressure).toBe("ok")
  })

  test("a subnet picked inside a pool holds its block, and one outside every pool is listed apart", () => {
    const plan = addressPlan(undefined, [
      net({ name: "lan", subnets: ["192.168.1.0/24"] }),
      net({ name: "vpn", subnets: ["10.8.0.0/24", "fd00::/64"] }),
    ])
    expect(plan.blocks[15]).toEqual({ cidr: "192.168.0.0/20", network: "lan" })
    expect(plan.outside).toEqual([{ network: "vpn", cidr: "10.8.0.0/24" }])
  })

  test("reads a configured pool, drawing only its start when it is vast", () => {
    const plan = addressPlan({ DefaultAddressPools: [{ Base: "10.0.0.0/8", Size: 24 }] }, [
      net({ name: "a", subnets: ["10.0.0.0/24"] }),
      net({ name: "b", subnets: ["10.0.1.0/24"] }),
      net({ name: "c", subnets: ["10.0.3.0/24"] }),
    ])
    expect(plan.builtin).toBe(false)
    expect(plan.total).toBe(65_536)
    expect(plan.used).toBe(3)
    expect(plan.blocks).toHaveLength(32)
    expect(plan.firstFree).toBe("10.0.2.0/24")
  })

  test("says when the pool is nearly or wholly spent", () => {
    const pool = { DefaultAddressPools: [{ Base: "10.0.0.0/22", Size: 24 }] }
    const some = (n) =>
      Array.from({ length: n }, (_, i) => net({ name: `n${i}`, subnets: [`10.0.${i}.0/24`] }))
    expect(addressPlan(pool, some(3)).pressure).toBe("ok")
    expect(addressPlan(pool, some(4)).pressure).toBe("full")
    expect(addressPlan(pool, some(4)).firstFree).toBeUndefined()
    expect(
      addressPlan({ DefaultAddressPools: [{ Base: "10.0.0.0/21", Size: 24 }] }, some(7)).pressure,
    ).toBe("warning")
  })
})

describe("answersTo", () => {
  const container = { name: "shop-db-1", composeService: "db" }

  test("a compose service answers to its service and its own name", () => {
    expect(answersTo(container, net({ name: "shop_backend" }))).toEqual({
      names: ["db", "shop-db-1"],
    })
    expect(answersTo({ name: "caddy" }, net({ name: "proxy" }))).toEqual({ names: ["caddy"] })
  })

  test("the default bridge and the host network answer to no name, and say why", () => {
    expect(answersTo(container, net({ name: "bridge" }))).toEqual({
      names: [],
      why: "no names on the default bridge",
    })
    expect(answersTo(container, net({ name: "host", driver: "host" })).names).toEqual([])
  })
})

test("each container's networks come from the listing's endpoints, in the page's order", () => {
  const byContainer = endpointsByContainer([
    net({
      name: "zeta",
      usedBy: ["web"],
      endpoints: [{ container: "w", name: "web", ipv4: "172.19.0.2/16" }],
    }),
    net({
      name: "alpha",
      usedBy: ["web"],
      endpoints: [{ container: "w", name: "web", ipv4: "172.18.0.2/16" }],
    }),
  ])
  expect(byContainer.get("w")?.map((e) => e.network.name)).toEqual(["alpha", "zeta"])
})

describe("networkChanges", () => {
  const ev = (time, action, name, container) => ({
    time,
    type: "network",
    action,
    name,
    id: `${name}-id`,
    container,
    message: "",
    level: "info",
  })

  test("names who joined and left from the listing, newest first, once each", () => {
    const changes = networkChanges(
      [
        ev("2026-10-08T10:00:00Z", "create", "proxy"),
        ev("2026-10-08T10:05:00Z", "connect", "proxy", "c1"),
        ev("2026-10-08T10:05:00Z", "connect", "proxy", "c1"),
        ev("2026-10-08T10:09:00Z", "disconnect", "proxy", "gone"),
        { ...ev("2026-10-08T10:10:00Z", "start", "web"), type: "container" },
      ],
      [{ id: "c1", name: "caddy" }],
    )
    expect(changes.map((c) => [c.action, c.network, c.container])).toEqual([
      ["left", "proxy", undefined],
      ["joined", "proxy", "caddy"],
      ["created", "proxy", undefined],
    ])
  })
})

test("a subnet wider than a block holds every block it covers, across configured pools", () => {
  const plan = addressPlan(
    {
      DefaultAddressPools: [
        { Base: "10.10.0.0/22", Size: 24 },
        { Base: "10.20.0.0/23", Size: 24 },
      ],
    },
    [
      net({ name: "wide", subnets: ["10.10.0.0/23"] }),
      net({ name: "b", subnets: ["10.20.1.0/24"] }),
    ],
  )
  expect(plan.total).toBe(6)
  expect(plan.blocks.map((b) => b.network)).toEqual([
    "wide",
    "wide",
    undefined,
    undefined,
    undefined,
    "b",
  ])
  expect(plan.blocks[4].cidr).toBe("10.20.0.0/24")
  expect(plan.firstFree).toBe("10.10.2.0/24")
})

test("only a swarm network made without --attachable refuses docker network connect", () => {
  expect(refusesAttach({ scope: "local", attachable: false })).toBe(false)
  expect(refusesAttach({ scope: "swarm", attachable: false })).toBe(true)
  expect(refusesAttach({ scope: "swarm", attachable: true })).toBe(false)
})

describe("a network's page", () => {
  test("its address is its name, with any view but the first in the query", () => {
    expect(networkHref("shop_backend")).toBe("/docker/networks/shop_backend")
    expect(networkHref("shop_backend", "overview")).toBe("/docker/networks/shop_backend")
    expect(networkHref("shop_backend", "members")).toBe("/docker/networks/shop_backend?tab=members")
  })

  test("an address names a network by its name before its id", () => {
    const networks = [net({ id: "abc", name: "lab" }), net({ id: "lab", name: "other" })]
    expect(findNetwork(networks, "lab").id).toBe("abc")
    expect(findNetwork(networks, "abc").name).toBe("lab")
    expect(findNetwork(networks, "gone")).toBeUndefined()
  })

  test("the rail is the table as it was left: its search and its owner chip", () => {
    const networks = [
      net({ name: "bridge", usedBy: ["web"] }),
      net({
        name: "shop_default",
        labels: { "com.docker.compose.project": "shop" },
        usedBy: ["api"],
      }),
      net({ name: "spare", subnets: ["10.9.0.0/24"] }),
    ]
    expect(filterNetworks(networks, "", "").map((n) => n.name)).toEqual([
      "bridge",
      "shop_default",
      "spare",
    ])
    expect(filterNetworks(networks, "", "compose").map((n) => n.name)).toEqual(["shop_default"])
    expect(filterNetworks(networks, "", "unused").map((n) => n.name)).toEqual(["spare"])
    expect(filterNetworks(networks, "10.9", "").map((n) => n.name)).toEqual(["spare"])
    expect(filterNetworks(networks, " API ", "").map((n) => n.name)).toEqual(["shop_default"])
    expect(shelfOf("unused")).toBe("unused")
    expect(shelfOf("anything else")).toBe("")
  })

  test("where it stands is unread, unused, in use, or how many of its members run", () => {
    expect(networkStanding(net({ name: "lab", membersKnown: false }))).toEqual({
      tone: "warning",
      label: "members unread",
    })
    expect(networkStanding(net({ name: "spare" })).label).toBe("unused")
    expect(networkStanding(net({ name: "none", driver: "null" }))).toEqual({
      tone: "stopped",
      label: "nothing attached",
    })
    const lab = net({ name: "lab", usedBy: ["a", "b", "c"] })
    expect(networkStanding(lab)).toEqual({ tone: "running", label: "in use" })
    expect(networkStanding(lab, 3).label).toBe("in use")
    expect(networkStanding(lab, 2)).toEqual({ tone: "warning", label: "2 of 3 running" })
  })

  test("attaching is refused with a reason, or not offered at all", () => {
    expect(attachRefusal(net({ name: "lab" }))).toBeUndefined()
    expect(attachRefusal(net({ name: "bridge" }))).toEqual({ hidden: true })
    expect(attachRefusal(net({ name: "host", driver: "host" }))).toEqual({ hidden: true })
    expect(attachRefusal(net({ name: "jd", owner: { kind: "dashboard" } })).reason).toMatch(
      /takes no other containers/,
    )
    expect(attachRefusal(net({ name: "o", scope: "swarm" })).reason).toMatch(/--attachable/)
  })

  test("removing is refused for Docker's own, unread members and a network in use", () => {
    expect(removeRefusal(net({ name: "spare" }))).toBeUndefined()
    expect(removeRefusal(net({ name: "bridge" }))).toMatch(/Docker's own/)
    expect(removeRefusal(net({ name: "lab", membersKnown: false }))).toMatch(/could not be read/)
    expect(removeRefusal(net({ name: "lab", usedBy: ["a"] }))).toBe(
      "In use by 1 container — cannot be removed while attached",
    )
    expect(removeRefusal(net({ name: "lab", usedBy: ["a", "b"] }))).toMatch(/2 containers/)
  })
})

describe("memberReadings", () => {
  const containers = new Map([
    ["a", { state: "running", networks: ["lab", "proxy"] }],
    ["b", { state: "exited", networks: ["lab"] }],
  ])

  test("before the inspect lands the listing's endpoints are who is on it", () => {
    const members = memberReadings(
      {
        name: "lab",
        endpoints: [
          { container: "a", name: "api", ipv4: "10.4.0.3/24" },
          { container: "b", name: "batch" },
          { container: "c", name: "unlisted" },
        ],
      },
      containers,
    )
    expect(members.map((m) => [m.name, m.state, m.others])).toEqual([
      ["api", "running", ["proxy"]],
      ["batch", "exited", []],
      ["unlisted", "unknown", []],
    ])
    expect(members[0].aliases).toBeUndefined()
  })

  test("the inspect's members take the socket's state, and its own word on their other networks", () => {
    const members = memberReadings(
      {
        name: "lab",
        endpoints: [{ container: "a", name: "api" }],
        members: [
          { id: "a", name: "api", aliases: ["api", "app"], state: "exited", networks: ["bridge"] },
          { id: "b", name: "batch", aliases: [], state: "running" },
          { id: "z", name: "gone", aliases: [], unread: true },
        ],
      },
      containers,
    )
    expect(members.map((m) => [m.name, m.state, m.others])).toEqual([
      ["api", "running", ["bridge"]],
      ["batch", "exited", []],
      ["gone", "unknown", []],
    ])
    expect(members[2].unread).toBe(true)
  })

  test("a member answers to its aliases without the short id, else to its name", () => {
    expect(
      memberNames({ id: "abcdef123456", name: "db-1", aliases: ["db", "abcdef123456", "db"] }),
    ).toEqual(["db"])
    expect(memberNames({ id: "abc", name: "db-1", aliases: [] })).toEqual(["db-1"])
    expect(memberNames({ id: "abc", name: "db-1" })).toEqual(["db-1"])
  })

  test("Docker 25's DNS names win over the aliases, still without the short id", () => {
    const member = {
      id: "9f8e7d6c5b4a3210",
      name: "shop-api-1",
      aliases: ["shop-api-1", "api"],
      dnsNames: ["shop-api-1", "api", "9f8e7d6c5b4a", "api-host"],
    }
    expect(memberNames(member)).toEqual(["shop-api-1", "api", "api-host"])
    // An older Engine says none: the aliases, else the name, as before.
    expect(memberNames({ ...member, dnsNames: undefined })).toEqual(["shop-api-1", "api"])
    expect(memberNames({ ...member, dnsNames: [] })).toEqual(["shop-api-1", "api"])
    expect(memberNames({ ...member, dnsNames: ["9f8e7d6c5b4a"], aliases: [] })).toEqual([
      "shop-api-1",
    ])
  })
})

test("the networks a network is joined to are the ones its members are also on, most-joined first", () => {
  const joined = joinedNetworks([
    { name: "api", state: "running", others: ["shop_default"] },
    { name: "worker", state: "exited", others: ["shop_default", "proxy"] },
    { name: "db", state: "running", others: [] },
  ])
  expect(joined).toEqual([
    { name: "shop_default", through: ["api", "worker"], up: true },
    { name: "proxy", through: ["worker"], up: false },
  ])
})

test("how a network's members leave it follows its driver, its internal flag and a macvlan's parent", () => {
  expect(wayOut(net({ name: "host", driver: "host" }))).toEqual({ kind: "host" })
  expect(wayOut(net({ name: "none", driver: "null" }))).toEqual({ kind: "none" })
  expect(wayOut(net({ name: "back", internal: true, gateway: "10.0.0.1" }))).toEqual({
    kind: "internal",
  })
  expect(wayOut(net({ name: "lab", gateway: "10.4.0.1" }))).toEqual({
    kind: "gateway",
    gateway: "10.4.0.1",
  })
  expect(
    wayOut({
      ...net({ name: "lan", driver: "macvlan", gateway: "192.168.1.1" }),
      options: { parent: "enp3s0" },
    }),
  ).toEqual({ kind: "parent", device: "enp3s0", gateway: "192.168.1.1" })
  // The listing has no driver options: it is a card's network, named once the inspect lands.
  expect(wayOut(net({ name: "lan", driver: "macvlan", gateway: "192.168.1.1" }))).toEqual({
    kind: "parent",
    device: undefined,
    gateway: "192.168.1.1",
  })
})

describe("a network's members, filtered and counted", () => {
  const members = [
    {
      id: "a1",
      name: "shop-web-1",
      ipv4: "172.18.0.2/16",
      ipv6: "fd00::2/64",
      aliases: ["web"],
      dnsNames: ["shop-web-1", "web"],
      state: "running",
      others: ["proxy"],
    },
    {
      id: "b2",
      name: "shop-db-1",
      ipv4: "172.18.0.3/16",
      aliases: ["db", "postgres"],
      state: "exited",
      others: [],
    },
    { id: "c3", name: "worker", state: "unknown", others: ["queue"], unread: true },
  ]

  test("a search finds a member by name, address, a name it answers to or another network", () => {
    const names = (q, named) => filterMembers(members, q, named).map((m) => m.name)
    expect(names("")).toEqual(["shop-web-1", "shop-db-1", "worker"])
    expect(names("  DB ")).toEqual(["shop-db-1"])
    expect(names("172.18.0.2")).toEqual(["shop-web-1"])
    expect(names("fd00::2")).toEqual(["shop-web-1"])
    expect(names("postgres")).toEqual(["shop-db-1"])
    expect(names("queue")).toEqual(["worker"])
    expect(names("proxy")).toEqual(["shop-web-1"])
    // Where the network resolves no names, an alias finds nothing.
    expect(names("postgres", false)).toEqual([])
    // A prefix length is not an address.
    expect(names("/16")).toEqual([])
  })

  test("a search over a large list takes no longer than its length", () => {
    const many = Array.from({ length: 20000 }, (_, i) => ({
      id: `id${i}`,
      name: `${"a".repeat(200)}${i}`,
      aliases: ["a".repeat(500)],
      state: "running",
      others: [],
    }))
    const started = performance.now()
    expect(filterMembers(many, "a".repeat(400) + "b")).toEqual([])
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test("the count says what is not the expected answer", () => {
    expect(memberCount(members)).toBe("1 stopped · 1 unread")
    // The total alone is the view's count on the strip of views.
    expect(memberCount(members.slice(0, 1))).toBe("")
    expect(memberCount(members, 2)).toBe("2 of 3")
    expect(memberCount([])).toBe("")
  })

  test("names resolve on every network but the default bridge, host and none", () => {
    expect(resolvesNames({ name: "shop_default", driver: "bridge" })).toBe(true)
    expect(resolvesNames({ name: "mesh", driver: "overlay" })).toBe(true)
    expect(resolvesNames({ name: "bridge", driver: "bridge" })).toBe(false)
    expect(resolvesNames({ name: "host", driver: "host" })).toBe(false)
    expect(resolvesNames({ name: "none", driver: "null" })).toBe(false)
  })
})
