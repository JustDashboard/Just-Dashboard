import { expect, test } from "bun:test"
import { returnFocus } from "./focus"

// Dialog removal, a refetch and a later menu can all land between two checks.
// Step the queue directly so neither a fast machine nor a slow one hides that order.
function afterClose(run) {
  const original = { document: globalThis.document, window: globalThis.window }
  const ticks = []
  const body = {}
  const page = new EventTarget()
  const frame = { isConnected: true, querySelector: () => tab }
  const control = () => ({
    isConnected: true,
    disabled: false,
    matches: () => false,
    focus() {
      doc.activeElement = this
      const event = new Event("focusin")
      Object.defineProperty(event, "target", { value: this })
      doc.dispatchEvent(event)
    },
  })
  const tab = control()
  const button = control()
  button.matches = () => button.disabled
  const doc = Object.assign(new EventTarget(), {
    body,
    activeElement: body,
    querySelector: (selector) => {
      if (selector === '[data-slot="schema-browser"]') return frame
      return selector.includes('[role="tab"]') ? tab : null
    },
  })
  globalThis.window = Object.assign(page, {
    location: { pathname: "/databases/1/schema" },
    setTimeout: (fn) => ticks.push(fn),
  })
  globalThis.document = doc
  const tick = () => ticks.shift()?.()
  try {
    returnFocus(button)
    run({ tick, doc, frame, button, tab, page })
    while (ticks.length) tick()
  } finally {
    Object.assign(globalThis, original)
  }
}

test("a newer menu owns focus even when opened and dismissed between checks", () => {
  afterClose(({ button, doc, tick }) => {
    button.focus()
    tick()
    doc.dispatchEvent(new Event("focusin"))
    button.isConnected = false
    doc.activeElement = doc.body
    tick()
    expect(doc.activeElement).toBe(doc.body)
  })
})

test("a press on empty space leaves focus there", () => {
  afterClose(({ doc, tick }) => {
    tick()
    doc.dispatchEvent(new Event("pointerdown"))
    doc.activeElement = doc.body
    tick()
    expect(doc.activeElement).toBe(doc.body)
  })
})

test("losing the restored row to a refresh still selects the nearest tab", () => {
  afterClose(({ doc, tick, button, tab }) => {
    button.focus()
    tick()
    button.isConnected = false
    doc.activeElement = doc.body
    tick()
    expect(doc.activeElement).toBe(tab)
  })
})

test("a maintenance button can become available on a later check", () => {
  afterClose(({ doc, tick, button, tab }) => {
    button.disabled = true
    tab.isConnected = false
    tick()
    expect(doc.activeElement).toBe(doc.body)
    button.disabled = false
    tick()
    expect(doc.activeElement).toBe(button)
  })
})

test("a newer handoff wins even if its opener is not yet enabled", () => {
  afterClose(({ button, doc, tick, tab }) => {
    button.disabled = true
    tab.isConnected = false
    const next = { ...button, disabled: false, matches: () => false }
    returnFocus(next)
    button.disabled = false
    tick()
    tick()
    expect(doc.activeElement).toBe(next)
  })
})

test("a pending handoff cannot reach a different database", () => {
  afterClose(({ page, button, doc, tick }) => {
    button.isConnected = false
    page.location.pathname = "/databases/2/schema"
    tick()
    expect(doc.activeElement).toBe(doc.body)
  })
})
