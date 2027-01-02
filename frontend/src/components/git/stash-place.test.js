import { afterEach, expect, test } from "bun:test"
import { applyStash, stashDiff } from "./stash-place"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

const path = "/srv/app"
const parked = { index: 0, sha: "a".repeat(40) }
const added = { index: 0, sha: "b".repeat(40) }
const status = { repo: { path, branch: "main" }, files: [], checkoutVersion: "reviewed" }
const poll = { data: status, loading: false, refresh: () => {} }

test("a stash moving before preview and again before apply still shows and sends its SHA", async () => {
  const { signal } = new AbortController()
  let list = [added, { ...parked, index: 1 }]
  const sent = []
  globalThis.fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(input, "https://dashboard.test")
    if (pathname.endsWith("/git/stashes")) return Response.json(list)
    if (pathname.endsWith("/git/status")) return Response.json(status)
    const query = Object.fromEntries(searchParams)
    if (pathname.endsWith("/git/stash/diff")) {
      expect(query).toEqual({ path, index: "1", sha: parked.sha })
      return Response.json({ diff: list[Number(query.index)].sha })
    }
    sent.push({ pathname, query, body: JSON.parse(init.body) })
    return Response.json({ ok: true })
  }
  expect(await stashDiff(path, parked, signal)).toEqual({ diff: parked.sha })
  list = [
    { index: 0, sha: "c".repeat(40) },
    { ...added, index: 1 },
    { ...parked, index: 2 },
  ]
  for (const action of ["apply", "pop"]) {
    await applyStash(path, poll, signal, parked, action)
    expect(sent.at(-1)).toEqual({
      pathname: "/api/v1/git/stash/apply",
      query: { path, expectedCheckout: "reviewed", sha: parked.sha },
      body: { index: 2, pop: action === "pop" },
    })
  }
  await expect(applyStash(path, poll, signal, parked, "latest")).rejects.toThrow(
    "latest stash changed",
  )
  expect(sent).toHaveLength(2)
})

test("a reused index alone cannot open a diff or change the working tree", async () => {
  const { signal } = new AbortController()
  globalThis.fetch = async (input) => {
    expect(input).toContain("/git/stashes?")
    return Response.json([added])
  }
  await expect(stashDiff(path, parked, signal)).rejects.toThrow("removed")
  await expect(applyStash(path, poll, signal, parked, "pop")).rejects.toThrow("removed")
})

test("the latest stash needs both the same SHA and the reviewed checkout", async () => {
  const { signal } = new AbortController()
  let latest = status
  const sent = []
  globalThis.fetch = async (input) => {
    const { pathname, searchParams } = new URL(input, "https://dashboard.test")
    if (pathname.endsWith("/git/stashes")) return Response.json([parked])
    if (pathname.endsWith("/git/status")) return Response.json(latest)
    sent.push({ pathname, query: Object.fromEntries(searchParams) })
    return Response.json({ ok: true })
  }
  await applyStash(path, poll, signal, parked, "latest")
  expect(sent).toEqual([
    {
      pathname: "/api/v1/git/stash/pop",
      query: { path, sha: parked.sha, expectedCheckout: "reviewed" },
    },
  ])
  latest = { ...status, checkoutVersion: "changed" }
  await expect(applyStash(path, poll, signal, parked, "latest")).rejects.toThrow("checkout changed")
  expect(sent).toHaveLength(1)
})
