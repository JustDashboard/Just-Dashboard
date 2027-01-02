/**
 * The outlines a chart draws: a curve through every reading that never rises
 * above or dips below the two it runs between (Steffen's monotone cubic), and
 * the ground under it. A reading that is missing breaks both.
 */

export type Point = { x: number; y: number | null }

/** A thousandth of a pixel, past which a longer number only makes a longer path. */
const short = (value: number) => Math.round(value * 1000) / 1000

type Known = { x: number; y: number }

/** The stretches of readings between the gaps, less any that stands exactly on the one before. */
function stretches(points: Point[]): Known[][] {
  const out: Known[][] = []
  let run: Known[] = []
  for (const { x, y } of points) {
    if (y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      if (run.length) out.push(run)
      run = []
      continue
    }
    const before = run[run.length - 1]
    if (!before || before.x !== x || before.y !== y) run.push({ x, y })
  }
  if (run.length) out.push(run)
  return out
}

/** The slope through the middle one of three readings: level where the curve turns. */
function slopeAt(a: Known, b: Known, c: Known): number {
  const h0 = b.x - a.x
  const h1 = c.x - b.x
  const s0 = (b.y - a.y) / (h0 || (h1 < 0 ? -0 : 0))
  const s1 = (c.y - b.y) / (h1 || (h0 < 0 ? -0 : 0))
  const p = (s0 * h1 + s1 * h0) / (h0 + h1)
  const sign = (s0 < 0 ? -1 : 1) + (s1 < 0 ? -1 : 1)
  return sign * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0
}

/** The slope at an end, from the one beside it. */
function endSlope(a: Known, b: Known, beside: number): number {
  const h = b.x - a.x
  return h ? ((3 * (b.y - a.y)) / h - beside) / 2 : beside
}

/** The commands that carry a pen from the first reading of a stretch to its last. */
function through(run: Known[]): string {
  if (run.length < 2) return ""
  if (run.length === 2) return `L${short(run[1].x)},${short(run[1].y)}`
  let path = ""
  let before = 0
  for (let i = 0; i < run.length - 1; i++) {
    const a = run[i]
    const b = run[i + 1]
    const after = i + 2 < run.length ? slopeAt(a, b, run[i + 2]) : endSlope(a, b, before)
    if (i === 0) before = endSlope(a, b, after)
    const third = (b.x - a.x) / 3
    path += `C${short(a.x + third)},${short(a.y + third * before)},${short(b.x - third)},${short(b.y - third * after)},${short(b.x)},${short(b.y)}`
    before = after
  }
  return path
}

export function linePath(points: Point[]): string {
  return stretches(points)
    .map(
      (run) =>
        `M${short(run[0].x)},${short(run[0].y)}${through(run)}${run.length === 1 ? "Z" : ""}`,
    )
    .join("")
}

/** The ground between a line and its baseline: one height, or the layer beneath in a stack. */
export function areaPath(points: Point[], base: number | Point[]): string {
  if (typeof base === "number") {
    return stretches(points)
      .map((run) => {
        const floor = short(base)
        return `M${short(run[0].x)},${short(run[0].y)}${through(run)}L${short(run[run.length - 1].x)},${floor}L${short(run[0].x)},${floor}Z`
      })
      .join("")
  }
  const floors = stretches(points.map(({ x, y }, i) => ({ x, y: y === null ? null : base[i].y })))
  return stretches(points)
    .map((run, i) => {
      const under = [...floors[i]].reverse()
      return `M${short(run[0].x)},${short(run[0].y)}${through(run)}L${short(under[0].x)},${short(under[0].y)}${through(under)}Z`
    })
    .join("")
}
