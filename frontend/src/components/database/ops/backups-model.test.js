import { describe, expect, test } from "bun:test"
import {
  contentsWords,
  holdsWords,
  nameParts,
  newDatabaseProblem,
  originWord,
  restoreEffect,
  restoreReach,
  resultWords,
  scheduledDumps,
  summaryWords,
  tableChoice,
  tookWords,
  transferKind,
  transferResult,
  uploadNameProblem,
} from "./backups-model"

const TABLES = { object: "table", objects: "tables" }
const file = (name, over = {}) => ({
  file: name,
  size: 1000,
  takenAt: "2026-10-02T08:00:00Z",
  format: "pg_dump archive",
  ...over,
})
const job = (id, kind, status, over = {}) => ({
  id,
  kind: `database.transfer.1.${kind}`,
  title: `${kind} shop`,
  status,
  exitCode: 0,
  startedAt: "2026-10-02T08:30:00Z",
  lines: 0,
  ...over,
})

describe("what a transfer job is and what it produced", () => {
  test("the kind is the last word of the job's kind", () => {
    expect(transferKind(job("a", "backup", "running"))).toBe("backup")
    expect(transferKind(job("a", "restore", "running"))).toBe("restore")
    expect(transferKind(job("a", "copy", "running"))).toBe("copy")
    // An import and its cutover are one kind of operation to the lists.
    expect(transferKind({ kind: "database.transfer.4.import" })).toBe("import")
    expect(transferKind({ kind: "database.transfer.4.import-cutover" })).toBe("import")
    expect(transferKind({ kind: "packages.upgrade" })).toBeUndefined()
  })

  test("the result is the last result line, parsed", () => {
    const lines = [
      { stream: "status", text: "Dumping shop" },
      { stream: "stdout", text: '{"not":"the result"}' },
      { stream: "result", text: '{"file":"a.dump","size":12,"tool":"pg_dump"}' },
    ]
    expect(transferResult(lines)).toEqual({ file: "a.dump", size: 12, tool: "pg_dump" })
  })

  test("a job that has not said, or said something that is not an object, has none", () => {
    expect(transferResult([{ stream: "stdout", text: "working" }])).toBeUndefined()
    expect(transferResult([{ stream: "result", text: "done" }])).toBeUndefined()
    expect(transferResult([{ stream: "result", text: "[1,2]" }])).toBeUndefined()
    expect(transferResult([])).toBeUndefined()
  })

  test("a dump's result names the file once and the tool once", () => {
    expect(
      resultWords("backup", {
        file: "a.dump",
        size: 1536,
        summary: "written by pg_dump",
        tool: "pg_dump",
      }),
    ).toBe("a.dump · 1.5 KB · written by pg_dump")
    expect(resultWords("backup", { file: "a.sql", summary: "4 tables", tool: "built-in" })).toBe(
      "a.sql · 4 tables · built-in",
    )
  })

  test("a restore's result says where it went and the safety dump it took", () => {
    expect(resultWords("restore", { database: "shop", safetyDump: "shop-1.dump" })).toBe(
      "into shop · safety dump shop-1.dump",
    )
    expect(resultWords("copy", undefined)).toBe("")
  })
})

