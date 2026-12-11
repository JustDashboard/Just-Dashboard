import type { RepoLanguage } from "@/lib/git-languages"
import type { GitHubLanguages, GitHubRun } from "@/lib/github-types"
import { runState, type RunTone } from "@/components/github/repo/model"
import type { GitRepo } from "@/lib/types"

/**
 * A README's references made whole, so the page can draw it the way GitHub
 * does without reading anything from the repository itself.
 *
 * A README points at files beside it (`docs/setup.md`, `./screenshot.png`)
 * by paths that mean something only on GitHub, against the README's own
 * folder at the branch it was read at. The Markdown renderer here follows no
 * relative reference (`lib/markdown.ts`), so each is rewritten before it is
 * parsed: a picture to GitHub's `raw` address, which the dashboard's forge
 * media reader fetches for the page, and a link to GitHub's `blob` page. A
 * reference that already has a scheme, a fragment and anything that is not a
 * plain path are left as they were written.
 *
 * The HTML a README is often laid out in counts too (a centred
 * `<img src="docs/logo.png">`, an `<a href="CONTRIBUTING.md">`), since the
 * renderer reads those tags into the pictures and links they mean. A badge
 * that is a picture inside a link (`[![CI](ci.svg)](ci.md)`) has its picture
 * made a `raw` address and its link a `blob` one, never the other way. Code
 * is what the author typed and is left as it is, as the renderer leaves it:
 * a fenced block, and a backticked span read as the renderer reads one, left
 * to right, so a link whose words are code (`` [`make`](docs/make.md) ``) is
 * still a link, and a link written inside a span stays the span's words.
 *
 * Read in one pass from left to right; every pattern is bounded and tried
 * only where a reference can start (`[`, `!`, `<`), so a README of half a
 * megabyte of brackets or backticks is read once, not once per bracket.
 */
export function absoluteReadme(
  source: string,
  fullName: string,
  ref: string,
  readmePath = "README.md",
): string {
  const base = `https://github.com/${fullName}`
  const folder = readmePath.includes("/") ? readmePath.slice(0, readmePath.lastIndexOf("/")) : ""
  const resolve = (path: string): string | undefined => {
    if (!path || path.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(path)) return undefined
    if (/^[\\/]{2}/.test(path) || /[\s\u0000-\u001f\u007f\\]/.test(path)) return undefined
    const [plain, rest = ""] = splitSuffix(path)
    const parts = plain.startsWith("/") ? [] : folder ? folder.split("/") : []
    for (const written of plain.split("/")) {
      // A name written escaped (`My%20Notes.md`, as a link must spell a
      // space) is escaped once, not twice.
      const part = unescaped(written)
      if (!part || part === ".") continue
      if (part === "..") {
        if (parts.length === 0) return undefined
        parts.pop()
      } else parts.push(part)
    }
    if (parts.length === 0) return undefined
    return `${parts.map(encodeURIComponent).join("/")}${rest}`
  }
  const branch = encodeURIComponent(ref)
  const whole = (kind: "raw" | "blob", target: string): string | undefined => {
    const path = resolve(target)
    return path ? `${base}/${kind}/${branch}/${path}` : undefined
  }
  // The reference starting at `at`, made whole: what replaces it and how
  // long it was, or nothing when none starts there.
  const at = (prose: string, start: number): [string, number] | undefined => {
    const ch = prose[start]
    if (ch === "!") {
      const match = exec(README_IMAGE, prose, start)
      if (!match) return undefined
      const [all, text, target, title] = match
      const to = whole("raw", target)
      return [to ? `![${text}](${to}${title})` : all, all.length]
    }
    if (ch === "[") {
      // After a `!` it is a picture's, which the `!` was tried as.
      const match = prose[start - 1] === "!" ? null : exec(README_LINK, prose, start)
      if (!match) return undefined
      const [all, text, target, title] = match
      const to = whole("blob", target)
      // Its words are read too: a badge's picture is made whole even where
      // the link around it is already an address.
      const words = rewriteProse(text, at)
      return [`[${words}]${to ? `(${to}${title})` : all.slice(text.length + 2)}`, all.length]
    }
    if (ch === "<") {
      const match = exec(README_TAG, prose, start)
      if (!match) return undefined
      const [all, head, tag, attr, quote, target] = match
      const kind = tag.toLowerCase() === "a" && attr.toLowerCase() === "href" ? "blob" : "raw"
      const to = whole(kind, target)
      return [to ? `${head}${quote}${to}${quote}` : all, all.length]
    }
    return undefined
  }
  return outsideFences(source, (prose) => rewriteProse(prose, at))
}

