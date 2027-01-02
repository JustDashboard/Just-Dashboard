import { afterAll, beforeEach, expect, test } from "bun:test"
import { answers } from "./answers"
import { ApiError, adoptEarlyReads, fetchResponse, get, post } from "./api"
import { writes } from "./in-turn"
import { createFlights, newRound, nextStep, readerSignal, sameAsBefore } from "./shared-reads"

const realFetch = globalThis.fetch
let sent = []
beforeEach(() => {
  answers.forget()
  sent = []
  globalThis.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const request = {
        url,
        signal: init.signal,
        named: new Headers(init.headers).get("If-None-Match"),
        respond: resolve,
        answer: (body, status = 200, headers = {}) =>
          resolve(
            new Response(body === undefined ? null : JSON.stringify(body), {
              status,
              headers: { "Content-Type": "application/json", ...headers },
            }),
          ),
      }
      init.signal?.addEventListener("abort", () => reject(init.signal.reason))
      sent.push(request)
    })
})
afterAll(() => {
  answers.forget()
  globalThis.fetch = realFetch
})

const moment = () => new Promise((done) => setTimeout(done, 2))

/** A poll's read: its promise, and what takes the poll away. */
function reads(path, since) {
  const controller = new AbortController()
  readerSignal(controller.signal, { since, size: 0 })
  const answer = get(path, undefined, controller.signal)
  answer.catch(() => {})
  return { answer, leave: () => controller.abort() }
}

test("two readers of one address at once are one request, and each has its own copy", async () => {
  const one = reads("/deploy/")
  const two = reads("/deploy/")
  expect(sent.length).toBe(1)
  sent[0].answer([{ id: 1 }])
  const [first, second] = await Promise.all([one.answer, two.answer])
  first[0].id = 9
  expect(second).toEqual([{ id: 1 }])
})

test("a read made after a button is always its own", () => {
  reads("/deploy/")
  get("/deploy/").catch(() => {})
  expect(sent.length).toBe(2)
})

test("an audit-only change separates pending audit requests and keeps other reads together", async () => {
  const trail = "/audit/?limit=5"
  const places = reads("/files/places")
  const older = reads(trail)
  answers.hear({ changed: "/audit/" })
  const shared = reads("/files/places")
  const newer = reads(trail)
  expect(sent).toHaveLength(3)
  sent[0].answer(["pinned"])
  sent[1].answer(["old"])
  await Promise.all([places.answer, shared.answer, older.answer])
  expect(answers.recall("/files/places")?.text).toBe('["pinned"]')
  expect(answers.recall(trail)).toBeUndefined()
  sent[2].answer(["new"])
  await newer.answer
  expect(answers.recall(trail)?.text).toBe('["new"]')
})

test("the request goes on while anybody waits for it, and is given up when nobody does", async () => {
  const one = reads("/deploy/")
  const two = reads("/deploy/")
  one.leave()
  await moment()
  expect(sent[0].signal.aborted).toBe(false)
  await expect(one.answer).rejects.toThrow()
  two.leave()
  // Not yet: the next page's reader arrives an instant after the last one's left.
  const three = reads("/deploy/")
  await moment()
  expect(sent.length).toBe(1)
  expect(sent[0].signal.aborted).toBe(false)
  three.leave()
  await moment()
  expect(sent[0].signal.aborted).toBe(true)
})

test("asking again is never answered by a request from before it", async () => {
  reads("/deploy/")
  reads("/deploy/", nextStep())
  expect(sent.length).toBe(2)
  // And the next to arrive joins the newer one.
  reads("/deploy/")
  expect(sent.length).toBe(2)
})

test("nine readers told of one event ask once", () => {
  reads("/deploy/")
  const told = Array.from({ length: 9 }, nextStep)
  told.forEach((step) => reads("/deploy/", step))
  expect(sent.length).toBe(2)
})

test("a page that has just opened takes an answer that has only just landed", async () => {
  const pressed = reads("/deploy/")
  sent[0].answer([1])
  await pressed.answer
  expect(await reads("/deploy/").answer).toEqual([1])
  expect(sent.length).toBe(1)
  // One that was told to ask again does not.
  reads("/deploy/", nextStep())
  expect(sent.length).toBe(2)
})

