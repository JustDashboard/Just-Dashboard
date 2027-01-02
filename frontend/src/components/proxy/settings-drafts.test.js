import { describe, expect, test } from "bun:test"
import { initialOf, reconcileDrafts, settingChanges } from "./settings-drafts.ts"

const limit = { name: "client_max_body_size", set: false, value: "1m" }
const timeout = { name: "keepalive_timeout", set: true, value: "65", file: "nginx.conf", line: 21 }
const tokens = { name: "server_tokens", set: false, value: "on", choices: ["on", "off"] }
const report = { settings: [limit, timeout, tokens] }
const draft = { client_max_body_size: { base: limit, value: "64m" } }

describe("nginx settings across readings", () => {
  test("a default is a placeholder for text and a selection for a choice", () => {
    expect(initialOf(limit)).toBe("")
    expect(initialOf(tokens)).toBe("on")
    expect(initialOf(timeout)).toBe("65")
  })

  test("untouched and reverted values follow a new reading while an edit stays exact", () => {
    const changed = { settings: [limit, { ...timeout, value: "90" }, { ...tokens, value: "off" }] }
    const drafts = {
      ...draft,
      keepalive_timeout: { base: timeout, value: " 65 " },
      server_tokens: { base: tokens, value: "on" },
    }
    const kept = reconcileDrafts(drafts, report, changed)
    expect(kept).toEqual(draft)
    expect(settingChanges(kept, changed).changes).toEqual([
      { name: "client_max_body_size", value: "64m" },
    ])
    expect(drafts.keepalive_timeout.value).toBe(" 65 ")
  })

  test("a matching external write releases the draft even after a later change", () => {
    const applied = { settings: [{ ...limit, set: true, value: "64m" }] }
    const kept = reconcileDrafts(draft, report, applied)
    expect(kept).toEqual({})
    expect(settingChanges(reconcileDrafts(kept, applied, report), report).changes).toEqual([])
  })

  test("a changed value or file needs a decision, a moved line only a fresh preview", () => {
    const drafts = { keepalive_timeout: { base: timeout, value: " 80  90 " } }
    const shifted = { settings: [{ ...timeout, line: 30 }] }
    expect(settingChanges(drafts, shifted).conflicts.size).toBe(0)
    for (const change of [{ value: "72" }, { file: "http.conf" }, { set: false }]) {
      const current = { ...timeout, ...change }
      const latest = { settings: [current] }
      const kept = reconcileDrafts(drafts, report, latest)
      expect(kept.keepalive_timeout.value).toBe(" 80  90 ")
      const { conflicts, changes } = settingChanges(kept, latest)
      expect([...conflicts]).toEqual(["keepalive_timeout"])
      expect(changes).toEqual([{ name: "keepalive_timeout", value: "80 90" }])
      const accepted = { keepalive_timeout: { base: current, value: " 80  90 " } }
      expect(settingChanges(accepted, latest).conflicts.size).toBe(0)
    }
  })

  test("a missing directive stays guarded and cannot be sent until it returns", () => {
    const partial = { settings: [timeout] }
    const kept = reconcileDrafts(draft, report, partial)
    const { changes, missing } = settingChanges(kept, partial)
    expect([...missing]).toEqual(["client_max_body_size"])
    expect(changes).toEqual([])
    expect(reconcileDrafts(kept, partial, report)).toEqual(draft)
  })
})
