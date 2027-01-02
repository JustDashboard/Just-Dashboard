import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { afterFailure, inHand } from "./poll-reading"
import { createPollShare } from "./poll-share"
import { newerOf } from "./use-adopted"
import { answers } from "@/lib/answers"
import { nextStep } from "@/lib/shared-reads"

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

const page = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }

/** One key on a clock that stands still, so no answer has a later time than another. */
function still() {
  const share = createPollShare(() => page, { now: () => 1_000_000, random: () => 0 })
  const poll = share.of("/dashboard/hub")
  const waits = []
  poll.join({ interval: () => 3000, fetch: () => new Promise((resolve) => waits.push(resolve)) })
  return {
    poll,
    async land(answer) {
      waits.shift()(answer)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    },
  }
}

/** What `adopt` does with a press's answer, at the moment it is called. */
const adopted = (value) => ({ value, step: nextStep() })

test("a read that left before the press was answered does not take its place, however late", async () => {
  const { poll, land } = still()
  await land("pending")
  jest.advanceTimersByTime(3000)
  // The second round is on its way when the press is answered.
  const held = adopted("unlinked")
  expect(newerOf(poll.read(), held)).toBe("unlinked")
  await land("pending")
  expect(poll.read().data).toBe("pending")
  expect(newerOf(poll.read(), held)).toBe("unlinked")
})

test("the round after the press takes its place, in the same millisecond too", async () => {
  const { poll, land } = still()
  await land("pending")
  const held = adopted("unlinked")
  jest.advanceTimersByTime(3000)
  await land("linked")
  expect(poll.read().lastSuccess).toBe(1_000_000)
  expect(newerOf(poll.read(), held)).toBe("linked")
})

test("the page and the next write go over to the same round after a press", async () => {
  const { poll, land } = still()
  const writable = () => inHand(poll.read(), 5000, 1_000_000, answers.mark())
  await land("pending")
  expect(writable()).toBe(true)
  jest.advanceTimersByTime(3000)
  answers.changed("/dashboard/hub")
  const held = adopted("unlinked")
  // From before the press: neither drawn nor written on top of.
  await land("pending")
  expect(newerOf(poll.read(), held)).toBe("unlinked")
  expect(writable()).toBe(false)
  jest.advanceTimersByTime(3000)
  await land("linked")
  expect(newerOf(poll.read(), held)).toBe("linked")
  expect(writable()).toBe(true)
})

test("without a press the poll says what there is, and a press before its first answer stands", () => {
  expect(newerOf({ data: "linked", asked: 1 }, undefined)).toBe("linked")
  expect(newerOf({ data: undefined }, adopted("pending"))).toBe("pending")
  // Remembered from an earlier visit: asked before anything this page did.
  expect(newerOf({ data: "linked" }, adopted("pending"))).toBe("pending")
})

test("a later refusal cannot bring an adopted connection back", () => {
  const held = adopted("connected")
  const read = { data: "disconnected", asked: nextStep(), answered: true }
  for (const status of [401, 403, 404, 410]) {
    const refused = afterFailure(read, { status }, nextStep())
    expect(newerOf(refused, held)).toBeUndefined()
  }
})
