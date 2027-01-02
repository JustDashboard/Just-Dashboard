/**
 * The arithmetic of a chart's axes: which figures the scale runs between, where
 * its ticks fall and how the labels keep off one another. Pure, so what a chart
 * says about its numbers is held by unit tests rather than by looking at it.
 */

/** How many ticks a value axis aims for. */
const TICKS = 5

/** From here on a number has no digits to spare behind its point. */
const HUGE = 1e15

/**
 * A division of two decimals is seldom the decimal it stands for: 0.3 / 0.1 is 2.9999999999999996.
 * Twelve digits settle that. They are too few for the bytes of a large disk, whose ticks would all
 * come out as one figure, so a whole number is left as it is and a large one keeps more of them.
 */
function exact(value: number): number {
  const size = Math.abs(value)
  if (Number.isInteger(value) && size < HUGE) return value
  return Number(value.toPrecision(size >= 1e9 && size < HUGE ? 15 : 12))
}

export type Bound = number | string
export type Extent = [number, number]

/** The lowest and highest number of these columns, and nothing when no row has one. */
export function extentOf(rows: Record<string, unknown>[], keys: string[]): Extent | undefined {
  let low = Infinity
  let high = -Infinity
  for (const row of rows) {
    for (const key of keys) {
      const value = row[key]
      if (typeof value !== "number" || !Number.isFinite(value)) continue
      if (value < low) low = value
      if (value > high) high = value
    }
  }
  return low <= high ? [low, high] : undefined
}

export function merged(...extents: (Extent | undefined)[]): Extent | undefined {
  return extents.reduce(
    (all, one) =>
      all && one ? [Math.min(all[0], one[0]), Math.max(all[1], one[1])] : (all ?? one),
    undefined,
  )
}

export type Scale = { from: number; to: number; ticks: number[] }

/**
 * The value axis over `data`, for the domain a chart asked for: a figure is an
 * end the scale starts from, `"auto"` is the data's own. The data always fits:
 * a reading past a fixed end stretches the scale rather than leaving it.
 */
export function valueScale(domain: [Bound, Bound], data: Extent | undefined): Scale | undefined {
  if (!data) return undefined
  const from = Math.min(typeof domain[0] === "number" ? domain[0] : data[0], data[0])
  const to = Math.max(typeof domain[1] === "number" ? domain[1] : data[1], data[1])
  const fitted = domain[0] === "auto" || domain[1] === "auto"
  const ticks = fitted ? roundTicks(from, to) : ticksWithin(from, to)
  return { from: Math.min(from, ticks[0]), to: Math.max(to, ticks[ticks.length - 1]), ticks }
}

/** How many digits stand before the point: 3 for 250, 0 for 0.25, -1 for 0.025. */
function digitsOf(value: number): number {
  return value === 0 ? 1 : Math.floor(Math.log10(Math.abs(value))) + 1
}

/** A step at least this wide that reads as round: twentieths of its own power of ten. */
function roundStep(rough: number, wider: number): number {
  if (rough <= 0) return 0
  const digits = digitsOf(rough)
  const power = 10 ** digits
  const part = digits === 1 ? 0.1 : 0.05
  return exact((Math.ceil(exact(rough / power / part)) + wider) * part * power)
}

const steps = (from: number, step: number, count: number) =>
  Array.from({ length: count }, (_, i) => exact(from + i * step))

/** Five round ticks around an extent, reaching past it where that keeps them round. */
function roundTicks(from: number, to: number): number[] {
  if (from === to) return ticksAround(from)
  for (let wider = 0; ; wider++) {
    const step = roundStep(exact((to - from) / (TICKS - 1)), wider)
    if (step === 0) return [from]
    // Zero is a tick whenever the axis crosses it.
    let middle = 0
    if (from > 0 || to < 0) {
      middle = exact((from + to) / 2)
      middle = exact(middle - exact(middle % step))
    }
    const above = Math.ceil(exact((to - middle) / step))
    let below = Math.ceil(exact((middle - from) / step))
    const spare = TICKS - (below + above + 1)
    if (spare < 0) continue
    // The ticks left over go above, and below an axis that ends at zero.
    if (to <= 0) below += spare
    return steps(middle - below * step, step, TICKS)
  }
}

/** Ticks for an axis whose ends were given: round steps from the first, and the last as it is. */
function ticksWithin(from: number, to: number): number[] {
  if (from === to) return [from]
  const step = roundStep(exact((to - from) / (TICKS - 1)), 0)
  return [...steps(from, step, Math.ceil(exact((to - from) / step))), to]
}

/** Five ticks around a series that never moved. */
function ticksAround(value: number): number[] {
  // One apart, or as far as twelve digits can tell two figures apart.
  let step = Math.abs(value) < HUGE ? 1 : 10 ** (digitsOf(value) - 12)
  let middle = value
  if (!Number.isInteger(value)) {
    if (Math.abs(value) < 1) {
      step = 10 ** (digitsOf(value) - 1)
      middle = Math.floor(exact(value / step)) * step
    } else {
      middle = Math.floor(value)
    }
  } else if (value === 0) {
    middle = (TICKS - 1) / 2
  }
  return Array.from({ length: TICKS }, (_, i) => exact(middle + (i - (TICKS - 1) / 2) * step))
}

/** Where a value of the scale falls between two pixels. A scale of one value puts it halfway. */
export function place(value: number, from: number, to: number, start: number, end: number): number {
  const share = to === from ? 0.5 : (value - from) / (to - from)
  return start * (1 - share) + end * share
}

/** A tick and the pixel its label is centred on, which an axis's last one is moved in from. */
export type Tick = { value: number; at: number }

/**
 * The ticks whose labels have room, the last one first: an axis reads up to now
 * or to its ceiling, so that end keeps its label and the others make way.
 * `candidates` run in one direction from `near` to `far`, whichever is greater.
 */
export function ticksWithRoom(
  candidates: Tick[],
  sizeOf: (value: number) => number,
  near: number,
  far: number,
  gap: number,
): Tick[] {
  const way = far >= near ? 1 : -1
  const shown: Tick[] = []
  let end = far
  for (let i = candidates.length - 1; i >= 0; i--) {
    const last = i === candidates.length - 1
    let { at } = candidates[i]
    // A label is measured only once its middle is in the room that is left.
    if (!last && (way * at < way * near || way * at > way * end)) continue
    const half = sizeOf(candidates[i].value) / 2
    if (last && way * (at + way * half - end) > 0) at = end - way * half
    if (way * (at - way * half - near) < 0 || way * (at + way * half - end) > 0) continue
    shown.push({ value: candidates[i].value, at })
    end = at - way * (half + gap)
  }
  return shown.reverse()
}
