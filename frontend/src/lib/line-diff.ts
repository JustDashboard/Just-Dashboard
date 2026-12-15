import type { DiffLine } from "@/lib/types"

/**
 * Two versions of a text as the lines that changed between them, for every
 * area that compares a file with the one it replaces: a stack's compose file,
 * a drift repair's owned file. Docker kept the helpers beside its stack views
 * and Network's drift review imported them from there.
 *
 * Pure, so the reading is tested apart from the views that draw it.
 */

const CONTEXT = 3

/** The most cells the line table may hold: 4M, 16 MiB of ints. */
const TABLE_CELLS = 4 << 20

/**
 * The section a line sits under, kept while the lines are walked: a compose
 * file's service, for instance. Given the section so far and the next line,
 * it answers the section from that line on.
 */
export type SectionOf = (current: string, line: string) => string

/** Marks a last line that has no newline after it; no line split on newlines can hold one. */
const UNTERMINATED = "\n"

/**
 * A text's lines exactly as a file holds them: an empty file is none, the
 * newline that ends the last line is not one more, and a last line without
 * that newline is told apart from the same line with it.
 */
function exactLines(text: string): string[] {
  if (text === "") return []
  const lines = text.split("\n")
  if (lines[lines.length - 1] === "") lines.pop()
  else lines[lines.length - 1] += UNTERMINATED
  return lines
}

/** A text's lines for reading: whitespace at its end is not a change worth a line. */
function readingLines(text: string): string[] {
  return text.replace(/\s+$/, "").split("\n")
}

/**
 * The lines that changed between `before` and `after`, with three unchanged
 * lines around each change and a gap where more were left out — the shape the
 * server's preview diff has, so the same view draws both. With `sectionOf`
 * every line carries the section it sits under; a removed line names its own
 * section without moving the running one, since the file after it has no
 * such line.
 *
 * By default whitespace at the end of either text is no change, which suits a
 * compose file read for what it declares. `exact` compares what will be
 * written byte for byte, for a change shown as the one to review before it is
 * applied: an absent or empty file is no lines, so a new file is only added
 * lines, and a trailing space or a final newline is a change like any other.
 */
export function lineDiff(
  before: string,
  after: string,
  { sectionOf, exact = false }: { sectionOf?: SectionOf; exact?: boolean } = {},
): DiffLine[] {
  const split = exact ? exactLines : readingLines
  const left = split(before)
  const right = split(after)
  const n = left.length
  const m = right.length
  // The table is quadratic, and the File view diffs the draft on every
  // keystroke: the lines both versions share at the head and the foot are
  // matched first, so an edit of a few lines tables a few lines, and a middle
  // past TABLE_CELLS is said as removed then added rather than tabled.
  let head = 0
  while (head < n && head < m && left[head] === right[head]) head++
  let foot = 0
  while (foot < n - head && foot < m - head && left[n - 1 - foot] === right[m - 1 - foot]) foot++
  const a = left.slice(head, n - foot)
  const b = right.slice(head, m - foot)
  // The longest common subsequence from each pair of positions to the end.
  const lcs =
    a.length * b.length <= TABLE_CELLS
      ? Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1))
      : undefined
  if (lcs) {
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
      }
    }
  }
  const track = sectionOf ?? (() => "")
  const line = (kind: DiffLine["kind"], raw: string, section: string): DiffLine => {
    const noNewline = raw.endsWith(UNTERMINATED)
    const text = noNewline ? raw.slice(0, -1) : raw
    const entry: DiffLine = sectionOf ? { kind, text, section } : { kind, text }
    if (noNewline) entry.noNewline = true
    return entry
  }
  const lines: DiffLine[] = []
  let section = ""
  const same = (raw: string) => {
    section = track(section, raw)
    lines.push(line("same", raw, section))
  }
  const added = (raw: string) => {
    section = track(section, raw)
    lines.push(line("added", raw, section))
  }
  for (let k = 0; k < head; k++) same(left[k])
  let i = 0
  let j = 0
  while (lcs && i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      same(a[i])
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      lines.push(line("removed", a[i], track(section, a[i])))
      i++
    } else {
      added(b[j])
      j++
    }
  }
  for (; i < a.length; i++) lines.push(line("removed", a[i], track(section, a[i])))
  for (; j < b.length; j++) added(b[j])
  for (let k = n - foot; k < n; k++) same(left[k])

  const keep = lines.map(() => false)
  lines.forEach((entry, k) => {
    if (entry.kind === "same") return
    for (let c = Math.max(0, k - CONTEXT); c <= Math.min(lines.length - 1, k + CONTEXT); c++) {
      keep[c] = true
    }
  })
  const out: DiffLine[] = []
  let gap = false
  lines.forEach((entry, k) => {
    if (!keep[k]) {
      gap = out.length > 0
      return
    }
    if (gap) out.push({ kind: "gap", text: "…" })
    gap = false
    out.push(entry)
  })
  return out
}

/** How many lines a diff adds and removes. */
export function diffCounts(lines: DiffLine[]) {
  return {
    added: lines.filter((l) => l.kind === "added").length,
    removed: lines.filter((l) => l.kind === "removed").length,
  }
}

/**
 * The lines as a unified diff's body (`+`, `-` and a space before each), so
 * `DiffView` (`components/diff-view.tsx`) draws them the way it draws
 * every other diff. A gap is a context line holding the ellipsis, and a last
 * line with no newline after it is followed by git's note saying so.
 */
export function unifiedBody(lines: DiffLine[]): string {
  return lines
    .flatMap((l) => {
      const text = (l.kind === "added" ? "+" : l.kind === "removed" ? "-" : " ") + l.text
      return l.noNewline ? [text, "\\ No newline at end of file"] : [text]
    })
    .join("\n")
}
