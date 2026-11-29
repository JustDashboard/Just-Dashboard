import { describe, expect, test } from "bun:test"
import { makeRoom, nearestFree, overlaps, union } from "./map-room"

const rect = (x, y, width, height) => ({ x, y, width, height })

describe("overlaps", () => {
  test("two rectangles closer than the gap overlap; at the gap they do not", () => {
    expect(overlaps(rect(0, 0, 100, 100), rect(50, 50, 100, 100))).toBe(true)
    expect(overlaps(rect(0, 0, 100, 100), rect(100, 0, 100, 100))).toBe(false)
    expect(overlaps(rect(0, 0, 100, 100), rect(110, 0, 100, 100), 24)).toBe(true)
    expect(overlaps(rect(0, 0, 100, 100), rect(124, 0, 100, 100), 24)).toBe(false)
  })

  test("the union holds both", () => {
    expect(union(rect(0, 0, 10, 10), rect(-5, 20, 10, 10))).toEqual(rect(-5, 0, 15, 30))
  })
})

describe("nearestFree", () => {
  test("a place already clear is kept", () => {
    expect(nearestFree(rect(0, 0, 100, 100), [rect(300, 0, 100, 100)], 24)).toEqual({ x: 0, y: 0 })
  })

  test("over another, it goes the shortest way out, the gap clear of it", () => {
    // Mostly to the right of it: out to its right.
    expect(nearestFree(rect(80, 10, 100, 100), [rect(0, 0, 100, 400)], 24)).toEqual({
      x: 124,
      y: 10,
    })
    // Mostly under it: out under it.
    expect(nearestFree(rect(10, 90, 100, 100), [rect(0, 0, 400, 100)], 24)).toEqual({
      x: 10,
      y: 124,
    })
  })

  test("it never lands on another obstacle on the way out", () => {
    const obstacles = [rect(0, 0, 100, 100), rect(124, 0, 100, 100)]
    const at = nearestFree(rect(60, 0, 100, 100), obstacles, 24)
    const placed = rect(at.x, at.y, 100, 100)
    for (const o of obstacles) expect(overlaps(placed, o, 24)).toBe(false)
  })

  test("a tie goes on the way the atlas reads", () => {
    const obstacles = [rect(0, 0, 100, 100)]
    // Equally near on every side: on to the right, the way the atlas reads.
    expect(nearestFree(rect(0, 0, 100, 100), obstacles, 0)).toEqual({ x: 100, y: 0 })
    // Equally near over and under: under.
    expect(nearestFree(rect(0, 0, 100, 100), [rect(-50, 0, 200, 100)], 0)).toEqual({
      x: 0,
      y: 100,
    })
  })

  test("a place worked out from a fractional edge is not taken for over it", () => {
    // Taking the gap and the width off the obstacle's edge and adding them back came out a hair
    // over it, so the place 14 to the left was passed by for one 69 above.
    for (const [o, r] of [
      [rect(5.9, 9.4, 100.3, 60.1), rect(-83.5, 14.4, 79.4, 40.3)],
      [rect(14.2, 29, 100.3, 60.1), rect(-69.3, 34, 73.5, 40.3)],
    ]) {
      const at = nearestFree(r, [o], 24)
      expect(at.x).toBeCloseTo(o.x - 24 - r.width, 6)
      expect(at.y).toBe(r.y)
    }
  })

  test("boxed in on every side, it still finds a clear place", () => {
    const obstacles = []
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) obstacles.push(rect(x * 110, y * 110, 100, 100))
    const at = nearestFree(rect(220, 220, 100, 100), obstacles, 10)
    const placed = rect(at.x, at.y, 100, 100)
    for (const o of obstacles) expect(overlaps(placed, o, 10)).toBe(false)
  })
})

describe("makeRoom", () => {
  test("an arrangement already clear moves nothing", () => {
    const moved = makeRoom(
      [
        { id: "a", rect: rect(0, 0, 100, 100) },
        { id: "b", rect: rect(200, 0, 100, 100) },
      ],
      24,
    )
    expect(moved.size).toBe(0)
  })

  test("the first has the say: what it grew over moves out of its way, and only that", () => {
    const moved = makeRoom(
      [
        // Grew to the right, over b.
        { id: "a", rect: rect(0, 0, 260, 100) },
        { id: "b", rect: rect(200, 0, 100, 100) },
        { id: "c", rect: rect(0, 400, 100, 100) },
      ],
      24,
    )
    expect(moved.get("a")).toBeUndefined()
    expect(moved.get("b")).toEqual({ x: 84, y: 0 })
    expect(moved.get("c")).toBeUndefined()
  })

  test("nothing is left over anything, however it was arranged", () => {
    const rects = []
    for (let i = 0; i < 12; i++)
      rects.push({ id: `s${i}`, rect: rect((i % 4) * 60, Math.floor(i / 4) * 40, 200, 150) })
    const moved = makeRoom(rects, 24)
    const placed = rects.map(({ id, rect: r }) => {
      const d = moved.get(id) ?? { x: 0, y: 0 }
      return { ...r, x: r.x + d.x, y: r.y + d.y }
    })
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++)
        expect(overlaps(placed[i], placed[j], 24)).toBe(false)
    }
  })
})
