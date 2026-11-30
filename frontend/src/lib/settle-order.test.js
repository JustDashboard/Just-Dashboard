import { describe, expect, test } from "bun:test"
import { OVERTAKE, sameOrder, settleOrder } from "./settle-order"
import * as band from "@/components/bar-reading-model"

const parts = (values) => Object.entries(values).map(([key, value]) => ({ key, value }))

describe("settleOrder", () => {
  test("the first reading is heaviest first", () => {
    expect(settleOrder([], parts({ a: 1, b: 3, c: 2 }))).toEqual(["b", "c", "a"])
  })

  test("two parts within a rounding of each other keep their places", () => {
    const order = settleOrder(["a", "b"], parts({ a: 100, b: 110 }))
    expect(order).toEqual(["a", "b"])
  })

  test("a part that has clearly overtaken the one above it moves up", () => {
    expect(settleOrder(["a", "b"], parts({ a: 100, b: 200 }))).toEqual(["b", "a"])
  })

  test("a part that clears several climbs past all of them", () => {
    expect(settleOrder(["a", "b", "c"], parts({ a: 10, b: 9, c: 50 }))).toEqual(["c", "a", "b"])
  })

  test("a part that has gone leaves, and the rest hold", () => {
    expect(settleOrder(["a", "b", "c"], parts({ a: 3, c: 3.5 }))).toEqual(["a", "c"])
  })

  test("a new part joins by its value", () => {
    expect(settleOrder(["a", "c"], parts({ a: 10, b: 5, c: 1 }))).toEqual(["a", "b", "c"])
    expect(settleOrder(["a"], parts({ a: 10, b: 1 }))).toEqual(["a", "b"])
  })

  test("nothing at all is nothing", () => {
    expect(settleOrder(["a"], [])).toEqual([])
  })
})

test("sameOrder compares places, not membership", () => {
  expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true)
  expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false)
  expect(sameOrder(["a"], ["a", "b"])).toBe(false)
})

// The band reads the same functions until it leaves the product.
test("the band's model re-exports the order it was drawn in", () => {
  expect(band.settleOrder).toBe(settleOrder)
  expect(band.sameOrder).toBe(sameOrder)
  expect(band.OVERTAKE).toBe(OVERTAKE)
})
