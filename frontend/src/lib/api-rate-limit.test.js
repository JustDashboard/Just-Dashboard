import { afterEach, expect, test } from "bun:test"
import { answers } from "./answers"
import { ApiError, adoptEarlyReads, get, post } from "./api"
import { allowanceLeft, noteAllowance, readerSignal } from "./shared-reads"

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  answers.forget()
})

function limited(retryAfter) {
  return new Response(
    JSON.stringify({ error: { code: "rate_limited", message: "too many requests, slow down" } }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "RateLimit-Remaining": "0",
        ...(retryAfter ? { "Retry-After": retryAfter } : {}),
      },
    },
  )
}

function poll(path) {
  const { signal } = new AbortController()
  readerSignal(signal, { size: 0 })
  return get(path, undefined, signal)
}

test("a document's 429 is respected whether it arrives before or after a reader joins", async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return Response.json(["too soon"])
  }
  for (const [path, waiting] of [
    ["/docker/volumes/", true],
    ["/docker/networks/", false],
  ]) {
    noteAllowance("90")
    let answer
    adoptEarlyReads([[path, new Promise((resolve) => (answer = resolve))]])
    const reading = waiting ? poll(path) : undefined
    answer([limited("60"), Date.now() - 10_000])
    if (!waiting) await Bun.sleep(5)
    const failure = await (reading ?? poll(path)).catch((error) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "too many requests, slow down",
    })
    expect(failure.retryAfterMs).toBeGreaterThan(48_000)
    expect(failure.retryAfterMs).toBeLessThanOrEqual(50_000)
    expect(allowanceLeft()).toBe(0)
    expect(calls).toBe(0)
  }
  answers.forget()
  expect(await poll("/docker/volumes/")).toEqual(["too soon"])
  expect(calls).toBe(1)
})

test("a short early rate limit is waited out once, even if the retry is refused too", async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return limited("1")
  }
  const path = "/docker/ping"
  const at = Date.now()
  adoptEarlyReads([[path, Promise.resolve([limited("1"), at])]])
  const waiting = poll(path)
  await Bun.sleep(10)
  expect(calls).toBe(0)
  await expect(waiting).rejects.toMatchObject({ status: 429, retryAfterMs: 1000 })
  expect(Date.now() - at).toBeGreaterThanOrEqual(990)
  expect(calls).toBe(1)
})

test("a session change cancels a pending early retry before it can use the new cookie", async () => {
  const path = "/docker/ping"
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return Response.json({ ok: true })
  }
  adoptEarlyReads([[path, Promise.resolve([limited("5"), Date.now()])]])
  const waiting = poll(path)
  await Bun.sleep(5)
  answers.hear({ forgotten: true })
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
  expect(calls).toBe(0)
  expect(await poll(path)).toEqual({ ok: true })
  expect(calls).toBe(1)
})

test("a 429 whose body was interrupted still carries its server-directed wait", async () => {
  const path = "/docker/ping"
  const broken = new ReadableStream({
    start(controller) {
      controller.error(new TypeError("disconnected"))
    },
  })
  const response = new Response(broken, {
    status: 429,
    headers: { "Retry-After": "60", "RateLimit-Remaining": "0" },
  })
  globalThis.fetch = async () => Response.json({ ok: true })
  adoptEarlyReads([[path, Promise.resolve([response, Date.now()])]])
  const failure = await poll(path).catch((error) => error)
  expect(failure).toMatchObject({ status: 429, code: "unknown" })
  expect(failure.retryAfterMs).toBeGreaterThan(0)
  expect(allowanceLeft()).toBe(0)
})

test("a read the rate limit refused is asked again after the wait the server named", async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return calls === 1 ? limited("1") : Response.json({ ok: true })
  }
  const started = Date.now()
  expect(await get("/system/host")).toEqual({ ok: true })
  expect(calls).toBe(2)
  expect(Date.now() - started).toBeGreaterThanOrEqual(990)
})

test("a read is asked again once only, and only for a short wait", async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return limited("1")
  }
  const twice = await get("/system/host").catch((e) => e)
  expect(twice.status).toBe(429)
  expect(twice.code).toBe("rate_limited")
  expect(calls).toBe(2)

  for (const retryAfter of ["60", undefined, "soon"]) {
    calls = 0
    globalThis.fetch = async () => {
      calls++
      return limited(retryAfter)
    }
    const error = await get("/system/host").catch((e) => e)
    expect(error.code).toBe("rate_limited")
    expect(calls).toBe(1)
  }
})

test("a write the rate limit refused is not sent again behind the person's back", async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return limited("1")
  }
  const error = await post("/docker/containers/example/restart").catch((e) => e)
  expect(error.status).toBe(429)
  expect(calls).toBe(1)
})

test("a read aborted while it waits stops waiting", async () => {
  let calls = 0
  const controller = new AbortController()
  globalThis.fetch = async (_url, init) => {
    calls++
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError")
    return limited("5")
  }
  setTimeout(() => controller.abort(), 30)
  const started = Date.now()
  const error = await get("/system/host", undefined, controller.signal).catch((e) => e)
  expect(error.name).toBe("AbortError")
  expect(Date.now() - started).toBeLessThan(2000)
  // The fetch that follows the wait is handed the aborted signal and rejects at once.
  expect(calls).toBe(2)
})
