import { describe, expect, test } from "bun:test"
import {
  canCutOver,
  copyFinished,
  copyShare,
  importNameProblem,
  importStage,
  importSteps,
  importTitle,
  isLive,
  lagWords,
  progressWords,
  replicationPath,
  EMPTY_SOURCE,
  sourceDsn,
  sourceProduct,
  sourceTotals,
  sourceWords,
  statusWords,
  suggestedDatabase,
  tableLine,
  tableStateWords,
} from "./model"

const record = (patch = {}) => ({
  id: 1,
  name: "jd_import_shop",
  mode: "replication",
  status: "replicating",
  database: "shop_copy",
  source: { address: "db.example.com:5432", user: "reader", database: "shop" },
  structureOnly: false,
  publicationMade: true,
  startedBy: "ana",
  createdAt: "2026-10-17T10:00:00Z",
  updatedAt: "2026-10-17T10:00:00Z",
  ...patch,
})

const subscription = (states) => ({
  exists: true,
  enabled: true,
  applying: true,
  errors: 0,
  ready: states.filter((state) => state === "ready").length,
  tables: states.map((state, index) => ({
    schema: "public",
    name: `t${index}`,
    state,
    rowsCopied: -1,
  })),
})

describe("the spine", () => {
  test("a replication ends in a cutover and a stream in its copy", () => {
    expect(importSteps("replication").map((step) => step.key)).toEqual([
      "source",
      "plan",
      "copy",
      "cutover",
    ])
    expect(importSteps("stream").map((step) => step.key)).toEqual(["source", "plan", "copy"])
  })

  test("one decision sets the step, question and whether to ask for cutover", () => {
    expect(importStage("replication", false).step).toBe(0)
    expect(importStage("replication", true).step).toBe(1)
    const ready = {
      import: record(),
      subscription: subscription(["ready"]),
      lag: { exists: true, active: true, bytes: 0 },
    }
    const at = (patch = {}, read = "current") =>
      importStage("replication", false, { ...ready, ...patch }, read)
    expect(at()).toMatchObject({ step: 3, question: "Ready to cut over?", ready: true })
    const copy = { step: 2, ready: false, question: "How far has it got?" }
    for (const changed of [
      { import: record({ status: "running" }) },
      { subscription: undefined },
      { subscription: subscription([]) },
      { subscription: subscription(["ready", "copying"]) },
      { subscription: { ...ready.subscription, enabled: false } },
      { subscription: { ...ready.subscription, applying: false } },
      { lag: undefined },
      { lag: { ...ready.lag, exists: false } },
      { lag: { ...ready.lag, active: false } },
      { lag: { ...ready.lag, bytes: -1 } },
      { lag: { ...ready.lag, bytes: null } },
      { lag: { ...ready.lag, bytes: undefined } },
      { sourceError: "Source unavailable" },
    ])
      expect(at(changed)).toMatchObject(copy)
    for (const read of ["loading", "failed"]) expect(at({}, read)).toMatchObject(copy)
    expect(at({ import: record({ status: "cutting" }) })).toMatchObject({
      step: 3,
      question: "How is the cutover going?",
      ready: false,
    })
    expect(at({ import: record({ status: "done" }) })).toMatchObject({ step: 4, ready: false })
    const stream = at({ import: record({ mode: "stream", status: "done" }) })
    expect(stream).toMatchObject({ step: 3, ready: false })
    expect(stream.steps.at(-1).key).toBe("copy")
    for (const status of ["failed", "cancelled"])
      expect(at({ import: record({ status }) })).toMatchObject({
        step: 2,
        question: "What happened?",
        ready: false,
      })
  })

  test("a healthy copy can start the final wait while the live WAL position moves", () => {
    const live = {
      import: record(),
      subscription: subscription(["ready", "ready"]),
      lag: { exists: true, active: true, bytes: 256 },
    }
    expect(replicationPath(live)).toMatchObject({
      arriving: true,
      settled: false,
      lag: { words: "256 B behind" },
    })
    expect(canCutOver(live)).toBe(true)
    const stage = importStage("replication", false, live)
    expect(stage).toMatchObject({ step: 3, question: "Ready for the final catch-up?", ready: true })
    expect(stage.note).toContain("Stop writes")
    expect(stage.note).toContain("up to 15 minutes")
    for (const read of ["loading", "failed"])
      expect(importStage("replication", false, live, read).ready).toBe(false)
    for (const patch of [
      { subscription: subscription(["ready", "copying"]) },
      { subscription: { ...live.subscription, enabled: false } },
      { subscription: { ...live.subscription, applying: false } },
      { lag: { ...live.lag, active: false } },
      { sourceError: "Source unavailable" },
    ])
      expect(canCutOver({ ...live, ...patch })).toBe(false)
  })
})

