import { describe, expect, test } from "bun:test"
import {
  coresWord,
  heaviestReading,
  liveStack,
  liveWindow,
  LIVE_SPAN_MS,
  momentColumns,
  networkFigure,
  networkOffered,
  networkTrend,
  offeredResources,
  showsNetwork,
  parseResource,
  pollPoint,
  rankReadings,
  recordedStack,
  stackTotals,
  FOCUS_SETTLE_MS,
  settleFocus,
  rangeHolding,
  resourceOfSort,
  resourceSpec,
  RESOURCES,
  seriesPoints,
  workloadName,
} from "./workloads"

const track = (key, values, extra = {}) => ({
  key,
  manager: key.split(":")[0],
  name: key.split(":")[1],
  mean: values.reduce((a, b) => a + (b ?? 0), 0) / values.length,
  peak: Math.max(...values.map((v) => v ?? 0)),
  points: values.map((value, i) => ({
    ts: new Date(i * 60_000).toISOString(),
    value,
    peak: value,
  })),
  ...extra,
})

const series = (workloads) => ({ recording: true, by: "cpu", workloads })

describe("the resources", () => {
  test("each names its measure, its sort and its column, and Automatic is the default", () => {
    expect(RESOURCES.map((r) => r.key)).toEqual(["cpu", "memory", "disk", "network"])
    expect(resourceSpec("disk").sort).toBe("io")
    expect(resourceOfSort("io")).toBe("disk")
    expect(parseResource("memory")).toBe("memory")
    expect(parseResource("uptime")).toBe("auto")
    expect(parseResource(undefined)).toBe("auto")
  })

  test("the machine's size is drawn for CPU and memory, not for a disk", () => {
    const snapshot = { cpu: { cores: 8 }, memory: { total: 16 * 2 ** 30 } }
    expect(resourceSpec("cpu").capacity(snapshot)).toEqual({ value: 800, label: "8 cores" })
    expect(resourceSpec("memory").capacity(snapshot)?.value).toBe(16 * 2 ** 30)
    expect(resourceSpec("disk").capacity(snapshot)).toBeUndefined()
    expect(resourceSpec("cpu").capacity(undefined)).toBeUndefined()
  })

  test("CPU sums read as cores", () => {
    expect(coresWord(240)).toBe("2.4 cores")
    expect(coresWord(35)).toBe("0.35 cores")
    expect(coresWord(100)).toBe("1.0 core")
    expect(coresWord(0.2)).toBe("idle")
  })
})

