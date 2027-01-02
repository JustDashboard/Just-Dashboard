import { afterEach, expect, test } from "bun:test"
import { answers } from "@/lib/answers"
import { get, put } from "@/lib/api"
import { isTransient } from "@/lib/backoff"
import { writes } from "@/lib/in-turn"
import { nextStep, readerSignal } from "@/lib/shared-reads"
import { freshPolicy } from "./fresh-policy"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  answers.forget()
})

const base = "/deploy/7/environments/12"
const watch = `${base}/rollback-watch`
const policy = `${base}/rollback-policy`
const saved = { keepWarm: true, windowSeconds: 600 }
const check = () => freshPolicy(watch, saved, (answer) => answer.policy, { writePath: policy })

test("a policy is checked against the server even when the last answer just landed", async () => {
  const text = JSON.stringify({ policy: saved })
  answers.keep(watch, { text, size: text.length }, answers.mark())
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push([url, options.method])
    return Response.json({ policy: { ...saved, keepWarm: false } })
  }
  await expect(check()).rejects.toThrow("Somebody changed it")
  expect(requests).toEqual([[`/api/v1${watch}`, "GET"]])
})

test("a policy read waits for a preceding write at the other address and ignores live readings", async () => {
  const finish = writes.leaves(policy)
  let reading = 0
  globalThis.fetch = async () => Response.json({ policy: saved, watch: { id: ++reading } })
  const pending = check()
  try {
    await new Promise((done) => setTimeout(done, 5))
    expect(reading).toBe(0)
  } finally {
    finish()
  }
  expect((await pending).watch.id).toBe(1)
  expect((await check()).watch.id).toBe(2)
})

test("a change during the policy read requires another check, a new account ends the save", async () => {
  let count = 0
  globalThis.fetch = async () => {
    if (++count === 1) answers.changed(policy)
    return Response.json({ policy: { ...saved, windowSeconds: count === 1 ? 600 : 601 } })
  }
  await expect(check()).rejects.toThrow("Somebody changed it")
  expect(count).toBe(2)
  globalThis.fetch = async () => {
    answers.forget()
    return Response.json({ policy: saved })
  }
  await expect(check()).rejects.toThrow("session changed")
})

test("a missing or unread policy never counts as a write whose answer might have been lost", async () => {
  for (const response of [Response.json({}), new Response(""), new Response("", { status: 502 })]) {
    globalThis.fetch = async () => response
    const error = await check().catch((failure) => failure)
    expect(error).toBeInstanceOf(Error)
    expect(isTransient(error)).toBe(false)
  }
})

test("a missing switch is not an answer that it is still off", async () => {
  const off = { ...saved, keepWarm: false }
  globalThis.fetch = async () => Response.json({ policy: { windowSeconds: 600 } })
  await expect(freshPolicy(watch, off, (answer) => answer.policy)).rejects.toThrow()
})

for (const status of [200, 404])
  test(`a later poll (${status}) overtakes the save's check before it can replace the policy`, async () => {
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    const methods = []
    globalThis.fetch = async (_, { method = "GET" }) => {
      methods.push(method)
      if (methods.length === 1) {
        started.resolve()
        await release.promise
        return Response.json({ policy: saved })
      }
      return Response.json({ policy: { ...saved, windowSeconds: 601 } }, { status })
    }

    const save = check().then(() => put(policy, saved))
    await started.promise
    const poll = new AbortController().signal
    readerSignal(poll, { size: 0, since: nextStep() })
    const later = await get(watch, undefined, poll).catch((error) => error)
    release.resolve()
    const refused = await save.catch((error) => error)
    if (status === 200) expect(later.policy.windowSeconds).toBe(601)
    else expect(later.status).toBe(404)
    expect(methods).toEqual(["GET", "GET"])
    expect(refused).toBeInstanceOf(Error)
    expect(isTransient(refused)).toBe(false)
  })

// The newer GET can settle after the turn checked its inputs but before the form receives them.
// Resolving two response bodies together missed this ordering. Refusals take a different path.
for (const [status, gaps] of [
  [200, [0, 2, 3]],
  [404, [0, 3, 4]],
])
  for (const gap of gaps)
    test(`a newer direct ${status} overtakes the policy check after ${gap} microtasks`, async () => {
      const started = [Promise.withResolvers(), Promise.withResolvers()]
      const gate = [Promise.withResolvers(), Promise.withResolvers()]
      const order = []
      let reads = 0
      globalThis.fetch = async (_, { method }) => {
        if (method === "PUT") {
          order.push("PUT")
          return Response.json(saved)
        }
        const index = reads++
        started[index].resolve()
        await gate[index].promise
        return index === 0
          ? Response.json({ policy: saved })
          : Response.json({ policy: { ...saved, windowSeconds: 601 } }, { status })
      }

      const checking = check()
        .then(() => put(policy, saved))
        .catch((error) => error)
      await started[0].promise
      const received = (answer) => {
        order.push("newer GET")
        return answer
      }
      const later = get(watch, undefined, new AbortController().signal).then(received, received)
      await started[1].promise
      gate[0].resolve()
      for (let i = 0; i < gap; i++) await Promise.resolve()
      gate[1].resolve()
      const answer = await later
      const refused = await checking
      expect(order).toEqual(["newer GET"])
      if (status === 200) expect(answer.policy.windowSeconds).toBe(601)
      else expect(answer.status).toBe(404)
      expect(refused).toBeInstanceOf(Error)
      expect(isTransient(refused)).toBe(false)
    })
