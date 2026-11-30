import { describe, expect, test } from "bun:test"
import { GAPS_KEPT, SILENCE_CEILING, SILENCE_FLOOR, silenceAfter, withGap } from "./feed-pace"

describe("silenceAfter", () => {
  test("a two-second feed is read as stopped after six", () => {
    expect(silenceAfter([2_000, 40, 1_960, 35])).toBe(SILENCE_FLOOR)
  })

  test("a slow host's feed is given three of its own gaps", () => {
    expect(silenceAfter([7_000, 3_500, 6_800])).toBe(21_000)
  })

  test("never under six seconds nor over thirty", () => {
    expect(silenceAfter([500, 800])).toBe(SILENCE_FLOOR)
    expect(silenceAfter([14_000])).toBe(SILENCE_CEILING)
  })

  // The first frames are a list and its readings sent together: not a beat.
  test("before a beat is known, the thirty", () => {
    expect(silenceAfter([])).toBe(SILENCE_CEILING)
    expect(silenceAfter([0, 30])).toBe(SILENCE_CEILING)
  })
})

test("withGap keeps the latest few", () => {
  let gaps = []
  for (let i = 1; i <= GAPS_KEPT + 2; i++) gaps = withGap(gaps, i * 1_000)
  expect(gaps).toHaveLength(GAPS_KEPT)
  expect(gaps[0]).toBe(3_000)
  expect(gaps.at(-1)).toBe((GAPS_KEPT + 2) * 1_000)
})
