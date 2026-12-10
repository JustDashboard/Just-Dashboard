import type { RepoLanguage } from "@/lib/git-languages"
import type { GitHubLanguages, GitHubRun } from "@/lib/github-types"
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
  return source.replace(
    /(!?)\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^)\s>]+)>?((?:\s+"[^"]*")?)\s*\)/g,
    (whole, bang: string, text: string, target: string, title: string) => {
      const path = resolve(target)
      if (!path) return whole
      const kind = bang ? "raw" : "blob"
      return `${bang}[${text}](${base}/${kind}/${branch}/${path}${title})`
    },
  )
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

/** As many workflows as the Overview's Checks names; Actions has the rest. */
export const OVERVIEW_CHECKS = 4

/**
 * Each workflow's latest run on the default branch, in the order GitHub
 * lists runs (newest first), as the Overview's Checks says them: the run
 * that says how that workflow stands now, a few workflows at most.
 */
export function overviewChecks(
  runs: GitHubRun[],
  branch: string,
  max = OVERVIEW_CHECKS,
): GitHubRun[] {
  const seen = new Set<number>()
  const latest: GitHubRun[] = []
  for (const run of runs) {
    if (run.branch !== branch || seen.has(run.workflowId)) continue
    seen.add(run.workflowId)
    latest.push(run)
    if (latest.length === max) break
  }
  return latest
}

/** As many worktrees as the Overview names before it counts the rest. */
export const OVERVIEW_WORKTREES = 3

/**
 * The checkouts the Overview names: every checkout that is not a worktree,
 * then a few worktrees, and the rest counted in one line that opens the
 * main checkout in Local Git (where its worktrees are listed). Rows never
 * grow, so a repository with forty worktrees is still a short section.
 */
export function overviewCheckouts(
  checkouts: GitRepo[],
  max = OVERVIEW_WORKTREES,
): { shown: GitRepo[]; more?: { count: number; main: string } } {
  const mains = checkouts.filter((checkout) => !checkout.worktree)
  const worktrees = checkouts.filter((checkout) => checkout.worktree)
  const shown = [...mains, ...worktrees.slice(0, max)]
  const rest = worktrees.slice(max)
  if (rest.length === 0) return { shown }
  return {
    shown,
    more: { count: rest.length, main: rest[0].main ?? mains[0]?.path ?? rest[0].path },
  }
}
