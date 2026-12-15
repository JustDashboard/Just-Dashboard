import { describe, expect, test } from "bun:test"
import { busyOrder, byBusy } from "./busy-order"

describe("byBusy", () => {
  const rows = [
    { name: "a", cpu: 1, memory: 30 },
    { name: "b", cpu: 5, memory: 10 },
    { name: "c", cpu: 5, memory: 20 },
  ]
  const weigh = (row) => row
  test("leaves the list's own order when nothing is chosen", () => {
    expect(byBusy(rows, "", weigh)).toBe(rows)
  })
  test("puts the heaviest first, keeping ties in the list's order", () => {
    expect(byBusy(rows, "cpu", weigh).map((r) => r.name)).toEqual(["b", "c", "a"])
    expect(byBusy(rows, "memory", weigh).map((r) => r.name)).toEqual(["a", "c", "b"])
  })
})

test("busyOrder reads only the orders it knows", () => {
  expect(busyOrder("cpu")).toBe("cpu")
  expect(busyOrder("memory")).toBe("memory")
  expect(busyOrder("disk")).toBe("")
  expect(busyOrder(undefined)).toBe("")
})