describe("words", () => {
  test("a status has a word and a tone, and only three hold something", () => {
    expect(statusWords("cutting")).toEqual({ word: "cutting over", tone: "notice" })
    expect(statusWords("cancelled").word).toBe("stopped")
    expect(["running", "replicating", "cutting"].every(isLive)).toBe(true)
    expect(["done", "failed", "cancelled"].some(isLive)).toBe(false)
  })

  test("how far behind the target is", () => {
    expect(lagWords(undefined)).toBe("—")
    expect(lagWords({ exists: false, active: false, bytes: 0 })).toBe("no slot")
    expect(lagWords({ exists: true, active: true, bytes: -1 })).toBe("waiting for confirmation")
    expect(lagWords({ exists: true, active: true, bytes: 0 })).toBe("caught up")
    expect(lagWords({ exists: true, active: true, bytes: 3 * 1024 * 1024 })).toBe("3.0 MB behind")
  })

  test("a table's state is a word the page does not have to invent", () => {
    expect(tableStateWords("synchronizing")).toBe("catching up")
    expect(tableLine({ schema: "public", name: "orders" })).toBe("orders")
    expect(tableLine({ schema: "shop", name: "orders" })).toBe("shop.orders")
  })

  test("the title says from where to where", () => {
    expect(importTitle(record())).toBe("shop on db.example.com:5432 → shop_copy")
    expect(importTitle({ source: { address: "cache:6379" }, database: "3" })).toBe("cache:6379 → 3")
  })

  test("an engine that stages its dump says which half it is on", () => {
    const at = (phase, bytes = 0) => ({
      phase,
      tables: 0,
      tablesDone: 0,
      rows: 0,
      estimatedRows: 0,
      bytes,
    })
    expect(progressWords(at("dumping"))).toBe("Reading the source into a dump")
    expect(progressWords(at("loading", 3 * 1024 * 1024))).toBe("Loading the dump · 3.0 MB")
  })

  test("a streamed copy is told in the figures it has", () => {
    expect(progressWords(undefined)).toBe("Starting")
    expect(
      progressWords({
        phase: "copying",
        tables: 0,
        tablesDone: 0,
        rows: 0,
        estimatedRows: 0,
        bytes: 0,
      }),
    ).toBe("Starting")
    expect(
      progressWords({
        phase: "copying",
        tables: 12,
        tablesDone: 3,
        rows: 1200,
        estimatedRows: 5000,
        bytes: 2048,
      }),
    ).toBe("3 of 12 tables · 1,200 rows · 2.0 KB read")
  })
})

describe("how far a copy has got", () => {
  test("a replication counts its tables", () => {
    const live = {
      import: record(),
      subscription: subscription(["ready", "copying", "waiting", "ready"]),
    }
    expect(copyShare(live)).toBe(50)
    expect(copyFinished(live)).toBe(false)
    expect(copyShare({ import: record() })).toBeUndefined()
  })

  test("a stream counts its rows against an estimate, and never claims to be done", () => {
    const stream = record({ mode: "stream", status: "running" })
    const at = (rows, estimatedRows, tables = 4, tablesDone = 1) => ({
      import: stream,
      progress: { phase: "copying", tables, tablesDone, rows, estimatedRows, bytes: 0 },
    })
    expect(copyShare(at(250, 1000))).toBe(25)
    expect(copyShare(at(5000, 1000))).toBe(99)
    // With no estimate it falls back to the tables.
    expect(copyShare(at(250, 0, 4, 1))).toBe(25)
    expect(copyShare({ import: stream })).toBeUndefined()
  })

  test("a cutover is asked for only once every table is ready", () => {
    const copying = { import: record(), subscription: subscription(["ready", "copying"]) }
    const ready = {
      import: record(),
      subscription: subscription(["ready", "ready"]),
      lag: { exists: true, active: true, bytes: 0 },
    }
    expect(canCutOver(copying)).toBe(false)
    expect(canCutOver(ready)).toBe(true)
    expect(canCutOver({ ...ready, import: record({ status: "cutting" }) })).toBe(false)
    expect(canCutOver({ ...ready, import: record({ mode: "stream" }) })).toBe(false)
    expect(canCutOver({ import: record(), subscription: subscription([]) })).toBe(false)
    expect(canCutOver({ import: record() })).toBe(false)
  })
})

describe("names", () => {
  test("a publication's name is one the server accepts", () => {
    expect(importNameProblem("jd_import_shop")).toBeUndefined()
    expect(importNameProblem("Shop")).toBeDefined()
    expect(importNameProblem("1shop")).toBeDefined()
    expect(importNameProblem("a".repeat(51))).toBeDefined()
    expect(importNameProblem("")).toBeDefined()
  })

  test("the new database is the source's name, unless that is taken", () => {
    expect(suggestedDatabase("shop", ["postgres"])).toBe("shop")
    expect(suggestedDatabase("shop", ["Shop"])).toBe("shop_2")
    expect(suggestedDatabase("shop", ["shop", "shop_2"])).toBe("shop_3")
    expect(suggestedDatabase("my-shop!", [])).toBe("my_shop")
    expect(suggestedDatabase("2024", [])).toBe("db_2024")
    expect(suggestedDatabase("", [])).toBe("imported")
  })
})

