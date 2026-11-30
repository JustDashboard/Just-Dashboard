import { describe, expect, test } from "bun:test"
import cases from "./feed-pace-cases.json"
import {
  GAPS_KEPT,
  SILENCE_CEILING,
  SILENCE_FLOOR,
  TOGETHER,
  silenceAfter,
  withGap,
} from "./feed-pace"

// The backend's replay window is the same rule (dockerx/feed.go), and
// TestFeedPaceIsTheOverviewsRule reads this same table, so the feed and the
// page never read one quiet feed two ways.
test("the constants are the shared cases'", () => {
  expect(cases.silenceAfter.length).toBeGreaterThanOrEqual(7)
  expect([SILENCE_FLOOR, SILENCE_CEILING, GAPS_KEPT, TOGETHER]).toEqual([
    cases.floor,
    cases.ceiling,
    cases.kept,
    cases.together,
  ])
})

describe("silenceAfter", () => {
  for (const each of cases.silenceAfter) {
    test(each.why, () => {
      expect(silenceAfter(each.gaps)).toBe(each.after)
    })
  }
})

test("withGap keeps the latest few", () => {
  let gaps = []
  for (const gap of cases.withGap.adds) gaps = withGap(gaps, gap)
  expect(gaps).toEqual(cases.withGap.keeps)
})