/** `decodeURIComponent`, or the words as written where they are not a valid escape. */
function unescaped(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** `pattern` matched at `start` and nowhere else. */
function exec(pattern: RegExp, text: string, start: number): RegExpExecArray | null {
  pattern.lastIndex = start
  return pattern.exec(text)
}

// What a reference's parts may hold: bounded, and never a bracket, so a scan
// from one `[` stops at the next. An address may hold one level of
// parentheses, as the renderer reads it (a Wikipedia link ends in one).
const REF_TEXT = String.raw`(?:[^\[\]\\]|\\.){0,1000}`
const REF_ADDRESS = String.raw`[^()\s<>]{1,2000}(?:\([^()\s<>]{0,200}\)[^()\s<>]{0,200})?`
const REF_TARGET = String.raw`\(\s{0,20}<?(${REF_ADDRESS})>?((?:\s{1,20}"[^"\n]{0,1000}")?)\s{0,20}\)`

/** `![alt](path "title")`. */
const README_IMAGE = new RegExp(String.raw`!\[(${REF_TEXT})\]${REF_TARGET}`, "y")

/**
 * `[text](path)`, its text holding at most a picture (a badge). Not tried
 * after a `!` (`at`), and an escaped bracket is passed over before it is
 * tried (`rewriteProse`): a look behind in the pattern would keep the engine
 * from compiling it, and read it ten times slower.
 */
const README_LINK = new RegExp(
  String.raw`\[((?:[^\[\]\\]|\\.|!\[${REF_TEXT}\]\([^()\s]{0,2000}\)){0,1000})\]${REF_TARGET}`,
  "y",
)

/** `<img src="…">`, `<video src="…">`, `<source src="…">` and `<a href="…">`, as one tag. */
const README_TAG =
  /(<(img|video|source|a)\b[^<>]{0,2000}?\s(src|href)\s{0,20}=\s{0,20})(["'])([^"'<>\s]{1,2000})\4/iy

/** How far a backticked span is looked for before its backticks are read as words. */
const SPAN_REACH = 2000

/**
 * A line the renderer starts a block with (`startsBlock` in `lib/markdown.ts`:
 * a fence, a heading, a rule, a quote, a list item, a fold), tried where a
 * line begins. Only its start is read, each part bounded, so trying it at
 * every line a span is looked across costs the same whatever the line holds.
 */
const BLOCK_START =
  / {0,3}(?:`{3}|~{3}|#{1,6}[^\S\n]|>|[-*+][^\S\n]|\d{1,9}[.)][^\S\n]|([-*_])(?:[^\S\n]{0,10}\1){2,100}[^\S\n]{0,100}(?:\n|$))|[^\S\n]{0,100}<(?:\/?details(?: open)?>|summary>)/y

/** A heading's line, which the renderer reads as words of its own. */
const HEADING_START = / {0,3}#{1,6}[^\S\n]/y

/** A quote's mark, which the renderer takes off once per level (`QUOTE` in `lib/markdown.ts`). */
const QUOTE_MARK = / {0,3}> ?/y

/**
 * The prose with each reference `at` finds made whole, read from left to
 * right as the renderer reads it (`parseInline`): a backslash keeps the
 * character after it, and a run of backticks opens a span that the same run
 * closes, which passes through as it was written (`codeSpanEnd`).
 */
function rewriteProse(
  prose: string,
  at: (prose: string, start: number) => [string, number] | undefined,
): string {
  const out: string[] = []
  let copied = 0
  let index = 0
  // Where the line being read begins, how many quote marks it is under and
  // whether its words are a heading's, so a span opened in a heading ends
  // with it and one in a quote goes on only under as many marks. Each jump is
  // looked back along once, so this stays one pass.
  let line = 0
  let words: { line: number; quotes: number; heading: boolean } = {
    line: -1,
    quotes: 0,
    heading: false,
  }
  const jump = (to: number) => {
    for (let back = Math.min(to, prose.length) - 1; back >= index; back--) {
      if (prose[back] === "\n") {
        line = back + 1
        break
      }
    }
    index = to
  }
  while (index < prose.length) {
    const ch = prose[index]
    if (ch === "\\") {
      jump(index + 2)
      continue
    }
    if (ch === "`") {
      if (words.line !== line) {
        let quotes = 0
        let from = line
        while (sticky(QUOTE_MARK, prose, from)) {
          from = QUOTE_MARK.lastIndex
          quotes++
        }
        words = { line, quotes, heading: sticky(HEADING_START, prose, from) }
      }
      jump(codeSpanEnd(prose, index, words.heading, words.quotes))
      continue
    }
    if (ch === "!" || ch === "[" || ch === "<") {
      const made = at(prose, index)
      if (made) {
        out.push(prose.slice(copied, index), made[0])
        jump(index + made[1])
        copied = index
        continue
      }
    }
    if (ch === "\n") line = index + 1
    index++
  }
  out.push(prose.slice(copied))
  return out.join("")
}

/** Whether `pattern` matches at `start`. */
function sticky(pattern: RegExp, text: string, start: number): boolean {
  pattern.lastIndex = start
  return pattern.test(text)
}

/**
 * Where reading goes on after the run of backticks at `start`. The renderer
 * tries the whole run, and while nothing closes it reads one backtick as a
 * word and tries the rest; so the span that opens is the longest tail of the
 * run that a later run as long or longer closes, within `SPAN_REACH` and the
 * words the renderer reads as one: a paragraph, a list item, a heading's line
 * (`heading`). A blank line (spaces and a carriage return are blank too, as
 * a README written on Windows ends its lines) or a line that starts a block
 * ends them, so a stray backtick in one item, a heading or a paragraph never
 * swallows the links of the next. Under `quotes` quote marks the words go on
 * only on a line under as many, read after its marks as the renderer reads
 * a quote's body. Worked out in one look along the reach that stops at the
 * first run long enough, so a run is never tried once per backtick and a
 * span is read once.
 */
function codeSpanEnd(prose: string, start: number, heading = false, quotes = 0): number {
  let run = start
  while (prose[run] === "`") run++
  const length = run - start
  const limit = Math.min(prose.length, run + SPAN_REACH)
  let longest = 0
  for (let index = run; index < limit && longest < length;) {
    if (prose[index] === "`") {
      let end = index
      while (end < limit && prose[end] === "`") end++
      longest = Math.max(longest, end - index)
      index = end
    } else if (prose[index] === "\n") {
      if (heading) break
      let from = index + 1
      let marks = 0
      while (marks < quotes && from < limit && sticky(QUOTE_MARK, prose, from)) {
        from = QUOTE_MARK.lastIndex
        marks++
      }
      if (marks < quotes) break
      let next = from
      while (next < limit && (prose[next] === " " || prose[next] === "\t" || prose[next] === "\r"))
        next++
      if (next >= limit || prose[next] === "\n" || sticky(BLOCK_START, prose, from)) break
      index = from
    } else index++
  }
  const ticks = Math.min(length, longest)
  if (ticks === 0) return run
  return prose.indexOf("`".repeat(ticks), run) + ticks
}

/**
 * A table's rule under its head, the lines the renderer reads as one
 * (`lib/markdown.ts`), written so no two runs of spaces stand side by side:
 * the renderer's `\s*\|?\s*` tries every split of a long run of spaces, and a
 * README line of them took seconds here.
 */
const TABLE_RULE = /^\s*(?:\|\s*)?:?-+:?\s*(?:\|\s*:?-+:?\s*)*(?:\|\s*)?$/

/**
 * `rewrite` applied to the prose only: a fenced block passes through as it
 * was written. A table's row is read a cell at a time, as the renderer reads
 * each cell as words of its own, so a stray backtick in one cell never takes
 * the link in the next. A table starts where a block may (after a blank
 * line or a heading), at a line with a `|` over the table's rule.
 */
function outsideFences(source: string, rewrite: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence = ""
  // Whether a block may start on the next line, and whether this one is a
  // table's row.
  let opens = true
  let table = false
  const flush = () => {
    if (prose.length === 0) return
    out.push(rewrite(prose.join("\n")))
    prose = []
  }
  const lines = source.split("\n")
  lines.forEach((line, at) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      out.push(line)
      if (line.trimStart().startsWith(fence)) fence = ""
      opens = !fence
      table = false
      return
    }
    if (marker) {
      flush()
      out.push(line)
      fence = marker
      table = false
      return
    }
    table = line.includes("|") && (table || (opens && TABLE_RULE.test(lines[at + 1] ?? "")))
    opens = table || !line.trim() || sticky(HEADING_START, line, 0)
    if (table) {
      flush()
      out.push(cellsOf(line).map(rewrite).join("|"))
    } else {
      prose.push(line)
    }
  })
  flush()
  return out.join("\n")
}