describe("what a source holds", () => {
  test("a table nobody counted is not a table of no rows", () => {
    const totals = sourceTotals([
      { estimatedRows: 100, size: 10 },
      { estimatedRows: -1, size: 5 },
    ])
    expect(totals).toEqual({ tables: 2, rows: 100, size: 15, uncounted: true })
    expect(sourceTotals([]).uncounted).toBe(false)
  })
  test("its product is named once, whichever way the server describes itself", () => {
    expect(
      sourceProduct({ version: "PostgreSQL 16.4", flavor: "postgres", flavorLabel: "PostgreSQL" }),
    ).toBe("PostgreSQL 16.4")
    expect(sourceProduct({ version: "8.0.36", flavor: "mysql", flavorLabel: "MySQL" })).toBe(
      "MySQL 8.0.36",
    )
    expect(sourceProduct({ flavor: "mongodb" })).toBe("mongodb")
    expect(sourceProduct({})).toBe("")
  })
  test("is said in one line, with the rows as the estimate they are", () => {
    const counted = { tables: 84, rows: 1_204_000, size: 3 * 1024 ** 3, uncounted: false }
    expect(sourceWords(counted, 12)).toBe("84 tables, about 1,204,000 rows, 3.0 GB, 12 sequences")
    expect(sourceWords({ tables: 1, rows: 1, size: 0, uncounted: true }, 1)).toBe(
      "1 table, at least 1 row, 0 B, 1 sequence",
    )
  })
})

describe("the picture of a replication", () => {
  const tables = (states) =>
    states.map((state, at) => ({ schema: "public", name: `t${at}`, state }))
  const subscription = (patch = {}) => ({
    exists: true,
    enabled: true,
    tables: tables(["ready", "copying"]),
    ready: 1,
    applying: true,
    errors: 0,
    ...patch,
  })
  test("moves while tables or changes are still on their way, and says how far behind", () => {
    const path = replicationPath({
      subscription: subscription(),
      lag: { exists: true, active: true, bytes: 2_516_582 },
    })
    expect(path).toMatchObject({
      subscribed: true,
      applying: true,
      arriving: true,
      settled: false,
      lag: { words: "2.4 MB behind", tone: "default" },
      errors: { words: "no errors", tone: "default" },
      copied: "1 of 2 tables copied",
    })
  })
  test("is still once every table is in and the target has caught up", () => {
    const path = replicationPath({
      subscription: subscription({ tables: tables(["ready", "ready"]), ready: 2 }),
      lag: { exists: true, active: true, bytes: 0 },
    })
    expect(path).toMatchObject({ arriving: false, settled: true, lag: { words: "caught up" } })
  })
  test("a slot nobody reads is a warning on the line, and nothing moves", () => {
    const path = replicationPath({
      subscription: subscription({ applying: false, errors: 3 }),
      lag: { exists: true, active: false, bytes: 1024 },
    })
    expect(path).toMatchObject({
      applying: false,
      arriving: false,
      settled: false,
      lag: { words: "1.0 KB behind", tone: "warning", note: "the slot is not in use" },
      errors: { words: "3 errors", tone: "danger" },
    })
  })
  test("before there is a subscription nothing is copied, and errors are not guessed", () => {
    expect(replicationPath({})).toMatchObject({
      subscribed: false,
      arriving: false,
      settled: false,
      lag: { words: "—" },
      copied: "nothing copied yet",
    })
    // A server older than PostgreSQL 15 does not count them.
    const old = replicationPath({ subscription: subscription({ errors: -1 }) })
    expect(old.errors.words).toBeUndefined()
    expect(old.errors.title).toMatch(/PostgreSQL 15/)
  })
})

describe("the source's address", () => {
  test("fields are written as the engine's own string, and nothing is sent until there is a host", () => {
    expect(sourceDsn("postgres", EMPTY_SOURCE)).toBe("")
    const typed = {
      ...EMPTY_SOURCE,
      fields: {
        ...EMPTY_SOURCE.fields,
        host: "db.example.com",
        user: "reader",
        password: "p@ss",
        database: "shop",
      },
    }
    const dsn = sourceDsn("postgres", typed)
    expect(dsn.startsWith("postgres://reader:p%40ss@db.example.com")).toBe(true)
    expect(dsn).toContain("/shop")
  })

  test("a string pasted whole is used as it is", () => {
    const pasted = { ...EMPTY_SOURCE, shape: "url", pasted: " postgres://u:p@h:5432/d " }
    expect(sourceDsn("postgres", pasted)).toBe("postgres://u:p@h:5432/d")
    expect(sourceDsn("postgres", { ...pasted, pasted: "   " })).toBe("")
  })
})
