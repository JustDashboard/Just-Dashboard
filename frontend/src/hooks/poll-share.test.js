import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { FRESH_MS, KEEP_MS, createPollShare } from "./poll-share"
import { sharedReading } from "./use-poll"
import { createAnswers, KEEP_MS as ADDRESS_KEEP_MS } from "@/lib/answers"
import { readerOf } from "@/lib/shared-reads"

/** A `document` that can be hidden and shown. */
function fakePage() {
  const listeners = new Set()
  return {
    visibilityState: "visible",
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
  }
}

/** A world with its own clock, its own keys and one endpoint that counts what it is asked. */
function world() {
  const clock = { at: 1_000_000 }
  const share = createPollShare(() => fakePage(), { now: () => clock.at, random: () => 0 })
  const endpoint = { asked: 0, aborted: 0, pending: [] }
  /** The fetcher every reader of the key passes: in flight until `answer` or `fail`. */
  endpoint.fetch = (signal) => {
    endpoint.asked++
    return new Promise((resolve, reject) => {
      const request = { resolve, reject }
      endpoint.pending.push(request)
      signal.addEventListener("abort", () => {
        // Only a request still in flight is aborted; one that answered is past it.
        const at = endpoint.pending.indexOf(request)
        if (at < 0) return
        endpoint.pending.splice(at, 1)
        endpoint.aborted++
        reject(new DOMException("aborted", "AbortError"))
      })
    })
  }
  const settle = async (act) => {
    const next = endpoint.pending.shift()
    act(next)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  return {
    share,
    endpoint,
    advance(ms) {
      clock.at += ms
      jest.advanceTimersByTime(ms)
    },
    answer: (data) => settle((next) => next.resolve(data)),
    fail: (err) => settle((next) => next.reject(err)),
    reader: (every, extra = {}) => ({ interval: () => every, fetch: endpoint.fetch, ...extra }),
  }
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test("three readers that arrive together are one request and one answer", async () => {
  const { share, endpoint, answer, reader } = world()
  const poll = share.of("/assistant")
  const seen = []
  poll.subscribe(() => seen.push(poll.read()))
  poll.join(reader(120_000))
  poll.join(reader(120_000))
  poll.join(reader(120_000))
  expect(endpoint.asked).toBe(1)
  expect(poll.read().answered).toBe(false)
  await answer({ enabled: true })
  expect(poll.read()).toMatchObject({ data: { enabled: true }, answered: true })
  expect(poll.read().error).toBeUndefined()
  expect(seen).toHaveLength(1)
  // The same object until something changes, which is what a store's snapshot must be.
  expect(poll.read()).toBe(poll.read())
})

test("one timer runs for the key, at the fastest cadence a reader asked for", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/jobs")
  poll.join(reader(30_000))
  const leaveFast = poll.join(reader(5000))
  await answer([])
  advance(4999)
  expect(endpoint.asked).toBe(1)
  advance(1)
  expect(endpoint.asked).toBe(2)
  await answer([])
  // The fast reader leaves: what is left is the slow one's cadence, counted
  // from the last answer, and its leaving asks for nothing.
  leaveFast()
  advance(5000)
  expect(endpoint.asked).toBe(2)
  advance(24_999)
  expect(endpoint.asked).toBe(2)
  advance(1)
  expect(endpoint.asked).toBe(3)
})

test("a reader arriving on a fresh answer asks nothing, on a stale one asks once", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/deploy/traffic")
  poll.join(reader(60_000))
  await answer({ 1: {} })
  advance(FRESH_MS - 1)
  poll.join(reader(60_000))
  expect(endpoint.asked).toBe(1)
  advance(20_000)
  // Twenty seconds on, a page that has just opened is owed a current answer.
  poll.join(reader(60_000))
  poll.join(reader(60_000))
  expect(endpoint.asked).toBe(2)
  expect(poll.read().answered).toBe(true)
  await answer({ 1: {}, 2: {} })
  expect(poll.read().data).toEqual({ 1: {}, 2: {} })
  // And the schedule carries on from that answer, not beside it.
  advance(59_999)
  expect(endpoint.asked).toBe(2)
  advance(1)
  expect(endpoint.asked).toBe(3)
})