test("a read from before a change is neither joined nor kept", async () => {
  const before = reads("/deploy/")
  post("/deploy/7/stop").catch(() => {})
  const after = reads("/deploy/")
  expect(sent.length).toBe(3)
  sent[1].answer({})
  await moment()
  sent[0].answer(["running"])
  await before.answer
  expect(answers.recall("/deploy/")).toBeUndefined()
  sent[2].answer(["stopped"])
  await after.answer
  // It set off before the change was finished, so it may have missed it.
  expect(answers.recall("/deploy/")).toBeUndefined()
})

test("a read that a later one has passed is not kept over it", async () => {
  const slow = reads("/deploy/")
  const middle = reads("/deploy/", nextStep())
  const quick = reads("/deploy/", nextStep())
  sent[2].answer(["newest"])
  await quick.answer
  sent[0].answer(["oldest"])
  sent[1].answer(["older"])
  // Whoever waited for it still has what it said.
  expect(await slow.answer).toEqual(["oldest"])
  expect(await middle.answer).toEqual(["older"])
  expect(answers.recall("/deploy/").text).toBe('["newest"]')
  // One that came to nothing passes nobody.
  answers.forget()
  const first = reads("/docker/ping")
  const second = reads("/docker/ping", nextStep())
  sent[4].answer({ error: "bad gateway" }, 502)
  await expect(second.answer).rejects.toThrow()
  sent[3].answer(["here"])
  await first.answer
  expect(answers.recall("/docker/ping").text).toBe('["here"]')
})

test("a later refusal wins over an older answer, and a later answer over an older refusal", async () => {
  const path = "/deploy/7"
  const old = reads(path)
  const gone = reads(path, nextStep())
  sent[1].answer({}, 404)
  await expect(gone.answer).rejects.toMatchObject({ status: 404 })
  sent[0].answer({ id: 7 })
  await expect(old.answer).rejects.toMatchObject({ status: 404 })
  expect(answers.recall(path)).toBeUndefined()

  const before = reads(path)
  const now = reads(path, nextStep())
  expect(sent).toHaveLength(4)
  sent[3].answer({ id: 7 })
  await now.answer
  sent[2].answer({}, 404)
  await expect(before.answer).rejects.toMatchObject({ status: 404 })
  expect(answers.fresh(path)?.text).toBe('{"id":7}')
})

test("refresh asks separately but orders answers and refusals under the same name", async () => {
  const path = "/github/connections/1/pulls?page=1"
  const refresh = "/github/connections/1/pulls?refresh=1&page=1"
  const old = reads(path)
  const recent = reads(refresh)
  expect(sent).toHaveLength(2)
  sent[1].answer(["new"])
  await recent.answer
  sent[0].answer(["old"])
  await old.answer
  expect(answers.recall(path)?.text).toBe('["new"]')

  const slow = reads(path, nextStep())
  const gone = reads(refresh, nextStep())
  sent[3].answer({}, 404)
  await expect(gone.answer).rejects.toMatchObject({ status: 404 })
  // A new reader must not join the older, still outstanding request.
  const reopening = reads(path)
  expect(sent).toHaveLength(5)
  sent[4].answer({}, 502)
  await expect(reopening.answer).rejects.toThrow()
  sent[2].answer(["old"])
  await expect(slow.answer).rejects.toMatchObject({ status: 404 })
  expect(answers.recall(path)).toBeUndefined()
})

test("overlapping rolling windows share ordering, but only the exact URL owns its ETag", async () => {
  const since = Date.now() - 3_600_000
  const windowAt = (at) => `/logs/volume?since=${encodeURIComponent(new Date(at).toISOString())}`
  const old = windowAt(since - 1000)
  const now = windowAt(since)
  const previous = reads(old)
  const latest = reads(now)
  expect(sent).toHaveLength(2)
  sent[1].answer(["now"], 200, { ETag: '"current"' })
  await latest.answer
  sent[0].answer(["old"], 200, { ETag: '"old"' })
  await previous.answer
  expect(answers.recall(old)?.text).toBe('["now"]')
  expect(answers.tagged(old)).toBeUndefined()
  expect(answers.tagged(now)?.tag).toBe('"current"')
})

