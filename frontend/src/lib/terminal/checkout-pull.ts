import { githubPushSource, pullFromCheckout } from "@/lib/git-request"
import type { GitBranch, GitPullRequest, GitRemote, GitRepo } from "@/lib/types"

/** Status and branches abbreviate HEAD. Require both reads to agree with the full log entry. */
export function checkoutIdentity(
  repo: GitRepo,
  branches: GitBranch[],
  remotes: GitRemote[],
  head?: string,
) {
  const branch = branches.find((b) => b.current && !b.remote && b.name === repo.branch)
  if (
    repo.detached ||
    !repo.head ||
    !branch?.head ||
    !head ||
    !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(head) ||
    !head.startsWith(repo.head) ||
    !head.startsWith(branch.head)
  )
    return
  const source = githubPushSource(branches, remotes, repo.branch)
  if (source) return { branch: repo.branch, source, head }
}

export function checkedOutPull(
  pull: GitPullRequest,
  checkout: ReturnType<typeof checkoutIdentity>,
) {
  return (
    !!checkout &&
    pull.headSha === checkout.head &&
    pullFromCheckout(pull, checkout.branch, checkout.source)
  )
}
