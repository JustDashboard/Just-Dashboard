import { expect, test } from "bun:test"
import { readFrom, readNotes } from "./error-report"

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
