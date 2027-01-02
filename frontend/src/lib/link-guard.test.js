import { expect, test } from "bun:test"
import {
  guardLinks,
  guardOverlayLinks,
  holdForOverlay,
  holdNavigation,
  NAVIGATION_HELD,
} from "./link-guard"

test("the overlay alone captures same-tab links and leaves new tabs and downloads alone", () => {
  // The fake link is also the click target that delivers the capture listener.
  class Link extends EventTarget {
    href = "https://dashboard.test/account"
    target = ""
    download = false
    closest() {
      return this
    }
    getAttribute(name) {
      return name === "href" ? this.href : null
    }
    hasAttribute(name) {
      return name === "download" && this.download
    }
  }
  const link = new Link()
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://dashboard.test/profile"),
  })
  globalThis.document = link
  globalThis.Element = Link
  globalThis.HTMLAnchorElement = Link
  const click = (modifiers = {}) =>
    link.dispatchEvent(
      Object.assign(new Event("click", { cancelable: true }), { button: 0 }, modifiers),
    )
  let attempts = 0
  const release = guardOverlayLinks(() => attempts++)
  try {
    expect(click()).toBe(false)
    expect(click({ metaKey: true })).toBe(true)
    expect(click({ ctrlKey: true })).toBe(true)
    link.target = "_blank"
    expect(click()).toBe(true)
    link.target = ""
    link.download = true
    expect(click()).toBe(true)
    link.download = false
    release()
    expect(click()).toBe(true)
    expect(attempts).toBe(1)
  } finally {
    release()
    delete globalThis.HTMLAnchorElement
    delete globalThis.Element
    delete globalThis.document
    delete globalThis.window
  }
})

test("a one-time result holds links and commands before a page guard without queuing a write", () => {
  globalThis.document = new EventTarget()
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://dashboard.test/account/keys"),
  })
  const calls = []
  let held = 0
  window.addEventListener(NAVIGATION_HELD, () => held++)
  const page = guardLinks(
    () => true,
    (href, proceed) => {
      calls.push(href)
      proceed?.()
    },
  )
  const release = guardOverlayLinks(() => calls.push("result"))
  try {
    expect(holdNavigation("/account", undefined, () => calls.push("write"))).toBe(true)
    expect(holdNavigation("?tab=access")).toBe(true)
    expect(holdForOverlay()).toBe(true)
    expect(held).toBe(3)
    release()
    expect(calls).toEqual(["result", "result", "result"])
    expect(holdForOverlay()).toBe(false)
    expect(holdNavigation("/account?tab=settings#profile")).toBe(true)
    expect(calls.at(-1)).toBe("/account?tab=settings#profile")
    expect(holdNavigation("/account", undefined, () => calls.push("operation"))).toBe(true)
    expect(calls.slice(-2)).toEqual(["/account", "operation"])
    page()
    expect(holdNavigation("/account")).toBe(false)
  } finally {
    release()
    page()
    delete globalThis.window
    delete globalThis.document
  }
})

test("discarding a sheet retries its local destination through the remaining guards in order", () => {
  globalThis.document = new EventTarget()
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://dashboard.test/network/dns"),
  })
  const calls = []
  const page = guardLinks(
    () => true,
    (href) => calls.push(["page", href]),
  )
  const sheet = guardOverlayLinks((href) => calls.push(["sheet", href]))
  const result = guardOverlayLinks(() => calls.push(["result"]))
  try {
    const path = "/network/vpn?view=links#tunnel"
    expect(holdNavigation(path)).toBe(true)
    result()
    // A one-time dialog never forwards an attempted navigation on dismissal.
    expect(calls).toEqual([["result"]])
    expect(holdNavigation(new URL(path, window.location).href)).toBe(true)
    expect(calls.at(-1)).toEqual(["sheet", path])
    const [, destination] = calls.at(-1)
    sheet()
    expect(holdNavigation(destination)).toBe(true)
    expect(calls.at(-1)).toEqual(["page", path])
    page()
    expect(holdNavigation(destination)).toBe(false)
  } finally {
    result()
    sheet()
    page()
    delete globalThis.window
    delete globalThis.document
  }
})

test("sheets never receive a command, a custom operation or a nonlocal router destination", () => {
  globalThis.document = new EventTarget()
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://dashboard.test/network/dns"),
  })
  const calls = []
  const sheet = guardOverlayLinks((href) => calls.push(href))
  try {
    expect(holdForOverlay()).toBe(true)
    expect(holdNavigation("/network", undefined, () => calls.push("operation"))).toBe(true)
    for (const href of [
      "https://example.test/",
      "https://dashboard.test//example.test/",
      "javascript:void(0)",
      "blob:https://dashboard.test/test",
      "http://[",
    ])
      expect(holdNavigation(href)).toBe(true)
    expect(calls).toEqual(Array(7).fill(undefined))
    expect(holdNavigation("?tab=settings")).toBe(true)
    expect(calls.at(-1)).toBe("/network/dns?tab=settings")
  } finally {
    sheet()
    delete globalThis.window
    delete globalThis.document
  }
})
