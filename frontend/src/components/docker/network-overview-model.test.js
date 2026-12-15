import { describe, expect, test } from "bun:test"
import {
  addressReading,
  joinedRows,
  namesWarning,
  networkRecent,
  shortId,
  wayOutLine,
} from "./network-overview-model"

const WEB = "a".repeat(64)
const DB = "b".repeat(64)
const GONE = "c".repeat(64)
const names = new Map([
  [WEB, "web"],
  [DB, "db"],
])

const base = Date.parse("2026-12-10T10:00:00Z")
const at = (minutes) => new Date(base + minutes * 60_000).toISOString()
const ev = (minutes, action, container) => ({
  time: at(minutes),
  type: "network",
  action,
  name: "shop_default",
  id: "d".repeat(64),
  container,
  message: `a container ${action === "connect" ? "joined" : "left"} network shop_default`,
  level: "info",
  source: "docker",
})

describe("wayOutLine", () => {
  test("a plain bridge says nothing: NAT through this server is the expected answer", () => {
    expect(wayOutLine({ driver: "bridge", internal: false, gateway: "172.18.0.1" })).toBeUndefined()
    expect(wayOutLine({ driver: "overlay", internal: false })).toBeUndefined()
  })
  test("internal, a card's network, host and none each say how they leave", () => {
    expect(wayOutLine({ driver: "bridge", internal: true })?.kind).toBe("internal")
    expect(wayOutLine({ driver: "macvlan", internal: false }, { parent: "eth0" })).toEqual({
      kind: "parent",
      words: "Straight onto",
      device: "eth0",
    })
    expect(wayOutLine({ driver: "ipvlan", internal: false })?.words).toBe(
      "Straight onto a network card",
    )
    expect(wayOutLine({ driver: "host", internal: false })?.kind).toBe("host")
    expect(wayOutLine({ driver: "null", internal: false })?.kind).toBe("none")
  })
})

describe("addressReading", () => {
  const taken = (n) => Array.from({ length: n }, (_, i) => ({ ipv4: `10.0.0.${i + 2}/24` }))
  test("a /16 with a few members is left to Configuration", () => {
    expect(addressReading({ subnets: ["172.18.0.0/16"] }, taken(3))).toBeUndefined()
  })
  test("a /24 is small enough to count", () => {
    expect(addressReading({ subnets: ["192.0.2.0/24"] }, taken(3))).toEqual({
      taken: 3,
      capacity: 253,
      full: false,
    })
  })
  test("a larger subnet four-fifths taken is nearly full", () => {
    const reading = addressReading({ subnets: ["10.1.0.0/22"] }, taken(820))
    expect(reading?.full).toBe(true)
    expect(addressReading({ subnets: ["10.1.0.0/22"] }, taken(10))).toBeUndefined()
  })
  test("no IPv4 subnet, nothing to count; a stopped member holds no address", () => {
    expect(addressReading({ subnets: ["fd00::/64"] }, taken(3))).toBeUndefined()
    expect(addressReading({ subnets: [] }, [])).toBeUndefined()
    expect(
      addressReading({ subnets: ["192.0.2.0/24"] }, [{}, { ipv4: "192.0.2.2/24" }])?.taken,
    ).toBe(1)
  })
})

describe("namesWarning", () => {
  test("only Docker's default bridge", () => {
    expect(namesWarning({ name: "bridge", driver: "bridge" })).toBe(true)
    expect(namesWarning({ name: "shop_default", driver: "bridge" })).toBe(false)
    expect(namesWarning({ name: "host", driver: "host" })).toBe(false)
  })
})

describe("joinedRows", () => {
  test("most-joined first, the first three through it and a count of the rest", () => {
    const members = [
      { name: "web", others: ["proxy", "metrics"], state: "running" },
      { name: "api", others: ["proxy"], state: "running" },
      { name: "worker", others: ["proxy"], state: "exited" },
      { name: "cron", others: ["proxy"], state: "running" },
      { name: "db", others: [], state: "running" },
    ]
    expect(joinedRows(members)).toEqual([
      { name: "proxy", through: ["web", "api", "worker"], more: 1 },
      { name: "metrics", through: ["web"], more: 0 },
    ])
    expect(joinedRows([{ name: "db", others: [], state: "running" }])).toEqual([])
  })
})

