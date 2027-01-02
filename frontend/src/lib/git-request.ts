import { itemRepository } from "@/lib/git-pull-target"
import { forgeRepository } from "@/lib/git-repos"
import type { GitBranch, GitComparison, GitHubRepo, GitPullRequest, GitRemote } from "@/lib/types"

/** The name that goes to the provider and the local ref we can actually compare. */
export type RequestBranch = { name: string; ref: string; sha?: string }

type RequestPlan = {
  source: string
  headOwner?: string
  head?: RequestBranch
  targets: RequestBranch[]
  problem?: string
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** ghx validates each branch separately before passing it to gh. */
function githubRef(name: string) {
  return !name.startsWith("-") && !name.includes("..") && /^[a-zA-Z0-9._/@+-]{1,255}$/.test(name)
}

/** A personal push override can differ from both origin and the upstream.
 * An explicit empty pushRemote means Git could not identify a destination. */
export function githubPushSource(branches: GitBranch[], remotes: GitRemote[], branch: string) {
  const current = branches.find((b) => b.current && !b.remote && b.name === branch)
  if (!branch || !current) return
  const destination = current.pushRemote ?? current.upstream?.split("/")[0] ?? "origin"
  const remote = remotes.find((r) => r.name === destination)
  const push = forgeRepository(remote?.pushUrl || remote?.fetchUrl)
  if (!push) return
  const fetch = forgeRepository(remote?.fetchUrl)
  return {
    host: push.host,
    slug: push.slug,
    split: !fetch || fetch.host !== push.host || !same(fetch.slug, push.slug),
  }
}

export function pullFromCheckout(
  pull: GitPullRequest,
  branch: string,
  source: ReturnType<typeof githubPushSource>,
) {
  if (!source || pull.head !== branch) return false
  const target = forgeRepository(itemRepository(pull))
  if (!target || source.host !== target.host) return false
  // A deleted fork can have no head repository. Its branch name alone
  // cannot identify the checkout, even when both branches are called main.
  const slug = pull.headRepository || (!pull.fork && target.slug)
  return !!slug && same(slug, source.slug)
}

export function githubRequestPlan(
  repo: GitHubRepo,
  branches: GitBranch[],
  remotes: GitRemote[],
  branch: string,
  login?: string,
): RequestPlan {
  const current = branches.find((b) => b.current && !b.remote)
  const target = repo.nameWithOwner
  const refuse = (problem: string, source = target): RequestPlan => ({
    source,
    targets: [],
    problem,
  })
  if (!branch || !current) return refuse("Check out a branch before opening a pull request.")
  if (current.name !== branch)
    return refuse("The checked-out branch changed. Refresh the checkout.")
  if (!githubRef(branch)) return refuse("Choose a branch whose name the GitHub CLI can use.")

  // A local branch, its tracking branch and a fork's branch can all be named
  // main. Only match refs from the repository gh identified as the target.
  const pushTo = githubPushSource(branches, remotes, branch)
  const host = forgeRepository(repo.url)?.host
  if (!target || !host || !pushTo || pushTo.host !== host) {
    return refuse("Check the push remote and refresh before opening a pull request.")
  }
  const source = pushTo.slug
  if (pushTo.split) {
    return refuse("Use separate remotes for the fork and its parent before pushing.", source)
  }
  const [owner, name] = source.split("/")
  const fork = !same(source, target)
  if (fork && (!login || !same(owner, login) || !same(name, target.split("/")[1] ?? ""))) {
    return refuse(
      "Use a branch in this repository or a fork owned by the connected account.",
      source,
    )
  }
  if (
    !fork &&
    repo.permission &&
    !["WRITE", "MAINTAIN", "ADMIN"].includes(repo.permission.toUpperCase())
  ) {
    return refuse(
      "You cannot push to this repository. Check out your fork to propose a change.",
      source,
    )
  }
  const targetRemotes = new Set(
    remotes
      .filter((r) => {
        const fetched = forgeRepository(r.fetchUrl)
        return fetched?.host === host && same(fetched.slug, target)
      })
      .map((r) => r.name),
  )
  const choices = new Map<string, RequestBranch>()
  for (const b of branches) {
    if (b.gone) continue
    // The provider names its default branch. Other branches need a
    // remote-tracking ref. Pushing the source cannot publish a local base.
    if (!b.remote && (fork || b.name !== repo.defaultBranch)) continue
    const name = b.remote ? b.local : b.name
    if (!name || !githubRef(name) || (!fork && name === branch)) continue
    // A local default can track another repository's main. Check the
    // remote separately so its prefix costs none of the branch's 255 bytes.
    if (b.remote || b.upstream) {
      const remote = b.remote ? b.remoteName : b.upstream?.split("/", 1)[0]
      if (
        !remote ||
        !targetRemotes.has(remote) ||
        !githubRef(remote) ||
        remote.includes("/") ||
        (b.remote ? b.name : b.upstream) !== `${remote}/${name}`
      )
        continue
    }
    // Prefer the fetched tip, even when there is a local branch of that name.
    if (b.remote || !choices.has(name)) choices.set(name, { name, ref: b.name, sha: b.head })
  }
  const targets = [...choices.values()].sort(
    (a, b) => Number(b.name === repo.defaultBranch) - Number(a.name === repo.defaultBranch),
  )
  return {
    source,
    headOwner: fork ? owner : undefined,
    head: { name: branch, ref: branch, sha: current.head },
    targets,
    problem: targets.length
      ? undefined
      : "There is no other target branch. Fetch the target repository or check out a topic branch.",
  }
}

/** A comparison belongs to two refs at their listed tips. The branch list
 * carries abbreviated hashes, while compare returns full commit IDs. */
export function comparisonProblem(result: GitComparison, head: RequestBranch, base: RequestBranch) {
  if (
    result.head !== head.ref ||
    result.base !== base.ref ||
    !result.headSha ||
    !result.baseSha ||
    (head.sha && !result.headSha?.startsWith(head.sha)) ||
    (base.sha && !result.baseSha?.startsWith(base.sha))
  ) {
    return "These branches changed. Check them again before opening the request."
  }
  if (result.ahead === 0) return "No new commits. Commit a change or choose another target branch."
  if (!(result.ahead > 0)) return "The comparison is incomplete. Check the branches again."
}

// The provider route counts UTF-8 bytes in the payload. An input's
// maxLength counts UTF-16 units and can cut an otherwise valid paste.
export function forgeFieldError(field: "title" | "body" | "head" | "base", raw: string) {
  const text = field === "body" ? raw : raw.trim()
  const limit = field === "body" ? 60000 : 255
  if (new TextEncoder().encode(text).byteLength <= limit) return
  const name = { title: "title", body: "description", head: "source branch", base: "target branch" }
  return `Use at most ${limit.toLocaleString("en-US")} UTF-8 bytes for the ${name[field]}.`
}

/** GitLab and Gitea take branches already published on the provider. They
 * can exist without a local tracking ref, so do not invent a comparison. */
export function forgeRequestProblem(kind: string, project: string, head: string, base: string) {
  if (!head || !base) return "Enter both a source and a target branch."
  const [owner, source] = kind === "gitea" && head.includes(":") ? head.split(":", 2) : ["", head]
  if (head.includes(":") && kind !== "gitea") return "Enter the name of a branch in this project."
  if (
    head.includes(":") &&
    (!owner || !/^[a-zA-Z0-9_.-]+$/.test(owner) || head !== owner + ":" + source)
  ) {
    return "Use a branch name or the source fork’s owner and branch."
  }
  if (
    ![source, base].every(
      (name) =>
        name &&
        name !== "HEAD" &&
        !name.startsWith("-") &&
        !name.endsWith(".") &&
        !name.includes("..") &&
        !name.includes("@{") &&
        !/[\s~^:?*\[\\]/.test(name) &&
        name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
    )
  ) {
    return "Enter valid branch names."
  }
  if (source === base && (!owner || same(owner, project.split("/")[0]))) {
    return "Choose different source and target branches in this repository."
  }
}
