import { expect, test } from "bun:test"
import { createFleetStore, FRESH_MS, RETRIES } from "./fleet-store"

/** A clock and a queue of timers that run only when told to. */
function fakeTimers() {
  const clock = { at: 1_000_000, timers: [] }
  return {
    clock,
    timers: {
      now: () => clock.at,
      setTimeout: (run, ms) => {
        const timer = { run, at: clock.at + ms }
        clock.timers.push(timer)
        return timer
      },
      clearTimeout: (timer) => {
        clock.timers = clock.timers.filter((each) => each !== timer)
      },
    },
    /** Runs the next timer, moving the clock to it. */
    async next() {
      const timer = clock.timers.sort((a, b) => a.at - b.at).shift()
      if (!timer) return false
      clock.at = timer.at
      timer.run()
      await settle()
      return true
    },
  }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

const project = (id) => ({ id, name: `p${id}`, environmentId: id + 100 })
const down = () => Promise.reject(Object.assign(new Error("bad gateway"), { status: 502 }))

test("a fleet that keeps failing is tried again five times, then waits for the next caller", async () => {
  const time = fakeTimers()
  let asked = 0
  const store = createFleetStore(() => {
    asked++
    return down()
  }, time.timers)
  store.subscribe(() => {})
  await settle()
  while (await time.next()) {
    // Each retry that fails schedules the next, until the count runs out.
  }
  expect(asked).toBe(1 + RETRIES)
  // A caller starts a new round once the last read is old enough.
  time.clock.at += FRESH_MS
  store.read()
  await settle()
  expect(asked).toBe(2 + RETRIES)
  expect(time.clock.timers).toHaveLength(1)
})

test("a refusal is the server's answer, and is not tried again", async () => {
  const time = fakeTimers()
  let asked = 0
  const store = createFleetStore(() => {
    asked++
    return Promise.reject(Object.assign(new Error("forbidden"), { status: 403 }))
  }, time.timers)
  store.subscribe(() => {})
  await settle()
  expect(await time.next()).toBe(false)
  expect(asked).toBe(1)
})

test("signing out forgets the fleet, drops the last account's answer, and asks again for who still shows it", async () => {
  const time = fakeTimers()
  const answers = []
  const store = createFleetStore(() => new Promise((resolve) => answers.push(resolve)), time.timers)
  let heard = 0
  store.subscribe(() => heard++)
  answers.shift()([project(10)])
  await settle()
  expect([...store.get().keys()]).toEqual([10])

  // A read for the first account is still on its way when it signs out.
  time.clock.at += FRESH_MS
  store.read()
  const late = answers.shift()
  store.forget()
  expect(store.get().size).toBe(0)
  expect(heard).toBe(2)
  // The read for whoever still shows the fleet went out at once.
  expect(answers).toHaveLength(1)
  late([project(10), project(11)])
  await settle()
  expect(store.get().size).toBe(0)
  answers.shift()([project(20)])
  await settle()
  expect([...store.get().keys()]).toEqual([20])
})

test("a read the session's end refused is no answer: whoever signs in next reads at once", async () => {
  const time = fakeTimers()
  let asked = 0
  const store = createFleetStore(() => {
    asked++
    return Promise.reject(Object.assign(new Error("unauthorized"), { status: 401 }))
  }, time.timers)
  store.subscribe(() => {})
  await settle()
  expect(asked).toBe(1)
  // Not tried again by itself, and not held as fresh either.
  expect(await time.next()).toBe(false)
  store.subscribe(() => {})
  await settle()
  expect(asked).toBe(2)
})