describe("networkRecent", () => {
  test("joins and leaves in their own words, newest first, named where known", () => {
    const entries = networkRecent(
      [
        { ...ev(0, "create"), container: undefined, message: "created network shop_default" },
        ev(1, "connect", WEB),
        ev(2, "connect", DB),
        ev(3, "disconnect", GONE),
      ],
      names,
    )
    expect(entries.map((e) => [e.mover?.name ?? e.mover?.id ?? "", e.words])).toEqual([
      [GONE, "left"],
      ["db", "joined"],
      ["web", "joined"],
      ["", "Created"],
    ])
    expect(shortId(GONE)).toBe("cccccccccccc")
  })

  test("a container coming and going is one row, and a leave that stayed stays its own", () => {
    const events = [ev(0, "connect", WEB)]
    for (let i = 1; i <= 4; i++) {
      events.push(ev(i * 2 - 1, "disconnect", WEB), ev(i * 2, "connect", WEB))
    }
    events.push(ev(9, "disconnect", WEB), ev(10, "connect", DB))
    const entries = networkRecent(events, names)
    expect(entries.map((e) => (e.kind === "cycle" ? `cycle ×${e.times}` : e.words))).toEqual([
      "joined",
      "left",
      "cycle ×4",
    ])
    const cycle = entries[2]
    expect(cycle.mover.name).toBe("web")
    expect(cycle.since).toBe(at(0))
    expect(cycle.until).toBe(at(8))
  })

  test("two containers looping side by side are a row each, not a column of both", () => {
    const events = []
    for (let i = 0; i < 10; i++) {
      const action = i % 2 ? "disconnect" : "connect"
      events.push(ev(i * 2, action, WEB), ev(i * 2 + 1, action, DB))
    }
    const entries = networkRecent(events, names)
    // Each row where its newest event is, so the times still read down in order.
    expect(
      entries.map((e) =>
        e.kind === "cycle" ? `${e.mover.name} ×${e.times}` : `${e.mover.name} ${e.words}`,
      ),
    ).toEqual(["db left", "web left", "db ×4", "web ×4"])
    const newest = entries.map((e) => Date.parse(e.kind === "cycle" ? e.until : e.event.time))
    expect(newest).toEqual([...newest].sort((a, b) => b - a))
    expect(networkRecent(events, names, 3)).toEqual(entries.slice(0, 3))
    // A run ends at the network's own create: what came before it was another network's.
    const across = [
      ev(0, "connect", WEB),
      ev(1, "disconnect", WEB),
      ev(2, "connect", WEB),
      { ...ev(3, "create"), container: undefined, message: "created network shop_default" },
      ev(4, "disconnect", WEB),
      ev(5, "connect", WEB),
    ]
    expect(networkRecent(across, names).every((e) => e.kind === "event")).toBe(true)
  })

  test("one leave and one rejoin, or a gap of an hour, is not folded", () => {
    expect(
      networkRecent([ev(0, "connect", WEB), ev(1, "disconnect", WEB), ev(2, "connect", WEB)], names)
        .length,
    ).toBe(3)
    const spaced = [0, 60, 120, 180, 240].map((m, i) =>
      ev(m, i % 2 ? "disconnect" : "connect", WEB),
    )
    expect(networkRecent(spaced, names).every((e) => e.kind === "event")).toBe(true)
  })

  test("the poll and the stream overlap and an event is one row; the limit holds", () => {
    const one = ev(1, "connect", WEB)
    expect(networkRecent([one, { ...one }], names)).toHaveLength(1)
    const many = Array.from({ length: 20 }, (_, i) => ev(i * 20, "connect", i % 2 ? WEB : DB))
    expect(networkRecent(many, names)).toHaveLength(6)
    expect(networkRecent(many, names, 2)).toHaveLength(2)
  })

  test("a host-sized feed is read in one pass", () => {
    const many = Array.from({ length: 20_000 }, (_, i) =>
      ev(i / 100, i % 2 ? "disconnect" : "connect", i % 3 ? WEB : DB),
    )
    const started = performance.now()
    networkRecent(many, names)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test("one long loop, and two hundred looping side by side, are each read in one pass", () => {
    // One container's whole ring is one run: listing it once is its length.
    const one = Array.from({ length: 20_000 }, (_, i) =>
      ev(i / 100, i % 2 ? "disconnect" : "connect", WEB),
    )
    let started = performance.now()
    const looped = networkRecent(one, names)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(looped.map((e) => (e.kind === "cycle" ? `×${e.times}` : e.words))).toEqual([
      "left",
      "×9999",
    ])
    // Two hundred containers' runs threaded through each other.
    const id = (c) => c.toString(16).padStart(64, "0")
    const side = []
    for (let k = 0; k < 100; k++) {
      for (let c = 0; c < 200; c++) {
        side.push(ev((k * 200 + c) / 1000, k % 2 ? "disconnect" : "connect", id(c)))
      }
    }
    started = performance.now()
    const rows = networkRecent(side, names)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(
      rows.map((e) => `${e.mover.id.slice(-2)} ${e.kind === "cycle" ? `×${e.times}` : e.words}`),
    ).toEqual(["c7 left", "c6 left", "c5 left", "c4 left", "c3 left", "c2 left"])
    // Every container's last leave is newer than any loop: the loops follow, each once.
    started = performance.now()
    const all = networkRecent(side, names, 400)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(all.slice(0, 200).every((e) => e.kind === "event" && e.words === "left")).toBe(true)
    expect(all.slice(200).every((e) => e.kind === "cycle" && e.times === 49)).toBe(true)
    expect(new Set(all.slice(200).map((e) => e.mover.id)).size).toBe(200)
  })
})
