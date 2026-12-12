import { expect, test } from "bun:test"
import { askWhileBusy, readFrom, readNotes } from "./error-report"

const report = (overrides = {}) => ({
  scope: "all",
  path: "",
  exists: true,
  since: "2026-12-11T12:00:00Z",
  complete: true,
  lines: 0,
  groups: [],
  ...overrides,
})
const source = (path, overrides = {}) => ({
  path,
  exists: true,
  lines: 0,
  complete: true,
  ...overrides,
})

test("one log is named by its path, and a shared one by whose lines were kept", () => {
  expect(readFrom(report({ scope: "main", path: "/var/log/nginx/error.log" }), undefined)).toEqual({
    text: "/var/log/nginx/error.log",
    title: "/var/log/nginx/error.log",
    mono: true,
  })
  expect(
    readFrom(report({ scope: "shared", path: "/var/log/nginx/error.log" }), "app.example.com").text,
  ).toBe("/var/log/nginx/error.log, app.example.com's lines")
})

test("a read of every log counts the files that exist, each with what it held", () => {
  const where = readFrom(
    report({
      sources: [
        source("/var/log/nginx/error.log", { lines: 12 }),
        source("/var/log/nginx/shop.error.log", { lines: 1 }),
        source("/var/log/nginx/new.error.log", { exists: false, note: "Not written yet." }),
      ],
    }),
    undefined,
  )
  expect(where.text).toBe("Read from 2 error logs")
  expect(where.title).toBe(
    [
      "/var/log/nginx/error.log: 12 lines",
      "/var/log/nginx/shop.error.log: 1 line",
      "/var/log/nginx/new.error.log: Not written yet.",
    ].join("\n"),
  )
})

// One report reads at most 32 MB across its files: a log past that is on
// disk and was not opened, which "Read from 3 error logs" would deny.
test("a log left unopened is not counted as read", () => {
  const where = readFrom(
    report({
      complete: false,
      sources: [
        source("/var/log/nginx/error.log", { lines: 40 }),
        source("/var/log/nginx/a.error.log", { lines: 3 }),
        source("/var/log/nginx/b.error.log", {
          complete: false,
          note: "Not read: the report had read as much as it reads at once.",
        }),
      ],
    }),
    undefined,
  )
  expect(where.text).toBe("Read from 2 of 3 error logs")
})

test("what the counts leave out is said once", () => {
  expect(readNotes(report())).toEqual([])
  expect(readNotes(report({ scope: "main", complete: false }))).toEqual([
    "Only the log's last 8 MB was read, so each count is a floor.",
  ])
  expect(readNotes(report({ complete: false, ungrouped: 4 }))).toEqual([
    "A log was longer than the 8 MB read from its end, so each count is a floor.",
    "4 lines of rarer failures are not grouped.",
  ])
  // The server's own note says why the read stopped; ours does not guess beside it.
  expect(
    readNotes(
      report({
        complete: false,
        note: "Not every error log was read before the request ran out of time.",
      }),
    ),
  ).toEqual([
    "Not every error log was read before the request ran out of time. Each count is a floor.",
  ])
})

const busy = () => Object.assign(new Error("busy"), { code: "busy", status: 503 })

test("a busy answer is asked again rather than shown as a failure", async () => {
  let asked = 0
  const report = await askWhileBusy(
    async () => {
      asked++
      if (asked < 3) throw busy()
      return "report"
    },
    undefined,
    { waitMs: 1 },
  )
  expect(report).toBe("report")
  expect(asked).toBe(3)
})

test("a busy answer past the last try, and any other failure, is thrown at once", async () => {
  let asked = 0
  const always = async () => {
    asked++
    throw busy()
  }
  await expect(askWhileBusy(always, undefined, { tries: 2, waitMs: 1 })).rejects.toMatchObject({
    code: "busy",
  })
  expect(asked).toBe(2)

  asked = 0
  const broken = async () => {
    asked++
    throw Object.assign(new Error("unreadable"), { code: "log_unreadable", status: 502 })
  }
  await expect(askWhileBusy(broken, undefined, { waitMs: 1 })).rejects.toMatchObject({
    code: "log_unreadable",
  })
  expect(asked).toBe(1)
})

test("a busy answer that came after the server's own long wait is not asked again past the budget", async () => {
  // Each busy answer arrives after the server waited 30 seconds for the read
  // under way: the first is asked again, the second is past the budget.
  let clock = 0
  let asked = 0
  const slow = async () => {
    asked++
    clock += 30_000
    throw busy()
  }
  await expect(
    askWhileBusy(slow, undefined, { waitMs: 1, budgetMs: 45_000, now: () => clock }),
  ).rejects.toMatchObject({ code: "busy" })
  expect(asked).toBe(2)
})

test("a wait for a busy server ends when the page stops asking", async () => {
  const controller = new AbortController()
  const waiting = askWhileBusy(
    async () => {
      throw busy()
    },
    controller.signal,
    { waitMs: 60_000 },
  )
  // Once the first busy answer is in and the wait has begun.
  await new Promise((resolve) => setTimeout(resolve, 5))
  controller.abort()
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
})
