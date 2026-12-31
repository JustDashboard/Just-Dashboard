import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { noticeOf } from "@/components/shell/remembered-notice"
import { standOn } from "@/hooks/use-socket"
import { awaitAfter, isSettled, readAwaited } from "./remembered"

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

test("the notice says how old the page is, and why it is not newer", () => {
  expect(noticeOf({ at: old }, NOW)).toMatchObject({
    title: "Waiting for the server",
    description: expect.stringContaining("10m ago"),
  })
  const failed = noticeOf({ at: old, failure: new Error("bad gateway") }, NOW)
  expect(failed.title).toBe("Not updating")
  expect(failed.description).toStartWith("Bad gateway. Some of this page was read")
})
