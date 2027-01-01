import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { noticeOf } from "@/components/shell/remembered-notice"
import { standOn } from "@/hooks/use-socket"
import { askAgain, awaitAfter, isSettled, readAwaited } from "./remembered"

/** What is awaited is weighed once a turn is over. */
const turn = () => Promise.resolve()

const NOW = 100 * 60_000
const old = NOW - 10 * 60_000
let clock
beforeEach(() => (clock = jest.spyOn(Date, "now").mockReturnValue(NOW)))
afterEach(() => clock.mockRestore())

test("what is over a minute old is awaited until it is answered", async () => {
  const young = awaitAfter(NOW - 30_000)
  const answered = awaitAfter(old)
  await turn()
  expect(readAwaited()).toEqual({ at: old, failure: undefined })
  answered()
  young()
  await turn()
  expect(readAwaited()).toBeUndefined()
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
  const hangs = { at: old }
  const failed = { at: old, failure: new Error("bad gateway") }
  expect(isSettled(undefined, false)).toBe(true)
  expect(isSettled(hangs, false)).toBe(false)
  expect(isSettled(hangs, true)).toBe(true)
  expect(isSettled(failed, true)).toBe(false)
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
  expect(isSettled(readAwaited(), true)).toBe(false)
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
  const ask = jest.fn()
  const limited = Object.assign(new Error("slow down"), { status: 429, retryAfterMs: 30_000 })
  const end = awaitAfter(old, limited, ask)
  askAgain()
  await turn()
  expect(ask).not.toHaveBeenCalled()
  expect(readAwaited().asking).toBe(true)
  end()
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