describe("Automatic's pick", () => {
  const same = (a, b) => a === b
  const run = (picks, step = 2_000, from) => {
    let held = from
    return picks.map((pick, i) => {
      held = settleFocus(held, pick, i * step, same)
      return held.pick
    })
  }
  const steady = (pick, frames = 20) => Array.from({ length: frames }, () => pick)

  test("the first pick is taken at once", () => {
    expect(run(["memory"])).toEqual(["memory"])
  })

  test("a pick that flickers with every frame never takes over", () => {
    const frames = Array.from({ length: 60 }, (_, i) => (i % 2 ? "io" : "cpu"))
    expect(new Set(run(frames))).toEqual(new Set(["cpu"]))
  })

  test("a pick that lasts takes over once the page has weighed it for the settle time", () => {
    const picks = run(["cpu", ...steady("io")])
    const first = picks.indexOf("io")
    expect(first).toBe(FOCUS_SETTLE_MS / 2_000)
    expect(picks.slice(first).every((p) => p === "io")).toBe(true)
  })

  test("after a long hold, a pick that lasts takes over within the settle time", () => {
    const picks = run([...steady("cpu", 40), ...steady("io", 20)])
    const first = picks.indexOf("io")
    expect(first).toBeGreaterThan(40)
    expect((first - 40) * 2_000).toBeLessThanOrEqual(FOCUS_SETTLE_MS)
    expect(picks.slice(first).every((p) => p === "io")).toBe(true)
  })

  test("a pick that is most of the frames takes over though the old one comes back now and then", () => {
    // Disk wait on a host doing I/O: blocked tasks in four frames of five.
    const frames = Array.from({ length: 60 }, (_, i) => (i % 5 === 4 ? "cpu" : "io"))
    const picks = run(["cpu", ...frames])
    const first = picks.indexOf("io")
    expect(first).toBeGreaterThan(0)
    expect(first * 2_000).toBeLessThanOrEqual(FOCUS_SETTLE_MS + 2_000)
    // The odd quiet frame does not take it back.
    expect(picks.slice(first).every((p) => p === "io")).toBe(true)
  })

  test("a gap in the frames or a clock that went back starts again on the frame's own pick", () => {
    let held = settleFocus(undefined, "cpu", 0, same)
    held = settleFocus(held, "io", 2_000, same)
    expect(held.pick).toBe("cpu")
    expect(settleFocus(held, "io", 2_000 + FOCUS_SETTLE_MS + 1, same).pick).toBe("io")
    expect(settleFocus(held, "io", 1_000, same).pick).toBe("io")
    // A frame stamped the same instant is not a clock going back.
    expect(settleFocus(held, "io", 2_000, same).pick).toBe("cpu")
  })

  test("the frames it weighs are only the settle time's", () => {
    let h = settleFocus(undefined, "cpu", 0, same)
    for (let i = 1; i < 200; i++) h = settleFocus(h, "cpu", i * 2_000, same)
    expect(h.frames.length).toBe(FOCUS_SETTLE_MS / 2_000)
  })
})

describe("the window a pinned moment arrives in", () => {
  const minute = 60_000
  test("is the narrowest that holds it, with room to spare", () => {
    expect(rangeHolding(2 * minute)).toBe("live")
    expect(rangeHolding(14.5 * minute)).toBe("1h")
    expect(rangeHolding(40 * minute)).toBe("1h")
    expect(rangeHolding(3 * 60 * minute)).toBe("24h")
    expect(rangeHolding(3 * 24 * 60 * minute)).toBe("7d")
  })

  test("is the reader's own window wherever that holds it", () => {
    expect(rangeHolding(3 * 60 * minute, "7d")).toBe("7d")
    expect(rangeHolding(2 * minute, "1h")).toBe("1h")
    expect(rangeHolding(3 * 60 * minute, "1h")).toBe("24h")
    expect(rangeHolding(3 * 60 * minute, "live")).toBe("24h")
    expect(rangeHolding(30 * 24 * 60 * minute, "24h")).toBe("7d")
  })

  test("past the widest is the widest, and a moment ahead of the clock is now", () => {
    expect(rangeHolding(30 * 24 * 60 * minute)).toBe("7d")
    expect(rangeHolding(-5_000)).toBe("live")
    expect(rangeHolding(Number.NaN)).toBe("live")
  })
})

describe("the recorded picture", () => {
  test("the ranked workloads are layers in order and the rest is last, summing to the machine", () => {
    const { rows, layers } = recordedStack(
      series([
        track("name:build", [300, 100]),
        track("systemd:db.service", [20, 40]),
        track("other:", [10, 5], { other: true, manager: "other", name: "Everything else" }),
      ]),
    )
    expect(layers.map((l) => [l.id, l.key])).toEqual([
      ["w0", "name:build"],
      ["w1", "systemd:db.service"],
      ["rest", "other:"],
    ])
    expect(rows).toEqual([
      { ts: 0, w0: 300, w1: 20, rest: 10 },
      { ts: 60_000, w0: 100, w1: 40, rest: 5 },
    ])
  })

  test("workloads past the shown layers fold into the rest", () => {
    const { rows, layers } = recordedStack(
      series([track("name:a", [5]), track("name:b", [3]), track("other:", [1], { other: true })]),
      1,
    )
    expect(layers.map((l) => l.id)).toEqual(["w0", "rest"])
    expect(rows[0]).toEqual({ ts: 0, w0: 5, rest: 4 })
    expect(layers[1].mean).toBe(4)
  })

  test("an unmeasured resource stays null, never zero", () => {
    const { rows, layers } = recordedStack(
      series([{ ...track("other:", [null]), other: true, mean: null }]),
    )
    expect(rows[0].rest).toBeNull()
    expect(layers[0].mean).toBeNull()
  })
})

