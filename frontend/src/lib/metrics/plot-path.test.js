import { expect, test } from "bun:test"
import { areaPath, linePath } from "./plot-path"

const points = (...ys) => ys.map((y, i) => ({ x: i * 10, y }))
const RUN = points(80, 60, 64, 10, 10)
const TOP =
  "M0,80C3.333,70,6.667,60,10,60C13.333,60,16.667,64,20,64" +
  "C23.333,64,26.667,10,30,10C33.333,10,36.667,10,40,10"

// The curve passes through every reading and never past one: 10 and 10 are
// joined by a flat line, not by a dip the server never had.
test("a line runs through its readings without passing them", () => {
  expect(linePath(RUN)).toBe(TOP)
})

test("a line stops at a missing reading and starts again after it", () => {
  expect(linePath(points(80, 60, null, 10, 20))).toBe("M0,80L10,60M30,10L40,20")
})

test("one reading between two holes is a point", () => {
  expect(linePath(points(80, 60, null, 5))).toBe("M0,80L10,60M30,5Z")
})

test("an area closes on its ground", () => {
  expect(areaPath(points(80, 60, null, 10, 20), 100)).toBe(
    "M0,80L10,60L10,100L0,100ZM30,10L40,20L40,100L30,100Z",
  )
})

test("a layer closes on the one below it", () => {
  expect(areaPath(RUN, points(90, 80, 80, 40, 30))).toBe(
    `${TOP}L40,30C36.667,31.667,33.333,33.333,30,40C26.667,46.667,23.333,80,20,80` +
      "C16.667,80,13.333,80,10,80C6.667,80,3.333,85,0,90Z",
  )
})
