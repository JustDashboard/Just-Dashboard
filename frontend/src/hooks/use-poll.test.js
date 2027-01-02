import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { pollLoop } from "./poll-loop"

/** A `document` that can be hidden and shown, and that counts its listeners. */
function fakePage() {
  const listeners = new Set()
  return {
    visibilityState: "visible",
    listeners,
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    set(state) {
      this.visibilityState = state
      for (const listener of [...listeners]) listener()
    },
  }
}

/** A fetch that stays in flight until `settle`, and counts its starts. */
function fakeFetch() {
  const fetches = { started: 0, settle: () => {} }
  fetches.run = () => {
    fetches.started++
    return new Promise((resolve) => {
      fetches.settle = async () => {
        resolve()
        await Promise.resolve()
        await Promise.resolve()
      }
    })
  }
  return fetches
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test("the interval fetches again only after the last fetch settled", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  expect(fetches.started).toBe(1)
  jest.advanceTimersByTime(5000)
  expect(fetches.started).toBe(1)
  await fetches.settle()
  jest.advanceTimersByTime(1000)
  expect(fetches.started).toBe(2)
  stop()
})

test("a hidden tab stops fetching and a return fetches at once, one time", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  await fetches.settle()

  page.set("hidden")
  jest.advanceTimersByTime(60_000)
  expect(fetches.started).toBe(1)

  page.set("visible")
  expect(fetches.started).toBe(2)
  await fetches.settle()
  // The return replaced the schedule rather than adding a second one.
  jest.advanceTimersByTime(999)
  expect(fetches.started).toBe(2)
  jest.advanceTimersByTime(1)
  expect(fetches.started).toBe(3)
  stop()
})

test("a return before the timer was due replaces it, so it does not fetch twice", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  await fetches.settle()

  page.set("hidden")
  jest.advanceTimersByTime(400)
  page.set("visible")
  expect(fetches.started).toBe(2)
  jest.advanceTimersByTime(600)
  expect(fetches.started).toBe(2)
  stop()
})

test("a return while a fetch is in flight leaves that fetch as the refresh", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  page.set("hidden")
  page.set("visible")
  expect(fetches.started).toBe(1)
  await fetches.settle()
  jest.advanceTimersByTime(1000)
  expect(fetches.started).toBe(2)
  stop()
})

test("an interval of 0 fetches once and never listens for the tab", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 0, page)
  expect(page.listeners.size).toBe(0)
  await fetches.settle()
  page.set("hidden")
  page.set("visible")
  jest.advanceTimersByTime(60_000)
  expect(fetches.started).toBe(1)
  stop()
})

test("stopping removes the listener and cancels what was scheduled", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  await fetches.settle()
  expect(page.listeners.size).toBe(1)
  stop()
  expect(page.listeners.size).toBe(0)
  jest.advanceTimersByTime(60_000)
  expect(fetches.started).toBe(1)
})

test("a fetch that settles after stopping schedules nothing", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  const stop = pollLoop(fetches.run, 1000, page)
  stop()
  await fetches.settle()
  jest.advanceTimersByTime(60_000)
  expect(fetches.started).toBe(1)
})

/** A fetch that settles at once with whatever `next` holds, and counts its starts. */
function scriptedFetch() {
  const fetches = { started: 0, next: undefined }
  fetches.run = async () => {
    fetches.started++
    return fetches.next
  }
  return fetches
}

/** Lets the settled fetch reach its schedule. */
async function settled() {
  await Promise.resolve()
  await Promise.resolve()
}

/** A clock a test moves together with the timers. */
function fakeClock() {
  const clock = { at: 0 }
  clock.now = () => clock.at
  clock.advance = (ms) => {
    clock.at += ms
    jest.advanceTimersByTime(ms)
  }
  return clock
}

const limited = { failed: { status: 429, code: "rate_limited", retryAfterMs: 30_000 } }
const down = { failed: { status: 502, code: "unknown" } }
const missing = { failed: { status: 404, code: "not_found" } }

test("a 429 is not asked again until the wait it named is over", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = limited
  const stop = pollLoop(fetches.run, 1000, page, { now: clock.now, random: () => 0 })
  await settled()
  clock.advance(29_999)
  expect(fetches.started).toBe(1)
  fetches.next = undefined
  clock.advance(1)
  expect(fetches.started).toBe(2)
  await settled()
  // An answer puts the cadence back.
  clock.advance(1000)
  expect(fetches.started).toBe(3)
  stop()
})