test("readers that only want the one read share it, and a later one reads again", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/system/host")
  poll.join(reader(0))
  poll.join(reader(0))
  await answer({ hostname: "atlas" })
  advance(600_000)
  expect(endpoint.asked).toBe(1)
  poll.join(reader(0))
  expect(endpoint.asked).toBe(2)
})

test("the last answer outlives its readers, and is drawn while the next is fetched", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/deploy/traffic")
  const leave = poll.join(reader(30_000))
  await answer({ 1: {} })
  const read = poll.read().lastSuccess
  leave()
  advance(0)
  // Nobody is reading: nothing is asked however long it is left.
  advance(120_000)
  expect(endpoint.asked).toBe(1)
  const asked = expect.any(Number)
  expect(poll.read()).toEqual({ data: { 1: {} }, lastSuccess: read, asked, answered: false })
  // The page is opened again: the answer is there at once, and marked as not yet current.
  poll.join(reader(30_000))
  expect(endpoint.asked).toBe(2)
  expect(poll.read()).toMatchObject({ data: { 1: {} }, answered: false })
  await answer({ 2: {} })
  expect(poll.read()).toMatchObject({ data: { 2: {} }, answered: true })
})

test("an answer nobody has read for long enough is dropped", async () => {
  const { share, answer, advance, reader } = world()
  const poll = share.of("/deploy/traffic")
  const leave = poll.join(reader(30_000))
  await answer({ 1: {} })
  leave()
  advance(0)
  advance(KEEP_MS - 1)
  expect(poll.read().data).toEqual({ 1: {} })
  advance(1)
  expect(poll.read()).toEqual({ answered: false })
})

test("one page handing a key to the next is not a stop and a start", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/deploy/traffic")
  const leave = poll.join(reader(30_000))
  await answer({ 1: {} })
  advance(1000)
  // The old page's reader goes and the new page's arrives in the same commit.
  leave()
  poll.join(reader(30_000))
  advance(0)
  expect(endpoint.asked).toBe(1)
  expect(endpoint.aborted).toBe(0)
  expect(poll.read().answered).toBe(true)
  advance(29_000)
  expect(endpoint.asked).toBe(2)
})

test("leaving while a request is in flight aborts it, and its late answer is ignored", async () => {
  const { share, endpoint, advance, reader } = world()
  const poll = share.of("/jobs")
  const leave = poll.join(reader(5000))
  leave()
  advance(0)
  expect(endpoint.aborted).toBe(1)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(poll.read()).toEqual({ answered: false })
  advance(60_000)
  expect(endpoint.asked).toBe(1)
})

test("a failure keeps the last answer beside the error, for every reader", async () => {
  const { share, answer, fail, advance, reader } = world()
  const poll = share.of("/jobs")
  poll.join(reader(5000))
  poll.join(reader(5000))
  await answer(["job"])
  const read = poll.read().lastSuccess
  advance(5000)
  await fail(new Error("docker is not running"))
  expect(poll.read()).toMatchObject({ data: ["job"], lastSuccess: read, answered: true })
  expect(poll.read().error.message).toBe("docker is not running")
  // What comes back to an idle key is the answer, never an old failure.
  const share2 = world()
  const other = share2.share.of("/jobs")
  const leave = other.join(share2.reader(5000))
  await share2.fail(new Error("no"))
  leave()
  share2.advance(0)
  expect(other.read().error).toBeUndefined()
})

