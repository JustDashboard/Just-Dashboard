import { describe, expect, test } from "bun:test"
import { busyOrder, byBusy } from "./busy-order"

describe("byBusy", () => {
  const rows = [
    { name: "a", cpu: 1, memory: 30 },
    { name: "b", cpu: 5, memory: 10 },
    { name: "c", cpu: 5, memory: 20 },
  ]
  const weigh = (row) => row
  test("leaves the list's own order when nothing it weighs is chosen", () => {
    expect(byBusy(rows, "", weigh)).toBe(rows)
    expect(byBusy(rows, "changed", weigh)).toBe(rows)
  })
  test("puts the heaviest first, keeping ties in the list's order", () => {
    expect(byBusy(rows, "cpu", weigh).map((r) => r.name)).toEqual(["b", "c", "a"])
    expect(byBusy(rows, "memory", weigh).map((r) => r.name)).toEqual(["a", "c", "b"])
  })
  test("puts a row with no reading last, below one that reads nothing", () => {
    const read = [{ name: "off" }, { name: "idle", cpu: 0 }, { name: "busy", cpu: 2 }]
    expect(byBusy(read, "cpu", weigh).map((r) => r.name)).toEqual(["busy", "idle", "off"])
  })
  test("keeps a group together on a tie, where its first row stood", () => {
    // A crashing instance of web is listed first, then api, then web's other.
    const listed = [
      { name: "web#1", app: "web", cpu: 0 },
      { name: "api#0", app: "api", cpu: 0 },
      { name: "web#0", app: "web", cpu: 0 },
    ]
    expect(byBusy(listed, "cpu", weigh, (r) => r.app).map((r) => r.name)).toEqual([
      "web#1",
      "web#0",
      "api#0",
    ])
  })
})

test("busyOrder reads only the orders it knows", () => {
  expect(busyOrder("cpu")).toBe("cpu")
  expect(busyOrder("memory")).toBe("memory")
  expect(busyOrder("changed")).toBe("changed")
  expect(busyOrder("disk")).toBe("")
  expect(busyOrder(undefined)).toBe("")
})
