import { expect, test } from "bun:test"
import { homeViewport, phoneViewport } from "./viewport"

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

test("the home frame fits the usable width after the map rail and inspector move", () => {
  const crowded = [system, { ...system, y: 3000 }]
  expect(homeViewport([system], system, 926, 740)).toBeUndefined()
  const fit = homeViewport(crowded, system, 926, 740)
  expect(fit.zoom).toBeCloseTo(0.815)
  expect(fit.x + system.x * fit.zoom).toBeGreaterThan(16)
  const small = homeViewport(crowded, system, 408, 740)
  expect(small.zoom).toBe(0.5)
  expect(small.x + system.x * small.zoom).toBe(16)
})

test("the short database home is centred below notices without changing its pan or zoom", () => {
  const view = phoneViewport(system, 390, 740, 40, true, true)
  expect(view.zoom).toBe(0.5)
  expect(view.x + system.x * view.zoom).toBe(8)
  expect(view.y + (system.y + system.height / 2) * view.zoom).toBe(390)
  const tall = phoneViewport(system, 390, 240, 60, true, true)
  expect(tall.y + system.y * tall.zoom).toBe(68)
  expect(phoneViewport(system, 390, 740, 0, false, true)).toEqual(
    phoneViewport(system, 390, 740, 0, false),
  )
})

test("the desktop home is only chosen when the atlas cannot be read", () => {
  expect(homeViewport([system], system, 960, 880)).toBeUndefined()
  const far = { ...system, x: 4000 }
  const start = homeViewport([system, far], system, 480, 880)
  expect(start.zoom).toBe(0.5)
  expect(start.x + system.x * start.zoom).toBe(16)
  expect(start.y + (system.y + system.height / 2) * start.zoom).toBe(440)
})
