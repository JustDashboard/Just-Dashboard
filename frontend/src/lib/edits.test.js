import { describe, expect, test } from "bun:test"
import { afterSave, edited, left, sameRows, since, standing, typed, unsaved } from "./edits"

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
    // One the save dropped is gone, and one that was typed in since is not.
    expect(afterSave([from[0], { name: "b2" }], from, [{ name: "a" }])).toEqual([
      { name: "a" },
      { name: "b2" },
    ])
  })

  test("stays with its row where the server sorts the list", () => {
    const check = (name, required = true) => ({ name, type: "http", required, path: "/" })
    const sent = [check("web"), check("worker"), check("api")]
    const now = [check("api"), check("web"), check("worker")]
    // A switch turned off, a row renamed, and one taken out: each in the row it was done in.
    expect(afterSave([sent[0], check("worker", false), sent[2]], sent, now)).toEqual([
      check("api"),
      check("web"),
      check("worker", false),
    ])
    expect(afterSave([check("site"), sent[1], sent[2]], sent, now)).toEqual([
      check("api"),
      check("site"),
      check("worker"),
    ])
    expect(afterSave([sent[0], sent[2]], sent, now)).toEqual([check("api"), check("web")])
    // One put in since comes last, and one the server put in is there.
    expect(afterSave([...sent, check("new")], sent, now)).toEqual([...now, check("new")])
    expect(afterSave([sent[0], check("worker", false)], sent.slice(0, 2), now)).toEqual([
      check("api"),
      check("web"),
      check("worker", false),
    ])
    // Rows somebody has moved stay as they were moved.
    expect(afterSave([sent[1], sent[0], sent[2]], sent, now)).toEqual([
      check("worker"),
      check("web"),
      check("api"),
    ])
  })

  test("stays with its row where the server wrote the rows anew", () => {
    const row = (host, https = true) => ({ host, https })
    const sent = [row("Web.example "), row("API.example")]
    const now = [row("api.example"), row("web.example")]
    expect(afterSave([sent[0], row("API.example", false)], sent, now)).toEqual([
      row("api.example", false),
      row("web.example"),
    ])
    // Two that say the same are two.
    const twice = [row("a"), row("a")]
    expect(afterSave([row("a"), row("a", false)], twice, twice)).toEqual([
      row("a"),
      row("a", false),
    ])
  })
})

test("a row is found again after it was edited, and where the list was sorted", () => {
  const row = (name, on = true) => ({ name, on, path: "/" })
  const list = [row("web"), row("worker"), row("api")]
  expect(sameRows(list, [row("api"), row("web"), row("worker")])).toEqual([1, 2, 0])
  expect(sameRows(list, [row("web"), row("w", false), row("api")])).toEqual([0, 1, 2])
  expect(sameRows(list, [row("web"), { kind: "tcp" }, row("api")])).toEqual([0, 1, 2])
  expect(sameRows(list, [row("web"), row("api")])).toEqual([0, -1, 1])
  expect(sameRows(list, [...list, row("web")])).toEqual([0, 1, 2])
})
