import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  GAPS_KEPT,
  SILENCE_CEILING,
  SILENCE_FLOOR,
  TOGETHER,
  silenceAfter,
  withGap,
} from "./feed-pace"

// The cases the backend's replay window is held to as well
// (`dockerx/feed_replay_test.go`): one rule on both sides of the socket.
const CASES = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../backend/internal/dockerx/testdata/feed_pace.json"),
    "utf8",
  ),
)

test("the constants are the shared cases'", () => {
  expect([SILENCE_FLOOR, SILENCE_CEILING, GAPS_KEPT, TOGETHER]).toEqual([
    CASES.floor,
    CASES.ceiling,
    CASES.kept,
    CASES.together,
  ])
})

describe("silenceAfter", () => {
  for (const each of CASES.silenceAfter) {
    test(each.why, () => {
      expect(silenceAfter(each.gaps)).toBe(each.after)
    })
  }
})

test("withGap keeps the latest few", () => {
  let gaps = []
  for (const gap of CASES.withGap.adds) gaps = withGap(gaps, gap)
  expect(gaps).toEqual(CASES.withGap.keeps)
})
