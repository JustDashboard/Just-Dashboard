const DAY = 86_400_000

/**
 * The tone a database's dumps are said in, by the newest one's age: green
 * while it is under a day old, amber past a week — the age the section calls
 * stale everywhere else — and plain between. A database with none is plain.
 */
export function copyTone(
  takenAt: string | undefined,
  now: number,
): "success" | "warning" | "default" {
  const taken = takenAt ? Date.parse(takenAt) : NaN
  if (Number.isNaN(taken)) return "default"
  if (now - taken > 7 * DAY) return "warning"
  return now - taken < DAY ? "success" : "default"
}
