/**
 * Who uses the most of the machine, as an order the list can be put in. The
 * Processor and Memory bands on Services and PM2 ranked the five busiest
 * until `BarReading` was retired (#722); the table holds every row, so the
 * same question is its order rather than a second list above it.
 */
export type BusyOrder = "" | "cpu" | "memory"

export const BUSY_ORDERS: { value: BusyOrder; label: string }[] = [
  { value: "cpu", label: "Most processor" },
  { value: "memory", label: "Most memory" },
]

export function busyOrder(value: unknown): BusyOrder {
  return value === "cpu" || value === "memory" ? value : ""
}

/**
 * The rows heaviest first by what `order` names, or as they came when it
 * names nothing. The sort is stable, so rows that weigh the same keep the
 * list's own order, and a cluster read by its application's total stays
 * together in the order PM2 prints it.
 */
export function byBusy<T>(
  rows: T[],
  order: BusyOrder,
  weigh: (row: T) => { cpu: number; memory: number },
): T[] {
  if (!order) return rows
  return [...rows].sort((a, b) => weigh(b)[order] - weigh(a)[order])
}
