import { expect, test } from "bun:test"
import { stillThere } from "./opening"

const menu = {}
const sheet = {}
const filter = {}
const then = { address: "/network/gateway", dialogs: [], menus: [menu], field: undefined }

test("an editor opens where it was asked for, once the menu it was asked from is gone", () => {
  expect(stillThere(then, then)).toBe(true)
  expect(stillThere(then, { ...then, menus: [] })).toBe(true)
  const inDialog = { ...then, dialogs: [sheet] }
  expect(stillThere(inDialog, inDialog)).toBe(true)
})

test("it does not open over what the reader has gone on to", () => {
  const now = { ...then, menus: [] }
  expect(stillThere(then, { ...now, address: "/network/gateway?tab=nat" })).toBe(false)
  expect(stillThere(then, { ...now, dialogs: [sheet] })).toBe(false)
  expect(stillThere(then, { ...now, menus: [{}] })).toBe(false)
  expect(stillThere(then, { ...now, field: filter })).toBe(false)
  // Nor once the dialog it was asked for in has been closed.
  expect(stillThere({ ...then, dialogs: [sheet] }, now)).toBe(false)
})

test("a field that was being typed in when it was asked for is no sign of that", () => {
  const typing = { ...then, field: filter }
  expect(stillThere(typing, { ...typing, menus: [] })).toBe(true)
})
