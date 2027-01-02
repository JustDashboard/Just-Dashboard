import { afterAll, expect, test } from "bun:test"

/*
  The tab-wide caches subscribe to the sign-out event when their modules
  load, on `window`, which a test process has none of. A stand-in records the
  subscriptions, and a fetch that never answers keeps the fleet's read in
  flight, so what `forget` does is seen in what is asked next.
*/
const heard = []
const saved = { window: globalThis.window, fetch: globalThis.fetch }
let fetches = 0
let reading
globalThis.window = {
  addEventListener: (type, listener) => heard.push({ type, listener }),
  removeEventListener: () => {},
  dispatchEvent: () => true,
}
globalThis.fetch = (_, { signal }) => {
  fetches++
  reading = signal
  return new Promise(() => {})
}
const { answers } = await import("../lib/answers")
const { WORKING_STATE_CLEARED } = await import("../lib/view-state")
const { readProjectsAgain } = await import("./use-projects")
const { otherEnvironmentsTab } = await import("../components/docker/use-other-environments")

afterAll(() => {
  if (saved.window === undefined) delete globalThis.window
  else globalThis.window = saved.window
  globalThis.fetch = saved.fetch
})

const signOut = () =>
  heard.filter((each) => each.type === WORKING_STATE_CLEARED).forEach((each) => each.listener())

test("signing out forgets the fleet: a read held up by the last account no longer blocks the next", () => {
  readProjectsAgain()
  expect(fetches).toBe(1)
  // Still in flight: a second ask waits for it.
  readProjectsAgain()
  expect(fetches).toBe(1)
  signOut()
  readProjectsAgain()
  expect(fetches).toBe(2)
})

test("signing out forgets the Containers list's staging and preview names", () => {
  const project = { id: 10, name: "status-page", environmentId: 110 }
  otherEnvironmentsTab.named.set(120, { projectId: 10, project, name: "Staging" })
  otherEnvironmentsTab.answered.add("10:environments:500")
  const generation = otherEnvironmentsTab.generation
  signOut()
  expect(otherEnvironmentsTab.named.size).toBe(0)
  expect(otherEnvironmentsTab.answered.size).toBe(0)
  expect(otherEnvironmentsTab.generation).toBe(generation + 1)
})

test("a Hub switch or a change of role also ends the fleet read and drops environment names", () => {
  for (const change of [() => answers.hear({ forgotten: true }), () => answers.forget()]) {
    signOut()
    readProjectsAgain()
    const before = fetches
    const signal = reading
    otherEnvironmentsTab.named.set(120, { projectId: 10, name: "Staging" })
    answers.hear({ changed: "/deploy/7/stop" })
    expect(signal.aborted).toBe(false)
    expect(otherEnvironmentsTab.named.has(120)).toBe(true)
    change()
    expect(signal.aborted).toBe(true)
    expect(otherEnvironmentsTab.named.size).toBe(0)
    expect(fetches).toBe(before)
    readProjectsAgain()
    expect(fetches).toBe(before + 1)
  }
})
