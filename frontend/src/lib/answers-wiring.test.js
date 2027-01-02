import { afterAll, beforeEach, expect, test } from "bun:test"
import { join } from "node:path"
import { Glob } from "bun"
import { sharedPoll } from "../hooks/poll-share"
import { freshReading } from "../hooks/use-poll"
import { answers, changedBy } from "./answers"
import { ApiError, get } from "./api"
import { nameOf, recall, rememberMade } from "./recall"
import { earlySession } from "./session-probe"
import { nextStep, readerSignal } from "./shared-reads"

/*
  What `answers.ts` promises holds only while everything that changes the server, or that is
  refused by it, tells it so. Each of those is a line somewhere else that nothing would miss: the
  page is drawn, a second later it is right, and in between it says what is no longer so. This
  file takes them one at a time.
*/

const src = join(import.meta.dir, "..")
const real = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document }
beforeEach(() => answers.forget())
afterAll(() => {
  answers.forget()
  Object.assign(globalThis, real)
})

const keep = (address, value = []) => {
  const text = JSON.stringify(value)
  answers.keep(address, { text, size: text.length }, answers.mark())
}
const respond = (body, status = 200) => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
}
/** A read as a poll makes it, asked again rather than served from what has just landed. */
const polled = (path) => {
  const { signal } = new AbortController()
  readerSignal(signal, { since: nextStep(), size: 0 })
  return get(path, undefined, signal)
}
const turn = () => new Promise((done) => setTimeout(done, 2))

test("a session that ended leaves nothing to draw, whatever address said so", async () => {
  keep("/docker/containers/")
  respond({ error: { code: "unauthorized", message: "Sign in" } }, 401)
  await expect(polled("/deploy/")).rejects.toBeInstanceOf(ApiError)
  expect(answers.held().count).toBe(0)
})

test("a permission taken away leaves nothing to draw, a door that was never open does", async () => {
  keep("/docker/containers/")
  keep("/deploy/")
  const session = answers.session()
  let rechecks = 0
  globalThis.window = new EventTarget()
  window.addEventListener("jd:authentication-lost", () => rechecks++)
  respond({ error: { code: "forbidden", message: "Not allowed" } }, 403)
  try {
    await expect(polled("/security/ssh")).rejects.toBeInstanceOf(ApiError)
    expect(answers.held().count).toBe(2)
    expect(rechecks).toBe(0)
    await expect(polled("/deploy/")).rejects.toBeInstanceOf(ApiError)
    expect(answers.held().count).toBe(0)
    expect(rechecks).toBe(1)
    // The session recheck decides whether to restart the mounted polls.
    expect(answers.session()).toBe(session)
  } finally {
    globalThis.window = real.window
  }
})

test("what is read to decide with is not kept, as it arrived or as something made of it", async () => {
  respond([{ id: "sha256:1" }])
  await polled("/docker/cleanup/preview")
  expect(answers.held().count).toBe(0)
  await polled("/docker/images/")
  expect(answers.recall("/docker/images/")).toBeDefined()

  const read = async (signal) => (await get("/docker/cleanup/preview", undefined, signal)).length
  rememberMade(nameOf(read, []), 1, { size: 1 }, answers.mark())
  expect(recall(read, [])).toEqual({})
  // The same with an address that may be kept.
  const other = async (signal) => (await get("/docker/images/", undefined, signal)).length
  rememberMade(nameOf(other, []), 1, { size: 1 }, answers.mark())
  expect(recall(other, []).data).toBe(1)
})

test("a name an answer was given belongs to the very address that was asked", () => {
  // Ten minutes ago and a second or two, whatever the clock says: far from where the minute turns.
  const now = Date.now()
  const at = (seconds) =>
    `/logs/volume?since=${new Date(now - 600_000 - seconds * 1000).toISOString()}`
  answers.keep(at(2), { text: "[1]", tag: 'W/"1"', size: 3 }, answers.mark())
  expect(answers.tagged(at(2))).toEqual({ text: "[1]", tag: 'W/"1"' })
  // Another window a second later: near enough to be drawn meanwhile, and another answer.
  expect(answers.recall(at(1))?.text).toBe("[1]")
  expect(answers.tagged(at(1))).toBeUndefined()
})

