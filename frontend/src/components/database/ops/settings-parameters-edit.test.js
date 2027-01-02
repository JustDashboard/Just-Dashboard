import { describe, expect, test } from "bun:test"
import {
  configBody,
  isPutBack,
  parameterChanges,
  parameterReport,
  rangeWords,
  reviewParameterDraft,
  settingBody,
  shownValue,
  startValue,
  typedIn,
  unsavedParameters,
  valueFacts,
} from "./settings-parameters-edit"
import { fromSettings } from "./settings-parameters-model"

const parameter = (name, over = {}) => ({
  name,
  value: "1",
  group: "Other",
  restart: false,
  pending: false,
  changed: false,
  editable: true,
  redacted: false,
  ...over,
})
const DELAY = parameter("bgwriter_delay", {
  value: "210",
  unit: "ms",
  type: "integer",
  default: "200",
  min: "10",
  max: "10000",
  changed: true,
})
const FSYNC = parameter("fsync", { value: "on", type: "bool", default: "on" })
const SECRET = parameter("requirepass", { value: "", secret: { set: true } })

describe("a parameter's control", () => {
  test("starts from the engine's own word, and from nothing for a secret", () => {
    expect(startValue(DELAY)).toBe("210")
    expect(startValue(FSYNC)).toBe("on")
    expect(startValue(parameter("x", { value: "ON", type: "bool" }))).toBe("ON")
    expect(startValue(SECRET)).toBe("")
  })

  test("shows the draft, the default while a reset is staged, or what was just saved", () => {
    expect(shownValue(DELAY, undefined)).toBe("210")
    expect(shownValue(DELAY, { value: "250" })).toBe("250")
    expect(shownValue(DELAY, { reset: true })).toBe("200")
    expect(shownValue(DELAY, undefined, "250")).toBe("250")
  })
})

describe("a parameter draft belongs to the verified server", () => {
  const draft = {
    target: "original",
    edits: { bgwriter_delay: { value: "250" }, fsync: { value: "off" } },
  }
  const rows = [FSYNC, DELAY]

  test("revisiting the starting value while typing keeps the field but sends only the other row", () => {
    const updated = { ...DELAY, value: "300" }
    const edit = typedIn(updated, { value: "2100", from: "210" }, "210", undefined, true)
    const typing = { ...draft, edits: { ...draft.edits, bgwriter_delay: edit } }
    const review = reviewParameterDraft(typing, "original", [FSYNC, updated], {}, true)
    expect(review.draft).toBe(typing)
    expect(shownValue(updated, review.draft.edits.bgwriter_delay)).toBe("210")
    expect(review.changes.map(settingBody)).toEqual([{ name: "fsync", value: "off" }])
    const pending = { target: "original", edits: { fsync: { value: "off" } } }
    expect(unsavedParameters(review.draft)).toEqual(pending)
    expect(unsavedParameters(pending)).toBe(pending)
    expect(reviewParameterDraft(typing, "replacement", rows, {}, true).draft).toEqual(pending)

    // The other change has now reached the server. Nothing else needs to be saved.
    const settled = reviewParameterDraft(
      typing,
      "original",
      [FSYNC, updated],
      { fsync: "off" },
      true,
    )
    expect(settled.draft).toEqual({ target: "original", edits: { bgwriter_delay: edit } })
    expect(settled.changes).toEqual([])
    expect(unsavedParameters(settled.draft)).toBeUndefined()
    expect(reviewParameterDraft(settled.draft, undefined, [], {}, false)).toEqual({ changes: [] })
  })

  test("a failed summary, a replacement and a pending reread keep the draft without authorizing a write", () => {
    for (const [target, parameters, writable] of [
      [undefined, [], false],
      ["replacement", rows, true],
      [
        "replacement",
        [
          { ...DELAY, value: "250" },
          { ...FSYNC, value: "off" },
        ],
        true,
      ],
      ["original", [], false],
      ["original", rows, false],
      ["original", [DELAY], true],
      ["original", [DELAY, { ...FSYNC, editable: false }], true],
      ["original", [DELAY, { ...FSYNC, redacted: true }], true],
    ]) {
      const review = reviewParameterDraft(draft, target, parameters, {}, writable)
      expect(review.draft).toBe(draft)
      expect(review.held).toBeTruthy()
      expect(review.changes).toEqual([])
    }
    const restored = reviewParameterDraft(draft, "original", rows, {}, true)
    expect(restored.draft).toBe(draft)
    expect(restored.held).toBeUndefined()
    expect(restored.changes.map(settingBody)).toEqual([
      { name: "fsync", value: "off" },
      { name: "bgwriter_delay", value: "250" },
    ])
  })

  test("reverted and discarded edits stay clean even when the server disappears", () => {
    const partial = reviewParameterDraft(draft, "original", rows, { fsync: "off" }, true)
    expect(partial.draft).toEqual({
      target: "original",
      edits: { bgwriter_delay: { value: "250" } },
    })
    const reverted = reviewParameterDraft(
      partial.draft,
      "original",
      [{ ...DELAY, value: "250" }],
      {},
      true,
    )
    expect(reverted.draft).toBeUndefined()
    expect(reviewParameterDraft(reverted.draft, undefined, [], {}, false)).toEqual({ changes: [] })
    expect(reviewParameterDraft(undefined, "replacement", rows, {}, true)).toEqual({ changes: [] })
  })
})