test("failures in a row double the wait to its ceiling, and a success ends it", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = down
  const stop = pollLoop(fetches.run, 5000, page, { now: clock.now, random: () => 1 })
  await settled()
  for (const [wait, started] of [
    [10_000, 2],
    [20_000, 3],
    [30_000, 4],
    [30_000, 5],
  ]) {
    clock.advance(wait - 1)
    expect(fetches.started).toBe(started - 1)
    clock.advance(1)
    expect(fetches.started).toBe(started)
    await settled()
  }
  fetches.next = undefined
  clock.advance(30_000)
  await settled()
  clock.advance(5000)
  expect(fetches.started).toBe(7)
  stop()
})

test("an answer the server meant, such as a 404, keeps the cadence", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = missing
  const stop = pollLoop(fetches.run, 1000, page, { now: clock.now, random: () => 1 })
  await settled()
  clock.advance(1000)
  expect(fetches.started).toBe(2)
  await settled()
  clock.advance(1000)
  expect(fetches.started).toBe(3)
  stop()
})

test("a steady poll keeps its cadence against a 502 and still waits out a 429", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  let steady = true
  fetches.next = down
  const stop = pollLoop(fetches.run, 2000, page, {
    now: clock.now,
    random: () => 1,
    steady: () => steady,
  })
  await settled()
  clock.advance(2000)
  expect(fetches.started).toBe(2)
  await settled()
  clock.advance(2000)
  expect(fetches.started).toBe(3)
  fetches.next = limited
  await settled()
  clock.advance(2000)
  await settled()
  expect(fetches.started).toBe(4)
  clock.advance(30_000)
  expect(fetches.started).toBe(4)
  clock.advance(6000)
  expect(fetches.started).toBe(5)
  // No longer watching a restart: the next failure backs off like any other.
  steady = false
  fetches.next = down
  await settled()
  clock.advance(2000)
  expect(fetches.started).toBe(5)
  stop()
})

test("coming back to the tab does not cut a wait the server asked for short", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = limited
  const stop = pollLoop(fetches.run, 1000, page, { now: clock.now, random: () => 0 })
  await settled()
  page.set("hidden")
  clock.advance(10_000)
  page.set("visible")
  expect(fetches.started).toBe(1)
  clock.advance(19_999)
  expect(fetches.started).toBe(1)
  clock.advance(1)
  expect(fetches.started).toBe(2)
  await settled()
  // Once the wait is over, a return fetches at once as it always did.
  page.set("hidden")
  clock.advance(40_000)
  page.set("visible")
  expect(fetches.started).toBe(3)
  stop()
})

test("a changed cadence moves the next fetch and asks for nothing itself", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  let every = 6000
  const loop = pollLoop(fetches.run, () => every, page, { now: clock.now })
  await settled()
  expect(fetches.started).toBe(1)
  // The answer just read says nothing is running: drop to the idle cadence.
  every = 300_000
  loop.retime()
  expect(fetches.started).toBe(1)
  clock.advance(6000)
  expect(fetches.started).toBe(1)
  clock.advance(293_999)
  expect(fetches.started).toBe(1)
  clock.advance(1)
  expect(fetches.started).toBe(2)
  await settled()
  // A faster cadence counts from the last answer too, not from the change.
  clock.advance(1500)
  every = 2000
  loop.retime()
  expect(fetches.started).toBe(2)
  clock.advance(499)
  expect(fetches.started).toBe(2)
  clock.advance(1)
  expect(fetches.started).toBe(3)
  loop()
})

test("a cadence that changes while a fetch is in flight leaves that fetch alone", async () => {
  const page = fakePage()
  const fetches = fakeFetch()
  let every = 1000
  const loop = pollLoop(fetches.run, () => every, page)
  every = 5000
  loop.retime()
  expect(fetches.started).toBe(1)
  await fetches.settle()
  jest.advanceTimersByTime(4999)
  expect(fetches.started).toBe(1)
  jest.advanceTimersByTime(1)
  expect(fetches.started).toBe(2)
  loop()
})