test("the session that asked for the document's reads keeps only successful answers", async () => {
  const given = (body, status) =>
    Promise.resolve([new Response(JSON.stringify(body), { status }), Date.now()])
  globalThis.window = {
    __jdSession: Promise.resolve(
      Response.json({
        authenticated: true,
        user: { id: 1, role: "admin" },
        capabilities: ["read"],
      }),
    ),
    __jdReads: [
      ["/docker/volumes/", given(["pg_data"], 200)],
      ["/docker/ping", given({ error: { code: "forbidden" } }, 403)],
    ],
  }
  try {
    await earlySession()
    await turn()
  } finally {
    globalThis.window = real.window
  }
  expect(answers.recall("/docker/volumes/")?.text).toBe('["pg_data"]')
  expect(answers.recall("/docker/ping")).toBeUndefined()
})

test("a Hub sign-in clears an active poll, even across a late answer, an idle key and a remount", async () => {
  const key = "/github/connections"
  const poll = await readAndLeft(key)
  const old = Promise.withResolvers()
  let signal
  const leave = poll.join({
    interval: () => 0,
    fetch: (asked) => {
      signal = asked
      return old.promise
    },
  })
  expect(poll.read().data).toEqual(["before"])
  const seen = []
  const stop = poll.subscribe(() => seen.push(poll.read().data))
  const owner = answers.session()
  // A mutation retires the old reading, but the same mounted reader asks
  // again in this session. A sign-in must also cancel that replacement.
  const first = signal
  answers.hear({ changed: "/deploy/7/stop" })
  expect(first.aborted).toBe(true)
  expect(poll.read()).toEqual({ answered: false })
  await turn()
  expect(answers.session()).toBe(owner)
  expect(signal).not.toBe(first)
  expect(signal.aborted).toBe(false)
  expect(poll.read()).toEqual({ answered: false })
  answers.hear({ forgotten: true })
  expect(owner.aborted).toBe(true)
  expect(signal.aborted).toBe(true)
  expect(poll.read()).toEqual({ answered: false })
  expect(seen).toEqual([undefined])
  leave()
  await turn()
  const next = Promise.withResolvers()
  const leaveNext = poll.join({ interval: () => 0, fetch: () => next.promise })
  old.resolve(["late previous login"])
  await turn()
  expect(poll.read()).toEqual({ answered: false })
  next.resolve(["new login"])
  await turn()
  expect(seen).toEqual([undefined, ["new login"]])
  stop()
  leaveNext()
  await turn()
  answers.hear({ forgotten: true })
  expect(poll.read()).toEqual({ answered: false })
})

/** A keyed poll that was read once and that nobody is reading any more. */
async function readAndLeft(key) {
  globalThis.document = {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  }
  const poll = sharedPoll(key)
  const leave = poll.join({ interval: () => 0, fetch: async () => ["before"] })
  await turn()
  leave()
  await turn()
  expect(poll.read().data).toEqual(["before"])
  return poll
}

test("a poll that is shared by its key forgets with the rest: at a change, and at a refusal", async () => {
  const changed = await readAndLeft("/wiring/changed")
  answers.changed("/docker/containers/web/stop")
  expect(changed.read().data).toBeUndefined()

  const refused = await readAndLeft("/wiring/refused")
  respond({ error: { code: "unauthorized", message: "Sign in" } }, 401)
  await expect(polled("/deploy/")).rejects.toThrow()
  expect(refused.read().data).toBeUndefined()

  // One whose section the change stays out of is still there.
  const apart = await readAndLeft("/wiring/apart")
  answers.changed("/boards/3")
  expect(apart.read().data).toEqual(["before"])
})

