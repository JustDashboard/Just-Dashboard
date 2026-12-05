/**
 * An order that holds while the figures behind it wobble: what a list ranked
 * by a live reading is drawn in, so a card or a mark keyed to its place does
 * not hop between two neighbours a rounding apart on every frame.
 *
 * It began as `BarReading`'s arithmetic (`components/bar-reading-model.ts`,
 * which re-exports it). The Docker overview's container cards hold their order
 * by it too, and they outlive the band: the operator is taking `BarReading`
 * out of the product (30 Nov 2026), so the ordering lives here, where nothing
 * depends on the band.
 */

/**
 * How far a part has to pass the one above it before they change places. A
 * ranked list re-sorted on every poll swaps two neighbours that are within a
 * rounding of each other back and forth, and everything keyed to the order
 * hops with them.
 */
export const OVERTAKE = 1.25

/**
 * The order to draw the parts in, given the order they were last drawn in.
 * Parts that remain keep their places unless one has clearly overtaken the
 * one above it; a new part joins by its value; a part that has gone leaves.
 */
export function settleOrder(
  previous: string[],
  parts: { key: string; value: number }[],
  overtake = OVERTAKE,
): string[] {
  const value = new Map(parts.map((part) => [part.key, part.value]))
  const held = previous.filter((key) => value.has(key))
  const known = new Set(held)
  const order = [...held]
  for (const part of parts) {
    if (known.has(part.key)) continue
    const at = order.findIndex((key) => (value.get(key) ?? 0) < part.value)
    order.splice(at === -1 ? order.length : at, 0, part.key)
  }
  for (let i = 1; i < order.length; i++) {
    for (let j = i; j > 0; j--) {
      const above = value.get(order[j - 1]) ?? 0
      const below = value.get(order[j]) ?? 0
      if (below <= above * overtake) break
      ;[order[j - 1], order[j]] = [order[j], order[j - 1]]
    }
  }
  return order
}

export function sameOrder(a: string[], b: string[]) {
  return a.length === b.length && a.every((key, i) => key === b[i])
}