test("a page opened again on a server that does not answer goes on waiting for it", async () => {
  const { share, endpoint, answer, fail, advance, reader } = world()
  const poll = share.of("/jobs")
  const leave = poll.join(reader(0))
  await answer(["job"])
  leave()
  advance(FRESH_MS)
  poll.join(reader(0))
  await fail({ status: 502, message: "bad gateway" })
  expect(poll.read()).toMatchObject({ data: ["job"], answered: false })
  // Read once, and still asked again: it has had no answer.
  advance(2000)
  expect(endpoint.asked).toBe(3)
  await answer(["new"])
  expect(poll.read()).toMatchObject({ data: ["new"], answered: true })
  expect(poll.read().error).toBeUndefined()
  advance(60_000)
  expect(endpoint.asked).toBe(3)
})

test("a slow key opened again on a silent server is asked again soon, and at once on request", async () => {
  const { share, endpoint, answer, fail, advance, reader } = world()
  const every = 5 * 60_000
  const poll = share.of("/docker/volumes/")
  const leave = poll.join(reader(every))
  await answer(["old"])
  leave()
  advance(FRESH_MS)
  poll.join(reader(every))
  await fail({ status: 502 })
  advance(2000)
  expect(endpoint.asked).toBe(3)
  await fail({ status: 502 })
  // What "Try again" does, with the next round four seconds off.
  poll.refresh()
  await Promise.resolve()
  expect(endpoint.asked).toBe(4)
  await answer(["new"])
  expect(poll.read()).toMatchObject({ data: ["new"], answered: true })
  advance(every - 1)
  expect(endpoint.asked).toBe(4)
  advance(1)
  expect(endpoint.asked).toBe(5)
})

test("a key with no answer is asked again for a reader that remembers one", async () => {
  const { share, endpoint, fail, advance, reader } = world()
  share.of("/a").join(reader(0))
  await fail({ status: 502 })
  advance(60_000)
  expect(endpoint.asked).toBe(1)
  share.of("/b").join(reader(0, { remembers: () => true }))
  await fail({ status: 502 })
  advance(60_000)
  expect(endpoint.asked).toBe(3)
  // Told why there is nothing, it has its answer, and a read made once is made once.
  share.of("/c").join(reader(0, { remembers: () => true }))
  await fail({ status: 503, code: "docker_unavailable" })
  advance(60_000)
  expect(endpoint.asked).toBe(4)
})

test("a refusal takes the answer of a page opened again with it", async () => {
  const { share, answer, fail, advance, reader } = world()
  const poll = share.of("/jobs")
  const leave = poll.join(reader(5000))
  await answer(["job"])
  leave()
  advance(FRESH_MS)
  poll.join(reader(5000))
  await fail(Object.assign(new Error("Not allowed"), { status: 403 }))
  expect(poll.read().data).toBeUndefined()
  expect(poll.read().answered).toBe(true)
})

test("a refused request is not asked again by a reader that arrives during the wait", async () => {
  const { share, endpoint, fail, advance, reader } = world()
  const poll = share.of("/jobs")
  poll.join(reader(5000))
  await fail({ status: 429, code: "rate_limited", retryAfterMs: 30_000 })
  advance(10_000)
  poll.join(reader(5000))
  expect(endpoint.asked).toBe(1)
  advance(19_999)
  expect(endpoint.asked).toBe(1)
  advance(1)
  expect(endpoint.asked).toBe(2)
})

test("refresh drops what is in flight and asks again, once however many ask", async () => {
  const { share, endpoint, answer, reader } = world()
  const poll = share.of("/assistant")
  poll.join(reader(120_000))
  poll.join(reader(120_000))
  await answer({ model: "a" })
  // A request that left before the change must not be what the readers are shown.
  poll.join(reader(120_000))
  poll.refresh()
  poll.refresh()
  poll.refresh()
  await Promise.resolve()
  expect(endpoint.asked).toBe(2)
  expect(poll.read()).toMatchObject({ data: { model: "a" }, answered: true })
  await answer({ model: "b" })
  expect(poll.read().data).toEqual({ model: "b" })

  const busy = share.of("/jobs")
  busy.join(reader(5000))
  expect(endpoint.asked).toBe(3)
  busy.refresh()
  await Promise.resolve()
  expect(endpoint.aborted).toBe(1)
  expect(endpoint.asked).toBe(4)
})