test("a retired key may still use the next session's own new answer", async () => {
  const key = "/github/connections"
  const poll = await readAndLeft(key)
  answers.hear({ forgotten: true })
  expect(poll.read().data).toBeUndefined()
  let requests = 0
  globalThis.fetch = async () => {
    requests++
    return Response.json(["next"])
  }
  await polled(key)
  const leave = poll.join({
    interval: () => 0,
    fetch: (signal) => get(key, undefined, signal),
  })
  try {
    await turn()
    expect(poll.read().data).toEqual(["next"])
    expect(requests).toBe(1)
  } finally {
    leave()
  }
})

test("a later refusal reaches a pending shared poll, its next write and the page that reopens", async () => {
  const path = "/wiring/missing"
  const getRow = (signal) => get(path, undefined, signal)
  const poll = await readAndLeft(path)
  const delayed = Promise.withResolvers()
  globalThis.fetch = () => delayed.promise
  const leave = poll.join({ interval: () => 0, fetch: getRow })
  try {
    respond({ error: { code: "missing", message: "Gone" } }, 404)
    await expect(get(path)).rejects.toMatchObject({ status: 404 })
    delayed.resolve(Response.json(["old"]))
    await turn()
    const snapshot = poll.read()
    expect(snapshot.data).toBeUndefined()
    expect(snapshot.error?.status).toBe(404)
    await expect(freshReading(getRow, snapshot, answers.session(), "write")).rejects.toMatchObject({
      status: 404,
    })
  } finally {
    leave()
  }
  await turn()
  expect(poll.read().data).toBeUndefined()
  expect(answers.recall(path)).toBeUndefined()
})

test("a one-off refusal retires a completed shared answer as a write base and an idle answer", async () => {
  const path = "/wiring/removed"
  const getRow = (signal) => get(path, undefined, signal)
  const poll = await readAndLeft(path)
  respond({ id: 8 })
  const leave = poll.join({ interval: () => 0, fetch: getRow })
  try {
    await turn()
    const snapshot = poll.read()
    expect(snapshot.data).toEqual({ id: 8 })
    respond({}, 404)
    await expect(get(path)).rejects.toMatchObject({ status: 404 })
    await expect(freshReading(getRow, snapshot, answers.session(), "write")).rejects.toMatchObject({
      status: 404,
    })
  } finally {
    leave()
  }
  await turn()
  expect(poll.read().data).toBeUndefined()
})

test("an upload is a change as it leaves and however it ends", () => {
  for (const end of ["load", "error", "abort"]) {
    const request = new EventTarget()
    keep("/files/list?path=/srv")
    changedBy(request, "/files/upload")
    expect(answers.held().count).toBe(0)
    // Read while it was on its way.
    keep("/files/list?path=/srv")
    request.dispatchEvent(new Event(end))
    expect(answers.held().count).toBe(0)
  }
})

async function sources(pattern) {
  const found = []
  for await (const file of new Glob(pattern).scan(src))
    found.push({ file, text: await Bun.file(join(src, file)).text() })
  return found
}

test("every request that goes past `api.ts` says what it changes", async () => {
  const sending = []
  for (const { file, text } of await sources("**/*.{ts,tsx}"))
    for (const [whole, name] of text.matchAll(/const (\w+) = new XMLHttpRequest\(\)/g)) {
      sending.push(file)
      const after = text.slice(text.indexOf(whole), text.indexOf(whole) + 300)
      expect(after, file).toContain(`changedBy(${name}, `)
    }
  expect(sending.length).toBeGreaterThan(3)
  // It reads every source file, which on a busy machine takes longer than the usual five seconds.
}, 30_000)

test("what a page failed on is not what it is drawn from again", async () => {
  const boundaries = await sources("app/**/{error,global-error}.tsx")
  expect(boundaries.length).toBeGreaterThan(2)
  for (const { file, text } of boundaries) {
    // One that is another's under a second address.
    if (/^import (\w+) from "@\/app\/.*error"[\s\S]*export default \1\n$/m.test(text)) continue
    // A render failure in this tab must never tell other tabs their session changed.
    expect(text, file).toMatch(
      /useEffect\(\(\) => \{[^}]*answers\.forget\(\{ announce: false \}\)[^}]*\}, \[error\]\)/,
    )
  }
})