describe("the line under the picture", () => {
  test("is what every layer adds up to, everything else and the unshown ones included", () => {
    const stack = recordedStack(
      series([
        track("name:build", [300, 100]),
        track("name:db", [20, 40]),
        track("name:tail", [7, null]),
        track("other:", [10, 5], { other: true }),
      ]),
      2,
    )
    expect(stackTotals(stack)).toEqual([
      { ts: 0, total: 337 },
      { ts: 60_000, total: 145 },
    ])
  })

  test("a moment nothing measured is no reading, and a window of them has no line", () => {
    const gap = recordedStack(
      series([track("name:a", [null, 4]), track("other:", [null, 1], { other: true })]),
    )
    expect(stackTotals(gap)).toEqual([
      { ts: 0, total: null },
      { ts: 60_000, total: 5 },
    ])
    const unmeasured = recordedStack(
      series([{ ...track("other:", [null, null]), other: true, mean: null }]),
    )
    expect(unmeasured.rows).toHaveLength(2)
    expect(stackTotals(unmeasured)).toEqual([])
  })

  test("on Live it is each poll's total, the rest being what the layers leave", () => {
    const point = (ts, a, total) =>
      pollPoint(
        {
          ratesReady: true,
          groups: [
            { key: "name:a", manager: "name", name: "a", cpuPercent: a, memory: 0, ioRate: 0 },
          ],
          totals: { cpuPercent: total, memory: 0, ioRate: 0 },
        },
        ts,
        resourceSpec("cpu"),
      )
    const stack = liveStack([point(0, 50, 80), point(2_000, 30, 30)])
    expect(stackTotals(stack).map((row) => row.total)).toEqual([80, 30])
  })
})

describe("the live picture", () => {
  const cpu = resourceSpec("cpu")
  const poll = (ts, groups, total) =>
    pollPoint(
      {
        ratesReady: true,
        groups: groups.map(([key, cpuPercent]) => ({
          key,
          manager: "unmanaged",
          name: key,
          count: 1,
          cpuPercent,
          memory: 0,
          ioRate: 0,
          pid: 1,
        })),
        totals: { cpuPercent: total, memory: 0, ioRate: 0 },
      },
      ts,
      cpu,
    )

  test("a poll before the second sample is no reading of CPU, but is one of memory", () => {
    const list = { ratesReady: false, groups: [], totals: { cpuPercent: 0, memory: 5, ioRate: 0 } }
    expect(pollPoint(list, 1, cpu)).toBeNull()
    expect(pollPoint(list, 1, resourceSpec("memory"))?.total).toBe(5)
  })

  test("the heaviest over the window are the layers, and the rest is the total minus them", () => {
    const { rows, layers } = liveStack(
      [
        poll(
          0,
          [
            ["a", 50],
            ["b", 10],
          ],
          70,
        ),
        poll(1, [["b", 90]], 100),
      ],
      1,
    )
    expect(layers.map((l) => [l.key, l.mean])).toEqual([
      ["b", 50],
      ["other:", 35],
    ])
    expect(rows).toEqual([
      { ts: 0, w0: 10, rest: 60 },
      { ts: 1, w0: 90, rest: 10 },
    ])
  })

  test("a recorded seed opens the picture and the polls continue it within the span", () => {
    const seed = seriesPoints(
      series([track("name:a", [10, 20]), track("other:", [5, 5], { other: true })]),
    )
    expect(seed.map((p) => [p.ts, p.values["name:a"], p.total])).toEqual([
      [0, 10, 15],
      [60_000, 20, 25],
    ])
    const late = poll(LIVE_SPAN_MS + 60_001, [["a", 1]], 1)
    const early = poll(30_000, [["a", 1]], 1)
    const window = liveWindow(seed, [early, late])
    expect(window.map((p) => p.ts)).toEqual([LIVE_SPAN_MS + 60_001])
    expect(liveWindow(seed, [early]).map((p) => p.ts)).toEqual([0, 60_000])
  })
})

