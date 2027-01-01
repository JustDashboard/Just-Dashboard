import { afterEach, beforeEach, expect, test } from "bun:test"
import { writes } from "@/lib/in-turn"
import { holdsTyped } from "@/lib/view-state"
import { holdTab, tabIsHeld } from "./full-load"

const before = Object.getOwnPropertyDescriptor(globalThis, "window")
beforeEach(() => (globalThis.window = new EventTarget()))
// Taken away again where there was none: one that is only undefined is still there for `in`.
afterEach(() => {
  delete globalThis.window
  if (before) Object.defineProperty(globalThis, "window", before)
})

test("a tab with nothing of its own may be loaded anew", () => {
  expect(holdsTyped()).toBe(false)
  expect(tabIsHeld()).toBe(false)
})

test("a live session or an answer being given holds the tab for as long as it is there", () => {
  let answering = true
  const end = holdTab(() => answering)
  expect(tabIsHeld()).toBe(true)
  answering = false
  expect(tabIsHeld()).toBe(false)
  answering = true
  end()
  expect(tabIsHeld()).toBe(false)
})

test("so does a write that is still out, an upload among them", () => {
  const ended = writes.leaves("/files/upload")
  expect(tabIsHeld()).toBe(true)
  ended()
  expect(tabIsHeld()).toBe(false)
})

test("and whatever would have the browser ask before it leaves", () => {
  const asks = (event) => {
    event.preventDefault()
    event.returnValue = ""
  }
  window.addEventListener("beforeunload", asks)
  expect(tabIsHeld()).toBe(true)
  window.removeEventListener("beforeunload", asks)
  expect(tabIsHeld()).toBe(false)
})
