import { expect, test } from "bun:test"
import { axisRate } from "./in-out"

const MB = 1024 * 1024

test("a rate on an axis tells two lines of one scale apart", () => {
  expect(axisRate(1.6 * MB)).toBe("1.6 MB/s")
  expect(axisRate(2.4 * MB)).toBe("2.4 MB/s")
  expect(axisRate(2 * MB)).toBe("2 MB/s")
  expect(axisRate(12.4 * MB)).toBe("12 MB/s")
  expect(axisRate(0)).toBe("0 B/s")
})
