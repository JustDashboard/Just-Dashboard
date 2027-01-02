import { expect, test } from "bun:test"
import { parseJsonDoc } from "../../kit/json-doc"
import { editJsonText, jsonTreeWrite, reopenJsonEdit, savedJsonText } from "./json-drafts"

const root = { key: "3:profile", path: "$", original: '{"a":1,"b":1}', value: '{"a":2,"b":1}' }
const nested = { key: root.key, path: "$.b", original: "1", value: "2" }

test("Tree cannot append to the array from a reading superseded by Text", () => {
  const first = parseJsonDoc("[1]")
  const after = parseJsonDoc("[2]")
  const add = { path: "$", adding: "array", reading: first, into: first, key: "", text: "3" }
  expect(jsonTreeWrite(add, undefined)).toBeUndefined()
  expect(jsonTreeWrite(add, after)).toBeUndefined()
  expect(jsonTreeWrite(add, parseJsonDoc("[1]"))).toBeUndefined()
  expect(jsonTreeWrite({ ...add, reading: after, into: after }, after)).toEqual({
    path: "$",
    value: "[2,3]",
  })
})

test("reopening a failed append restores only the input against an unchanged reading", () => {
  const first = parseJsonDoc('{"tags":[1]}')
  const previous = {
    reading: first,
    path: "$.tags",
    adding: "array",
    into: first.entries[0].value,
    key: "",
    text: "12345678901234567890",
  }
  const next = parseJsonDoc('{"tags": [1]}')
  const row = { path: "$.tags", adding: "array", into: next.entries[0].value, key: "", text: "" }
  const retry = reopenJsonEdit(next, row, previous)
  expect(retry.reading).toBe(next)
  expect(retry.into).toBe(row.into)
  expect(jsonTreeWrite(retry, first)).toBeUndefined()
  expect(jsonTreeWrite(retry, next)).toEqual({ path: "$.tags", value: "[1,12345678901234567890]" })
  expect(reopenJsonEdit(next, { ...row, path: "$.other" }, previous)).toBeUndefined()
  expect(reopenJsonEdit(next, { ...row, adding: undefined }, previous)).toBeUndefined()
  const changed = parseJsonDoc('{"tags":[2]}')
  expect(
    reopenJsonEdit(changed, { ...row, into: changed.entries[0].value }, previous),
  ).toBeUndefined()
})

test("Tree edits and object additions need the same reading and valid JSON", () => {
  const reading = parseJsonDoc('{"total":1}')
  const edit = { path: "$.total", reading, key: "", text: "12345678901234567890" }
  expect(jsonTreeWrite(edit, parseJsonDoc('{"total":2}'))).toBeUndefined()
  expect(jsonTreeWrite({ ...edit, text: "broken" }, reading)).toBeUndefined()
  expect(jsonTreeWrite(edit, reading)).toEqual({ path: "$.total", value: edit.text })
  const add = { ...edit, path: "$", adding: "object", into: reading }
  expect(jsonTreeWrite(add, reading)).toBeUndefined()
  expect(jsonTreeWrite({ ...add, key: "a.b" }, reading)).toEqual({
    path: '$["a.b"]',
    value: edit.text,
  })
})

test("a nested save leaves the root draft tied to its first reading, even after more typing", () => {
  const saved = savedJsonText([nested, root], nested, "2")
  expect(saved).toEqual([root])
  const next = { ...root, original: '{"a":1,"b":2}', value: '{"a":3,"b":1}' }
  const [later] = editJsonText(saved, next, false)
  expect(later.original).toBe(root.original)
  expect(later.value).toBe(next.value)
  expect(editJsonText([later], { ...next, value: next.original }, false)).toEqual([])
})

test("typing during a write continues from the acknowledged text at that path alone", () => {
  const other = { ...nested, key: "4:profile" }
  const edits = editJsonText([nested, root, other], { ...nested, value: nested.original }, true)
  const after = savedJsonText(edits, nested, nested.value)
  expect(after).toEqual([{ ...nested, value: "1", original: "2" }, root, other])
  expect(savedJsonText([], nested, "2")).toEqual([])
})

test("the latest twelve edits keep their own readings, with no duplicate for a reopened path", () => {
  let held = []
  for (let n = 0; n < 13; n++) {
    held = editJsonText(held, { ...nested, path: `$[${n}]` }, false)
  }
  const updated = editJsonText(held, { ...nested, path: "$[4]", original: "3" }, false)
  expect(updated).toHaveLength(12)
  expect(updated[0]).toEqual({ ...nested, path: "$[4]" })
  expect(new Set(updated.map((one) => one.path)).size).toBe(12)
  expect(updated.some((one) => one.path === "$[0]")).toBe(false)
})
