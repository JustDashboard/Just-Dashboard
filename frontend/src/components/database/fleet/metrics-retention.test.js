import { afterEach, expect, test } from "bun:test"
import { answers } from "@/lib/answers"
import { nextStep, readerSignal } from "@/lib/shared-reads"
import { changeRetention, readRetention } from "./metrics-retention"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  answers.forget()
})

const path = "/databases/metrics-export"
const report = (retentionDays) => ({
  retentionDays,
  options: [7, 14, 30, 90].map((days) => ({ days, estimatedBytes: null })),
})
const choose = (days, reviewed) => changeRetention(days, answers.session(), reviewed)

/** Another browser can update this setting without sending this tab any notice. */
function server(days) {
  const state = { current: report(days), writes: [] }
  globalThis.fetch = async (url, { method, body }) => {
    expect(url).toBe(`/api/v1${path}`)
    if (method === "PUT") {
      state.writes.push(JSON.parse(body))
      state.current = report(JSON.parse(body).retentionDays)
    }
    return Response.json(state.current)
  }
  return state
}

test("the server's 90 days makes 30 a reduction even with seven days just cached", async () => {
  const text = JSON.stringify(report(7))
  answers.keep(path, { text, size: text.length }, answers.mark())
  const state = server(90)
  expect(await choose(30)).toMatchObject({ kind: "review", report: { retentionDays: 90 } })
  expect(state.writes).toEqual([])
  expect((await choose(30, 90)).kind).toBe("saved")
  expect(state.writes).toEqual([{ retentionDays: 30 }])
})

test("choosing a window asks again while an older refresh is still on its way", async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const methods = []
  globalThis.fetch = async (_, { method = "GET" }) => {
    methods.push(method)
    if (methods.length === 1) {
      started.resolve()
      await release.promise
      return Response.json(report(7))
    }
    return Response.json(report(90))
  }
  const poll = new AbortController().signal
  readerSignal(poll, { size: 0, since: nextStep() })
  const older = readRetention(poll).catch(() => undefined)
  await started.promise
  try {
    expect(await choose(30)).toMatchObject({ kind: "review", report: { retentionDays: 90 } })
    expect(methods).toEqual(["GET", "GET"])
  } finally {
    release.resolve()
    await older
  }
})

test("only the reduction reviewed may be confirmed, even when the new setting is shorter", async () => {
  const state = server(30)
  expect((await choose(14)).kind).toBe("review")
  for (const days of [90, 14, 7, 0]) {
    state.current = report(days)
    expect(await choose(14, 30)).toMatchObject({ kind: "changed", report: { retentionDays: days } })
  }
  expect(state.writes).toEqual([])
  expect((await choose(14)).kind).toBe("review")
  expect((await choose(14, 0)).kind).toBe("saved")
  expect(state.writes).toEqual([{ retentionDays: 14 }])
})

test("an equal choice does nothing and an increase needs no confirmation", async () => {
  const state = server(14)
  expect((await choose(14)).kind).toBe("unchanged")
  expect((await choose(30)).kind).toBe("saved")
  expect(state.writes).toEqual([{ retentionDays: 30 }])
})

test("a missed change during the check is read back before any write", async () => {
  const methods = []
  globalThis.fetch = async (_, { method }) => {
    methods.push(method)
    if (methods.length === 1) answers.changed(path)
    return Response.json(report(methods.length === 1 ? 7 : 90))
  }
  expect((await choose(30)).kind).toBe("review")
  expect(methods).toEqual(["GET", "GET"])
})

test("a later report that lands alongside the check cannot turn a decrease into an increase", async () => {
  const started = Promise.withResolvers()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const methods = []
  globalThis.fetch = async (_, { method }) => {
    methods.push(method)
    if (methods.length === 1) {
      started.resolve()
      return first.promise
    }
    return second.promise
  }
  const change = choose(30)
  await started.promise
  const later = readRetention(answers.session())
  first.resolve(Response.json(report(7)))
  second.resolve(Response.json(report(90)))
  await expect(change).rejects.toThrow()
  expect((await later).retentionDays).toBe(90)
  expect(methods).toEqual(["GET", "GET"])
})

test("a failed check, malformed window, or withdrawn choice cannot authorize a change", async () => {
  const methods = []
  for (const response of [
    new Response("", { status: 404 }),
    new Response("", { status: 502 }),
    Response.json(null),
    Response.json(report(undefined)),
    Response.json(report(21)),
    Response.json({ ...report(90), options: [{ days: 90 }] }),
  ]) {
    globalThis.fetch = async (_, { method }) => {
      methods.push(method)
      return response
    }
    await expect(choose(30, 90)).rejects.toThrow()
  }
  expect(methods).not.toContain("PUT")
})

test("changing session while the check is outstanding cancels the write", async () => {
  const methods = []
  globalThis.fetch = async (_, { method }) => {
    methods.push(method)
    answers.forget()
    return Response.json(report(90))
  }
  await expect(choose(30, 90)).rejects.toThrow("session changed")
  expect(methods).toEqual(["GET"])
})