describe("the rows a save sends", () => {
  const list = [DELAY, FSYNC, SECRET]

  test("only the ones that differ, in the list's order", () => {
    const changes = parameterChanges(list, {
      fsync: { value: "off" },
      bgwriter_delay: { value: "250" },
      requirepass: { value: "" },
    })
    expect(changes.map((change) => change.parameter.name)).toEqual(["bgwriter_delay", "fsync"])
  })

  test("a value typed back to what it was is not a change", () => {
    expect(parameterChanges(list, { bgwriter_delay: { value: "210" } })).toEqual([])
    // Nor one typed back to what was saved a moment ago and not yet read back.
    expect(
      parameterChanges(list, { bgwriter_delay: { value: "250" } }, { bgwriter_delay: "250" }),
    ).toEqual([])
  })

  test("a value put back to what it began from is none, whatever the server was set to since", () => {
    const begun = typedIn(DELAY, undefined, "250")
    expect(begun).toEqual({ value: "250", from: "210" })
    const since = { ...DELAY, value: "300" }
    expect(typedIn(since, begun, "210")).toBeUndefined()
    expect(typedIn(since, begun, "300")).toBeUndefined()
    expect(typedIn(since, begun, "260")).toEqual({ value: "260", from: "210" })
  })

  test("a value that is back at its beginning for one key is held until the field is left", () => {
    const since = { ...DELAY, value: "300" }
    const passing = typedIn(since, { value: "2100", from: "210" }, "210", undefined, true)
    // The field goes on saying 210 and not the 300 that was set since, and nothing is sent of it.
    expect(shownValue(since, passing)).toBe("210")
    expect(isPutBack(passing)).toBe(true)
    expect(parameterChanges([since], { bgwriter_delay: passing })).toEqual([])
    expect(typedIn(since, passing, "2105", undefined, true)).toEqual({ value: "2105", from: "210" })
  })

  test("a value the server would refuse is said with it", () => {
    const [change] = parameterChanges(list, { bgwriter_delay: { value: "5" } })
    expect(change.problem).toBe("Between 10 and 10000 ms.")
  })

  test("a reset is a change only of a parameter that is not at its default", () => {
    expect(parameterChanges(list, { bgwriter_delay: { reset: true } })).toHaveLength(1)
    expect(parameterChanges(list, { fsync: { reset: true } })).toEqual([])
  })

  test("each sends what the dialog sent: the name with a trimmed value, or with reset", () => {
    expect(settingBody({ parameter: DELAY, edit: { value: " 250 " } })).toEqual({
      name: "bgwriter_delay",
      value: "250",
    })
    expect(settingBody({ parameter: DELAY, edit: { reset: true } })).toEqual({
      name: "bgwriter_delay",
      reset: true,
    })
    expect(configBody({ parameter: SECRET, edit: { value: "s3cret" } }, true)).toEqual({
      name: "requirepass",
      value: "s3cret",
      rewrite: true,
    })
    expect(configBody({ parameter: SECRET, edit: { value: "s3cret" } }, false)).toEqual({
      name: "requirepass",
      value: "s3cret",
    })
  })
})

describe("the line under a value", () => {
  test("says the value in a unit a person thinks in, and the default when it is not at it", () => {
    const buffers = parameter("shared_buffers", {
      value: "32768",
      unit: "8kB",
      default: "16384",
      changed: true,
    })
    expect(valueFacts(buffers, "32768")).toBe("256.0 MB · default 16384")
    expect(valueFacts({ ...buffers, type: "integer" }, "0100000")).toBe("256.0 MB · default 16384")
    expect(valueFacts({ ...buffers, type: "integer" }, "0x8000")).toBe("256.0 MB · default 16384")
    expect(valueFacts(DELAY, "210")).toBe("default 200")
    // At its default there is nothing to add.
    expect(valueFacts(FSYNC, "on")).toBe("")
    // Edited away from the default, the default is what it would go back to.
    expect(valueFacts(FSYNC, "off")).toBe("default on")
    expect(valueFacts(DELAY, "200")).toBe("")
  })

  test("a range is said whole, or not at all", () => {
    expect(rangeWords(DELAY)).toBe("10 to 10000")
    expect(rangeWords({ min: "0" })).toBe("0 to …")
    expect(rangeWords({})).toBeUndefined()
  })
})

test("a draft for a waiting parameter stays out of restart review", () => {
  const name = "max_connections"
  const waiting = parameter(name, { value: "100", configured: "200", pending: true })
  const changes = parameterChanges([waiting], { [name]: { value: "300" } })
  expect(parameterReport([waiting], changes)).toEqual({
    waiting: [{ name, mono: true, state: "restart", configured: "200" }],
    edits: [{ name, mono: true, state: "changed" }],
  })
})

test("a fresh reading changes the review even when the displayed memory rounds to the same size", () => {
  const review = (configured, admin = true, redacted = false) => {
    const setting = {
      name: "shared_buffers",
      pendingRestart: true,
      unit: "8kB",
      configured,
      redacted,
    }
    return parameterReport(fromSettings([setting], admin), []).waiting[0]
  }
  const before = review("32768")
  const after = review("32769")
  expect(before.configured).toBe("256.0 MB")
  expect(after.configured).toBe(before.configured)
  expect(after).not.toEqual(before)
  expect(review("32769", false).configuredRaw).toBeUndefined()
  expect(review("32769", true, true).configuredRaw).toBeUndefined()
})
