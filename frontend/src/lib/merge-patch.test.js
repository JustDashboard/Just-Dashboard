import { describe, expect, test } from "bun:test"
import { mergePatchFrom } from "./merge-patch"
import { decodeDocument } from "./server-map"

// RFC 7396's MergePatch, written apart from what it checks, as the server applies it.
function apply(target, patch) {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return patch
  const out =
    typeof target === "object" && target !== null && !Array.isArray(target) ? { ...target } : {}
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) delete out[name]
    else out[name] = apply(out[name], value)
  }
  return out
}

const doc = (positions, more = {}) => ({
  version: 2,
  positions,
  frames: {},
  sections: {},
  ...more,
})

describe("a merge patch good for every arrangement the server may hold", () => {
  test("carries only what differs, and turns the one base into the target", () => {
    const base = doc({ a: { x: 1, y: 1 }, b: { x: 2, y: 2 } }, { focus: "s" })
    const target = doc({ a: { x: 1, y: 1 }, b: { x: 3, y: 2 }, c: { x: 4, y: 4 } })
    const patch = mergePatchFrom([base], target)
    expect(patch).toEqual({ positions: { b: { x: 3 }, c: { x: 4, y: 4 } }, focus: null })
    expect(apply(base, patch)).toEqual(target)
  })

  test("turns each of several bases into the target", () => {
    const kept = doc({ a: { x: 1, y: 1 } })
    // Sent and not heard of: it moved b and gave a frame a colour.
    const sent = doc(
      { a: { x: 1, y: 1 }, b: { x: 9, y: 9 } },
      { sections: { s: { tint: "rose", rect: { x: 0, y: 0, width: 10, height: 10 } } } },
    )
    // Waiting: b put back, the colour changed, the size forgotten.
    const target = doc({ a: { x: 5, y: 1 } }, { sections: { s: { tint: "sky" } } })
    const patch = mergePatchFrom([kept, sent], target)
    expect(apply(kept, patch)).toEqual(target)
    expect(apply(sent, patch)).toEqual(target)
    expect(patch.positions.b).toBeNull()
    expect(patch.sections.s.rect).toBeNull()
  })

  test("says all of the target for a part never written", () => {
    const target = doc({ a: { x: 1, y: 1 } })
    expect(apply(undefined, mergePatchFrom([undefined], target))).toEqual(target)
    const kept = doc({ b: { x: 2, y: 2 } }, { viewport: { x: 0, y: 0, zoom: 1 } })
    const patch = mergePatchFrom([undefined, kept], target)
    expect(apply(undefined, patch)).toEqual(target)
    expect(apply(kept, patch)).toEqual(target)
  })

  test("is nothing when every base is the target already", () => {
    const target = doc({ a: { x: 1, y: 1 } })
    expect(mergePatchFrom([structuredClone(target), target], target)).toBeUndefined()
  })

  test("removes a record emptied in one null, which the map reads as empty", () => {
    const positions = {}
    for (let i = 0; i < 3000; i++) positions[`system:filler/box:${i}`] = { x: i + 0.123456, y: i }
    const kept = doc(positions, { frames: { f: { x: 1, y: 1 } } })
    // Tidy up: every place forgotten.
    const target = doc({})
    const patch = mergePatchFrom([kept], target)
    expect(patch).toEqual({ positions: null, frames: null })
    expect(decodeDocument(apply(kept, patch))).toEqual(decodeDocument(target))
  })

  test("keeps a large arrangement's change small", () => {
    const positions = {}
    for (let i = 0; i < 3000; i++) positions[`system:filler/box:${i}`] = { x: i + 0.123456, y: i }
    const kept = doc(positions)
    const target = doc({ ...positions, "system:a/box:1": { x: 40, y: 2 } })
    expect(JSON.stringify(target).length).toBeGreaterThan(64 * 1024)
    const patch = mergePatchFrom([kept], target)
    expect(JSON.stringify({ patch }).length).toBeLessThan(200)
    expect(apply(kept, patch)).toEqual(target)
  })

  test("replaces what is not an object, and a value that turned into one", () => {
    expect(mergePatchFrom([{ a: [1, 2] }], { a: [1, 3] })).toEqual({ a: [1, 3] })
    expect(mergePatchFrom([{ a: [1] }], { a: [1] })).toBeUndefined()
    const patch = mergePatchFrom([{ a: 1 }, { a: { b: 2, c: 3 } }], { a: { b: 2 } })
    expect(apply({ a: 1 }, patch)).toEqual({ a: { b: 2 } })
    expect(apply({ a: { b: 2, c: 3 } }, patch)).toEqual({ a: { b: 2 } })
  })
})
