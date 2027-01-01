import { expect, test } from "bun:test"
import { edited, left, since, standing, typed, unsaved } from "./edits"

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

test("what is typed while a save is on its way is still to be saved", () => {
  const sent = edited({}, saved, { runs: "200", hours: "48" })
  const later = edited(sent, saved, { hours: "72" })
  expect(since(later, sent)).toEqual({ hours: { from: "24", to: "72" } })
  expect(since(sent, sent)).toEqual({})
})
