import { afterEach, expect, test } from "bun:test"
import { awaitingDecision, decideRelease, decisionTarget } from "./release-decision"

const originalFetch = globalThis.fetch
const session = new AbortController().signal
afterEach(() => {
  globalThis.fetch = originalFetch
})

const common = {
  id: 8,
  projectId: 7,
  environmentId: 12,
  runId: 84,
  releaseId: 20,
  releaseNumber: 2,
}
const watch = { ...common, warmReleaseId: 19, warmReleaseNumber: 1, state: "watching" }
const canary = { ...common, liveReleaseId: 19, liveReleaseNumber: 1, state: "running" }

for (const [field, window, verbs, changed] of [
  [
    "watch",
    watch,
    ["keep", "rollback"],
    [{ state: "closing" }, { rollbackRunId: 90 }, { warmReleaseId: 18 }, { warmRunning: true }],
  ],
  [
    "canary",
    canary,
    ["promote", "abort"],
    [{ state: "promoted" }, { decision: "promote" }, { liveReleaseId: 18 }],
  ],
]) {
  const base = `/deploy/7/environments/12/${field === "watch" ? "rollback-watch" : "canary"}`

  test(`a ${field} needs an unambiguous window id`, () => {
    for (const id of [undefined, 0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
      expect(awaitingDecision({ ...window, id })).toBe(false)
  })

  test(`a ${field} decision reads again and pins the write to the window shown`, async () => {
    const calls = []
    const latest = { ...window, checkedAt: "2026-12-05T00:00:00Z", observed: { requests: 27 } }
    expect(decisionTarget(latest)).toBe(decisionTarget(window))
    globalThis.fetch = async (url, options) => {
      calls.push([options.method, url, options.headers.get("X-JD-Expected-Window-Id")])
      return Response.json(options.method === "GET" ? { [field]: latest } : { id: 95 })
    }
    for (const verb of verbs) {
      expect(await decideRelease(base, window, verb, session)).toEqual({ id: 95 })
      expect(calls.splice(0)).toEqual([
        ["GET", `/api/v1${base}`, null],
        ["POST", `/api/v1${base}/${verb}`, "8"],
      ])
    }
  })

  test(`no ${field} decision follows a replacement, a closed window or a failed read`, async () => {
    const writes = []
    let response
    globalThis.fetch = async (url, options) => {
      if (options.method !== "GET") writes.push(url)
      return response
    }
    for (const verb of verbs) {
      for (const patch of [null, { id: 9 }, { runId: 85 }, { releaseId: 21 }, ...changed]) {
        response = Response.json({ [field]: patch && { ...window, ...patch } })
        await expect(decideRelease(base, window, verb, session)).rejects.toThrow("window changed")
      }
      response = Response.json(
        { error: { code: "internal", message: "Read failed" } },
        { status: 500 },
      )
      await expect(decideRelease(base, window, verb, session)).rejects.toThrow("Read failed")
    }
    expect(writes).toEqual([])
  })

  test(`a ${field} decision stops if the session changed during the last read`, async () => {
    const account = new AbortController()
    const methods = []
    globalThis.fetch = async (_, options) => {
      methods.push(options.method)
      account.abort(new Error("Signed out"))
      return Response.json({ [field]: window })
    }
    await expect(decideRelease(base, window, verbs[0], account.signal)).rejects.toThrow(
      "Signed out",
    )
    expect(methods).toEqual(["GET"])
  })
}
