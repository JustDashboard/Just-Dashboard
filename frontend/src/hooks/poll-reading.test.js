import { expect, test } from "bun:test"
import { NO_SHARED_ANSWER } from "./poll-share"
import {
  afterFailure,
  earliest,
  inHand,
  leavesOpen,
  markOf,
  noteMark,
  stillCurrent,
} from "./poll-reading"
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

test("a transient failure does not detach a remembered answer from its inputs", () => {
  const input = { current: true }
  const next = afterFailure({ ...remembered, receipts: [input] }, down)
  input.current = false
  expect(stillCurrent(next)).toBe(false)
  expect(
    sharedReading(NO_SHARED_ANSWER, { data: ["old"], at: 1, receipts: [input] }).data,
  ).toBeUndefined()
})

test("what the dashboard says of an outage in its own words is an answer too", () => {
  const stopped = Object.assign(new Error("Refused"), { status: 502, code: "connect_failed" })
  const { data, lastSuccess, answered } = afterFailure(remembered, stopped)
  // Else the button that starts it would wait for the answer only a running one can give.
  expect({ data, lastSuccess, answered }).toEqual({ answered: true })
  expect(sharedReading(afterFailure(NO_SHARED_ANSWER, stopped), { data: ["old"], at: 1 })).toEqual({
    answered: true,
    error: expect.any(Error),
  })
})

test("a question is left open by silence, a proxy, the limiter and half an answer", () => {
  expect(leavesOpen(new TypeError("Failed to fetch"))).toBe(true)
  expect(leavesOpen(new DOMException("too slow", "TimeoutError"))).toBe(true)
  expect(leavesOpen({ status: 502, code: "unknown" })).toBe(true)
  expect(leavesOpen({ status: 429, code: "rate_limited" })).toBe(true)
  expect(leavesOpen({ status: 200, code: "bad_response" })).toBe(true)
  expect(leavesOpen({ status: 503, code: "docker_unavailable" })).toBe(false)
  expect(leavesOpen({ status: 500, code: "internal" })).toBe(false)
  expect(leavesOpen(refused)).toBe(false)
})

test("a poll keeps its own reading through an outage but never after loss of access or removal", () => {
  const own = { data: ["new"], lastSuccess: 2000, answered: true }
  expect(afterFailure(own, down)).toMatchObject({ data: ["new"], answered: true })
  for (const status of [401, 403, 404, 410]) {
    const error = Object.assign(new Error("Gone"), { status })
    expect(afterFailure(own, error)).toEqual({ error, answered: true })
  }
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
  const said = { data: ["now"], lastSuccess: 1000, answered: true, mark: 7 }
  expect(inHand(said, 5000, 3000, 7)).toBe(true)
  expect(inHand(said, 5000, 6000, 7)).toBe(false)
  // What was remembered never is, nor what the server failed to repeat.
  expect(inHand({ ...said, answered: false }, 5000, 1001, 7)).toBe(false)
  expect(inHand({ ...said, error: new Error("502") }, 5000, 1001, 7)).toBe(false)
  expect(inHand({ answered: false }, 5000, 1001, 7)).toBe(false)
})

test("an answer from before the last change is nothing to build the next one on", () => {
  const said = { data: ["sudo", "docker"], lastSuccess: 1000, answered: true, mark: 7 }
  expect(inHand(said, 5000, 1001, 8)).toBe(false)
  expect(inHand({ ...said, mark: undefined }, 5000, 1001, 0)).toBe(false)
})

test("a form that is filled from two answers goes by the one that was asked for first", () => {
  const [plan, terms, remembered] = [{}, {}, {}]
  noteMark(plan, 4)
  noteMark(terms, 6)
  expect(earliest(terms, plan)).toBe(plan)
  expect(earliest(plan, terms)).toBe(plan)
  expect(markOf(earliest(plan, remembered))).toBe(-1)
  expect(markOf(earliest(undefined, plan))).toBe(-1)
})
