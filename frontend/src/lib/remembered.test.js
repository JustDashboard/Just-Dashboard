import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { noticeOf } from "@/components/shell/remembered-notice"
import { standOn } from "@/hooks/use-socket"
import {
  SAY_AFTER_MS,
  SAY_RECENT_AFTER_MS,
  askAgain,
  awaitAfter,
  isSettled,
  pictureOf,
  readAwaited,
  readBy,
} from "./remembered"

/** What is awaited is weighed once a turn is over. */
const turn = () => Promise.resolve()

const NOW = 100 * 60_000
const old = NOW - 10 * 60_000
let clock
beforeEach(() => (clock = jest.spyOn(Date, "now").mockReturnValue(NOW)))
afterEach(() => clock.mockRestore())

test("what is over a minute old is awaited until it is answered", async () => {
  const answered = awaitAfter(old)
  await turn()
  expect(readAwaited()).toEqual({ at: old, failure: undefined })
  answered()
  await turn()
  expect(readAwaited()).toBeUndefined()
})

test("a younger one is said after ten seconds, and holds up no confirmation", async () => {
  jest.useFakeTimers()
  try {
    const at = NOW - 30_000
    const answered = awaitAfter(at)
    jest.advanceTimersByTime(SAY_RECENT_AFTER_MS - SAY_AFTER_MS - 1)
    await turn()
    expect(readAwaited()).toBeUndefined()
    // The notice itself waits for the rest of it (`RememberedNotice`).
    jest.advanceTimersByTime(1)
    await turn()
    expect(readAwaited()).toMatchObject({ at, failure: undefined })
    expect(pictureOf()).toBe("answered")
    answered()
    await turn()
    expect(readAwaited()).toBeUndefined()

    // One that is answered before then is never spoken of.
    awaitAfter(at)()
    jest.advanceTimersByTime(SAY_RECENT_AFTER_MS)
    await turn()
    expect(readAwaited()).toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})

test("a read that failed is awaited however young its last answer is", async () => {
  const answered = awaitAfter(NOW - 5000, new Error("bad gateway"))
  await turn()
  expect(readAwaited().failure).toBeInstanceOf(Error)
  answered()
  await turn()
  expect(readAwaited()).toBeUndefined()
})

test("a confirmation stops waiting for a read that hangs, and not for one that failed", () => {
  expect(isSettled("answered", false)).toBe(true)
  expect(isSettled("slow", false)).toBe(false)
  expect(isSettled("slow", true)).toBe(true)
  expect(isSettled("failed", true)).toBe(false)
})

test("a confirmation that names what it rests on waits for that, and not for the page", async () => {
  const groups = { refresh: () => {} }
  const rules = { refresh: () => {} }
  const ends = [
    awaitAfter(old, undefined, groups.refresh),
    awaitAfter(old, new Error("bad gateway"), rules.refresh),
  ]
  await turn()
  expect(pictureOf()).toBe("failed")
  expect(pictureOf(groups)).toBe("slow")
  expect(pictureOf([groups, rules])).toBe("failed")
  ends[0]()
  await turn()
  expect(pictureOf(groups)).toBe("answered")
  // What is not a poll's own would never be seen waiting: then it is the page again.
  expect(pictureOf({ refresh: () => groups.refresh() })).toBe("failed")
  ends[1]()
  await turn()
  expect(pictureOf()).toBe("answered")
})

test("a read that is not asked for says nothing of what a question rests on", async () => {
  const workers = { refresh: () => {} }
  const figures = { refresh: () => {} }
  readBy(workers.refresh)
  readBy(figures.refresh, true)
  const ends = awaitAfter(old, new Error("bad gateway"), workers.refresh)
  await turn()
  // It is beside one that is asked for, which is then what is waited for.
  expect(pictureOf([figures, workers])).toBe("failed")
  // By itself it has never waited for anything: the question is put on the whole page.
  expect(pictureOf(figures)).toBe("failed")
  // Asked for by now, it has been answered.
  readBy(figures.refresh)
  expect(pictureOf(figures)).toBe("answered")
  ends()
  await turn()
})

test("a failure repeated is the same standing, and is not said twice", async () => {
  const first = awaitAfter(old, new Error("bad gateway"))
  await turn()
  const said = readAwaited()
  first()
  const second = awaitAfter(old, new Error("bad gateway"))
  await turn()
  expect(readAwaited()).toBe(said)
  second()
  await turn()
})

test("a socket that closes without a new frame has not answered", async () => {
  const frame = standOn(old)
  await turn()
  expect(readAwaited()).toEqual({ at: old, failure: undefined })
  frame.failed()
  await turn()
  expect(isSettled(pictureOf(), true)).toBe(false)
  frame.answered()
  // Closing later, with a new frame in hand, is nothing to wait for.
  frame.failed()
  await turn()
  expect(readAwaited()).toBeUndefined()
})

test("Try again asks for all that waits, until each of them has been heard of", async () => {
  const down = new Error("bad gateway")
  const first = jest.fn()
  const second = jest.fn()
  const ends = [awaitAfter(old, down, first), awaitAfter(old, undefined, second)]
  askAgain()
  await turn()
  expect([first, second].map((ask) => ask.mock.calls.length)).toEqual([1, 1])
  expect(readAwaited().asking).toBe(true)
  // The first has failed once more, which is an answer to who asked. The other is still out.
  ends[0]()
  ends[0] = awaitAfter(old, down, first)
  await turn()
  expect(readAwaited().asking).toBe(true)
  ends[1]()
  await turn()
  expect(readAwaited().asking).toBeUndefined()
  expect(readAwaited().failure).toBe(down)
  ends[0]()
  await turn()
})

test("Try again leaves a read the server told how long to wait to its schedule", async () => {
  const limited = Object.assign(new Error("slow down"), { status: 429, retryAfterMs: 30_000 })
  const [early, other] = [jest.fn(), jest.fn()]
  const ends = [awaitAfter(old, limited, early), awaitAfter(old, new Error("gone"), other)]
  askAgain()
  await turn()
  expect([early, other].map((ask) => ask.mock.calls.length)).toEqual([0, 1])
  expect(readAwaited()).toMatchObject({ asking: true, againAt: undefined })
  // The one that was asked is heard of. Who asked is not kept waiting for the other.
  ends[1]()
  await turn()
  expect(readAwaited()).toMatchObject({ asking: undefined, againAt: NOW + 30_000 })
  // That wait is over, and it may be asked for like any other.
  clock.mockReturnValue(NOW + 30_000)
  askAgain()
  await turn()
  expect(early).toHaveBeenCalledTimes(1)
  expect(readAwaited()).toMatchObject({ asking: true, againAt: undefined })
  ends[0]()
  await turn()
})

test("Try again dials a socket that closed without a frame", async () => {
  const dial = jest.fn()
  const frame = standOn(old, dial)
  frame.failed()
  askAgain()
  expect(dial).toHaveBeenCalledTimes(1)
  frame.answered()
  await turn()
})

test("the notice says why the page is not newer", () => {
  expect(noticeOf({})).toMatchObject({ failed: false, title: "Waiting for the server" })
  const failed = noticeOf({ failure: new Error("bad gateway") })
  expect(failed).toMatchObject({ failed: true, title: "Not updating", why: "Bad gateway." })
})
