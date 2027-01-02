import { expect, test } from "bun:test"
import { segmentDestination, segmentTabStop } from "./segments-model"

const options = ["a", "b", "c", "d", "e", "f"].map((value, index) => ({
  value,
  disabled: index % 2 === 0,
}))

test("one tab stop survives a custom or unavailable selection", () => {
  expect(segmentTabStop(options, "d")).toBe(3)
  expect(segmentTabStop(options, "a")).toBe(1)
  expect(segmentTabStop(options, "")).toBe(1)
  expect(segmentTabStop([], "")).toBe(-1)
})

test("arrows wrap, skip disabled choices and follow horizontal direction", () => {
  expect(segmentDestination(options, 1, "ArrowRight", false)).toBe(3)
  expect(segmentDestination(options, 1, "ArrowLeft", false)).toBe(5)
  expect(segmentDestination(options, 1, "ArrowRight", true)).toBe(5)
  expect(segmentDestination(options, 1, "ArrowLeft", true)).toBe(3)
  expect(segmentDestination(options, 1, "ArrowUp", true)).toBe(5)
  expect(segmentDestination(options, 5, "ArrowDown", true)).toBe(1)
  expect(segmentDestination(options, 3, "Home", false)).toBe(1)
  expect(segmentDestination(options, 3, "End", false)).toBe(5)
})

test("a lone choice stays put and a press is left to the native button", () => {
  expect(segmentDestination(options.slice(0, 3), 1, "ArrowRight", false)).toBe(1)
  expect(segmentDestination([], 0, "ArrowLeft", false)).toBe(-1)
  for (const key of [" ", "Enter", "Tab", "Escape", "f"])
    expect(segmentDestination(options, 3, key, false)).toBeUndefined()
})