test("a reader that must keep its pace through a restart keeps it for the key", async () => {
  const { share, endpoint, fail, advance, reader } = world()
  const poll = share.of("/dashboard/update")
  poll.join(reader(2000, { steady: () => true }))
  poll.join(reader(300_000))
  await fail({ status: 502, code: "unknown" })
  advance(2000)
  expect(endpoint.asked).toBe(2)
})

test("a bookmark change withdraws a fresh answer even while the shell still reads it", async () => {
  const { share, endpoint, answer, reader } = world()
  const key = "/files/places"
  const poll = share.of(key)
  poll.join(reader(0))
  await answer(["before"])
  share.changed((path) => path === key)
  expect(poll.read()).toEqual({ answered: false })
  poll.join(reader(0))
  await Promise.resolve()
  expect(endpoint.asked).toBe(2)
  await answer(["after"])
  expect(poll.read()).toMatchObject({ data: ["after"], answered: true })
})

test("only an open form may keep drawing the last answer through a write", async () => {
  const { share, endpoint, answer, reader } = world()
  const poll = share.of("/assistant")
  const form = reader(0, { retainOnChange: true })
  const plain = reader(0)
  poll.join(form)
  poll.join(plain)
  await answer({ mode: "changes" })
  share.changed(() => true)
  share.changed(() => true)
  const drawing = poll.read(form)
  expect(drawing).toEqual({ data: { mode: "changes" }, lastSuccess: 1_000_000, answered: false })
  expect(poll.read(form)).toBe(drawing)
  expect(poll.read(plain)).toEqual({ answered: false })
  expect(poll.read()).toEqual({ answered: false })
  const later = reader(0, { retainOnChange: true })
  poll.join(later)
  expect(poll.read(later)).toEqual({ answered: false })
  await Promise.resolve()
  expect(endpoint.asked).toBe(2)
  await answer({ mode: "ask" })
  expect(poll.read(form)).toBe(poll.read(later))
  expect(poll.read(form)).toMatchObject({ data: { mode: "ask" }, answered: true })
})

test("a returning reader keeps a running job through a change while it waits for the server", async () => {
  const { share, advance, answer, reader } = world()
  const poll = share.of("/jobs/")
  const leave = poll.join(reader(5000))
  const job = { kind: "renew", state: "running" }
  await answer([job])
  leave()
  advance(FRESH_MS)
  const returning = reader(5000, { retainOnChange: true })
  poll.join(returning)
  expect(poll.read(returning)).toMatchObject({ data: [job], answered: false })
  share.changed(() => true)
  expect(poll.read(returning)).toEqual({ data: [job], lastSuccess: 1_000_000, answered: false })
  const later = reader(5000, { retainOnChange: true })
  poll.join(later)
  expect(poll.read(later)).toEqual({ answered: false })
  await Promise.resolve()
  await answer([])
  expect(poll.read(returning)).toMatchObject({ data: [], answered: true })
})

test("a running job remembered by address outlives the idle poll for its returning reader", async () => {
  const { share, advance, answer, reader } = world()
  const poll = share.of("/jobs/")
  const leave = poll.join(reader(5000))
  const job = { kind: "renew", state: "running" }
  await answer([job])
  leave()
  advance(KEEP_MS + 60_000)
  expect(poll.read()).toEqual({ answered: false })

  const receipt = { current: true }
  const memory = { data: [job], at: 1_000_000, receipts: [receipt] }
  const returning = reader(5000, {
    retainOnChange: true,
    drawing: (answer) => sharedReading(answer, memory),
  })
  poll.join(returning)
  expect(sharedReading(poll.read(returning), memory).data).toEqual([job])
  // The address cache retires receipts before notifying the shared poll.
  receipt.current = false
  share.changed(() => true, "change", new Set([receipt]))
  expect(poll.read(returning)).toEqual({ data: [job], lastSuccess: 1_000_000, answered: false })
  const later = reader(5000, { retainOnChange: true, drawing: returning.drawing })
  poll.join(later)
  expect(poll.read(later)).toEqual({ answered: false })
  await Promise.resolve()
  await answer([])
  expect(poll.read(returning)).toMatchObject({ data: [], answered: true })
})

