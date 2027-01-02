import { describe, expect, test } from "bun:test"
import { editFileDraft, settleFileDraft, settleFileRead, updateFileDraft } from "./file-drafts"

const original = { content: "opened", revision: "first" }
const saved = { content: "sent", revision: "second" }
const write = Promise.resolve(saved)
const pending = { content: saved.content, original, saving: write }

describe("Git file drafts", () => {
  test("review keeps the requested edit against the new revision until it matches disk", () => {
    const requested = { content: "mine", original }
    expect(settleFileRead(requested, requested, saved, false)).toEqual({
      content: "mine",
      original: saved,
      reviewing: true,
    })
    expect(settleFileRead(requested, requested, saved, true)).toBeUndefined()
    const same = { content: saved.content, original }
    expect(settleFileRead(same, same, saved, false)).toBeUndefined()
  })

  test("late reviews and discards cannot replace edits, pending saves or a cleared draft", () => {
    const requested = { content: saved.content, original }
    for (const discard of [true, false]) {
      for (const current of [
        undefined,
        { ...requested },
        { content: "later", original },
        pending,
      ]) {
        expect(settleFileRead(current, requested, saved, discard)).toBe(current)
        expect(settleFileRead(current, requested, original, discard)).toBe(current)
      }
      expect(settleFileRead(pending, pending, saved, discard)).toBe(pending)
    }
  })

  test("a save only removes the submitted file and contents", () => {
    const other = { content: "other edit", original }
    const drafts = { a: pending, b: other }
    const next = updateFileDraft(drafts, "a", (draft) => settleFileDraft(draft, write, saved))
    expect(next).toEqual({ b: other })
    expect(drafts.a).toBe(pending)
  })

  test("edits and undo while saving follow the acknowledged revision", () => {
    for (const content of ["changed again", original.content, ""]) {
      const edited = editFileDraft(pending, original, content)
      expect(edited.saving).toBe(write)
      const next = settleFileDraft(edited, write, saved)
      expect(next.content).toBe(content)
      expect(next.original).toBe(saved)
      expect(next.saving).toBeUndefined()
    }
  })

  test("a refused save keeps the draft on its original revision", () => {
    const edited = editFileDraft(pending, original, "more")
    const next = settleFileDraft(edited, write)
    expect(next.content).toBe("more")
    expect(next.original).toBe(original)
    expect(next.saving).toBeUndefined()
    expect(
      settleFileDraft(editFileDraft(pending, original, original.content), write),
    ).toBeUndefined()
  })

  test("a late response cannot clear or resurrect an unrelated draft of the same text", () => {
    const replacement = { ...pending, saving: Promise.resolve(saved) }
    expect(settleFileDraft(replacement, write, saved)).toBe(replacement)
    expect(settleFileDraft(undefined, write, saved)).toBeUndefined()
  })
})
