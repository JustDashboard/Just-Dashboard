import { describe, expect, test } from "bun:test"
import { EMPTY_FILTER } from "@/lib/log/filter"
import { lensFor } from "@/lib/log/lenses"
import {
  askOf,
  buildRows,
  columnWidthFor,
  emptiedFile,
  eventColumnFor,
  clockSkew,
  levelTotals,
  namesSource,
  oneService,
  pulseOf,
  readingLook,
  readingFor,
  readingShown,
  sameQuestion,
  tailBuffer,
  unaskedReadings,
  unitJournalLens,
  withAsk,
} from "./logs-model"

const tile = (reading, figure) => ({ reading, figure })

test("level counts follow the selected reading and count each record once", () => {
  const lines = [{ level: "error" }, { level: "error", cont: true }, { text: "no level" }]
  const histogram = [{ counts: { error: 2 } }, { counts: { error: 1, info: 3 } }]
  const facets = { level: { values: [{ value: "error", count: 5 }] } }
  expect(levelTotals("live", lines, { facets }, facets)).toEqual({ error: 1, unknown: 1 })
  expect(levelTotals("search", [], { histogram, facets })).toEqual({ error: 5 })
  expect(levelTotals("search", [], { histogram })).toEqual({ error: 3, info: 3 })
  expect(levelTotals("insights", [], { histogram }, facets)).toEqual({ error: 5 })
  expect(levelTotals("insights", [], { histogram })).toEqual({})
})

describe("a live tail finishing while paused", () => {
  const open = { lines: [{ text: "first" }], held: [], paused: false }
  const paused = tailBuffer(open, { type: "pause", paused: true })
  const last = { text: "last" }

  test("the final batch is released once, even if EOF arrives in the same render", () => {
    const held = tailBuffer(paused, { type: "append", lines: [last] })
    expect(held.lines).toBe(open.lines)
    expect(held.held).toEqual([last])
    const stopped = tailBuffer(held, { type: "pause", paused: false })
    expect(stopped).toEqual({ lines: [...open.lines, last], paused: false, held: [] })
    expect(tailBuffer(stopped, { type: "pause", paused: false })).toBe(stopped)
  })

  test("clearing or changing the question keeps the pause but forgets the old lines", () => {
    const held = tailBuffer(paused, { type: "append", lines: [last] })
    expect(tailBuffer(held, { type: "clear" })).toEqual({ lines: [], paused: true, held: [] })
  })

  test("a full buffer of held lines leaves the reader in place until resume", () => {
    const lines = Array.from({ length: 4001 }, (_, i) => ({ text: String(i) }))
    const held = tailBuffer(paused, { type: "append", lines })
    expect(held.lines).toBe(open.lines)
    expect(held.held).toHaveLength(4000)
    expect(tailBuffer(held, { type: "pause", paused: false }).lines).toEqual(lines.slice(1))
  })
})

describe("a reading on the quick view that asks its question", () => {
  const postgres = lensFor("postgres")
  const tiles = postgres.readings.map((reading) => tile(reading, { value: 3 }))

  test("a view and a reading asking the same fields and levels are one question", () => {
    expect(sameQuestion({ levels: ["error", "critical"] }, { levels: ["critical", "error"] })).toBe(
      true,
    )
    expect(
      sameQuestion({ fields: { event: ["slow"] } }, { fields: { event: ["slow"] }, levels: [] }),
    ).toBe(true)
    expect(sameQuestion({ fields: { event: ["slow"] } }, { fields: { event: ["deadlock"] } })).toBe(
      false,
    )
    expect(sameQuestion({ levels: ["error"] }, { levels: ["error", "critical"] })).toBe(false)
  })

  test("Errors and Slow carry their readings; Restarts, which no view asks, is a chip of its own", () => {
    const view = (id) => postgres.views.find((v) => v.id === id)
    expect(readingFor(view("errors"), tiles)?.reading.id).toBe("errors")
    expect(readingFor(view("slow"), tiles)?.reading.id).toBe("slow")
    expect(readingFor(view("maintenance"), tiles)).toBeUndefined()
    const unasked = unaskedReadings(postgres.views, tiles).map((t) => t.reading.id)
    expect(unasked).toContain("restarts")
    expect(unasked).not.toContain("errors")
    expect(unasked).not.toContain("slow")
  })

  test("a view that also searches for words asks what no reading does", () => {
    const worded = { id: "w", label: "W", levels: ["error", "critical"], q: "timeout" }
    expect(readingFor(worded, tiles)).toBeUndefined()
  })
})

describe("a reading's figure as it is drawn", () => {
  test("a count, capped when the distinct count stopped being exact", () => {
    const reading = { id: "a", label: "Attackers", hint: "", distinct: "client" }
    expect(readingShown(reading, { value: 1200, capped: true }, { minutes: 1440 }).text).toBe(
      `${(1200).toLocaleString()}+`,
    )
    expect(readingShown(reading, undefined, { minutes: 1440 })).toEqual({
      value: 0,
      text: "—",
      decimals: 0,
    })
  })

  test("a per-minute reading is its rate over the window", () => {
    const reading = { id: "rate", label: "Requests/min", hint: "", figure: "per_minute" }
    const shown = readingShown(reading, { value: 90 }, { minutes: 60 })
    expect(shown.value).toBe(1.5)
    expect(shown.text).toBe((1.5).toLocaleString())
    // A tile counting up to it stops where the text does, not at 1.50.
    expect(shown.decimals).toBe(1)
    expect(readingShown(reading, { value: 6000 }, { minutes: 60 }).decimals).toBe(0)
  })
})