describe("a recorded moment", () => {
  const reading = (key, cpuPercent, memory, other = false) => ({
    key,
    manager: "systemd",
    name: `${key}.service`,
    other,
    count: 1,
    cpuPercent,
    memory,
    diskRate: 0,
    netRx: null,
    netTx: null,
  })
  const moment = [reading("rest", 400, 9e9, true), reading("db", 10, 6e9), reading("web", 80, 1e9)]

  test("the heaviest is by the resource asked, never the rest", () => {
    expect(heaviestReading(moment, resourceSpec("cpu"))?.key).toBe("web")
    expect(heaviestReading(moment, resourceSpec("memory"))?.key).toBe("db")
    expect(heaviestReading(moment, resourceSpec("disk"))).toBeUndefined()
  })

  test("ranked by the resource with the rest last", () => {
    expect(rankReadings(moment, resourceSpec("memory")).map((w) => w.key)).toEqual([
      "db",
      "web",
      "rest",
    ])
  })

  test("names as the reader knows them", () => {
    expect(workloadName({ manager: "systemd", name: "nginx.service" })).toBe("nginx")
    expect(workloadName({ manager: "container", name: "3f9a1c0b7d2e", label: "api" })).toBe("api")
    expect(workloadName({ manager: "unmanaged", name: "chrome" })).toBe("chrome")
  })
})

