import { describe, expect, test } from "bun:test"
import { afterSave, edited, left, since, standing, typed, unsaved } from "./edits"

const saved = { runs: "100", hours: "24" }

test("a field nobody touched follows what is read, and one that was typed in stays", () => {
  const edits = edited({}, saved, { runs: "200" })
  expect(edits).toEqual({ runs: { from: "100", to: "200" } })
  expect({ ...{ runs: "300", hours: "48" }, ...typed(edits) }).toEqual({ runs: "200", hours: "48" })
})

test("a field that was put back is no edit, whatever was saved meanwhile", () => {
  const edits = edited({}, saved, { runs: "1000" })
  // Somebody else changed it while it was typed in. It began from 100, and goes back to that.
  const now = { ...saved, runs: "300" }
  expect(edited(edits, now, { runs: "10" })).toEqual({ runs: { from: "100", to: "10" } })
  expect(edited(edits, now, { runs: "100" })).toEqual({})
  // And what is saved by now needs no saving either.
  expect(edited(edits, now, { runs: "300" })).toEqual({})
  expect(edited({}, saved, { runs: "100" })).toEqual({})
})

test("a field that says what it began from for one key goes on saying what is typed in it", () => {
  // From 4 to 42, somebody else saves 8, and on to 48: a backspace, and another key.
  let edits = edited({}, { retries: "4" }, { retries: "42" }, true)
  const now = { retries: "8" }
  const shows = () => ({ ...now, ...typed(standing(edits, now)) }).retries
  edits = edited(edits, now, { retries: shows().slice(0, -1) }, true)
  expect(shows()).toBe("4")
  // It is not to be saved as it stands, and once the field is left it says what is saved.
  expect(unsaved(edits, now)).toEqual({})
  expect(left(edits)).toEqual({})
  edits = edited(edits, now, { retries: `${shows()}8` }, true)
  expect(shows()).toBe("48")
  expect(unsaved(edits, now)).toEqual({ retries: { from: "4", to: "48" } })
})

test("what the server says by itself is no longer to be saved", () => {
  const edits = edited({}, { topics: ["a"], name: "api" }, { topics: ["a", "b"], name: "web" })
  expect(unsaved(edits, { topics: ["a"], name: "api" })).toBe(edits)
  expect(unsaved(edits, { topics: ["a", "b"], name: "api" })).toEqual({
    name: { from: "api", to: "web" },
  })
})

describe("what is typed while a save is on its way", () => {
  const sent = edited({}, saved, { runs: "200", hours: "48" })

  test("is still to be saved, as an edit of what was sent", () => {
    const later = edited(sent, saved, { hours: "72" })
    expect(since(later, sent, { runs: "200", hours: "72" })).toEqual({
      hours: { from: "48", to: "72" },
    })
    expect(since(sent, sent, { runs: "200", hours: "48" })).toEqual({})
  })

  test("is an edit too where it puts the field back to what it was before", () => {
    const later = edited(sent, saved, { hours: "24" })
    expect(since(later, sent, { runs: "200", hours: "24" })).toEqual({
      hours: { from: "48", to: "24" },
    })
  })

  test("stands over what was saved of a draft that is held whole", () => {
    const from = { command: "  bun start ", port: 3000, checks: ["a", "b"] }
    const now = { command: "bun start", port: 3000, checks: ["a", "b"] }
    // Nothing since: the draft says what is saved, in the shape it was saved in.
    expect(afterSave(from, from, now)).toBe(now)
    expect(afterSave({ ...from, port: 8080 }, from, now)).toEqual({ ...now, port: 8080 })
    // A field that was added since, and one that was taken out.
    expect(afterSave({ ...from, memory: 512 }, from, now)).toEqual({ ...now, memory: 512 })
    expect(afterSave({ command: from.command, port: 3000 }, from, now)).toEqual({
      command: "bun start",
      port: 3000,
    })
  })

  test("is told apart row by row in a list", () => {
    const from = [{ name: " a " }, { name: "b" }]
    const now = [{ name: "a" }, { name: "b" }]
    expect(afterSave([...from, { name: "c" }], from, now)).toEqual([...now, { name: "c" }])
    expect(afterSave([from[1]], from, now)).toEqual([{ name: "b" }])
    expect(afterSave([from[0], { name: "b2" }], from, now)).toEqual([{ name: "a" }, { name: "b2" }])
    // A save that dropped a row leaves no telling which row is which.
    expect(afterSave([from[0], { name: "b2" }], from, [{ name: "a" }])).toEqual([
      from[0],
      { name: "b2" },
    ])
  })
})
