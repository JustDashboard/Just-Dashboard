/**
 * Who uses the most of the machine, as an order the list can be put in. The
 * Processor and Memory bands on Services and PM2 ranked the five busiest
 * until `BarReading` was retired (#722); the table holds every row, so the
 * same question is its order rather than a second list above it.
 */
export type BusyOrder = "" | "cpu" | "memory" | "changed"

export const BUSY_ORDERS: { value: BusyOrder; label: string }[] = [
  { value: "cpu", label: "Most processor" },
  { value: "memory", label: "Most memory" },
]

/**
 * Services' third order: what changed in the last day, newest first, which
 * the band's Recent block listed. The page orders by it (`recentChanges`);
 * `byBusy` leaves it alone.
 */
export const CHANGED_ORDER = { value: "changed" as const, label: "Recently changed" }

export function busyOrder(value: unknown): BusyOrder {
  return value === "cpu" || value === "memory" || value === "changed" ? value : ""
}

/** A row's readings; one it has none of — not running, not read yet — is undefined. */
export type BusyWeight = { cpu?: number; memory?: number }

/**
 * The rows heaviest first by what `order` names, or as they came when it
 * names nothing. A row with no reading goes last, as the Containers table
 * puts one: "nothing" is not the lightest. Rows that weigh the same keep the
 * list's own order, except that rows sharing a `group` — a PM2 cluster's
 * instances, weighed by their application's total — stand together where the
 * group's first row stood, so a tie between two applications at nothing does
 * not interleave their instances.
 */
export function byBusy<T>(
  rows: T[],
  order: BusyOrder,
  weigh: (row: T) => BusyWeight,
  group?: (row: T) => string,
): T[] {
  if (order !== "cpu" && order !== "memory") return rows
  const first = new Map<string, number>()
  const ranked = rows.map((row, index) => {
    const key = group?.(row)
    if (key !== undefined && !first.has(key)) first.set(key, index)
    return { row, index, at: key === undefined ? index : first.get(key)!, w: weigh(row)[order] }
  })
  ranked.sort((a, b) => {
    const x = a.w
    const y = b.w
    if (x !== y) {
      if (x === undefined) return 1
      if (y === undefined) return -1
      return y - x
    }
    return a.at - b.at || a.index - b.index
  })
  return ranked.map((each) => each.row)
}
