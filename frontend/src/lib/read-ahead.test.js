import { afterEach, expect, jest, test } from "bun:test"
import { answers } from "./answers"
import { AT_MOST, createReadAhead, readsOf } from "./read-ahead"
import { DEAR, READS } from "./read-ahead-pages"
import { REST_MS, watchLinkIntent } from "./routing/link-intent"

const admin = () => true
const reader = (capability) => capability === "read"

afterEach(() => answers.forget())

function ahead(options = {}) {
  const asked = []
  const clock = { now: 0 }
  const go = createReadAhead({
    ask: (address) => asked.push(address),
    now: () => clock.now,
    allowance: () => 120,
    ...options,
  })
  return { go, asked, clock }
}

test("a page's reads carry the names in its link", () => {
  expect(readsOf("/docker/volumes/pg_data?tab=files", admin)).toContain("/docker/volumes/pg_data")
  expect(readsOf("/deploy/7", admin)).toContain("/deploy/7/environments")
  expect(readsOf("/deploy/7", admin)).toContain("/deploy/7?log=false")
  expect(readsOf("/deploy/7", admin)).not.toContain("/deploy/7")
  expect(readsOf("/deploy/7/", admin)).toEqual(readsOf("/deploy/7", admin))
})

test("staging opens with the environment list and never asks for production", () => {
  for (const path of ["/deploy/7", "/deploy/7/deployments", "/deploy/7/runtime", "/deploy/7/logs"])
    for (const intent of ["page", "link"]) {
      expect(readsOf(path + "?range=1h&env=staging#actions", admin, intent)).toEqual([
        "/deploy/7/environments",
      ])
      expect(readsOf(path + "?env=production", admin, intent)).toEqual(readsOf(path, admin, intent))
    }
})

test("a link to a volume never starts Docker disk accounting", () => {
  for (const path of ["/docker/volumes", "/docker/volumes/db"]) {
    expect(readsOf(path, admin, "link")).toEqual(["/docker/ping"])
    expect(readsOf(path, admin)).toHaveLength(2)
  }
})

test("a page that is not an item's is not asked for as one", () => {
  expect(readsOf("/deploy/templates", admin)).toEqual([])
  expect(readsOf("/somewhere/else", admin)).toEqual([])
})

test("nothing is asked for that the account may not read", () => {
  const all = READS.flatMap(([, reads]) => reads).filter((read) => typeof read !== "string")
  expect(all.length).toBeGreaterThan(0)
  for (const [page, reads] of READS) {
    const href = page.replace(":id", "7").replace(/:[a-z]+/g, "x")
    const open = reads.filter((read) => typeof read === "string").length
    expect(readsOf(href, reader).length).toBe(open)
  }
})

test("no page asks for an audited read, a scan or an export ahead of its first render", () => {
  const never =
    /\/(audit|history|reveal|export|download|search|url|imports|updates|disk-usage|exposure|coverage|resources|usage|scan|probe)(\/|\?|$)|^\/(github|git\/github|certificates\/(watched|transparency))/
  for (const [, reads] of READS)
    for (const read of reads) expect(typeof read === "string" ? read : read[0]).not.toMatch(never)
})

test("hover and keyboard focus never dial a saved database or build the map", () => {
  const here = { origin: "https://box.test", pathname: "/", search: "" }
  const listeners = new Map()
  const doc = {
    addEventListener: (type, listen) => listeners.set(type, listen),
    removeEventListener: (type) => listeners.delete(type),
  }
  jest.useFakeTimers()
  try {
    for (const event of ["pointerover", "focusin"]) {
      const { go, asked } = ahead()
      const stop = watchLinkIntent(
        doc,
        (href) => go(href, admin),
        () => here,
      )
      for (const path of [
        "/databases/7",
        "/databases/21/data",
        "/databases/9/performance?x=1",
        "/map/",
      ]) {
        const url = new URL(path, here.origin)
        const link = {
          origin: url.origin,
          pathname: url.pathname,
          search: url.search,
          hasAttribute: () => false,
        }
        listeners.get(event)({ target: { closest: () => link } })
        jest.advanceTimersByTime(REST_MS)
        const probe = path === "/map/" ? "/map/" : `/databases/${url.pathname.split("/")[2]}`
        expect(readsOf(path, admin)).toContain(probe)
        expect(asked).not.toContain(probe)
      }
      expect(asked).toEqual(Array(3).fill(["/databases/", "/databases/drivers"]).flat())
      stop()
    }
  } finally {
    jest.useRealTimers()
  }
})

test("a link asks for nothing that makes the host work", () => {
  const { go, asked } = ahead()
  go("/proxy", admin)
  expect(asked).toContain("/proxy/vhosts")
  expect(asked).not.toContain("/ports")
  for (const page of ["/network/connections", "/network", "/git", "/packages", "/processes/pm2"])
    go(page, admin)
  expect(asked.filter((address) => DEAR.has(address))).toEqual([])
  // Each is still on the list of a page, whose document asks for it.
  const listed = new Set(READS.flatMap(([, reads]) => reads.map((read) => [read].flat()[0])))
  for (const address of DEAR) expect(listed).toContain(address)
})

test("the session that followed a link can cancel its outstanding requests", async () => {
  const fetch = globalThis.fetch
  const responses = Promise.withResolvers()
  const signals = []
  globalThis.fetch = async (_, { signal }) => {
    signals.push(signal)
    await responses.promise
    return Response.json(["old"])
  }
  try {
    createReadAhead({ allowance: () => 120 })("/docker/stacks", admin)
    expect(signals).toHaveLength(2)
    answers.hear({ forgotten: true })
    // The flight waits a tick in case another reader was already joining.
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(signals.every((signal) => signal.aborted)).toBe(true)
    responses.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(answers.recall("/docker/stacks/")).toBeUndefined()
  } finally {
    responses.resolve()
    globalThis.fetch = fetch
  }
})

test("hovering down a rail asks for a handful of pages and then stops, for a while", () => {
  const { go, asked, clock } = ahead()
  for (let i = 0; i < 60; i++) go(`/deploy/${i + 1}`, admin)
  expect(asked.length).toBe(AT_MOST)
  clock.now += 10_000
  go("/deploy/99", admin)
  expect(asked.length).toBeGreaterThan(AT_MOST)
})

test("nothing is asked ahead when the account is near its limit", () => {
  const { go, asked } = ahead({ allowance: () => 20 })
  go("/deploy", admin)
  expect(asked).toEqual([])
})

test("an answer that has only just landed is not asked for again", () => {
  const { go, asked } = ahead()
  const [first] = readsOf("/deploy", admin)
  answers.keep(first, { text: "[]", size: 2 }, answers.mark())
  go("/deploy", admin)
  expect(asked).not.toContain(first)
})