describe("what a dump holds", () => {
  test("a dump taken with no options holds everything; one with no description says nothing", () => {
    expect(contentsWords({}, TABLES)).toBe("Everything")
    expect(contentsWords(undefined, TABLES)).toBe("")
  })

  test("the scope and the tables are said together", () => {
    expect(contentsWords({ schemaOnly: true }, TABLES)).toBe("Structure only")
    expect(contentsWords({ dataOnly: true }, TABLES)).toBe("Data only")
    expect(contentsWords({ tables: ["a", "b"] }, TABLES)).toBe("2 tables")
    expect(contentsWords({ tables: ["a"], schemaOnly: true }, TABLES)).toBe("Structure of 1 table")
    expect(contentsWords({ excludeTables: ["a", "b", "c"] }, TABLES)).toBe("All but 3 tables")
    expect(contentsWords({ excludeTables: ["a"], dataOnly: true }, TABLES)).toBe(
      "Data of all but 1 table",
    )
  })

  test("a key–value dump names its numbered databases, and compression is said", () => {
    expect(contentsWords({ databases: [9] }, { object: "key", objects: "keys" })).toBe("Database 9")
    expect(contentsWords({ databases: [0, 3] }, { object: "key", objects: "keys" })).toBe(
      "Databases 0, 3",
    )
    expect(contentsWords({ compression: "gzip" }, TABLES)).toBe("Everything · gzip")
    expect(contentsWords({ compression: "none" }, TABLES)).toBe("Everything · uncompressed")
  })

  test("the engine's own noun is used", () => {
    expect(
      contentsWords({ tables: ["orders"] }, { object: "collection", objects: "collections" }),
    ).toBe("1 collection")
  })

  test("an uploaded dump was not taken with these options: what it holds is not known", () => {
    expect(holdsWords({ contents: {}, origin: "upload" }, TABLES)).toBe("")
    expect(holdsWords({ contents: {}, origin: "dump" }, TABLES)).toBe("Everything")
    expect(holdsWords({ contents: { tables: ["a"] }, origin: "safety" }, TABLES)).toBe("1 table")
  })

  test("on a server that numbers its databases a dump is of numbers, never of everything", () => {
    const keys = { object: "key", objects: "keys" }
    expect(holdsWords({ contents: {}, origin: "dump", database: "9" }, keys, true)).toBe("db 9")
    expect(holdsWords({ contents: {}, origin: "safety", database: "1,2,9" }, keys, true)).toBe(
      "3 numbered databases",
    )
    // A SQL database may be named with digits: only a numbered server reads it as a number.
    expect(holdsWords({ contents: {}, origin: "dump", database: "9" }, TABLES)).toBe("Everything")
    expect(holdsWords({ contents: {}, origin: "upload", database: "9" }, keys, true)).toBe("")
  })

  test("a summary that only names the tool again is left out", () => {
    expect(summaryWords({ summary: "written by pg_dump", tool: "pg_dump", format: "x" })).toBe("")
    expect(summaryWords({ summary: "Written by SQL", format: "SQL" })).toBe("")
    expect(
      summaryWords({ summary: "2 tables, 200031 rows", tool: "built-in", format: "SQL" }),
    ).toBe("2 tables, 200031 rows")
    expect(summaryWords({ format: "SQL" })).toBe("")
    // How many numbered databases is already said as what the dump holds.
    expect(
      summaryWords({ summary: "28100 keys in 10 databases", tool: "built-in", format: "x" }, true),
    ).toBe("28100 keys")
    expect(
      summaryWords({ summary: "6 keys in 1 database", tool: "built-in", format: "x" }, true),
    ).toBe("6 keys")
  })

  test("a long name gives way at its start, and keeps the end that tells dumps apart", () => {
    expect(nameParts("notes.sqlite")).toEqual({ head: "notes.sqlite", tail: "" })
    expect(nameParts("shop_main-new.dump")).toEqual({ head: "shop_m", tail: "ain-new.dump" })
    expect(nameParts("shop_a9-20261002-073954.dump")).toEqual({
      head: "shop_a9-20261002",
      tail: "-073954.dump",
    })
    const { head, tail } = nameParts("redis-all-20261002-080909.jsonl.gz")
    expect(head + tail).toBe("redis-all-20261002-080909.jsonl.gz")
    expect(tail).toHaveLength(12)
  })

  test("an origin is said only when it is not the ordinary one", () => {
    expect(originWord("dump")).toBe("")
    expect(originWord(undefined)).toBe("")
    expect(originWord("upload")).toBe("uploaded")
    expect(originWord("safety")).toBe("safety dump")
  })
})

describe("when the database was last backed up", () => {
  test("a duration is said to the precision it deserves", () => {
    expect(tookWords(undefined)).toBe("")
    expect(tookWords(388)).toBe("under a second")
    expect(tookWords(2400)).toBe("2.4 s")
    expect(tookWords(95_000)).toBe("1m 35s")
  })
})

