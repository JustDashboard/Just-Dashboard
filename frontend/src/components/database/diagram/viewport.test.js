import { expect, test } from "bun:test"
import { diagramArrival, locate } from "./viewport"

const box = (id, x, y = 0, height = 100) => ({ id, position: { x, y }, width: 264, height })
const pair = [box("orders", 0), box("customers", 390)]
const links = [{ from: "orders", to: "customers" }]

for (const width of [320, 390]) {
  test(`the ${width}px opening shows the whole first table and can locate its neighbour at the same scale`, () => {
    const frame = { width, height: 470 }
    const { entry, viewport } = diagramArrival(frame, pair, links)
    expect(entry).toBe("orders")
    expect(viewport.zoom).toBeGreaterThanOrEqual(1)
    for (const table of pair) {
      const move = locate(frame, [table], viewport.zoom)
      const left = move.x + table.position.x * move.zoom
      expect(left).toBeGreaterThanOrEqual(0)
      expect(left + table.width * move.zoom).toBeLessThanOrEqual(width)
    }
  })
}

test("a selected disconnected table stays in view, even when it has many columns", () => {
  const frame = { width: 320, height: 370 }
  const tall = box("log", 2000, 80, 2100)
  const { entry, viewport } = diagramArrival(frame, [...pair, tall], links, "log")
  expect(entry).toBe("log")
  expect(viewport.y + tall.position.y * viewport.zoom).toBeCloseTo(56)
  expect(diagramArrival(frame, [tall], links).entry).toBe("log")
  expect(diagramArrival(frame, [], links)).toBeNull()
})

test("large graphs open on the best connected visible table and a wide pair fits together", () => {
  const frame = { width: 390, height: 450 }
  const distant = Array.from({ length: 60 }, (_, i) => box(String(i), 0, 600 * i))
  const relations = [...links, ...distant.map((n) => ({ from: n.id, to: "customers" }))]
  const { entry } = diagramArrival(frame, [...pair, ...distant], relations)
  expect(entry).toBe("customers")
  expect(diagramArrival(frame, distant, relations).entry).toBe("0")
  const { viewport } = diagramArrival({ width: 960, height: 600 }, pair, links)
  expect(viewport.x).toBeGreaterThan(0)
  expect(viewport.x + 654 * viewport.zoom).toBeLessThan(960)
})
