import { expect, test } from "bun:test"
import { deliveryOutcome, latestAttempts } from "./delivery"

test("alert histories count pending, delivered and exhausted channels separately", () => {
  expect(deliveryOutcome({ delivered: 0, failed: 0, pending: 1 })).toBe("1 pending")
  expect(deliveryOutcome({ delivered: 2, failed: 1, pending: 3 })).toBe(
    "told 2 channels, 3 pending, 1 failed",
  )
  expect(deliveryOutcome({ delivered: 1, failed: 0 })).toBe("told 1 channel")
})

test("recent messages combine retries without collapsing separate firings, runs or tests", () => {
  const firing = { event: "host.alert.firing" }
  const log = [
    { ...firing, id: 9, alertDeliveryId: 2, status: "delivered" },
    { ...firing, id: 8, alertDeliveryId: 2, status: "failed" },
    { ...firing, id: 7, alertDeliveryId: 1 },
    { ...firing, id: 6 },
    { ...firing, id: 5 },
    { id: 4, runId: 2, event: "run.failed" },
    { id: 3, runId: 2, event: "run.failed" },
    { id: 2, runId: 2, event: "run.started" },
    { id: 1, event: "test" },
  ]
  expect(latestAttempts(log).map((d) => d.id)).toEqual([9, 7, 6, 5, 4, 2, 1])
})
