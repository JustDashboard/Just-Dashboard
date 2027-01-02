import { parseJsonDoc, printJsonDoc, type BareJsonNode } from "@/components/database/kit/json-doc"
import { jsonPath } from "@/components/database/kit/values"

/** A path's original reading and the text being edited, both held only in this tab. */
export type TextDraft = { key: string; path: string; original: string; value: string }

/** A tree action belongs to the exact document the row was drawn from. */
export type TreeDraft = {
  reading: BareJsonNode
  path: string
  adding?: "object" | "array"
  key: string
  text: string
  into?: BareJsonNode
}

/** Only the input can carry over when the reader reopens a failed edit.
 * The array to replace must always come from the row they just chose. */
export function reopenJsonEdit(
  reading: BareJsonNode,
  row: Omit<TreeDraft, "reading">,
  previous: TreeDraft,
): TreeDraft | undefined {
  if (
    row.path !== previous.path ||
    row.adding !== previous.adding ||
    printJsonDoc(reading) !== printJsonDoc(previous.reading)
  ) {
    return
  }
  return { ...row, reading, key: previous.key, text: previous.text }
}

export function jsonTreeWrite(draft: TreeDraft, reading: BareJsonNode | undefined) {
  if (!reading || draft.reading !== reading) return
  const typed = parseJsonDoc(draft.text)
  if (!typed) return
  const { path, into } = draft
  if (draft.adding === "array") {
    // RedisJSON has no "set past the end": append by replacing the array.
    if (into?.kind !== "array") return
    return { path, value: printJsonDoc({ kind: "array", items: [...into.items, typed] }) }
  }
  if (draft.adding === "object") {
    if (into?.kind !== "object" || !draft.key) return
    return { path: `${path}${jsonPath([draft.key]).slice(1)}`, value: draft.text }
  }
  return { path, value: draft.text }
}

const samePath = (a: TextDraft, b: TextDraft) => a.key === b.key && a.path === b.path

/** Typing after a different reading must not silently accept it as the draft's starting point. */
export function editJsonText(held: readonly TextDraft[], edit: TextDraft, writing: boolean) {
  const previous = held.find((entry) => samePath(entry, edit))
  const rest = held.filter((entry) => entry !== previous)
  // During a save even the old server value can be a new edit.
  if (!writing && edit.value === edit.original) return rest
  const original = previous && previous.value !== edit.original ? previous.original : edit.original
  return [{ ...edit, original }, ...rest.slice(0, 11)]
}

/**
 * Clear only the submitted draft. Later typing at that exact path continues
 * from the acknowledged text. A parent or child still needs its own review.
 */
export function savedJsonText(held: readonly TextDraft[], sent: TextDraft, stored: string) {
  return held
    .filter((entry) => entry !== sent)
    .map((entry) =>
      samePath(entry, sent) && entry.original === sent.original
        ? { ...entry, original: stored }
        : entry,
    )
}
