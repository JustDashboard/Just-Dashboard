import { afterEach, expect, test } from "bun:test"
import { earlyReads, earlyReadsScript } from "./early-reads"
import { readsOf } from "./read-ahead"
import { READS } from "./read-ahead-pages"

const real = { window: globalThis.window, location: globalThis.location, fetch: globalThis.fetch }
afterEach(() => Object.assign(globalThis, real))

/** Runs the document's script at an address, as the browser would. */
function load(pathname, answer = async () => new Response("[]")) {
  const sent = []
  globalThis.window = {}
  globalThis.fetch = (url, init) => {
    sent.push([url, init])
    return answer(url)
  }
  const url = new URL(pathname, "https://box.test")
  new Function("location", "window", earlyReadsScript("/api/v1"))(url, globalThis.window)
  return sent
}

test("before the page loads, staging needs its id before any scoped reads", () => {
  const sent = load("/deploy/7/logs?range=1h&env=staging#actions")
  expect(sent.map(([url]) => url)).toEqual(["/api/v1/deploy/7/environments"])
  expect(earlyReads().map(([address]) => address)).toEqual(["/deploy/7/environments"])
})

test("the document asks for what the page at its address will ask for first", () => {
  const nobody = () => false
  for (const [page] of READS) {
    const href = page.replace(":id", "7").replace(/:[a-z]+/g, "pg_data")
    const sent = load(href).map(([url]) => url)
    expect(sent).toEqual(readsOf(href, nobody).map((address) => `/api/v1${address}`))
    earlyReads()
  }
  expect(load("/deploy/7/").length).toBe(readsOf("/deploy/7", nobody).length)
  earlyReads()
})

test("a page that is not listed asks for nothing", () => {
  for (const pathname of ["/", "/login", "/deploy/templates", "/docker/volumes/a/b"]) {
    expect(load(pathname)).toEqual([])
    expect(earlyReads()).toEqual([])
  }
})

test("each request is handed over once, with the moment its answer came", async () => {
  const before = Date.now()
  const sent = load("/docker/volumes", async (url) => new Response(url))
  expect(sent.every(([, init]) => init.credentials === "include")).toBe(true)
  const reads = earlyReads()
  expect(reads.map(([address]) => address)).toEqual(["/docker/ping", "/docker/volumes/"])
  const [res, at] = await reads[1][1]
  expect(await res.text()).toBe("/api/v1/docker/volumes/")
  expect(at).toBeGreaterThanOrEqual(before)
  expect(earlyReads()).toEqual([])
})

test("the script cannot end its own element", () => {
  expect(earlyReadsScript("</script>")).not.toContain("</script>")
})
