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
  while (index < prose.length) {
    const ch = prose[index]
    if (ch === "\\") {
      index += 2
      continue
    }
    if (ch === "`") {
      index = codeSpanEnd(prose, index)
      continue
    }
    if (ch === "!" || ch === "[" || ch === "<") {
      const made = at(prose, index)
      if (made) {
        out.push(prose.slice(copied, index), made[0])
        index += made[1]
        copied = index
        continue
      }
    }
    index++
  }
  out.push(prose.slice(copied))
  return out.join("")
}

/**
 * Where reading goes on after the run of backticks at `start`. The renderer
 * tries the whole run, and while nothing closes it reads one backtick as a
 * word and tries the rest; so the span that opens is the longest tail of the
 * run that a later run as long or longer closes, within the paragraph and
 * `SPAN_REACH`. Worked out in one look along the reach that stops at the
 * first run long enough, so a run is never tried once per backtick and a
 * span is read once.
 */
function codeSpanEnd(prose: string, start: number): number {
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
    } else if (prose[index] === "\n" && prose[index + 1] === "\n") {
      // A blank line ends the paragraph a span is read in.
      break
    } else index++
  }
  const ticks = Math.min(length, longest)
  if (ticks === 0) return run
  return prose.indexOf("`".repeat(ticks), run) + ticks
}

/**
 * `rewrite` applied to the prose only: a fenced block passes through as it
 * was written.
 */
function outsideFences(source: string, rewrite: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence = ""
  const flush = () => {
    if (prose.length === 0) return
    out.push(rewrite(prose.join("\n")))
    prose = []
  }
  for (const line of source.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      out.push(line)
      if (line.trimStart().startsWith(fence)) fence = ""
    } else if (marker) {
      flush()
      out.push(line)
      fence = marker
    } else {
      prose.push(line)
    }
  }
  flush()
  return out.join("\n")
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
