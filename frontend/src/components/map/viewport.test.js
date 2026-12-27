import { expect, test } from "bun:test"
import { phoneViewport } from "./viewport"

const system = { x: 200, y: 400, width: 1000, height: 500 }

test("a linked system fits below the measured notices and above the landscape pane bar", () => {
  const { x, y, zoom } = phoneViewport(system, 844, 266, 100, false)
  expect(zoom).toBe(0.3)
  expect(x + system.x * zoom).toBe(272)
  expect(y + system.y * zoom).toBe(108)
  expect(y + (system.y + system.height) * zoom).toBe(258)
})

test("portrait still fits the width, keeping the head at the top", () => {
  const { x, y, zoom } = phoneViewport(system, 390, 740, 0, false)
  expect(zoom).toBe(0.374)
  expect(x + system.x * zoom).toBeCloseTo(8)
  expect(y + system.y * zoom).toBeCloseTo(8)
})

test("the default system opens at a readable size, even when it needs a pan", () => {
  const { x, y, zoom } = phoneViewport(system, 390, 240, 60, true)
  expect(zoom).toBe(0.5)
  expect(x + system.x * zoom).toBe(8)
  expect(y + system.y * zoom).toBe(68)
})
