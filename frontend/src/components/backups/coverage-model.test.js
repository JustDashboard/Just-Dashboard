import { expect, test } from "bun:test"
import { coverageCounts, coverageReading, currentBackup } from "./coverage-model"

const at = new Date(Date.now() - 5 * 3_600_000).toISOString()
const ok = { jobId: 7, enabled: true, state: "backed_up", lastBackupAt: at }
const paused = { ...ok, jobId: 8, enabled: false, state: "paused" }
const resource = (...jobs) => ({ protected: true, coveredBy: jobs, lastBackupAt: at })

test("count only current scheduled evidence, never a paused, manual, stale or unscoped time", () => {
  const jobs = [
    resource(ok, paused),
    resource({ ...ok, state: "verified", restoreVerified: true }),
    resource({ ...ok, state: "manual", manual: true }),
    resource({ ...ok, state: "failed" }),
    resource({ ...ok, state: "overdue" }),
    resource({ ...ok, state: "filtered" }),
    resource({ ...ok, state: "invalid_schedule" }),
    resource({ enabled: true, state: "configured" }, paused),
    resource({ enabled: true }),
    resource(paused),
    resource(),
    { ...resource(), elsewhere: "memory" },
  ]
  expect(coverageCounts(jobs)).toEqual({ total: 11, current: 2, needs: 9, paused: 1 })
  expect(currentBackup(resource({ ...ok, lastBackupAt: undefined }, paused))).toBe(false)
})

test("only the selected job's own archive can read as backed up or restore verified", () => {
  expect(coverageReading({ enabled: true, state: "configured" })).toEqual({
    tone: "warning",
    word: "configured",
    detail: "no matching backup",
  })
  expect(coverageReading(ok).word).toBe("backed up")
  expect(coverageReading({ ...ok, state: "verified", restoreVerified: true }).word).toBe(
    "restore verified",
  )
  expect(coverageReading({ ...ok, state: "failed" })).toMatchObject({
    word: "last run failed",
    tone: "danger",
    detail: expect.stringMatching(/backed up 5h/),
  })
  expect(coverageReading({ ...ok, state: "overdue", restoreVerified: true }).word).toBe(
    "backup overdue",
  )
  expect(coverageReading({ ...ok, state: "restore_failed" })).toMatchObject({
    word: "restore test failed",
    tone: "danger",
    detail: expect.stringMatching(/backed up 5h/),
  })
  expect(coverageReading({ ...ok, manual: true }).word).toBe("manual only")
  expect(coverageReading({ ...paused, state: "manual", manual: true }).word).toBe("manual only")
  expect(coverageReading(paused).word).toBe("backup paused")
})