describe("what a page's narrowing leaves of the filter", () => {
  const filter = { ...EMPTY_FILTER, q: "timeout", levels: ["warn"], fields: { user: ["bob"] } }

  test("each part replaces the filter's own only when given", () => {
    expect(withAsk(filter, { fields: { host: ["shop.test"] } })).toEqual({
      ...filter,
      fields: { host: ["shop.test"] },
    })
    expect(withAsk(filter, { fields: {}, levels: [], q: "" })).toEqual({
      ...filter,
      fields: {},
      levels: [],
      q: "",
    })
  })

  test("a window that names nothing is no narrowing at all", () => {
    expect(askOf({ since: "a", until: "b", label: "Around" })).toBeUndefined()
    expect(askOf(undefined)).toBeUndefined()
    expect(askOf({ since: "a", until: "b", levels: [] })).toEqual({
      fields: undefined,
      levels: [],
      q: undefined,
    })
  })
})

test("a file logrotate emptied is one whose history is all in its rotated set", () => {
  expect(emptiedFile({ path: "/var/log/postgresql/main.log", archives: 2 })).toBe(true)
  expect(emptiedFile({ path: "/var/log/postgresql/main.log", size: 0, archives: 1 })).toBe(true)
  expect(emptiedFile({ path: "/var/log/postgresql/main.log", size: 12, archives: 1 })).toBe(false)
  expect(emptiedFile({ path: "/var/log/postgresql/main.log" })).toBe(false)
  // A container's output has no file and no rotated set.
  expect(emptiedFile({ archives: 3 })).toBe(false)
})

describe("the event column's width", () => {
  const line = (event, extra = {}) => ({ text: event, event, ...extra })

  test("as wide as the longest event word on screen, so none is cut", () => {
    expect(eventColumnFor([line("upstream_refused"), line("ban")], "nginx-error")).toBe(
      "upstream refused".length,
    )
    expect(eventColumnFor([line("restart_scheduled")], "systemd")).toBe("restart scheduled".length)
  })

  test("never narrower than a level word needs, never wider than the bound", () => {
    expect(eventColumnFor([line("ban")], "fail2ban")).toBe(6)
    expect(eventColumnFor([line("too_many_connections")], "mysql")).toBe(17)
  })

  test("none while no line draws one: a continuation, an unmarked event, no event at all", () => {
    expect(eventColumnFor([], "postgres")).toBe(0)
    expect(eventColumnFor([{ text: "plain" }], "postgres")).toBe(0)
    expect(eventColumnFor([line("deadlock", { cont: true })], "postgres")).toBe(0)
    // A connection is too common to mark, and draws its level instead.
    expect(eventColumnFor([line("connection")], "postgres")).toBe(0)
  })
})

describe("the rows the lines are drawn as", () => {
  const rows = (lines, opts = {}) =>
    buildRows(lines, { dedupe: true, folds: new Set(), ...opts }).filter((r) => r.kind === "line")
  const health = (at) => ({ text: "GET /healthz 200", level: "info", timestamp: at })

  test("a run of repeats keeps its first line's key, so an opened row stays open", () => {
    const first = health("2026-09-27T10:00:01Z")
    const two = rows([first, health("2026-09-27T10:00:02Z")])
    const newest = health("2026-09-27T10:00:03Z")
    const three = rows([first, health("2026-09-27T10:00:02Z"), newest])
    expect(two).toHaveLength(1)
    expect(three).toHaveLength(1)
    expect(three[0].key).toBe(two[0].key)
    expect(three[0].repeat).toBe(3)
    // The row shows the newest of them, and when the first was.
    expect(three[0].line).toBe(newest)
    expect(three[0].since).toBe("2026-09-27T10:00:01Z")
  })

  test("a run starts under a rule only where the pane is one service's", () => {
    const started = { text: "Started postgresql.service", event: "started", lens: "systemd" }
    const failed = { text: "Failed with result 'exit-code'", event: "failed", lens: "systemd" }
    const drawn = (dividers) =>
      buildRows([started, failed], { dedupe: false, dividers, lens: "postgres", folds: new Set() })
        .filter((r) => r.kind === "divider")
        .map((r) => r.label)
    expect(drawn(true)).toEqual(["started"])
    expect(drawn(false)).toEqual([])
  })

  test("one service's stream, not a whole host's", () => {
    expect(oneService("docker", "docker:web")).toBe(true)
    expect(oneService("stack", "stack:shop")).toBe(true)
    expect(oneService("journal", "journal:postgresql.service")).toBe(true)
    expect(oneService("journal", "journal:")).toBe(false)
    expect(oneService("kernel", "kernel:")).toBe(false)
    expect(oneService("system", "file:/var/log/syslog")).toBe(false)
  })

  test("each line names what wrote it where a source is several, not one service of a stack", () => {
    expect(namesSource("journal", "journal:")).toBe(true)
    expect(namesSource("stack", "stack:shop")).toBe(true)
    expect(namesSource("stack", "stack:shop/web")).toBe(false)
    expect(namesSource("docker", "docker:web")).toBe(false)
  })
})