test("a remembered job cannot return after the server refused it", async () => {
  const { share, reader } = world()
  const poll = share.of("/jobs/")
  const memory = { data: ["job"], at: 1_000_000 }
  const returning = reader(5000, {
    retainOnChange: true,
    drawing: (answer) => sharedReading(answer, memory),
  })
  poll.join(returning)
  share.changed(() => true, "refusal")
  share.changed(() => true)
  expect(poll.read(returning)).toEqual({ answered: false })
})

/** A reader back on a page whose poll was let go, with the answer still kept by address. */
function returnedDuringOutage() {
  const made = world()
  const poll = made.share.of("/jobs/")
  const receipt = { current: true }
  const memory = { data: ["job"], at: 1_000_000, receipts: [receipt] }
  const returning = made.reader(5000, {
    retainOnChange: true,
    remembers: () => true,
    drawing: (answer) => sharedReading(answer, memory),
  })
  made.advance(ADDRESS_KEEP_MS - 60_000)
  poll.join(returning)
  return {
    ...made,
    poll,
    returning,
    drawn: () => sharedReading(poll.read(returning), memory),
    /** The sweep of the address cache retires what is too old and tells nobody. */
    expire() {
      made.advance(60_001)
      receipt.current = false
    },
  }
}

test("a remembered drawing that expires in an outage gives way to the error for good", async () => {
  const { share, endpoint, poll, returning, drawn, expire, advance, answer, fail } =
    returnedDuringOutage()
  const down = new TypeError("disconnected")
  await fail(down)
  expect(drawn()).toMatchObject({ data: ["job"], error: down, answered: false })
  expire()
  // Even before the next retry there is an outage to report.
  expect(drawn()).toMatchObject({ error: down, answered: true })
  expect(drawn().data).toBeUndefined()
  const still = new TypeError("still disconnected")
  await fail(still)
  expect(drawn()).toMatchObject({ error: still, answered: true })
  expect(drawn().data).toBeUndefined()
  // It is asked again all the same.
  const asked = endpoint.asked
  advance(60_000)
  expect(endpoint.asked).toBe(asked + 1)
  share.changed(() => true)
  expect(poll.read(returning)).toEqual({ answered: false })
  await Promise.resolve()
  await answer(["new"])
  expect(drawn()).toMatchObject({ data: ["new"], answered: true })
})

test("a write does not bring back a remembered drawing that expired unnoticed", async () => {
  const { share, poll, returning, expire, fail } = returnedDuringOutage()
  await fail(new TypeError("disconnected"))
  expire()
  share.changed(() => true)
  expect(poll.read(returning)).toEqual({ answered: false })
})

test("a write keeps only jobs still being shown when it retired the answer", async () => {
  for (const prior of ["unchanged", "rechecked", "replaced", "evicted"]) {
    const { share, reader, fail } = world()
    const address = "/jobs/"
    const cache = createAnswers({ now: () => 1_000_000, budget: 10 })
    cache.onDropped((reached, _, reason, retired) => share.changed(reached, reason, retired))
    cache.keep(address, { text: "first", size: 6 }, cache.mark())
    const receipt = cache.receipt(address, "first")
    const memory = { data: ["job"], at: 1_000_000, receipts: [receipt] }
    const poll = share.of(address)
    const returning = reader(5000, {
      retainOnChange: true,
      drawing: (answer) => sharedReading(answer, memory),
    })
    const leave = poll.join(returning)
    await fail(new TypeError("disconnected"))
    expect(poll.read(returning).data).toEqual(["job"])
    if (prior === "replaced") cache.keep(address, { text: "second", size: 6 }, cache.mark())
    if (prior === "evicted") cache.keep("/elsewhere", { text: "other", size: 6 }, cache.mark())
    if (prior === "rechecked") {
      cache.transientReceipt(cache.key(address))
      cache.transientReceipt(cache.key(address))
    }
    expect(receipt.current).toBe(prior === "unchanged")
    cache.changed("/jobs/1")
    const visible = prior === "unchanged" || prior === "rechecked"
    expect(poll.read(returning).data).toEqual(visible ? ["job"] : undefined)
    expect(poll.read(returning).answered).toBe(false)
    leave()
  }
})