test("a later session reading can retire a workspace edit without caching the account", async () => {
  const begun = Promise.withResolvers()
  const before = writes.inTurn(
    ["/account/workspace"],
    (signal) => {
      begun.resolve()
      return get("/auth/session", undefined, signal)
    },
    { session: answers.session(), mark: answers.mark },
  )
  await begun.promise
  const later = get("/auth/session")
  sent[0].answer({ authenticated: true, user: { hiddenSections: [] } })
  sent[1].answer({ authenticated: true, user: { hiddenSections: ["network"] } })
  await expect(before).rejects.toThrow()
  expect((await later).user.hiddenSections).toEqual(["network"])
  expect(answers.recall("/auth/session")).toBeUndefined()
})

test("a session probe still handles its own refusal without dropping the workspace", async () => {
  const mark = answers.mark()
  const probe = get("/auth/session")
  sent[0].answer({}, 401)
  await expect(probe).rejects.toMatchObject({ status: 401 })
  expect(answers.mark()).toBe(mark)
})

test("one-off GETs honour refusals without sharing or remembering their own bodies", async () => {
  const path = "/databases/alerts"
  for (const ask of [get, fetchResponse]) {
    const first = reads(path)
    sent.at(-1).answer(["before"])
    await first.answer
    const refused = ask(path)
    sent.at(-1).answer({}, 403)
    await expect(refused).rejects.toMatchObject({ status: 403 })
    expect(answers.recall(path)).toBeUndefined()
  }
  const late = get(path)
  const poll = reads(path)
  sent.at(-1).answer(["now"])
  await poll.answer
  sent.at(-2).answer({}, 403)
  await expect(late).rejects.toMatchObject({ status: 403 })
  expect(answers.recall(path)?.text).toBe('["now"]')

  const slow = reads(path, nextStep())
  const missing = get(path)
  sent.at(-1).answer({}, 404)
  await expect(missing).rejects.toMatchObject({ status: 404 })
  sent.at(-2).answer(["before"])
  await expect(slow.answer).rejects.toMatchObject({ status: 404 })
  expect(answers.recall(path)).toBeUndefined()
  const once = get(path)
  sent.at(-1).answer(["private"])
  await once
  expect(answers.recall(path)).toBeUndefined()
})

test("a stale refusal from before a change cannot evict the new answer", async () => {
  const path = "/docker/volumes/"
  const slow = reads(path)
  answers.changed("/docker/volumes/data")
  const current = reads(path)
  sent[1].answer(["new"])
  await current.answer
  sent[0].answer({}, 403)
  await expect(slow.answer).rejects.toMatchObject({ status: 403 })
  expect(answers.fresh(path)?.text).toBe('["new"]')
})

test("a newer direct read can replace a remembered row without caching its own body", async () => {
  const path = "/deploy/7"
  const first = reads(path)
  sent[0].answer({ id: 7, name: "before" })
  await first.answer
  const old = answers.receipt(path, answers.recall(path).text)
  const one = get(path)
  sent[1].answer({ id: 7, name: "changed" })
  expect((await one).name).toBe("changed")
  expect(answers.recall(path)).toBeUndefined()
  expect(old.current).toBe(false)
})

test("a later empty answer drops the previous body and validator", async () => {
  const path = "/some/entry"
  const first = reads(path)
  sent[0].answer({ id: 7 }, 200, { ETag: '"before"' })
  await first.answer
  const next = reads(path, nextStep())
  sent[1].answer(undefined, 204)
  expect(await next.answer).toBeUndefined()
  expect(answers.tagged(path)).toBeUndefined()
  expect(answers.recall(path)).toBeUndefined()
})

