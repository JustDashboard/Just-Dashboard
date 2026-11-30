import { describe, expect, test } from "bun:test"
import {
  activityWindow,
  cardDetail,
  containerOrder,
  containerTotals,
  crashed,
  exitOf,
  heldOrder,
  lastExits,
  mergeEvents,
  recentChanges,
} from "./overview"

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0)
const ago = (ms) => new Date(NOW - ms).toISOString()
const MIN = 60_000

const container = (over) => ({
  id: "a1",
  name: "web",
  image: "nginx",
  state: "running",
  status: "Up 2 hours",
  ...over,
})

const event = (msAgo, name, action, over) => ({
  time: ago(msAgo),
  type: "container",
  action,
  name,
  id: `${name}-id`,
  message: "",
  level: "notice",
  source: "docker",
  ...over,
})

describe("exitOf", () => {
  test("reads Docker's status sentence", () => {
    expect(exitOf(container({ state: "exited", status: "Exited (137) 12 minutes ago" }))).toEqual({
      code: 137,
      ago: "12 minutes ago",
    })
    expect(exitOf(container({}))).toBeUndefined()
  })
})

// The statuses a stop leaves, as the cards and Activity read them: a 137
// is docker stop's SIGKILL unless the event log says the kernel sent it.
test("crashed is an exit that none of the stop's signals explains", () => {
  const exited = (code) => container({ state: "exited", status: `Exited (${code}) 3 days ago` })
  expect(crashed(exited(1))).toBe(true)
  expect(crashed(exited(2))).toBe(true)
  for (const code of [0, 130, 137, 143]) expect(crashed(exited(code))).toBe(false)
  expect(crashed(container({}))).toBe(false)
})

describe("recentChanges", () => {
  test("reads a stop's kill, die and stop as one stop", () => {
    const changes = recentChanges(
      [
        event(MIN, "mailhog", "stop"),
        event(MIN + 100, "mailhog", "die", { exitCode: "0" }),
        event(MIN + 200, "mailhog", "kill"),
      ],
      NOW,
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ name: "mailhog", verb: "stopped", tone: "stopped" })
  })

  test("an OOM kill is one line, by its exit", () => {
    const changes = recentChanges(
      [
        event(12 * MIN, "worker", "die", { exitCode: "137" }),
        event(12 * MIN + 2000, "worker", "oom"),
      ],
      NOW,
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ verb: "ran out of memory", tone: "danger" })
  })

  // "started" over a restart loop is the loop hiding behind its last good moment.
  test("a start after crashes counts them", () => {
    const changes = recentChanges(
      [
        event(MIN, "worker", "start"),
        event(2 * MIN, "worker", "die", { exitCode: "1" }),
        event(5 * MIN, "worker", "start"),
        event(6 * MIN, "worker", "die", { exitCode: "1" }),
        event(9 * MIN, "worker", "die", { exitCode: "0" }),
      ],
      NOW,
    )
    expect(changes[0]).toMatchObject({ verb: "started", tone: "running", crashes: 2 })
  })

  // `docker stop` on a program that ignores SIGTERM ends in SIGKILL: 137 with
  // no OOM kill is the stop the card beside it calls Stopped.
  test("a die the stop's signals explain is a stop, and counts as no crash", () => {
    for (const code of ["0", "130", "137", "143"]) {
      const [change] = recentChanges([event(MIN, "api", "die", { exitCode: code })], NOW)
      expect(change).toMatchObject({ verb: "stopped", tone: "stopped", crashes: 0 })
    }
    const [failed] = recentChanges([event(MIN, "api", "die", { exitCode: "2" })], NOW)
    expect(failed).toMatchObject({ verb: "exited 2", tone: "danger", crashes: 1 })
  })

  test("a 137 is a crash only with an OOM kill beside it", () => {
    const changes = recentChanges(
      [
        event(MIN, "worker", "start"),
        event(2 * MIN, "worker", "die", { exitCode: "137" }),
        event(2 * MIN + 300, "worker", "oom"),
        event(5 * MIN, "worker", "start"),
        // Stopped by hand, after a timeout: not a crash.
        event(6 * MIN, "worker", "die", { exitCode: "137" }),
      ],
      NOW,
    )
    expect(changes[0]).toMatchObject({ verb: "started", crashes: 1 })
  })

  // Compose recreates a service under `<old id cut to 12>_<name>`, then renames it.
  test("compose's temporary name is dropped once a rename follows it", () => {
    const changes = recentChanges(
      [
        event(MIN, "shop-web-1", "start", { id: "new" }),
        event(MIN + 100, "shop-web-1", "rename", { id: "new" }),
        event(MIN + 200, "shop-web-1", "destroy", { id: "old" }),
        event(MIN + 300, "1a2b3c4d5e6f_shop-web-1", "create", { id: "new" }),
      ],
      NOW,
    )
    expect(changes.map((c) => [c.name, c.verb])).toEqual([["shop-web-1", "started"]])
    // Without the rename it is a container of that name, and stays.
    const kept = recentChanges([event(MIN, "1a2b3c4d5e6f_shop-web-1", "create")], NOW)
    expect(kept.map((c) => c.name)).toEqual(["1a2b3c4d5e6f_shop-web-1"])
  })

  test("one line per container, newest first, inside the last day", () => {
    const changes = recentChanges(
      [
        event(3 * MIN, "api", "start"),
        event(MIN, "kuma", "health_status: unhealthy"),
        event(2 * 86_400_000, "old", "start"),
        event(30, "web", "exec_start: sh"),
        { ...event(MIN, "nginx:alpine", "pull"), type: "image" },
      ],
      NOW,
    )
    expect(changes.map((c) => [c.name, c.verb])).toEqual([
      ["kuma", "failing its health check"],
      ["api", "started"],
    ])
  })
})

