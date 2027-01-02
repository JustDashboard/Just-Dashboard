import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { createClock } from "./clock"

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

function fakePage() {
  const listeners = new Set()
  return {
    hidden: false,
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    turn(hidden) {
      this.hidden = hidden
      for (const listener of [...listeners]) listener()
    },
    watched: () => listeners.size,
  }
}

test("every reader is told on one beat, and the timer goes with the last of them", () => {
  const page = fakePage()
  const clock = createClock(1000, () => page)
  let first = 0
  let second = 0
  const leaveFirst = clock.subscribe(() => first++)
  const leaveSecond = clock.subscribe(() => second++)
  expect(jest.getTimerCount()).toBe(1)
  jest.advanceTimersByTime(3000)
  expect([first, second]).toEqual([3, 3])
  leaveFirst()
  jest.advanceTimersByTime(1000)
  expect([first, second]).toEqual([3, 4])
  leaveSecond()
  leaveSecond()
  expect(jest.getTimerCount()).toBe(0)
  expect(page.watched()).toBe(0)
})

test("a hidden page has no beat, and catches up in one when it is shown", () => {
  const page = fakePage()
  const clock = createClock(1000, () => page)
  let told = 0
  clock.subscribe(() => told++)
  page.turn(true)
  expect(jest.getTimerCount()).toBe(0)
  jest.advanceTimersByTime(60_000)
  expect(told).toBe(0)
  page.turn(false)
  expect(told).toBe(1)
  jest.advanceTimersByTime(1000)
  expect(told).toBe(2)
})

test("a reader that leaves while the others are being told does not stop them", () => {
  const page = fakePage()
  const clock = createClock(1000, () => page)
  let told = 0
  const leave = clock.subscribe(() => leave())
  clock.subscribe(() => told++)
  jest.advanceTimersByTime(1000)
  expect(told).toBe(1)
})
