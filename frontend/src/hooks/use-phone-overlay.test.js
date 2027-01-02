import { expect, test } from "bun:test"
import {
  CONFIRMED_TRAVERSAL,
  holdTraversal,
  isOverlayBack,
  watchPhoneBack,
} from "./use-phone-overlay"

test("phone Back consumes a single step in this document only while a layer is open", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { index: 3 } })
  const navigate = (navigationType, index, sameDocument = true, cancelable = true) => {
    const event = Object.assign(new Event("navigate", { cancelable }), {
      navigationType,
      destination: { index, sameDocument },
    })
    navigation.dispatchEvent(event)
    return event.defaultPrevented
  }
  const calls = []
  globalThis.window = { navigation }
  const sheet = watchPhoneBack(() => calls.push("sheet"))
  const palette = watchPhoneBack(() => calls.push("search"))
  try {
    expect(navigate("push", 4)).toBe(false)
    expect(navigate("replace", 3)).toBe(false)
    expect(navigate("traverse", 4)).toBe(false)
    expect(navigate("traverse", 0)).toBe(false)
    expect(navigate("traverse", 2, false)).toBe(false)
    expect(navigate("traverse", 2, true, false)).toBe(false)
    expect(calls).toEqual([])
    expect(navigate("traverse", 2)).toBe(true)
    expect(calls).toEqual(["search"])
    palette()
    expect(navigate("traverse", 2)).toBe(true)
    expect(calls).toEqual(["search", "sheet"])
    sheet()
    expect(navigate("traverse", 2)).toBe(false)
  } finally {
    palette()
    sheet()
    delete globalThis.window
  }
})

test("a one-time result holds both directions and longer jumps only for its lifetime", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { index: 3 } })
  const traverse = (index, options = {}) => {
    const event = Object.assign(new Event("navigate", { cancelable: true }), {
      navigationType: "traverse",
      destination: { index, sameDocument: true },
      ...options,
    })
    navigation.dispatchEvent(event)
    return event.defaultPrevented
  }
  const calls = []
  globalThis.window = { navigation }
  const ordinary = watchPhoneBack(() => calls.push("sheet"))
  const result = watchPhoneBack(() => calls.push("result"), "all-traversals")
  try {
    expect(traverse(4, { navigationType: "push" })).toBe(false)
    expect(traverse(3, { navigationType: "replace" })).toBe(false)
    expect(traverse(2, { destination: { index: 2, sameDocument: false } })).toBe(false)
    expect(traverse(4, { info: CONFIRMED_TRAVERSAL })).toBe(false)
    for (const index of [2, 4, 0, 7]) expect(traverse(index)).toBe(true)
    expect(calls).toEqual(["result", "result", "result", "result"])
    const search = watchPhoneBack(() => calls.push("search"))
    try {
      expect(traverse(4)).toBe(true)
      expect(calls.at(-1)).toBe("search")
    } finally {
      search()
    }
    result()
    expect(traverse(4)).toBe(false)
    expect(traverse(0)).toBe(false)
    expect(traverse(2)).toBe(true)
    expect(calls.at(-1)).toBe("sheet")
  } finally {
    result()
    ordinary()
    delete globalThis.window
  }
})

test("Back closes overlays before the leave guard and lets a confirmed traversal through", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { index: 3 } })
  const calls = []
  const back = (info) => {
    const event = Object.assign(new Event("navigate", { cancelable: true }), {
      navigationType: "traverse",
      destination: { index: 2, sameDocument: true },
      info,
    })
    return navigation.dispatchEvent(event)
  }
  // The page is mounted before its first overlay.
  let dirty = true
  navigation.addEventListener("navigate", (event) => {
    if (!dirty || event.defaultPrevented || isOverlayBack(event)) return
    event.preventDefault()
    calls.push("guard")
  })
  globalThis.window = { navigation }
  let close = watchPhoneBack(() => calls.push("search"))
  try {
    expect(back()).toBe(false)
    expect(calls).toEqual(["search"])
    close()
    expect(back()).toBe(false)
    expect(calls).toEqual(["search", "guard"])
    close = watchPhoneBack(() => calls.push("cancel"))
    dirty = false
    expect(back(CONFIRMED_TRAVERSAL)).toBe(true)
    expect(calls).toEqual(["search", "guard"])
    expect(back()).toBe(false)
    expect(calls.at(-1)).toBe("cancel")
  } finally {
    close()
    delete globalThis.window
  }
})

test("a WebKit guard returns only from the exact held step and leaves the next Back alone", () => {
  const restored = []
  const origin = { index: 1, key: "file" }
  const destination = { index: 0, key: "folder", sameDocument: true }
  const navigation = {
    currentEntry: origin,
    traverseTo(key, { info }) {
      restored.push({ key, info })
      return { committed: Promise.resolve() }
    },
  }
  globalThis.window = Object.assign(new EventTarget(), {
    navigation,
    navigator: { vendor: "Apple Computer, Inc." },
  })
  const move = (to) =>
    Object.assign(new Event("navigate", { cancelable: true }), {
      destination: to,
      navigationType: "traverse",
      signal: new AbortController().signal,
    })
  const visit = (entry) => {
    navigation.currentEntry = entry
    window.dispatchEvent(new Event("popstate"))
  }
  try {
    const otherDocument = move({ ...destination, sameDocument: false })
    holdTraversal(otherDocument)
    expect(otherDocument.defaultPrevented).toBe(true)
    holdTraversal(move(destination))
    visit({ index: 2, key: "other" })
    expect(restored).toEqual([])
    visit(origin)
    const back = move(destination)
    holdTraversal(back)
    expect(back.defaultPrevented).toBe(false)
    visit(destination)
    visit(origin)
    visit(destination)
    expect(restored).toEqual([{ key: origin.key, info: CONFIRMED_TRAVERSAL }])
  } finally {
    delete globalThis.window
  }
})

test("one native close request reaches only the top layer, even if it stays busy", () => {
  let watcher
  class CloseWatcher extends EventTarget {
    constructor() {
      super()
      watcher = () => this.dispatchEvent(new Event("close"))
    }
    destroy() {
      watcher = null
    }
  }
  const calls = []
  globalThis.window = { CloseWatcher }
  const sheet = watchPhoneBack(() => calls.push("sheet"))
  const question = watchPhoneBack(() => calls.push("question"))
  try {
    watcher()
    watcher()
    expect(calls).toEqual(["question", "question"])
    question()
    watcher()
    expect(calls).toEqual(["question", "question", "sheet"])
    sheet()
    expect(watcher).toBeNull()
  } finally {
    question()
    sheet()
    delete globalThis.window
  }
})
