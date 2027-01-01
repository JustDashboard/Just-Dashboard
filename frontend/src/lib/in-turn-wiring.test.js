import { afterAll, expect, test } from "bun:test"
import { changedBy } from "./answers"
import { post, put } from "./api"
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
})

test("so is one that fails", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("network")
  }
  await expect(post("/accounts/deploy/keys", {})).rejects.toThrow()
  expect(writes.out()).toBe(false)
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