test("a write that checked the table keeps the mounted page while its refresh is pending", async () => {
  const { share, reader, endpoint, answer } = world()
  const cache = createAnswers()
  cache.onDropped((reached, _, reason, retired) => share.changed(reached, reason, retired))
  const address = "/databases/1/tablestats?limit=500"
  cache.keep(address, { text: "table", size: 5 }, cache.mark())
  const receipt = cache.receipt(address, "table")
  const poll = share.of(address)
  const form = reader(5000, {
    retainOnChange: true,
    fetch: (signal) => {
      readerOf(signal).receipts.push(receipt)
      return endpoint.fetch(signal)
    },
  })
  const leave = poll.join(form)
  await answer(["orders"])
  expect(poll.read(form).data).toEqual(["orders"])
  const check = cache.transientReceipt(cache.key(address))
  expect(receipt.current).toBe(false)
  cache.changed("/databases/1/maintenance")
  expect(check.current).toBe(false)
  expect(poll.read(form)).toEqual({ data: ["orders"], lastSuccess: 1_000_000, answered: false })
  leave()
})

test("a drawing kept through a write outlasts the address cache while the server is away", async () => {
  const { share, poll, returning, expire, fail } = returnedDuringOutage()
  share.changed(() => true)
  await Promise.resolve()
  await fail(new TypeError("disconnected"))
  expire()
  await fail(new TypeError("disconnected"))
  share.changed(() => true)
  expect(poll.read(returning)).toEqual({ data: ["job"], lastSuccess: 1_000_000, answered: false })
})

test("an answer whose inputs expired in an outage leaves the error in its place", async () => {
  for (const returns of [false, true]) {
    const { share, answer, fail, advance, reader, endpoint } = world()
    const poll = share.of("/jobs/")
    const receipt = { current: true }
    const form = reader(5000, {
      retainOnChange: true,
      fetch: (signal) => {
        readerOf(signal).receipts.push(receipt)
        return endpoint.fetch(signal)
      },
    })
    const leave = poll.join(form)
    await answer(["job"])
    if (returns) {
      leave()
      advance(FRESH_MS)
      poll.join(form)
    } else advance(5000)
    await fail(new TypeError("disconnected"))
    expect(poll.read(form).data).toEqual(["job"])
    advance(ADDRESS_KEEP_MS + 1)
    receipt.current = false
    const still = new TypeError("still disconnected")
    await fail(still)
    expect(poll.read(form)).toMatchObject({ error: still, answered: true })
    expect(poll.read(form).data).toBeUndefined()
    share.changed(() => true)
    expect(poll.read(form)).toEqual({ answered: false })
  }
})

test("a form survives an interrupted refresh and loses its drawing if the retry refuses it", async () => {
  const { share, endpoint, answer, reader, advance, fail } = world()
  const poll = share.of("/proxy/status")
  const form = reader(0, { retainOnChange: true })
  poll.join(form)
  await answer({ nginx: true })
  share.changed(() => true)
  await Promise.resolve()
  const later = reader(0, { retainOnChange: true })
  poll.join(later)
  const interrupted = new TypeError("disconnected")
  await fail(interrupted)
  expect(poll.read(form)).toEqual({
    data: { nginx: true },
    lastSuccess: 1_000_000,
    answered: false,
    error: interrupted,
  })
  expect(poll.read(later).data).toBeUndefined()
  advance(2000)
  expect(endpoint.asked).toBe(3)
  await fail(Object.assign(new Error("access changed"), { status: 403 }))
  expect(poll.read(form)).toBe(poll.read(later))
  expect(poll.read(form).data).toBeUndefined()
  expect(poll.read(form).error.status).toBe(403)
})

