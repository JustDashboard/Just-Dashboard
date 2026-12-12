import type { RepoLanguage } from "@/lib/git-languages"
import type { GitHubLanguages, GitHubRun } from "@/lib/github-types"
import { runState, type RunTone } from "@/components/github/repo/model"
import type { MarkdownResolve } from "@/lib/markdown"
import type { GitRepo } from "@/lib/types"

/**
 * Where a README's references to the files beside it go on GitHub, for the
 * renderer to make them whole as it reads them (`Markdown`'s `resolve`), so
 * the page draws the README the way GitHub does without reading anything
 * from the repository itself.
 *
 * A README points at files beside it (`docs/setup.md`, `./screenshot.png`)
 * by paths that mean something only on GitHub, against the README's own
 * folder at the branch it was read at: a picture is GitHub's `raw` address,
 * which the dashboard's forge media reader fetches for the page, and a link
 * GitHub's `blob` page. The renderer asks only about what it draws as a link
 * or a picture, in Markdown or in the HTML a README is laid out in, so code
 * stays the words typed however it is written: no second reading of the text
 * here can disagree with the one that draws it. A fragment, and a path that
 * climbs out of the repository (an escaped `..` too), stay words.
 */
export function readmeAddresses(
  fullName: string,
  ref: string,
  readmePath = "README.md",
): MarkdownResolve {
  const base = `https://github.com/${fullName}`
  const folder = readmePath.includes("/") ? readmePath.slice(0, readmePath.lastIndexOf("/")) : ""
  const branch = encodeURIComponent(ref)
  return (target, kind) => {
    const path = repoPath(target, folder)
    return path ? `${base}/${kind === "image" ? "raw" : "blob"}/${branch}/${path}` : undefined
  }
}

/** A reference's path in the repository, escaped, or nothing for one that is not a plain path in it. */
function repoPath(target: string, folder: string): string | undefined {
  if (!target || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target)) return undefined
  if (/^[\\/]{2}/.test(target) || /[\s\u0000-\u001f\u007f\\]/.test(target)) return undefined
  const [plain, rest] = splitSuffix(target)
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

/** `decodeURIComponent`, or the words as written where they are not a valid escape. */
function unescaped(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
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
