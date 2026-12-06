import { expect, test } from "bun:test"
import { restoreCheckStatus } from "./restore-check"

test("a restore check with no verdict reads as could not run, not as a failure", () => {
  expect(restoreCheckStatus({ state: "passed" })).toEqual({
    tone: "running",
    label: "Restore check: passed",
  })
  expect(restoreCheckStatus({ state: "failed" })).toEqual({
    tone: "danger",
    label: "Restore check: failed",
  })
  expect(restoreCheckStatus({ state: "cleanup_failed" })).toEqual({
    tone: "danger",
    label: "Restore check: cleanup failed",
  })
  for (const flag of ["noSpace", "unreachable", "interrupted"]) {
    expect(restoreCheckStatus({ state: "failed", [flag]: true })).toEqual({
      tone: "warning",
      label: "Restore check: could not run",
    })
  }
  expect(restoreCheckStatus({ state: "cleanup_failed", unreachable: true }).label).toBe(
    "Restore check: could not run",
  )
})
