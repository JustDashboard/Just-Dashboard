import { afterAll, expect, test } from "bun:test"
import { answers, changedBy } from "./answers"
import { del, post, put } from "./api"
import { writes } from "./in-turn"

/*
  A read that a write is built on waits for the writes of this tab (`in-turn.ts`), and so for
  whatever sends one to say when it leaves and when it has ended.
*/

const real = globalThis.fetch
afterAll(() => (globalThis.fetch = real))

/** A request that is out until it is let go. */
function holdFetch() {
  let letGo = () => {}
  const held = new Promise((done) => (letGo = done))
  globalThis.fetch = async () => {
    await held
    return new Response("{}", { headers: { "Content-Type": "application/json" } })
  }
  return letGo
}
const turn = () => new Promise((done) => setTimeout(done, 5))

test("a write sent through api.ts is waited for until it is answered", async () => {
  const answered = holdFetch()
  const sent = put("/accounts/deploy", { groups: [] })
  let read = false
  const next = writes.inTurn(["/accounts/deploy"], async () => (read = true))
  await turn()
  expect(read).toBe(false)
  answered()
  await Promise.all([sent, next])
  expect(read).toBe(true)
  // This read sends nothing. Let its turn go before the next test sends a write.
  await turn()
  expect(writes.out()).toBe(false)
})

test("so is one that fails", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("network")
  }
  await expect(post("/accounts/deploy/keys", {})).rejects.toThrow()
  expect(writes.out()).toBe(false)
})

test("a resource named like a read-only action is still a write from start to finish", async () => {
  const list = "/docker/volumes/"
  const keep = () => answers.keep(list, { text: "[]", size: 2 }, answers.mark())
  for (const change of [del, put]) {
    for (const name of ["preview", "count", "inspect"]) {
      const release = holdFetch()
      keep()
      const before = answers.mark()
      const pending = change(list + name)
      try {
        expect(writes.out()).toBe(true)
        expect(answers.mark()).toBeGreaterThan(before)
        expect(answers.fresh(list)).toBeUndefined()
        keep()
      } finally {
        release()
        await pending
      }
      expect(writes.out()).toBe(false)
      expect(answers.fresh(list)).toBeUndefined()
    }
  }
})

test("a read-only preview leaves the list and the write queue alone", async () => {
  const release = holdFetch()
  const before = answers.mark()
  const pending = post("/docker/containers/preview", {})
  try {
    expect(writes.out()).toBe(false)
  } finally {
    release()
    await pending
  }
  expect(answers.mark()).toBe(before)
})

test("so is an upload, however it ends", () => {
  for (const end of ["load", "error", "abort", "timeout"]) {
    const request = new EventTarget()
    changedBy(request, "/files/upload")
    expect(writes.out()).toBe(true)
    request.dispatchEvent(new Event(end))
    expect(writes.out()).toBe(false)
  }
})
