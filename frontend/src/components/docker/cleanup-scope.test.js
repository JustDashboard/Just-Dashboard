import { expect, test } from "bun:test"
import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import { readerSignal } from "@/lib/shared-reads"
import { cleanupPreview, cleanupScope, cleanupSelection, sendCleanup } from "./cleanup-scope"

const category = (key, changes) => ({
  key,
  label: key,
  items: 2,
  reclaimable: 42,
  recommended: true,
  destroys: key === "volumes",
  cost: key === "volumes" ? "The data is lost." : "A rebuild may be slower.",
  examples: ["archive", "scratch"],
  ...changes,
})
const volumes = category("volumes")
const cache = category("build-cache")
const selected = new Set([cache.key, volumes.key])

test("a missing or ambiguous cleanup row cannot authorise the selected sweep", () => {
  expect([...cleanupSelection([volumes, cache], null)]).toEqual(["build-cache"])
  expect([...cleanupSelection([{ ...volumes, destroys: false }], null)]).toEqual([])
  for (const rows of [
    undefined,
    [],
    [cache],
    [volumes],
    [cache, cache],
    [cache, volumes, volumes],
    [cache, { ...volumes, items: 0 }],
    [cache, { ...volumes, destroys: false }],
  ]) {
    const sweep = cleanupScope(rows, selected)
    expect(sweep.comesTo).toBeUndefined()
    expect(sweep.destroys).toBe(true)
  }
  expect(cleanupScope([category(" volumes ")], new Set([" volumes "])).comesTo).toBeUndefined()
})

test("review follows the selected warnings and examples, independent of order or estimates", () => {
  const { comesTo } = cleanupScope([cache, volumes], selected)
  expect(comesTo).toBeDefined()
  for (const change of [{ examples: ["scratch", "new"] }, { cost: "More data" }, { items: 3 }]) {
    expect(cleanupScope([cache, { ...volumes, ...change }], selected).comesTo).not.toBe(comesTo)
  }
  expect(
    cleanupScope(
      [
        { ...volumes, examples: ["scratch", "archive"], reclaimable: 87 },
        cache,
        category("networks"),
      ],
      selected,
    ).comesTo,
  ).toBe(comesTo)
})

test("an unused image sweep names the untagged images it reaches", () => {
  const unused = category("unused-images")
  const untagged = category("dangling-images")
  const picked = new Set([unused.key])
  const sweep = cleanupScope([unused, untagged, volumes], picked)
  expect(sweep.keys).toEqual([unused.key, untagged.key])
  expect(sweep.destroys).toBe(false)
  expect(cleanupScope([unused], picked).comesTo).toBeUndefined()
  const empty = cleanupScope([unused, { ...untagged, items: 0 }], picked)
  expect(empty.keys).toEqual([unused.key])
  expect(empty.comesTo).toBeDefined()
  expect(empty.comesTo).not.toBe(sweep.comesTo)
})

test("a poll that loses its preview cancels a cleanup check already on the way", async () => {
  const real = globalThis.fetch
  const sent = []
  const began = Promise.withResolvers()
  const held = Promise.withResolvers()
  try {
    answers.forget()
    globalThis.fetch = async (_, options) => {
      sent.push(options.method ?? "GET")
      if (sent.length === 1) {
        began.resolve()
        return held.promise
      }
      return Response.json({ error: { code: "gone", message: "Gone" } }, { status: 410 })
    }
    const removing = sendCleanup(cleanupScope([cache, volumes], selected))
    await began.promise
    const { signal } = new AbortController()
    readerSignal(signal, { size: 0 })
    await expect(get(cleanupPreview, undefined, signal)).rejects.toThrow("Gone")
    held.resolve(Response.json({ categories: [cache, volumes] }))
    await expect(removing).rejects.toThrow()
    expect(sent).toEqual(["GET", "GET"])
  } finally {
    held.resolve(Response.json({ categories: [] }))
    globalThis.fetch = real
    answers.forget()
  }
})

test("a changed or refused preview at the press sends no cleanup, even with other rows left", async () => {
  const real = globalThis.fetch
  const sent = []
  const reviewed = cleanupScope([cache, volumes], selected)
  let answer
  try {
    globalThis.fetch = async (url, init) => {
      if (init.method === "GET" && url === "/api/v1/docker/cleanup/preview") return answer
      sent.push([init.method, url, JSON.parse(init.body)])
      return Response.json({ reports: [], reclaimed: 0 })
    }
    for (answer of [
      Response.json({ categories: [cache] }),
      Response.json({ categories: [cache, { ...volumes, examples: ["scratch", "other"] }] }),
      Response.json({ error: { code: "not_found", message: "No preview" } }, { status: 404 }),
      Response.json({ error: { code: "gone", message: "Gone" } }, { status: 410 }),
      Response.json({ error: { code: "failed", message: "Unavailable" } }, { status: 503 }),
    ]) {
      await expect(sendCleanup(reviewed)).rejects.toThrow()
    }
    expect(sent).toEqual([])
    answer = Response.json({ categories: [volumes, cache, category("containers")] })
    await sendCleanup(reviewed)
    expect(sent).toEqual([
      ["POST", "/api/v1/docker/cleanup", { categories: ["build-cache", "volumes"] }],
    ])
  } finally {
    globalThis.fetch = real
    answers.forget()
  }
})
