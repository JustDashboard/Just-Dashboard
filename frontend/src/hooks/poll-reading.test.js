import { expect, test } from "bun:test"
import { NO_SHARED_ANSWER } from "./poll-share"
import { afterFailure, inHand } from "./poll-reading"
import { sharedReading } from "./use-poll"

const down = { status: 502, message: "bad gateway" }
const refused = Object.assign(new Error("Not allowed"), { status: 403 })
const remembered = { data: ["old"], lastSuccess: 1000, answered: false }

test("a failure is no answer to a reading that only stands on what was remembered", () => {
  const once = afterFailure(remembered, down)
  expect(once).toMatchObject({ data: ["old"], lastSuccess: 1000, answered: false })
  expect(once.error).toBeInstanceOf(Error)
  // Nor are ten of them.
  expect(afterFailure(once, down)).toMatchObject({ data: ["old"], answered: false })
})

test("a refusal is an answer, and takes what was remembered with it", () => {
  const { data, lastSuccess, answered } = afterFailure(remembered, refused)
  expect({ data, lastSuccess, answered }).toEqual({ answered: true })
})

test("an answer of the poll's own stays beside the failure, and one with nothing says why", () => {
  const own = { data: ["new"], lastSuccess: 2000, answered: true }
  expect(afterFailure(own, down)).toMatchObject({ data: ["new"], answered: true })
  expect(afterFailure(own, refused)).toMatchObject({ data: ["new"], answered: true })
  const first = afterFailure({ answered: false }, down)
  expect(first.data).toBeUndefined()
  expect(first.answered).toBe(true)
  expect(first.error).toBeDefined()
})

test("a shared key that failed leaves a reader what it remembers, still waiting", () => {
  const memory = { data: ["old"], at: 1000 }
  const failed = afterFailure(NO_SHARED_ANSWER, down)
  expect(sharedReading(failed, memory)).toMatchObject({ data: ["old"], answered: false })
  expect(sharedReading(failed, memory).error).toBeDefined()
  expect(sharedReading(failed, {}).answered).toBe(true)
  const no = sharedReading(afterFailure(NO_SHARED_ANSWER, refused), memory)
  expect(no.data).toBeUndefined()
  expect(no.answered).toBe(true)
})

test("a write is built on what the server has said since the page opened, and only while it is young", () => {
  const said = { data: ["now"], lastSuccess: 1000, answered: true }
  expect(inHand(said, 5000, 3000)).toBe(true)
  expect(inHand(said, 5000, 6000)).toBe(false)
  // For an editor, whatever has been said since then will do, but not what was remembered.
  expect(inHand(said, Infinity, 600_000)).toBe(true)
  expect(inHand({ ...said, answered: false }, Infinity, 1001)).toBe(false)
  expect(inHand({ ...said, error: new Error("502") }, Infinity, 1001)).toBe(false)
  expect(inHand({ answered: false }, Infinity, 1001)).toBe(false)
})