test("a form loses its drawing on departure, refusal and session change", async () => {
  for (const end of ["leave", "refusal", "session"]) {
    const { share, answer, reader } = world()
    const poll = share.of("/assistant")
    const form = reader(0, { retainOnChange: true })
    const leave = poll.join(form)
    await answer({ mode: "ask" })
    share.changed(() => true)
    expect(poll.read(form).data).toEqual({ mode: "ask" })
    if (end === "refusal") share.changed(() => true, "refusal")
    if (end === "session") share.forget()
    if (end === "leave") {
      leave()
      poll.join(form)
    }
    expect(poll.read(form)).toEqual({ answered: false })
  }
})

test("a change retires an outstanding request before it can outlive its last reader", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/files/places")
  const leave = poll.join(reader(0))
  const first = endpoint.pending[0]
  share.changed(() => true)
  first.resolve(["before"])
  await Promise.resolve()
  await Promise.resolve()
  expect(poll.read()).toEqual({ answered: false })
  expect(endpoint.asked).toBe(2)
  await answer(["after"])
  leave()
  advance(0)
  expect(poll.read()).toMatchObject({ data: ["after"], answered: false })
})

test("a change during a queued manual refresh still starts exactly one new read", async () => {
  const { share, endpoint, answer, reader } = world()
  const poll = share.of("/files/places")
  poll.join(reader(0))
  await answer(["before"])
  poll.refresh()
  share.changed(() => true)
  await Promise.resolve()
  expect(endpoint.asked).toBe(2)
  await answer(["after"])
  expect(poll.read().data).toEqual(["after"])
})

test("a refusal retires the old reading without asking again in a loop", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const poll = share.of("/files/places")
  poll.join(reader(0))
  await answer(["before"])
  share.changed(() => true, "refusal")
  await Promise.resolve()
  advance(60_000)
  expect(poll.read().data).toBeUndefined()
  expect(endpoint.asked).toBe(1)
})

test("forgetting retires active and idle readers before anyone joins for the new session", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const kept = share.of("/assistant")
  const idle = share.of("/deploy/traffic")
  kept.join(reader(120_000))
  await answer({ model: "a" })
  const leave = idle.join(reader(30_000))
  await answer({ 1: {} })
  leave()
  advance(0)
  share.forget()
  expect(idle.read()).toEqual({ answered: false })
  expect(kept.read()).toEqual({ answered: false })
  expect(endpoint.asked).toBe(2)
  // A key means one poll for as long as the page lives.
  expect(share.of("/assistant")).toBe(kept)
  kept.join(reader(120_000))
  expect(endpoint.asked).toBe(3)
})

test("signing out stops even a queued refresh without racing a request against sign-out", async () => {
  const { share, endpoint, answer, advance, reader } = world()
  const read = share.of("/assistant")
  const idle = share.of("/deploy/traffic")
  const leaveRead = read.join(reader(120_000))
  await answer({ model: "a" })
  const leaveIdle = idle.join(reader(30_000))
  await answer({ 1: {} })
  leaveIdle()
  advance(0)
  expect(idle.read().data).toEqual({ 1: {} })

  read.refresh()
  share.forget()
  expect(idle.read()).toEqual({ answered: false })
  expect(read.read()).toEqual({ answered: false })
  expect(endpoint.asked).toBe(2)
  const leaveNext = read.join(reader(120_000))
  leaveRead()
  await Promise.resolve()
  expect(endpoint.asked).toBe(3)
  await answer({ model: "b" })
  leaveNext()
  advance(0)
  expect(read.read().data).toEqual({ model: "b" })
})
