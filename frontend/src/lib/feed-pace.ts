/**
 * How long a feed that sends on a beat may go quiet before it is read as
 * stopped: three times the longest gap between its recent frames, never under
 * six seconds nor over thirty.
 *
 * The containers feed lists and samples every two seconds on a small host,
 * but its pace is the host's: hundreds of running containers, each inspected
 * and sampled in turn, take several seconds a half-cycle, and a fixed six
 * seconds flashed *Not updating* on every cycle of a healthy feed there. Until
 * a gap is known (a feed's first frames come as a pair, replayed at once) the
 * thirty, so a slow host's first cycle does not flash it either; the gaps
 * outlive a reconnect, as the pace is the host's.
 *
 * It is one rule with the containers feed's replay window
 * (`backend/internal/dockerx/feed.go`): the feed hands a page that reconnects
 * its latest frames only while this window says they are fresh, measured on
 * its own frames, so a page is never handed a pair it would call stale. The
 * two are held to the same cases (`dockerx/testdata/feed_pace.json`).
 */
export const SILENCE_FLOOR = 6_000
export const SILENCE_CEILING = 30_000

/** How many of the latest gaps the pace is read from: a few cycles of two frames. */
export const GAPS_KEPT = 6

/** Gaps shorter than this are frames sent together (a list and its readings replayed), not a beat. */
export const TOGETHER = 250

export function silenceAfter(gaps: readonly number[]): number {
  const beats = gaps.filter((gap) => gap >= TOGETHER)
  if (beats.length === 0) return SILENCE_CEILING
  return Math.min(SILENCE_CEILING, Math.max(SILENCE_FLOOR, 3 * Math.max(...beats)))
}

/** The gaps with the one just measured, the oldest dropped past `GAPS_KEPT`. */
export function withGap(gaps: readonly number[], gap: number): number[] {
  return [...gaps, gap].slice(-GAPS_KEPT)
}