test("an answer that was there before it was asked for is dated by when it was given", async () => {
  const at = Date.now() - 1000
  answers.keep("/deploy/", { text: "[1]", size: 3, at }, answers.mark())
  const { signal } = new AbortController()
  const reader = readerSignal(signal, { size: 0 })
  expect(await get("/deploy/", undefined, signal)).toEqual([1])
  expect(reader.at).toBe(at)
  expect(sent).toHaveLength(0)
  // The next round asks, and is as young as its answer.
  newRound(reader)
  expect(reader.at).toBeUndefined()
})

test("a refusal is not remembered, and takes what was remembered with it", async () => {
  const text = "[]"
  answers.keep("/deploy/", { text, size: 2 }, answers.mark())
  const one = reads("/deploy/", nextStep())
  sent[0].answer({ error: "forbidden", code: "forbidden" }, 403)
  await expect(one.answer).rejects.toBeInstanceOf(ApiError)
  expect(answers.recall("/deploy/")).toBeUndefined()
})

test("a server that does not answer leaves what was remembered", async () => {
  answers.keep("/deploy/", { text: "[]", size: 2 }, answers.mark())
  const one = reads("/deploy/", nextStep())
  sent[0].answer({ error: "bad gateway" }, 502)
  await expect(one.answer).rejects.toBeInstanceOf(ApiError)
  expect(answers.recall("/deploy/")).toBeDefined()
})

/** Reads with a `send` of their own, and what they keep. */
function own() {
  const kept = []
  const asked = []
  let changes = 0
  const flights = createFlights(
    async (path) => {
      asked.push(path)
      return { text: "again" }
    },
    {
      key: (address) => address,
      mark: () => changes,
      keep: (address, what, mark) => kept.push([address, what, mark]),
      refused: () => {},
    },
  )
  const join = (address) => flights.join(address, address, undefined, new AbortController().signal)
  return { flights, kept, asked, join, change: () => changes++ }
}

test("a read sent before the code ran is joined, and kept with the moment it was answered", async () => {
  const { flights, kept, asked, join } = own()
  let answer
  flights.adopt("/deploy/", new Promise((resolve) => (answer = resolve)))
  const reader = join("/deploy/")
  answer({ answer: { text: "[1]" }, at: 5 })
  expect((await reader).text).toBe("[1]")
  expect(asked).toEqual([])
  // Drawn as it lands, so it is as old as any other to whoever comes next.
  expect(kept).toEqual([["/deploy/", { text: "[1]", size: 3, at: 5, early: false }, 0]])
  // One that lands before anybody is there waits for its page.
  flights.adopt("/git/", Promise.resolve({ answer: { text: "[2]" }, at: 6 }))
  await moment()
  expect(kept[1]).toEqual(["/git/", { text: "[2]", size: 3, at: 6, early: true }, 0])
})

test("one that failed is asked again for whoever waits, and for nobody else", async () => {
  const { flights, asked, join } = own()
  flights.adopt("/deploy/", Promise.reject(new Error("HTTP 401")))
  await moment()
  expect(asked).toEqual([])
  let fail
  flights.adopt("/git/", new Promise((_, reject) => (fail = reject)))
  const reader = join("/git/")
  fail(new Error("HTTP 502"))
  expect((await reader).text).toBe("again")
  expect(asked).toEqual(["/git/"])
})

test("one from before a change is no answer to what is asked after it", async () => {
  const { flights, asked, join, change } = own()
  flights.adopt("/deploy/", new Promise(() => {}))
  change()
  expect((await join("/deploy/")).text).toBe("again")
  expect(asked).toEqual(["/deploy/"])
})

test("an answer that says what it said a round ago is the same object, and only then", () => {
  const reader = { size: 0 }
  const read = (text) => sameAsBefore(reader, "/deploy/", text, () => JSON.parse(text))
  newRound(reader)
  const first = read("[1]")
  newRound(reader)
  expect(read("[1]")).toBe(first)
  newRound(reader)
  expect(read("[2]")).not.toBe(first)
  newRound(reader)
  expect(read("[1]")).not.toBe(first)
  // Two rounds without the address: nothing of it is held any longer.
  newRound(reader)
  newRound(reader)
  expect(reader.before.size).toBe(0)
})

