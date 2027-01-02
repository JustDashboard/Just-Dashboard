import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { draftChanges } from "./use-configuration"

describe("draftChanges", () => {
  test("counts the fields of an object that differ", () => {
    const saved = { buildCommand: "bun run build", startCommand: "bun start", noCache: false }
    expect(draftChanges(saved, saved)).toBe(0)
    expect(draftChanges({ ...saved, buildCommand: "npm run build" }, saved)).toBe(1)
    expect(draftChanges({ ...saved, noCache: true, rootDirectory: "apps/web" }, saved)).toBe(2)
  })

  test("counts the positions of a list that differ, so an edit and an addition are two", () => {
    const saved = [{ name: "ready", kind: "http" }]
    const draft = [
      { name: "ready", kind: "tcp" },
      { name: "smoke", kind: "http" },
    ]
    expect(draftChanges(draft, saved)).toBe(2)
    expect(draftChanges([], saved)).toBe(1)
  })

  test("a scalar is one change or none", () => {
    expect(draftChanges("api-production", "api-production")).toBe(0)
    expect(draftChanges("api", "api-production")).toBe(1)
  })

  test("key order and undefined fields are not edits", () => {
    expect(draftChanges({ b: 1, a: { y: 2, x: 1 } }, { a: { x: 1, y: 2 }, b: 1 })).toBe(0)
    expect(draftChanges({ a: 1, b: undefined }, { a: 1 })).toBe(0)
  })
})

describe("fields the server leaves out", () => {
  // The plan is Go with `omitempty` and no pointers: false, 0, "" and an empty
  // list come back as the field missing, so a draft holding one is not an edit.
  const saved = { method: "recipe", recipe: "node", secrets: [] }

  test("an empty value is the field left out, so a switch turned on and off is no change", () => {
    expect(draftChanges({ ...saved, noCache: false }, saved)).toBe(0)
    expect(draftChanges({ ...saved, rootDirectory: "" }, saved)).toBe(0)
    expect(draftChanges({ internalPort: 3000, hostPort: 0 }, { internalPort: 3000 })).toBe(0)
    expect(draftChanges({ privileged: false, capabilities: [] }, {})).toBe(0)
  })

  test("also in a row of a list", () => {
    const checks = [{ name: "ready", config: {} }]
    expect(draftChanges([{ name: "ready", config: { port: 0 } }], checks)).toBe(0)
  })

  test("a value that is not empty is still an edit, and a list keeps every position", () => {
    expect(draftChanges({ ...saved, noCache: true }, saved)).toBe(1)
    expect(draftChanges({ ...saved, rootDirectory: "apps/web" }, saved)).toBe(1)
    expect(draftChanges(["a", ""], ["a"])).toBe(1)
    expect(draftChanges({ env: ["A", ""] }, { env: ["A"] })).toBe(1)
  })
})

describe("a form's own save", () => {
  const USE = /= useSettingDraft\b|return useSettingDraft\b/
  const here = fileURLToPath(new URL(".", import.meta.url))
  const forms = readdirSync(here)
    .filter((file) => file.endsWith(".tsx") && file !== "use-configuration.tsx")
    .map((file) => [file, readFileSync(`${here}/${file}`, "utf8")])
    .filter(([, text]) => USE.test(text))

  // What a draft stands on moves with a save that goes through `send`. One that goes past it is
  // somebody else's change to the form, and what it wrote is typed over what it was answered with.
  test("goes through the draft in every form that keeps one", () => {
    expect(forms.length).toBeGreaterThan(8)
    const times = (text, what) => text.split(what).length - 1
    const silent = forms.filter(([, text]) => times(text, "draft.send(") < times(text, USE))
    expect(silent.map(([file]) => file)).toEqual([])
  })
})
