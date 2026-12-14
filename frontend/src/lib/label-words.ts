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

/**
 * The words of a text as a screen reader would need them, in order: runs of
 * letters (with their marks) and digits, a number with its decimal or time
 * separators kept whole ("1.5", "10:30", "198.51.100.4"), and the signs that
 * change what a figure says ("45%", "×3", "-12", "$5", "≥ 2s", "/api"). Other
 * punctuation and case are set aside, as axe sets them aside. Stricter than
 * axe on purpose: a false "says" hides words the screen shows, where a false
 * "does not say" only reads them twice.
 */
const WORD = /\p{N}+(?:[.,:]\p{N}+)*|[\p{L}\p{M}\p{N}]+|[%‰×+±−$€£¥°<>≤≥≠=#@~/]|-(?=\p{N})/gu

function tokens(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().match(WORD) ?? []
}

/**
 * Whether an accessible name says every word a node shows, in the order shown,
 * as whole words, so the node may be hidden from a screen reader that would
 * otherwise hear them twice. Words that cannot be known, signs the name drops
 * ("45%" under "45 MB"), or a node of symbols alone ("—", "✓") keep the node
 * readable: hiding them would take from a screen reader what the screen still
 * shows.
 */
export function nameSays(name: string | undefined, node: ReactNode): boolean {
  if (!name) return false
  const words = shownWords(node)
  if (words === undefined) return false
  if (words.trim() === "") return true
  const shown = tokens(words)
  if (shown.length === 0) return false
  const said = tokens(name)
  for (let start = 0; start + shown.length <= said.length; start++) {
    if (shown.every((word, i) => said[start + i] === word)) return true
  }
  return false
}
