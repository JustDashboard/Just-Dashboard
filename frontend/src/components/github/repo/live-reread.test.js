import { describe, expect, test } from "bun:test"
import { armReread } from "./live-reread"

/** A clock and a page a test holds: timers fire when `advance` passes them. */
function world() {
  let now = 0
  let next = 1
  const pending = new Map()
  const listeners = new Set()
  const page = {
    visibilityState: "visible",
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  }
  const timers = {
    set: (run, ms) => {
      const id = next++
      pending.set(id, { at: now + ms, run })
      return id
    },
    clear: (id) => pending.delete(id),
  }
  const advance = (ms) => {
    now += ms
    for (const [id, timer] of [...pending]) {
      if (timer.at <= now) {
        pending.delete(id)
        timer.run()
      }
    }
  }
  const show = (state) => {
    page.visibilityState = state
    for (const fn of [...listeners]) fn()
  }
  return { page, timers, advance, show, pending, listeners }
}

describe("the runs' re-read while one is live", () => {
  test("reads once, the delay after it is armed, and not before", () => {
    const w = world()
    let reads = 0
    armReread(() => reads++, 15_000, w.page, w.timers)
    w.advance(14_999)
    expect(reads).toBe(0)
    w.advance(1)
    expect(reads).toBe(1)
    w.advance(60_000)
    expect(reads).toBe(1)
  })

  test("a hidden tab waits for its return and reads then, once", () => {
    const w = world()
    let reads = 0
    armReread(() => reads++, 15_000, w.page, w.timers)
    w.show("hidden")
    w.advance(15_000)
    expect(reads).toBe(0)
    w.advance(120_000)
    expect(reads).toBe(0)
    w.show("visible")
    expect(reads).toBe(1)
    w.show("hidden")
    w.show("visible")
    expect(reads).toBe(1)
    expect(w.listeners.size).toBe(0)
  })

  test("disarmed, it never reads and leaves no timer or listener behind", () => {
    const w = world()
    let reads = 0
    const stop = armReread(() => reads++, 15_000, w.page, w.timers)
    stop()
    w.advance(30_000)
    expect(reads).toBe(0)
    expect(w.pending.size).toBe(0)

    const hidden = world()
    const stopHidden = armReread(() => reads++, 15_000, hidden.page, hidden.timers)
    hidden.show("hidden")
    hidden.advance(15_000)
    stopHidden()
    hidden.show("visible")
    expect(reads).toBe(0)
    expect(hidden.listeners.size).toBe(0)
  })
})