describe("the network", () => {
  const measured = {
    status: "measured",
    protocols: ["tcp"],
    sockets: 3,
    shared: 0,
    unattributed: 0,
  }

  test("is offered only where the server reads it, and kept for a reader who chose it until it answers", () => {
    expect(networkOffered({ netCoverage: measured }, "auto")).toBe(true)
    expect(networkOffered({ netCoverage: { ...measured, status: "pending" } }, "auto")).toBe(true)
    expect(networkOffered({ netCoverage: { ...measured, status: "unavailable" } }, "network")).toBe(
      false,
    )
    // An older server says nothing about it.
    expect(networkOffered({}, "network")).toBe(false)
    expect(networkOffered(undefined, "auto")).toBe(false)
    expect(networkOffered(undefined, "network")).toBe(true)
    // Once this page has seen it measured, one failed read does not take it
    // away; a server that never measured it, or an older one, still has none.
    const failed = { netCoverage: { ...measured, status: "unavailable" } }
    expect(networkOffered(failed, "network", true)).toBe(true)
    expect(networkOffered(failed, "auto", false)).toBe(false)
    expect(networkOffered({}, "network", true)).toBe(false)
    expect(offeredResources(false).map((r) => r.key)).toEqual(["cpu", "memory", "disk"])
    expect(resourceOfSort("network")).toBe("network")
  })

  test("a row not measured is a dash that says why, never a measured zero", () => {
    expect(networkFigure({ netReady: false })).toEqual({
      text: "—",
      total: null,
      title: "Not measured",
    })
    expect(networkFigure({ netReady: false, netNamespace: "separate" }).title).toMatch(/container/)
    const busy = networkFigure({ netReady: true, netRecvRate: 2048, netSendRate: 1024 })
    expect(busy.total).toBe(3072)
    expect(busy.text).toBe("3.0 KB/s")
    expect(busy.title).toBe("Received 2.0 KB/s · sent 1.0 KB/s")
    expect(networkFigure({ netReady: true }).total).toBe(0)
  })

  test("a poll is a moment of the picture only once the network was measured", () => {
    const spec = resourceSpec("network")
    const list = {
      ratesReady: true,
      netCoverage: measured,
      groups: [
        {
          key: "systemd:nginx.service",
          manager: "systemd",
          name: "nginx.service",
          netReady: true,
          netRecvRate: 10,
          netSendRate: 90,
        },
        { key: "name:quiet", manager: "unmanaged", name: "quiet", netReady: false },
      ],
      totals: { key: "total:", netReady: true, netRecvRate: 10, netSendRate: 120 },
    }
    const point = pollPoint(list, 1, spec)
    expect(point.values["systemd:nginx.service"]).toBe(100)
    expect(point.values["name:quiet"]).toBe(0)
    expect(point.total).toBe(130)
    expect(
      pollPoint({ ...list, netCoverage: { ...measured, status: "pending" } }, 1, spec),
    ).toBeNull()
    expect(spec.ofReading({ netRx: null, netTx: null })).toBeNull()
    expect(spec.ofReading({ netRx: 5, netTx: 7 })).toBe(12)
  })

  test("a moment's table has a Network column only where some workload was measured", () => {
    const cpu = resourceSpec("cpu")
    const none = [{ key: "name:a", netRx: null, netTx: null }]
    expect(momentColumns(none, cpu).map((r) => r.key)).toEqual(["cpu", "memory", "disk"])
    expect(momentColumns(none, resourceSpec("network")).map((r) => r.key)).toContain("network")
    expect(
      momentColumns([...none, { key: "name:b", netRx: 1, netTx: 0 }], cpu).map((r) => r.key),
    ).toContain("network")
  })

  test("a process's page shows it once measured, and its trend only the windows that measured it", () => {
    expect(showsNetwork({ netReady: false, history: [{ netReady: false }] })).toBe(false)
    expect(showsNetwork({ netReady: false, history: [{ netReady: true }] })).toBe(true)
    expect(
      networkTrend([
        { netReady: true, netRecv: 1, netSend: 2 },
        {},
        { netReady: true, netRecv: 4 },
      ]),
    ).toEqual([3, 4])
  })
})

// One order everywhere: the heaviest is the floor of the stack, everything
// else its top, and the key reads in that order. A chart stacks its series in
// the order they are given, and each row is written in the same order.
describe("the order a stack is drawn in", () => {
  const order = (stack) => ({
    layers: stack.layers.map((l) => l.id),
    names: stack.layers.map((l) => (l.other ? "rest" : l.key)),
    row: Object.keys(stack.rows[0]).filter((k) => k !== "ts"),
  })

  test("a recorded range draws the heaviest first and the rest last", () => {
    const stack = recordedStack(
      series([
        track("pm2:api", [10, 10]),
        track("other:", [3, 3], { other: true, name: "Everything else" }),
        track("container:db", [40, 40]),
      ]),
    )
    // The server's ranking is kept: it ranks over the window.
    expect(order(stack)).toEqual({
      layers: ["w0", "w1", "rest"],
      names: ["pm2:api", "container:db", "rest"],
      row: ["w0", "w1", "rest"],
    })
  })

  test("live draws the heaviest first and the rest last, whatever order the moments list them in", () => {
    const point = (ts, values, total) => ({
      ts,
      values,
      total,
      names: Object.fromEntries(
        Object.keys(values).map((key) => [
          key,
          { key, manager: key.split(":")[0], name: key.split(":")[1] },
        ]),
      ),
    })
    const stack = liveStack([
      point(1, { "pm2:api": 10, "container:db": 40 }, 60),
      point(2, { "container:db": 42, "pm2:api": 9 }, 60),
    ])
    expect(order(stack)).toEqual({
      layers: ["w0", "w1", "rest"],
      names: ["container:db", "pm2:api", "rest"],
      row: ["w0", "w1", "rest"],
    })
  })
})