test("lastExits is each container's latest die, where nothing started after it", () => {
  const exits = lastExits([
    event(2 * MIN, "api", "die", { exitCode: "0" }),
    event(9 * MIN, "api", "die", { exitCode: "1" }),
    event(10 * MIN, "api", "start"),
    event(3 * MIN, "web", "die", { id: "web-id" }),
  ])
  expect(exits.get("api-id")).toBe(NOW - 2 * MIN)
  expect(exits.get("web-id")).toBe(NOW - 3 * MIN)
  expect(exits.has("db-id")).toBe(false)
  // The exit at a daemon's shutdown was missed: the die in the log is an
  // older run that a start ended, and the card keeps Docker's own words.
  const missed = lastExits([
    event(5 * 60 * MIN, "worker", "start"),
    event(5 * 60 * MIN + MIN, "worker", "die", { exitCode: "1" }),
  ])
  expect(missed.has("worker-id")).toBe(false)
})

describe("activityWindow", () => {
  const DAYS = 24 * 60 * MIN
  const read = (count, oldestAgo, since = ago(9 * DAYS)) => ({
    since,
    events: Array.from({ length: count }, (_, i) =>
      event(i === count - 1 ? oldestAgo : MIN, "api", "start"),
    ),
  })
  test("a read shorter than its limit covers the day", () => {
    expect(activityWindow(read(12, 3 * 60 * MIN), 200, NOW)).toEqual({ span: "in the last day" })
    expect(activityWindow(undefined, 200, NOW)).toEqual({ span: "in the last day" })
  })
  test("a full read that reaches back less than a day says lately", () => {
    expect(activityWindow(read(200, 3 * 60 * MIN), 200, NOW)).toEqual({ span: "lately" })
    expect(activityWindow(read(200, 25 * 60 * MIN), 200, NOW)).toEqual({
      span: "in the last day",
    })
  })
  test("an answer without its fields is a read that says less", () => {
    expect(activityWindow([], 200, NOW)).toEqual({ span: "in the last day" })
    expect(activityWindow({}, 200, NOW)).toEqual({ span: "in the last day" })
  })
  // The backend's log starts again with every restart of the dashboard.
  test("a log younger than a day says when it began", () => {
    expect(activityWindow(read(3, 20 * MIN, ago(60 * MIN)), 200, NOW)).toEqual({
      span: "lately",
      since: NOW - 60 * MIN,
    })
    expect(activityWindow(read(0, 0, ago(60 * MIN)), 200, NOW)).toEqual({
      span: "lately",
      since: NOW - 60 * MIN,
    })
  })
  // Twenty hours of log, and a restart loop that filled the read in the last
  // half hour: the read is not "since the dashboard began listening".
  test("a full read inside a young log reaches back only to its oldest event", () => {
    expect(activityWindow(read(200, 30 * MIN, ago(20 * 60 * MIN)), 200, NOW)).toEqual({
      span: "lately",
    })
  })
})

test("mergeEvents keeps one copy of a replayed buffer, newest first", () => {
  const a = event(MIN, "api", "start")
  const b = event(2 * MIN, "api", "die", { exitCode: "0" })
  const merged = mergeEvents([a, b], [b, event(10, "web", "start")])
  expect(merged.map((e) => e.name)).toEqual(["web", "api", "api"])
})

