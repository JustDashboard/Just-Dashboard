import { expect, test } from "bun:test"
import { backupLines, runPage, runTime } from "./run-model"

test("an older run stays in view after a poll moves it across a page boundary", () => {
  const runs = Array.from({ length: 11 }, (_, i) => ({ id: 20 - i }))
  const first = runPage(runs, 16, 5)
  expect(first.visible.at(-1).id).toBe(16)
  const compact = runPage(runs, 16, 3)
  expect(compact.visible.map((run) => run.id)).toEqual([17, 16, 15])
  expect(compact.older.id).toBe(14)
  expect(first.newer).toBeUndefined()
  expect(first.older.id).toBe(15)
  const next = runPage([{ id: 21 }, ...runs], 16, 5)
  expect(next.visible[0].id).toBe(16)
  expect(next.newer.id).toBe(21)
  expect(next.older.id).toBe(11)
  expect(runPage(runs, 10, 5).older).toBeUndefined()
  expect(runPage(runs, undefined, 5).start).toBe(0)
  expect(runPage(runs, 42, 5).start).toBe(0)
})

test("only an active, local run uses the browser clock", () => {
  const run = { startedAt: "2026-12-19T14:00:00Z", status: "running", duration: "5s" }
  const now = Date.parse(run.startedAt)
  expect(runTime(run, now + 62000)).toBe("1m 2s")
  expect(runTime(run, now - 1000)).toBe("0s")
  expect(runTime({ ...run, startedAt: "" }, now)).toBeUndefined()
  expect(runTime({ ...run, status: "failed" }, now)).toBe("5s")
  expect(runTime({ ...run, imported: true }, now)).toBeUndefined()
})

test("backup output keeps the runner's numbering and distinguishes skipped checks from errors", () => {
  expect(backupLines(" \n")).toEqual([])
  expect(backupLines("  /ERROR.txt\r\n\r\nSKIPPED: no space\nFAILED: interrupted\n")).toEqual([
    { number: 1, text: "  /ERROR.txt", kind: "output" },
    { number: 2, text: "", kind: "output" },
    { number: 3, text: "SKIPPED: no space", kind: "warning" },
    { number: 4, text: "FAILED: interrupted", kind: "error" },
  ])
})