test("a cadence may start or stop, and the tab is watched only while there is one", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  let every = 0
  const loop = pollLoop(fetches.run, () => every, page, { now: clock.now })
  await settled()
  expect(page.listeners.size).toBe(0)
  every = 1000
  loop.retime()
  expect(page.listeners.size).toBe(1)
  clock.advance(1000)
  expect(fetches.started).toBe(2)
  await settled()
  every = 0
  loop.retime()
  expect(page.listeners.size).toBe(0)
  clock.advance(60_000)
  expect(fetches.started).toBe(2)
  loop()
  loop.retime()
  expect(page.listeners.size).toBe(0)
})

test("a changed cadence does not shorten a wait the server asked for", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = limited
  let every = 30_000
  const loop = pollLoop(fetches.run, () => every, page, { now: clock.now, random: () => 0 })
  await settled()
  every = 2000
  loop.retime()
  clock.advance(29_999)
  expect(fetches.started).toBe(1)
  clock.advance(1)
  expect(fetches.started).toBe(2)
  loop()
})

test("a read made once is asked again while it is owed an answer, and only then", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = { ...down, owed: true }
  const loop = pollLoop(fetches.run, 0, page, { now: clock.now, random: () => 1 })
  await settled()
  // The first wait of a cadence of a second, whatever the caller does with its own.
  loop.retime()
  clock.advance(1999)
  expect(fetches.started).toBe(1)
  clock.advance(1)
  expect(fetches.started).toBe(2)
  await settled()
  // Hidden it waits for the tab, like any other.
  page.set("hidden")
  clock.advance(60_000)
  expect(fetches.started).toBe(2)
  fetches.next = undefined
  page.set("visible")
  expect(fetches.started).toBe(3)
  await settled()
  expect(page.listeners.size).toBe(0)
  clock.advance(60_000)
  expect(fetches.started).toBe(3)
  loop()
})

test("a read made once that failed with nothing on screen is left at that", async () => {
  const page = fakePage()
  const clock = fakeClock()
  for (const failure of [down, { ...missing, owed: true }]) {
    const fetches = scriptedFetch()
    fetches.next = failure
    const loop = pollLoop(fetches.run, 0, page, { now: clock.now, random: () => 1 })
    await settled()
    clock.advance(60_000)
    expect(fetches.started).toBe(1)
    loop()
  }
})

test("a slow read is asked again soon while it is owed an answer, whatever its cadence", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = { ...down, owed: true }
  const every = 5 * 60_000
  const loop = pollLoop(fetches.run, every, page, { now: clock.now, random: () => 0 })
  await settled()
  // From a second, doubling to the ceiling of every failed read.
  for (const [nth, wait] of [1000, 2000, 4000, 8000, 15_000, 15_000].entries()) {
    // A caller that says its cadence again does not put the whole of it in between.
    loop.retime()
    clock.advance(wait - 1)
    expect(fetches.started).toBe(nth + 1)
    clock.advance(1)
    expect(fetches.started).toBe(nth + 2)
    await settled()
  }
  // The limiter's own word goes before that, as always.
  fetches.next = { ...limited, owed: true }
  clock.advance(15_000)
  await settled()
  const asked = fetches.started
  clock.advance(29_999)
  expect(fetches.started).toBe(asked)
  fetches.next = undefined
  clock.advance(1)
  expect(fetches.started).toBe(asked + 1)
  await settled()
  // Answered, it is back at its own pace.
  clock.advance(every - 1)
  expect(fetches.started).toBe(asked + 1)
  clock.advance(1)
  expect(fetches.started).toBe(asked + 2)
  loop()
})

test("a quick read that is owed an answer and must keep its pace is not slowed down", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = { ...down, owed: true }
  const steady = { now: clock.now, random: () => 1, steady: () => true }
  const loop = pollLoop(fetches.run, 2000, page, steady)
  for (const nth of [1, 2, 3, 4]) {
    await settled()
    expect(fetches.started).toBe(nth)
    clock.advance(2000)
  }
  loop()
})

test("an owed read keeps a pace against a server that restarts", async () => {
  const page = fakePage()
  const clock = fakeClock()
  const fetches = scriptedFetch()
  fetches.next = { ...down, owed: true }
  const loop = pollLoop(fetches.run, 0, page, {
    now: clock.now,
    random: () => 0,
    steady: () => true,
  })
  await settled()
  clock.advance(999)
  expect(fetches.started).toBe(1)
  loop()
})