describe("names the server would refuse", () => {
  test("an uploaded dump's name", () => {
    expect(uploadNameProblem("shop-2026.sql.gz")).toBeUndefined()
    expect(uploadNameProblem("")).toBeDefined()
    expect(uploadNameProblem("my dump.sql")).toBeDefined()
    expect(uploadNameProblem("../etc/passwd")).toBeDefined()
    expect(uploadNameProblem(".hidden")).toBeDefined()
    expect(uploadNameProblem("a.dump.meta.json")).toContain(".meta.json")
    expect(uploadNameProblem("a.dump", ["a.dump"])).toContain("already kept")
  })

  test("a new database's name is letters, digits and underscores, and not the connection's own", () => {
    const sql = { numbered: false, current: "shop" }
    expect(newDatabaseProblem("shop_copy", sql)).toBeUndefined()
    expect(newDatabaseProblem("", sql)).toBeDefined()
    expect(newDatabaseProblem("shop-copy", sql)).toBeDefined()
    expect(newDatabaseProblem("9lives", sql)).toBeDefined()
    expect(newDatabaseProblem("SHOP", sql)).toContain("this connection")
  })

  test("on a server that numbers its databases the name is a number", () => {
    const numbered = { numbered: true, current: "9" }
    expect(newDatabaseProblem("12", numbered)).toBeUndefined()
    expect(newDatabaseProblem("twelve", numbered)).toBeDefined()
    expect(newDatabaseProblem("9", numbered)).toContain("this connection")
    expect(newDatabaseProblem("09", numbered)).toContain("this connection")
    expect(newDatabaseProblem("0", { numbered: true, current: "" })).toContain("this connection")
  })
})

describe("what a restore does, by what the dump is", () => {
  test("each format has its own sentence", () => {
    expect(restoreEffect(file("a", { format: "pg_dump archive" }))).toContain(
      "dropped and recreated",
    )
    expect(restoreEffect(file("a", { format: "SQLite file" }))).toContain(".bak")
    expect(restoreEffect(file("a", { format: "JSON Lines" }))).toContain("left as it is")
    expect(restoreEffect(file("a", { format: "archive" }))).toContain("collection")
    expect(restoreEffect(file("a", { format: "SQL" }))).toContain("Every table")
  })

  test("a script somebody uploaded runs as written", () => {
    expect(restoreEffect(file("a", { format: "compressed SQL", origin: "upload" }))).toContain(
      "as written",
    )
  })
})

describe("where a key–value dump goes back to", () => {
  test("a dump of the connection's own number reaches nothing else", () => {
    expect(restoreReach({ database: "9" }, "9")).toEqual({
      numbers: ["9"],
      others: [],
      here: "db 9",
      several: false,
    })
  })

  test("a dump of several numbers names the ones that are not the connection's", () => {
    const reach = restoreReach({ database: "1,2,9,10" }, "9")
    expect(reach.others).toEqual(["1", "2", "10"])
    expect(reach.here).toBe("databases 1, 2, 9, 10")
    expect(reach.several).toBe(true)
  })

  test("a connection with no number named is on database 0", () => {
    expect(restoreReach({ database: "0,3" }, "").others).toEqual(["3"])
    expect(restoreReach({ database: "0" }, "").others).toEqual([])
  })

  test("a dump of one other number is not this connection's", () => {
    const reach = restoreReach({ database: "3" }, "9")
    expect(reach.others).toEqual(["3"])
    expect(reach.here).toBe("db 3")
    expect(reach.several).toBe(false)
  })

  test("a dump that does not say what it holds is of an unknown number of them", () => {
    const reach = restoreReach({}, "9")
    expect(reach.numbers).toEqual([])
    expect(reach.others).toEqual([])
    expect(reach.several).toBe(true)
    expect(reach.here).toContain("numbered databases")
  })
})

describe("the form and the schedule", () => {
  test("a table choice with nothing ticked asks for every table", () => {
    expect(tableChoice("all", ["a"])).toEqual({})
    expect(tableChoice("only", [])).toEqual({})
    expect(tableChoice("only", ["a", "b"])).toEqual({ tables: ["a", "b"] })
    expect(tableChoice("except", ["a"])).toEqual({ excludeTables: ["a"] })
  })

  test("all matching jobs are shown with the next active run first", () => {
    const jobs = [
      { id: 1, name: "weekly", enabled: true, databaseDumps: [7], nextRun: "2026-10-09T03:00:00Z" },
      {
        id: 2,
        name: "nightly",
        enabled: true,
        databaseDumps: [7],
        nextRun: "2026-10-03T03:00:00Z",
      },
      { id: 3, name: "other", enabled: true, databaseDumps: [8], nextRun: "2026-10-02T10:00:00Z" },
      { id: 4, name: "paused", enabled: false, databaseDumps: [9, 7] },
    ]
    expect(scheduledDumps(jobs, 7).map((job) => job.name)).toEqual(["nightly", "weekly", "paused"])
    expect(scheduledDumps(jobs, 9)).toEqual([jobs[3]])
    expect(scheduledDumps(jobs, 1)).toEqual([])
  })
})