test("a lens column is as wide as its longest value on screen, within bounds", () => {
  const line = (upstream, extra = {}) => ({ text: "x", attrs: { upstream }, ...extra })
  const long = "http://127.0.0.1:3000/"
  expect(columnWidthFor([line(long), line("unix:/run/a")], "upstream")).toBe(long.length)
  expect(columnWidthFor([line("a")], "upstream")).toBe(6)
  expect(columnWidthFor([line("x".repeat(80))], "upstream")).toBe(24)
  expect(columnWidthFor([line(long, { cont: true })], "upstream")).toBe(0)
})

test("a unit's journal offers the manager's Failures beside its own lens's views", () => {
  const postgres = lensFor("postgres")
  const unit = unitJournalLens(postgres, "journal", "journal:postgresql.service")
  expect(unit.views.map((v) => v.id)).toEqual([...postgres.views.map((v) => v.id), "failures"])
  expect(unit.facets).toBe(postgres.facets)
  // The whole journal, a container, and systemd's own lens are left as they are.
  expect(unitJournalLens(postgres, "journal", "journal:")).toBe(postgres)
  expect(unitJournalLens(postgres, "docker", "docker:db")).toBe(postgres)
  const systemd = lensFor("systemd")
  expect(unitJournalLens(systemd, "journal", "journal:cron.service")).toBe(systemd)
})

describe("pulseOf", () => {
  const now = Date.parse("2026-10-11T12:00:00Z")
  const at = (secondsAgo, level = "info", extra = {}) => ({
    text: "x",
    level,
    timestamp: new Date(now - secondsAgo * 1000).toISOString(),
    ...extra,
  })

  test("buckets the last minute by each line's own time, newest at the right", () => {
    const slots = pulseOf([at(59), at(30), at(1), at(0.5, "error")], now)
    expect(slots).toHaveLength(30)
    expect(slots[0].total).toBe(1)
    expect(slots[15].total).toBe(1)
    expect(slots[29]).toEqual({ total: 2, errors: 1 })
  })

  test("a replayed tail older than a minute is not counted as arriving now", () => {
    const slots = pulseOf([at(600), at(120), at(5)], now)
    expect(slots.reduce((n, s) => n + s.total, 0)).toBe(1)
  })

  test("continuation lines are part of their record, not lines of their own", () => {
    const slots = pulseOf([at(1), at(1, "error", { cont: true })], now)
    expect(slots[29]).toEqual({ total: 1, errors: 0 })
  })

  test("a line out of order behind an old one is still counted", () => {
    const slots = pulseOf([at(2), at(300), at(1)], now)
    expect(slots.reduce((n, s) => n + s.total, 0)).toBe(2)
  })

  test("the clocks' difference is the smallest gap between writing and arriving", () => {
    const written = new Date(now).toISOString()
    expect(clockSkew(undefined, now + 61_000, written)).toBe(61_000)
    expect(clockSkew(61_000, now + 60_200, written)).toBe(60_200)
    expect(clockSkew(60_200, now + 90_000, written)).toBe(60_200)
    expect(clockSkew(5, now, "not a time")).toBe(5)
  })

  test("a stream with no times draws no pulse rather than a minute of silence", () => {
    expect(pulseOf([{ text: "x", level: "info" }], now)).toBeNull()
    expect(pulseOf([], now)).toBeNull()
  })
})

describe("a lens reading said as a line", () => {
  const danger = { id: "deadlocks", label: "Deadlocks", tone: "danger", hint: "" }
  const plain = { id: "lines", label: "Lines", hint: "" }

  test("takes its tone only once its figure is above zero", () => {
    expect(readingLook(danger, 0).tone).toBeUndefined()
    expect(readingLook(danger, 3).tone).toBe("danger")
    expect(readingLook(plain, 3).tone).toBeUndefined()
  })

  test("draws its shape on a series hue, never the status red", () => {
    expect(readingLook(danger, 3).hue).toBe("var(--chart-3)")
    expect(readingLook(plain, 0).hue).toBe("var(--chart-1)")
    for (const look of [readingLook(danger, 3), readingLook(plain, 3)]) {
      expect(look.hue).not.toMatch(/destructive|danger|red/)
    }
  })

  test("says its count over the window, or a rate for a per-minute reading", () => {
    const window = { minutes: 60 }
    expect(readingShown(plain, { value: 1204 }, window).text).toBe("1,204")
    expect(readingShown(plain, { value: 7, capped: true }, window).text).toBe("7+")
    expect(readingShown({ ...plain, figure: "per_minute" }, { value: 30 }, window).value).toBe(0.5)
    expect(readingShown(plain, undefined, window).text).toBe("—")
  })
})