test("an answer the server gave a name is asked for by it, and a 304 is that answer", async () => {
  const first = reads("/deploy/")
  expect(sent[0].named).toBeNull()
  sent[0].answer([{ id: 1 }], 200, { ETag: 'W/"a"' })
  expect(await first.answer).toEqual([{ id: 1 }])

  const second = reads("/deploy/", nextStep())
  expect(sent[1].named).toBe('W/"a"')
  sent[1].answer(undefined, 304, { ETag: 'W/"a"' })
  expect(await second.answer).toEqual([{ id: 1 }])

  // Still known by its name after a 304, and by the new one after a new answer.
  const third = reads("/deploy/", nextStep())
  expect(sent[2].named).toBe('W/"a"')
  sent[2].answer([{ id: 2 }], 200, { ETag: 'W/"b"' })
  expect(await third.answer).toEqual([{ id: 2 }])
  expect(answers.tagged("/deploy/")).toEqual({ text: '[{"id":2}]', tag: 'W/"b"' })
})

test("malformed JSON never replaces a good answer or its tag", async () => {
  const path = "/deploy/"
  const first = reads(path)
  sent[0].answer([1], 200, { ETag: '"good"' })
  await first.answer
  for (const headers of [{ ETag: '"bad"' }, {}]) {
    const broken = reads(path, nextStep())
    sent.at(-1).respond(new Response("[", { headers }))
    await expect(broken.answer).rejects.toMatchObject({ code: "bad_response" })
    expect(answers.tagged(path)).toEqual({ text: "[1]", tag: '"good"' })
    expect(await reads(path).answer).toEqual([1])
    const again = reads(path, nextStep())
    expect(sent.at(-1).named).toBe('"good"')
    sent.at(-1).answer(undefined, 304)
    expect(await again.answer).toEqual([1])
  }
})

test("a malformed answer cannot overtake a valid one still on its way", async () => {
  const first = reads("/deploy/")
  const broken = reads("/deploy/", nextStep())
  sent[1].respond(new Response("["))
  await expect(broken.answer).rejects.toMatchObject({ code: "bad_response" })
  sent[0].answer([1])
  await first.answer
  expect(answers.recall("/deploy/")?.text).toBe("[1]")
})

test("an early answer is validated even before its first reader", async () => {
  const path = "/docker/volumes/"
  const broken = new Response("[", { headers: { ETag: '"broken"' } })
  adoptEarlyReads([[path, Promise.resolve([broken, Date.now()])]])
  await moment()
  expect(answers.recall(path)).toBeUndefined()
  expect(answers.tagged(path)).toBeUndefined()

  // The document asks unconditionally, so even a reader already waiting cannot accept a 304.
  adoptEarlyReads([[path, Promise.resolve([new Response(null, { status: 304 }), Date.now()])]])
  await expect(reads(path).answer).rejects.toMatchObject({ status: 304, code: "bad_response" })
  expect(sent).toHaveLength(0)
})

test("a 304 without a matching representation is a failed read", async () => {
  const path = "/deploy/"
  const missing = reads(path)
  sent[0].answer(undefined, 304)
  await expect(missing.answer).rejects.toMatchObject({ status: 304, code: "bad_response" })
  const ordinary = get(path)
  sent[1].answer(undefined, 304)
  await expect(ordinary).rejects.toMatchObject({ status: 304, code: "bad_response" })
  answers.keep(path, { text: "[1]", tag: '"a"', size: 3 }, answers.mark())
  const mismatch = reads(path, nextStep())
  sent[2].answer(undefined, 304, { ETag: '"b"' })
  await expect(mismatch.answer).rejects.toMatchObject({ status: 304, code: "bad_response" })
  expect(answers.tagged(path)).toEqual({ text: "[1]", tag: '"a"' })
})

test("what was forgotten is asked for whole", async () => {
  const first = reads("/deploy/")
  sent[0].answer([{ id: 1 }], 200, { ETag: 'W/"a"' })
  await first.answer
  answers.changed("/deploy/1/stop")
  reads("/deploy/")
  expect(sent[1].named).toBeNull()
})
