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
 * made a `raw` address before its link is read, so it is never mistaken for
 * the link. Fenced code and backticked spans are what the author typed and
 * are left as they are, as the renderer leaves them.
 *
 * Every pattern is bounded and none can look back past a `[`, a `<` or the
 * end of a line, so a README of half a megabyte of brackets is read once, not
 * once per bracket.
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
    for (const part of plain.split("/")) {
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
  return outsideCode(source, (prose) =>
    prose
      .replace(README_IMAGE, (all, text: string, target: string, title: string) => {
        const to = whole("raw", target)
        return to ? `![${text}](${to}${title})` : all
      })
      .replace(README_LINK, (all, text: string, target: string, title: string) => {
        const to = whole("blob", target)
        return to ? `[${text}](${to}${title})` : all
      })
      .replace(
        README_TAG,
        (all, head: string, tag: string, attr: string, quote: string, target) => {
          const kind = tag.toLowerCase() === "a" && attr.toLowerCase() === "href" ? "blob" : "raw"
          const to = whole(kind, target)
          return to ? `${head}${quote}${to}${quote}` : all
        },
      ),
  )
}

// What a reference's parts may hold: bounded, and never a bracket, so a scan
// from one `[` stops at the next.
const REF_TEXT = String.raw`(?:[^\[\]\\]|\\.){0,1000}`
const REF_TARGET = String.raw`\(\s{0,20}<?([^()\s<>]{1,2000})>?((?:\s{1,20}"[^"\n]{0,1000}")?)\s{0,20}\)`

/** `![alt](path "title")`. */
const README_IMAGE = new RegExp(String.raw`!\[(${REF_TEXT})\]${REF_TARGET}`, "g")

/**
 * `[text](path)`, not a picture (`!` before it) nor an escaped bracket, its
 * text holding at most a picture already made whole (a badge).
 */
const README_LINK = new RegExp(
  String.raw`(?<![!\\])\[((?:[^\[\]\\]|\\.|!\[${REF_TEXT}\]\([^()\s]{0,2000}\)){0,1000})\]${REF_TARGET}`,
  "g",
)

/** `<img src="…">`, `<video src="…">`, `<source src="…">` and `<a href="…">`, as one tag. */
const README_TAG =
  /(<(img|video|source|a)\b[^<>]{0,2000}?\s(src|href)\s{0,20}=\s{0,20})(["'])([^"'<>\s]{1,2000})\4/gi

/**
 * `rewrite` applied to the prose only: a fenced block, and a backticked span
 * in a line, pass through as they were written.
 */
function outsideCode(source: string, rewrite: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence = ""
  const flush = () => {
    if (prose.length === 0) return
    out.push(
      prose
        .join("\n")
        .split(/(`[^`\n]*`)/)
        .map((part, index) => (index % 2 ? part : rewrite(part)))
        .join(""),
    )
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
