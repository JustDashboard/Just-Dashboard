import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { REST_MS, pageOf, watchLinkIntent } from "./link-intent"

const here = { origin: "https://box.test", pathname: "/docker", search: "" }

function link(url, { target = "", download = false } = {}) {
  const { origin, pathname, search, href } = new URL(url, here.origin)
  const own = { href, origin, pathname, search, target, hasAttribute: () => download }
  return { ...own, closest: () => own }
}

/** A document that hands events to its listeners. */
function doc() {
  const listeners = new Map()
  return {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    send: (type, target) => listeners.get(type)?.({ target }),
    count: () => listeners.size,
  }
}

const plain = { closest: () => null }

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test("a page is a link of this app that opens in this tab", () => {
  expect(pageOf(link("/docker/images?dangling=1"), here)).toBe("/docker/images?dangling=1")
  // Next asks its server for another view of a page as it does for another page.
  expect(pageOf(link("/docker?tab=events"), here)).toBe("/docker?tab=events")
  expect(pageOf(link("/docker"), here)).toBeUndefined()
  expect(pageOf(link("/docker#images"), here)).toBeUndefined()
  expect(pageOf(link("https://elsewhere.test/x"), here)).toBeUndefined()
  expect(pageOf(link("/docker/images", { target: "_blank" }), here)).toBeUndefined()
  expect(pageOf(link("/docker/images", { download: true }), here)).toBeUndefined()
  expect(pageOf(link("/api/v1/files/download?path=x"), here)).toBeUndefined()
})

test("a pointer that rests on a link asks for its page once, and one passing over asks for none", () => {
  const page = doc()
  const asked = []
  watchLinkIntent(
    page,
    (href) => asked.push(href),
    () => here,
  )
  page.send("pointerover", link("/files"))
  jest.advanceTimersByTime(REST_MS - 1)
  page.send("pointerover", link("/logs"))
  jest.advanceTimersByTime(REST_MS - 1)
  page.send("pointerover", plain)
  jest.advanceTimersByTime(REST_MS * 4)
  expect(asked).toEqual([])
  page.send("pointerover", link("/logs"))
  jest.advanceTimersByTime(REST_MS)
  expect(asked).toEqual(["/logs"])
})

test("a finger and a key do not wait, and nothing is asked for after it is stopped", () => {
  const page = doc()
  const asked = []
  const stop = watchLinkIntent(
    page,
    (href) => asked.push(href),
    () => here,
  )
  page.send("pointerdown", link("/files"))
  page.send("focusin", link("/logs"))
  expect(asked).toEqual(["/files", "/logs"])
  page.send("pointerover", link("/git"))
  stop()
  jest.advanceTimersByTime(REST_MS * 4)
  expect(asked).toEqual(["/files", "/logs"])
  expect(page.count()).toBe(0)
})
