import { branchNameProblem } from "./git-refs"
import type { GitHubMergeRequest, GitHubPull } from "./github-types"
import type { GitPullRequest } from "./types"

type GitHubItem = Pick<GitPullRequest, "url" | "number">

// The item's own URL came with this particular reading. The checkout's
// origin, gh's default, and an independently polled repo can all disagree.
export function itemRepository(item: GitHubItem, kind: "pull" | "issues" = "pull") {
  const suffix = `/${kind}/${item.number}`
  if (!Number.isSafeInteger(item.number) || item.number < 1 || !item.url?.endsWith(suffix)) {
    return undefined
  }
  const repository = item.url.slice(0, -suffix.length)
  return /^https:\/\/[a-z\d.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+$/i.test(repository)
    ? repository
    : undefined
}

export function pullTarget(pull: GitPullRequest) {
  return { repository: itemRepository(pull), base: pull.base, headSha: pull.headSha }
}

function validRepository(name: string) {
  return /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(name)
}

/** GitHub's repository page reads the base repository with the pull itself.
 * The page's independently refreshed repository must still agree. */
export function repositoryMergeTarget(
  pull: GitHubPull,
  fullName: string,
): Pick<GitHubMergeRequest, "repository" | "base" | "sha"> | undefined {
  const { repo: repository, ref: base } = pull.base
  const sha = pull.head.sha
  if (
    !repository ||
    !validRepository(repository) ||
    repository.toLowerCase() !== fullName.toLowerCase() ||
    branchNameProblem(base) ||
    !/^[\da-f]{40}$/i.test(sha)
  ) {
    return undefined
  }
  return { repository, base, sha }
}

export function repositoryLabel(repository?: string) {
  return repository?.replace(/^https:\/\/(?:github\.com\/)?/i, "")
}

export function samePull(pull: GitHubItem, current: GitHubItem) {
  const repository = itemRepository(pull)
  return (
    !!repository &&
    pull.number === current.number &&
    repository.toLowerCase() === itemRepository(current)?.toLowerCase()
  )
}

type PullListing = { host?: string; repository: string; pulls: GitPullRequest[] }

// A checkout summary is for github.com. A project names the host explicitly.
// Neither the project selection nor the previews can cross repositories.
export function listedPull(pull: GitHubItem, listing?: PullListing) {
  if (!listing) return undefined
  const expected = `https://${listing.host ?? "github.com"}/${listing.repository}`
  if (itemRepository(pull)?.toLowerCase() !== expected.toLowerCase()) return undefined
  return listing.pulls.find((candidate) => samePull(pull, candidate))
}

export function mergeChanged(pull: GitPullRequest, current?: GitPullRequest) {
  const repository = itemRepository(pull)
  return (
    !current ||
    !samePull(pull, current) ||
    (repository?.startsWith("https://github.com/") &&
      !validRepository(repository.slice("https://github.com/".length))) ||
    !!branchNameProblem(pull.base) ||
    !pull.headSha ||
    !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(pull.headSha) ||
    current.base !== pull.base ||
    current.headSha !== pull.headSha ||
    current.head !== pull.head ||
    current.headRepository !== pull.headRepository ||
    current.fork !== pull.fork ||
    current.state !== "open" ||
    !!current.merged ||
    current.draft ||
    current.mergeable === "conflicting"
  )
}
