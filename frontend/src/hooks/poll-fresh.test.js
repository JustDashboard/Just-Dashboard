import { afterEach, expect, test } from "bun:test"
import { answers } from "../lib/answers"
import { get, put } from "../lib/api"
import { reapply } from "../lib/current-row"
import { writes } from "../lib/in-turn"
import { freshReading } from "./use-poll"

const realFetch = globalThis.fetch
const places = (signal) => get("/files/places", undefined, signal)
const unread = { answered: false }
const turn = () => new Promise((resolve) => setTimeout(resolve, 5))

afterEach(async () => {
  globalThis.fetch = realFetch
  answers.forget()
  await turn()
})

test("a bookmark saved in another tab while fresh is reading survives the following write", async () => {
  const first = Promise.withResolvers()
  const asked = Promise.withResolvers()
  let reads = 0
  let saved
  globalThis.fetch = async (url, init) => {
    if (url.endsWith("/files/bookmarks") && init.method === "PUT") {
      saved = JSON.parse(init.body)
      return new Response(null, { status: 204 })
    }
    expect(url.endsWith("/files/places")).toBe(true)
    if (++reads === 1) {
      asked.resolve()
      return first.promise
    }
    return Response.json({ bookmarks: ["/srv", "/opt"] })
  }
  const save = freshReading(places, unread, answers.session(), "write").then(({ bookmarks }) =>
    put("/files/bookmarks", { bookmarks: reapply(["/srv"], ["/srv", "/home"], bookmarks) }),
  )
  await asked.promise
  answers.hear({ changed: "/files/bookmarks" })
  answers.hear({ changed: "/files/bookmarks" })
  first.resolve(Response.json({ bookmarks: ["/srv"] }))
  await save
  expect(reads).toBe(2)
  expect(saved).toEqual({ bookmarks: ["/srv", "/opt", "/home"] })
})

test("a new local write during the read is waited out before asking again", async () => {
  const first = Promise.withResolvers()
  const asked = Promise.withResolvers()
  let reads = 0
  globalThis.fetch = async () => {
    if (++reads > 1) return Response.json({ bookmarks: ["/opt"] })
    asked.resolve()
    return first.promise
  }
  const reading = freshReading(places, unread, answers.session(), "editor")
  await asked.promise
  const done = writes.leaves("/files/bookmarks")
  answers.changed("/files/bookmarks")
  first.resolve(Response.json({ bookmarks: [] }))
  await turn()
  expect(reads).toBe(1)
  answers.changed("/files/bookmarks")
  done()
  expect(await reading).toEqual({ bookmarks: ["/opt"] })
  expect(reads).toBe(2)
})

test("a stopped session cannot finish a read, retry it as the new owner or start a queued one", async () => {
  const first = Promise.withResolvers()
  const asked = Promise.withResolvers()
  let reads = 0
  globalThis.fetch = async () => {
    reads++
    asked.resolve()
    return first.promise
  }
  const owner = answers.session()
  const read = () => freshReading(places, unread, owner, "write")
  const pending = Promise.allSettled([read(), read()])
  await asked.promise
  answers.hear({ forgotten: true })
  first.resolve(Response.json({ bookmarks: ["/previous"] }))
  const outcomes = await pending
  for (const result of outcomes)
    expect(result).toMatchObject({ status: "rejected", reason: { name: "AbortError" } })
  await expect(read()).rejects.toMatchObject({ name: "AbortError" })
  expect(reads).toBe(1)
  expect(answers.recall("/files/places")).toBeUndefined()
})

test("a session change releases a turn even when its fetcher ignores cancellation", async () => {
  const asked = Promise.withResolvers()
  const old = Promise.withResolvers()
  const owner = answers.session()
  const read = async (signal) => {
    if (signal.aborted) return places(signal)
    asked.resolve()
    return old.promise
  }
  const pending = freshReading(read, unread, owner, "write")
  await asked.promise
  answers.hear({ forgotten: true })
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  globalThis.fetch = async () => Response.json({ bookmarks: ["/new"] })
  expect(await freshReading(places, unread, answers.session(), "write")).toEqual({
    bookmarks: ["/new"],
  })
  old.resolve({ bookmarks: ["/old"] })
})

test("a session change cancels an editor and a write queued behind an outstanding save", async () => {
  const done = writes.leaves("/files/bookmarks")
  let reads = 0
  globalThis.fetch = async () => {
    reads++
    return Response.json({})
  }
  try {
    const owner = answers.session()
    const pending = Promise.allSettled([
      freshReading(places, unread, owner, "editor"),
      freshReading(places, unread, owner, "write"),
    ])
    await turn()
    answers.hear({ forgotten: true })
    for (const result of await pending)
      expect(result).toMatchObject({ status: "rejected", reason: { name: "AbortError" } })
    expect(reads).toBe(0)
  } finally {
    done()
  }
})

test("a recent answer is still enough until a change invalidates it", async () => {
  const data = { bookmarks: ["/srv"] }
  const standing = { data, mark: answers.mark(), lastSuccess: Date.now(), answered: true }
  let asked = 0
  globalThis.fetch = async () => {
    asked++
    return Response.json({ bookmarks: ["/opt"] })
  }
  const read = () => freshReading(places, standing, answers.session(), "write")
  expect(await read()).toBe(data)
  expect(asked).toBe(0)
  answers.hear({ changed: "/files/bookmarks" })
  expect(await read()).toEqual({ bookmarks: ["/opt"] })
  expect(asked).toBe(1)
})

test("a newer refusal while a write reads a second input cannot publish the first", async () => {
  const received = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let removed = false
  globalThis.fetch = async () =>
    removed ? Response.json({}, { status: 404 }) : Response.json({ bookmarks: ["/srv"] })
  const work = freshReading(
    async (signal) => {
      const row = await places(signal)
      received.resolve()
      await finish.promise
      return row
    },
    unread,
    answers.session(),
    "write",
  )
  await received.promise
  removed = true
  await expect(get("/files/places")).rejects.toMatchObject({ status: 404 })
  finish.resolve()
  await expect(work).rejects.toThrow("The data changed")
})

test("continual changes stop the write after three attempts and release its turn", async () => {
  let reads = 0
  const read = () => freshReading(places, unread, answers.session(), "write")
  globalThis.fetch = async () => {
    if (++reads <= 3) answers.hear({ changed: "/files/bookmarks" })
    return Response.json({ bookmarks: [`/version-${reads}`] })
  }
  await expect(read()).rejects.toThrow("The data kept changing")
  expect(reads).toBe(3)
  expect(await read()).toEqual({ bookmarks: ["/version-4"] })
})

test("a refusal also retires a plan whose body was never kept", async () => {
  const path = "/deploy/7/removal-plan"
  const gotPlan = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let gone = false
  globalThis.fetch = async () =>
    gone ? Response.json({}, { status: 404 }) : Response.json({ targets: [1, 2] })
  const work = freshReading(
    async (signal) => {
      const plan = await get(path, undefined, signal)
      gotPlan.resolve()
      await finish.promise
      return plan
    },
    unread,
    answers.session(),
    "write",
  )
  await gotPlan.promise
  expect(answers.recall(path)).toBeUndefined()
  gone = true
  await expect(get(path)).rejects.toMatchObject({ status: 404 })
  finish.resolve()
  await expect(work).rejects.toThrow("The data changed")
})
