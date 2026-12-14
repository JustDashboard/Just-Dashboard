import { isValidElement, type ReactNode } from "react"

/**
 * The words a node shows, where they can be read without drawing it: text,
 * numbers, and the children of host elements and fragments. A component
 * (`<StatusCode>`, `<PatternText>`) draws words of its own that are not known
 * until it runs, so a node holding one has no known words and is `undefined`.
 */
export function shownWords(node: ReactNode): string | undefined {
  if (node === null || node === undefined || typeof node === "boolean") return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) {
    let words = ""
    for (const child of node) {
      const part = shownWords(child as ReactNode)
      if (part === undefined) return undefined
      words += part
    }
    return words
  }
  if (isValidElement(node)) {
    if (typeof node.type !== "string" && typeof node.type !== "symbol") return undefined
    return shownWords((node.props as { children?: ReactNode }).children)
  }
  return undefined
}

// As axe compares them: case, punctuation and spacing aside.
const plain = (words: string) =>
  words
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

/**
 * Whether an accessible name says every word a node shows, so the node may be
 * hidden from a screen reader that would otherwise hear them twice. Words that
 * cannot be known, or that the name leaves out, keep the node readable: hiding
 * them would take from a screen reader what the screen still shows.
 */
export function nameSays(name: string | undefined, node: ReactNode): boolean {
  if (!name) return false
  const words = shownWords(node)
  if (words === undefined) return false
  const shown = plain(words)
  return shown === "" || ` ${plain(name)} `.includes(` ${shown} `)
}