describe("containerOrder", () => {
  const MB = 1024 * 1024
  const row = (name, bucket, over) => ({
    container: container({ id: name, name, ...over }),
    bucket,
  })
  const reading = (mem, over) => ({ cpuPercent: 1, memUsage: mem * MB, ...over })

  test("what is failing leads, then what is starting, the running by memory, the stopped last", () => {
    const rows = [
      row("web", "running"),
      row("db", "running"),
      row("mail", "stopped", { state: "exited" }),
      row("worker", "failing", { state: "exited" }),
      row("kuma", "starting"),
      row("cache", "running"),
      row("paused", "paused", { state: "paused" }),
    ]
    const stats = { web: reading(40), db: reading(600), cache: reading(48) }
    expect(containerOrder(rows, stats, [])).toEqual([
      "worker",
      "kuma",
      "db",
      "cache",
      "web",
      "paused",
      "mail",
    ])
  })

  // A card that trades places with its neighbour over a few megabytes is a
  // list that cannot be pointed at.
  test("the running keep the order they were drawn in until one clearly passes", () => {
    const rows = [row("a", "running"), row("b", "running")]
    expect(containerOrder(rows, { a: reading(100), b: reading(110) }, ["a", "b"])).toEqual([
      "a",
      "b",
    ])
    expect(containerOrder(rows, { a: reading(100), b: reading(200) }, ["a", "b"])).toEqual([
      "b",
      "a",
    ])
  })

  // Drawn waiting by name, the list must not keep that order once the
  // readings say otherwise.
  test("an order drawn before the readings is not held against them", () => {
    const rows = [row("a", "running"), row("b", "running")]
    expect(containerOrder(rows, { a: reading(100), b: reading(110) }, [])).toEqual(["b", "a"])
    expect(containerOrder(rows, {}, [])).toEqual(["a", "b"])
  })

  // The cards' own flow: the list lands before the first readings, so the
  // render between them draws the running by name, and that is what the next
  // frame is handed as held.
  test("what was drawn before the first readings is not held when they land", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g"]
    const rows = names.map((name) => row(name, "running"))
    const buckets = new Map(rows.map((each) => [each.container.id, each.bucket]))
    const waiting = containerOrder(rows, {}, [])
    expect(waiting).toEqual(names)
    const held = heldOrder(waiting, buckets, {})
    expect(held).toEqual([])
    // Each within a quarter of the next: held by name, the smallest led.
    const stats = Object.fromEntries(
      names.map((name, i) => [name, reading([100, 120, 140, 160, 190, 230, 280][i])]),
    )
    const first = containerOrder(rows, stats, held)
    expect(first).toEqual(["g", "f", "e", "d", "c", "b", "a"])
    // And then it holds, also against a frame a plain sort would reorder:
    // each within a quarter of the one it now passes.
    const wobble = Object.fromEntries(
      names.map((name, i) => [name, reading([135, 125, 150, 175, 170, 225, 220][i])]),
    )
    expect(containerOrder(rows, wobble, heldOrder(first, buckets, stats))).toEqual(first)
    const sorted = [...names].sort((x, y) => wobble[y].memUsage - wobble[x].memUsage)
    expect(sorted).not.toEqual(first)
  })
})

test("containerTotals sums the running, and the processor only where it was measured", () => {
  const MB = 1024 * 1024
  const totals = containerTotals(
    [
      container({ id: "a" }),
      container({ id: "b" }),
      container({ id: "c", state: "exited" }),
      container({ id: "d" }),
    ],
    {
      a: { cpuPercent: 20, memUsage: 100 * MB },
      b: { cpuPercent: 0, memUsage: 50 * MB, cpuReady: false },
      c: { cpuPercent: 90, memUsage: 900 * MB },
    },
  )
  expect(totals).toEqual({ cpu: 20, memory: 150 * MB, measured: 1 })
})

describe("cardDetail", () => {
  test("a running container says how long and what vouches for it, once", () => {
    const up = (over) => container({ uptimeSeconds: 3 * 86_400, inspected: true, ...over })
    expect(cardDetail(up({ health: "healthy" }))).toBe("for 3d · healthy")
    expect(cardDetail(up({}))).toBe("for 3d · no health check")
    // The word on the card is Unhealthy already.
    expect(cardDetail(up({ health: "unhealthy" }))).toBe("for 3d")
  })

  test("a stopped one says when, and the exit only where the word does not explain it", () => {
    const exited = (code) =>
      container({ state: "exited", status: `Exited (${code}) 12 minutes ago`, uptimeSeconds: 0 })
    expect(cardDetail(exited(137), true)).toBe("12 minutes ago")
    expect(cardDetail(exited(1))).toBe("exit 1 · 12 minutes ago")
    expect(cardDetail(exited(0))).toBe("12 minutes ago")
    // Where the event log has the exit, its time in Activity's words.
    expect(cardDetail(exited(1), false, "12m ago")).toBe("exit 1 · 12m ago")
  })

  // Docker's own status strings for the states between: none says its word twice.
  test("a paused, restarting or vanishing one does not repeat its word", () => {
    const at = (state, status) => container({ state, status, uptimeSeconds: 0 })
    expect(cardDetail(at("paused", "Up 3 hours (Paused)"))).toBe("for 3 hours")
    expect(cardDetail(at("paused", "Up About an hour (Paused)"))).toBe("for an hour")
    expect(cardDetail(at("paused", "Up Less than a second (Paused)"))).toBe(
      "for less than a second",
    )
    expect(cardDetail(at("restarting", "Restarting (1) Less than a second ago"))).toBe(
      "exit 1 · less than a second ago",
    )
    expect(cardDetail(at("restarting", "Restarting (1) 5 seconds ago"))).toBe(
      "exit 1 · 5 seconds ago",
    )
    expect(cardDetail(at("removing", "Removal In Progress"))).toBe("")
    expect(cardDetail(at("created", "Created"))).toBe("")
    expect(cardDetail(at("dead", "Dead"))).toBe("")
  })
})
