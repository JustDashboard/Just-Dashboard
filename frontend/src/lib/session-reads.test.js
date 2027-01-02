import { afterEach, expect, test } from "bun:test"
import { answers } from "./answers"
import { get } from "./api"
import { earlyReadsScript } from "./early-reads"
import { earlySession, sessionProbeScript, untilAnswered } from "./session-probe"
import { readerSignal } from "./shared-reads"

const original = { window: globalThis.window, fetch: globalThis.fetch }
const path = "/docker/containers/web"
const admin = {
  authenticated: true,
  user: { id: 1, role: "admin" },
  capabilities: ["read", "system.admin"],
}
const reader = { authenticated: true, user: { id: 2, role: "readonly" }, capabilities: ["read"] }
const secret = { env: ["TOKEN=secret"] }
const masked = { env: ["TOKEN=[REDACTED]"] }

afterEach(() => {
  answers.forget()
  Object.assign(globalThis, original)
})

/** Run both head scripts before the provider mounts. Only the first container read is privileged. */
function load(firstSession, firstContainer = Response.json(secret)) {
  const calls = { sessions: 0, containers: 0 }
  globalThis.window = {
    BroadcastChannel: class {
      close() {
        this.closed = true
      }
    },
  }
  globalThis.fetch = async (url) => {
    if (url.endsWith("/auth/session"))
      return ++calls.sessions === 1 ? firstSession : Response.json(reader)
    if (url.endsWith(path)) return ++calls.containers === 1 ? firstContainer : Response.json(masked)
    return Response.json({ available: true })
  }
  new Function("location", `${sessionProbeScript("/api/v1")};${earlyReadsScript("/api/v1")}`)({
    pathname: path,
  })
  return calls
}

function open() {
  const { signal } = new AbortController()
  readerSignal(signal, { size: 0 })
  return get(path, undefined, signal)
}

test("a successful probe hands a pending document read to its page without a second request", async () => {
  const old = Promise.withResolvers()
  const calls = load(Response.json(admin), old.promise)
  expect(await earlySession()).toEqual(admin)
  const reading = open()
  old.resolve(Response.json(secret))
  expect(await reading).toEqual(secret)
  expect(calls).toEqual({ sessions: 1, containers: 1 })
})

test("an early 502 followed by another account on retry never exposes the original container", async () => {
  const calls = load(new Response("Bad gateway", { status: 502 }))
  // The head requests have both completed by the time the app hydrates.
  await Promise.all(window.__jdReads.map(([, result]) => result))
  expect(answers.recall(path)).toBeUndefined()
  const status = await untilAnswered(
    (attempt) => (attempt === 1 ? earlySession() : get("/auth/session")),
    {
      signedOut: () => false,
      live: () => true,
      pause: async () => {
        expect(answers.recall(path)).toBeUndefined()
      },
    },
  )
  expect(status).toEqual(reader)
  expect(await open()).toEqual(masked)
  expect(calls).toEqual({ sessions: 2, containers: 2 })
})

test("without an authenticated owner, or when the attempt has ended, preloads are discarded", async () => {
  for (const status of [
    { ...admin, authenticated: false },
    { ...admin, needsTotp: true },
    { ...admin, needsEnrollment: true },
    { ...admin, needsPasswordChange: true },
    { ...admin, user: { ...admin.user, disabled: true } },
    { authenticated: true },
    { ...admin, user: { id: 0, role: "admin" } },
    { ...admin, capabilities: [] },
    { ...admin, capabilities: [null] },
    admin,
  ]) {
    const calls = load(Response.json(status))
    const { signal } = window.__jdReadsController
    await earlySession(() => status !== admin)
    expect(signal.aborted).toBe(true)
    expect(await open()).toEqual(masked)
    expect(calls.containers).toBe(2)
    answers.forget()
  }
})

test("a write during download discards the batch without losing the session probe", async () => {
  const calls = load(Response.json(admin))
  const { signal } = window.__jdReadsController
  await Promise.all(window.__jdReads.map(([, result]) => result))
  window.__jdSessionWatch.onmessage({ data: { changed: "/docker/containers/web" } })
  expect(signal.aborted).toBe(true)
  expect(await earlySession()).toEqual(admin)
  expect(await open()).toEqual(masked)
  expect(calls).toEqual({ sessions: 1, containers: 2 })
})

test("a missing or failed session probe cancels a document request still on the way", async () => {
  for (const missing of [true, false]) {
    const old = Promise.withResolvers()
    load(new Response(null, { status: 502 }), old.promise)
    const { signal } = window.__jdReadsController
    if (missing) {
      delete window.__jdSession
      expect(earlySession()).toBeUndefined()
    } else await expect(earlySession()).rejects.toMatchObject({ status: 502 })
    expect(signal.aborted).toBe(true)
    old.resolve(Response.json(secret))
    expect(await open()).toEqual(masked)
    answers.forget()
  }
})

test("a Hub switch during download retires both the initial probe and its preloads", async () => {
  const calls = load(Response.json(admin))
  const channel = window.__jdSessionWatch
  channel.onmessage({ data: { forgotten: true } })
  expect(window.__jdReads).toBeUndefined()
  expect(earlySession()).toBeUndefined()
  expect(channel.closed).toBe(true)
  expect(await get("/auth/session")).toEqual(reader)
  expect(await open()).toEqual(masked)
  expect(calls).toEqual({ sessions: 2, containers: 2 })
})

test("a session change before or after a probe succeeds fences a late document answer", async () => {
  for (const before of [true, false]) {
    const old = Promise.withResolvers()
    const calls = load(Response.json(admin), old.promise)
    const { signal } = window.__jdReadsController
    const probe = earlySession()
    if (!before) await probe
    answers.hear({ forgotten: true })
    expect(signal.aborted).toBe(true)
    await probe
    const reading = open()
    old.resolve(Response.json(secret))
    expect(await reading).toEqual(masked)
    expect(calls.containers).toBe(2)
    expect(JSON.parse(answers.recall(path).text)).toEqual(masked)
    answers.forget()
  }
})
