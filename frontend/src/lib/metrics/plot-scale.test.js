import { describe, expect, test } from "bun:test"
import { extentOf, merged, place, ticksWithRoom, valueScale } from "./plot-scale"

// The figures here are the ones the chart library this replaced drew. A step
// that changes is an axis that reads differently on every page.
const FITTED = [
  [0, 0.2, [0, 0.05, 0.1, 0.15, 0.2]],
  [0, 3.1, [0, 0.8, 1.6, 2.4, 3.2]],
  [0, 37.4, [0, 10, 20, 30, 40]],
  [0, 91.25, [0, 25, 50, 75, 100]],
  [0, 817, [0, 250, 500, 750, 1000]],
  [0, 3250585, [0, 850000, 1700000, 2550000, 3400000]],
  [0, 16790847488, [0, 4.5e9, 9e9, 13.5e9, 18e9]],
  [-12, 40, [-15, 0, 15, 30, 45]],
  [-7, 0, [-8, -6, -4, -2, 0]],
  [18.6, 21.2, [18.4, 19.2, 20, 20.8, 21.6]],
  // A series that never moved.
  [0, 0, [0, 1, 2, 3, 4]],
  [5, 5, [3, 4, 5, 6, 7]],
  [0.3, 0.3, [0.1, 0.2, 0.3, 0.4, 0.5]],
]

describe("the value axis", () => {
  test("fits its data in round steps", () => {
    for (const [low, high, ticks] of FITTED)
      expect(valueScale(["auto", "auto"], [low, high]).ticks).toEqual(ticks)
  })

  test("tells the ticks of a very large figure apart", () => {
    const ticks = (low, high) => valueScale(["auto", "auto"], [low, high]).ticks
    // A disk of a terabyte that is not being written to.
    const still = 1234567890123
    expect(ticks(still, still)).toEqual([still - 2, still - 1, still, still + 1, still + 2])
    for (const figure of [1e12, 98765432109876, 4e15, 9.1e18, 1e12 + 0.5]) {
      expect(new Set(ticks(figure, figure)).size).toBe(5)
      expect(ticks(figure, figure)).toEqual(ticks(figure, figure).toSorted((a, b) => a - b))
    }
    expect(new Set(ticks(1e12, 1e12 + 1)).size).toBe(5)
  })

  test("runs from zero to a round figure above the data", () => {
    expect(valueScale([0, "auto"], [12, 37.4])).toEqual({
      from: 0,
      to: 40,
      ticks: [0, 10, 20, 30, 40],
    })
  })

  test("keeps the ends it was given, and names the last one", () => {
    expect(valueScale([0, 100], [3, 40]).ticks).toEqual([0, 25, 50, 75, 100])
    expect(valueScale([0, 536870912], [0, 1]).ticks).toEqual([0, 150e6, 300e6, 450e6, 536870912])
  })

  test("stretches rather than lose a reading past a given end", () => {
    const scale = valueScale([0, 100], [3, 140])
    expect(scale.to).toBe(140)
    expect(scale.ticks.at(-1)).toBe(140)
  })

  test("has nothing to say about no data", () => {
    expect(valueScale([0, "auto"], undefined)).toBeUndefined()
  })
})

test("the extent reads the numbers of the columns it was given", () => {
  const rows = [
    { ts: 1, a: 4, b: null },
    { ts: 2, a: -2, b: 900 },
    { ts: 3, b: "7", a: NaN },
  ]
  expect(extentOf(rows, ["a"])).toEqual([-2, 4])
  expect(extentOf(rows, ["a", "b"])).toEqual([-2, 900])
  expect(extentOf(rows, ["c"])).toBeUndefined()
  expect(merged(undefined, [1, 2], [0, 1.5])).toEqual([0, 2])
  expect(merged(undefined, undefined)).toBeUndefined()
})

test("a value stands at its share of the way, and a scale of one value halfway", () => {
  expect(place(25, 0, 100, 200, 0)).toBe(150)
  expect(place(7, 7, 7, 40, 100)).toBe(70)
})

describe("labels with room", () => {
  const across = (places) => places.map((at, value) => ({ value, at }))

  test("the last keeps its label, and is moved in from the edge", () => {
    const shown = ticksWithRoom(across([10, 50, 100]), () => 20, 0, 100, 5)
    expect(shown.at(-1)).toEqual({ value: 2, at: 90 })
  })

  test("the others make way for the ones after them", () => {
    const shown = ticksWithRoom(across([10, 30, 50, 70, 90]), () => 20, 0, 100, 10)
    expect(shown.map((t) => t.value)).toEqual([0, 2, 4])
  })

  test("a value axis runs upwards", () => {
    const shown = ticksWithRoom(across([100, 80, 60]), () => 16, 110, 0, 5)
    expect(shown.map((t) => t.value)).toEqual([0, 2])
  })

  test("a label is measured only where its middle has room", () => {
    const asked = []
    ticksWithRoom(
      across(Array.from({ length: 300 }, (_, i) => i * 3)),
      (value) => {
        asked.push(value)
        return 40
      },
      0,
      900,
      44,
    )
    expect(asked.length).toBeLessThan(90)
  })
})
