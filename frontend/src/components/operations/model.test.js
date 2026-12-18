import { expect, test } from "bun:test"
import { operations, searchOperations } from "./model"

const earlier = "2026-12-15T12:00:00Z"
const later = "2026-12-17T12:00:00Z"

test("the active deployment appears once and its link uses the run id, not its number", () => {
  const run = { projectId: 7, id: 12, runNumber: 3, state: "queued", requestedAt: earlier }
  const rows = operations({
    fleet: {
      activeWork: [{ projectName: "Shop", run }],
      deployments: [{ id: 7, name: "Shop", lastRun: run, activeRun: run, recentRuns: [run] }],
    },
    jobs: [{ id: "12", title: "Upgrade", status: "failed", startedAt: later }],
  })
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({
    title: "Shop #3",
    target: { href: "/deploy/7/runs/12" },
    outcome: "In progress",
  })
  expect(rows[1]).toMatchObject({ target: { jobId: "12" }, outcome: "Failed" })
})

test("an imported archive is not an operation and a rollback needs attention", () => {
  const lastRun = { id: 5, startedAt: earlier, endedAt: later, status: "success" }
  const rows = operations({
    backups: [{ id: 2, name: "Accounts", lastRun }, { id: 3, imported: true, lastRun }, { id: 4 }],
    config: { id: "conf", status: "rolled_back", action: "apply", startedAt: earlier },
    update: { id: "up", status: "running", toVersion: "1.2.3", startedAt: earlier },
  })
  expect(rows.map((r) => r.outcome)).toEqual(["In progress", "Finished", "Failed"])
  expect(rows[1].target.href).toBe("/backups/2?run=5")
  expect(searchOperations(rows, "  ROLLED BACK ")).toEqual([rows[2]])
  expect(searchOperations(rows, "backup")).toEqual([rows[1]])
  expect(operations({})).toEqual([])
})
