import { isValidElement, type ReactElement, type ReactNode } from "react"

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
 * The runs of words a node shows, split where an element starts or ends, so
 * words drawn apart ("caddy" and its PID in a span of its own) are compared
 * apart, and words drawn together ("45%") together. `read` says what a
 * component shows where its caller knows: its children, `null` for nothing,
 * or `undefined` for words that cannot be known. Undefined where any are not.
 */
export function shownRuns(
  node: ReactNode,
  read?: (element: ReactElement) => ReactNode | undefined,
): string[] | undefined {
  const runs: string[] = []
  let run = ""
  const close = () => {
    if (run.trim() !== "") runs.push(run)
    run = ""
  }
  const walk = (part: ReactNode): boolean => {
    if (part === null || part === undefined || typeof part === "boolean") return true
    if (typeof part === "string" || typeof part === "number") {
      run += String(part)
      return true
    }
    if (Array.isArray(part)) return part.every((child) => walk(child as ReactNode))
    if (!isValidElement(part)) return false
    // A fragment draws its children where it stands, so it does not part them.
    if (typeof part.type === "symbol") {
      return walk((part.props as { children?: ReactNode }).children)
    }
    const host = typeof part.type === "string"
    const inner = host ? (part.props as { children?: ReactNode }).children : read?.(part)
    if (inner === undefined && !host) return false
    close()
    const known = walk(inner)
    close()
    return known
  }
  if (!walk(node)) return undefined
  close()
  return runs
}

// Words joined by a character no word holds, so a run is found by one search
// of the name rather than by comparing it at every word: a 2,000-character
// log pattern under a name that repeats a word is not compared word by word
// at every one of its starts, row after row, render after render.
const JOIN = "\u0001"

/**
 * Whether an accessible name says every word a node shows, so the node may be
 * hidden from a screen reader that would otherwise hear them twice: each run
 * of words the node draws together (`shownRuns`) as whole words together in
 * the name, and the runs in the order shown. Words that cannot be known, signs
 * the name drops ("45%" under "45 MB"), or a node of symbols alone ("—", "✓")
 * keep the node readable: hiding them would take from a screen reader what
 * the screen still shows.
 */
export function nameSays(
  name: string | undefined,
  node: ReactNode,
  read?: (element: ReactElement) => ReactNode | undefined,
): boolean {
  if (!name) return false
  const runs = shownRuns(node, read)
  if (runs === undefined) return false
  const said = `${JOIN}${tokens(name).join(JOIN)}${JOIN}`
  let from = 0
  let words = 0
  for (const run of runs) {
    const shown = tokens(run)
    // Punctuation between words ("caddy, 3301") is set aside as it is within
    // a run; only a node that shows symbols and nothing else keeps them.
    if (shown.length === 0) continue
    words += shown.length
    const at = said.indexOf(`${JOIN}${shown.join(JOIN)}${JOIN}`, from)
    if (at < 0) return false
    // The next run starts on this one's closing mark, after its last word.
    from = at + shown.join(JOIN).length + JOIN.length
  }
  return words > 0 || runs.length === 0
}