/** A table's row cut at each `|` not escaped, as the renderer cuts it into cells. */
function cellsOf(row: string): string[] {
  const cells: string[] = []
  let from = 0
  for (let index = 0; index < row.length; index++) {
    if (row[index] === "\\") index++
    else if (row[index] === "|") {
      cells.push(row.slice(from, index))
      from = index + 1
    }
  }
  cells.push(row.slice(from))
  return cells
}

function splitSuffix(path: string): [string, string] {
  const at = path.search(/[?#]/)
  return at < 0 ? [path, ""] : [path.slice(0, at), path.slice(at)]
}

/**
 * GitHub's bytes per language as shares of the whole, largest first, for the
 * language bar Local Git draws a checkout with. A language under a tenth of a
 * per cent is left to the bar's "other" rest.
 */
export function languageShares(answer: GitHubLanguages | undefined): RepoLanguage[] {
  const languages = answer?.languages ?? []
  const total = languages.reduce((sum, language) => sum + language.bytes, 0)
  if (total <= 0) return []
  return languages
    .map((language) => ({ name: language.name, share: language.bytes / total }))
    .filter((language) => language.share >= 0.001)
    .sort((a, b) => b.share - a.share)
}

/** How much a run's tone weighs when a commit's runs are said as one word. */
const CHECK_WEIGHT: Record<RunTone, number> = {
  danger: 4,
  warning: 3,
  notice: 2,
  success: 1,
  neutral: 0,
}

/**
 * How a commit's checks stand, as GitHub marks a commit in its history: the
 * latest run of each workflow at that commit (runs come newest first), and
 * the one word they say together, the worst of them (and its run, whose
 * workflow the mark opens in Actions). A failed run outweighs
 * one still running, which outweighs a success; a skipped or cancelled run
 * says something only when nothing else ran. Undefined when no run was made
 * at that commit, which is drawn as nothing.
 */
export function commitChecks(
  runs: GitHubRun[],
  sha: string,
): { word: string; tone: RunTone; run: GitHubRun; runs: GitHubRun[]; says: string } | undefined {
  const seen = new Set<number>()
  const latest: GitHubRun[] = []
  for (const run of runs) {
    if (run.sha !== sha || seen.has(run.workflowId)) continue
    seen.add(run.workflowId)
    latest.push(run)
  }
  if (latest.length === 0) return undefined
  let worst = latest[0]
  for (const run of latest.slice(1)) {
    if (CHECK_WEIGHT[runState(run).tone] > CHECK_WEIGHT[runState(worst).tone]) worst = run
  }
  const { word, tone } = runState(worst)
  const says = latest.map((run) => `${run.name} ${runState(run).word}`).join(" · ")
  return { word, tone, run: worst, runs: latest, says }
}

/**
 * The one checkout the Overview names, and how many others there are: a
 * checkout that is not a worktree before any worktree (`localCheckoutsOf`
 * orders them so). One row whatever the server holds, so the section is one
 * height before Local Git answers and after; the rest are in Local Git, one
 * press away.
 */
export function overviewCheckout(checkouts: GitRepo[]): {
  shown?: GitRepo
  others: number
} {
  const shown = checkouts.find((checkout) => !checkout.worktree) ?? checkouts[0]
  return { shown, others: Math.max(0, checkouts.length - 1) }
}
