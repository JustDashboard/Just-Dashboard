import type { PollState } from "@/hooks/use-poll"
import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { GitFileChange, GitRepo, GitStatus } from "@/lib/types"

export const currentCheckout = (path: string, status: PollState<GitStatus>) =>
  !status.loading && !status.error && status.data?.repo.path === path

/** Another branch can have the same tip. A linked checkout can also change its main repository. */
const checkout = (repo: GitRepo) => [
  repo.path,
  repo.worktree,
  repo.main,
  repo.branch,
  repo.detached,
]

export const checkoutHead = (repo: GitRepo) =>
  JSON.stringify([checkout(repo), repo.head, repo.empty])

/** The commit itself moves HEAD. Its push must still go to the same branch and remote. */
export const pushTarget = ({ repo, operation, pushVersion }: GitStatus) =>
  JSON.stringify([checkout(repo), operation, repo.remote, repo.upstream, repo.gone, pushVersion])

/** Unlike Commit & push, the header's Push has no reason to follow a new tip. */
export const standalonePushTarget = (status: GitStatus) =>
  JSON.stringify([checkoutHead(status.repo), pushTarget(status), status.checkoutVersion])

const fileState = (f: GitFileChange) =>
  JSON.stringify([f.path, f.from, f.index, f.worktree, f.label, f.staged, f.unstaged])

/** The checkout version also distinguishes a replacement operation of the same kind at HEAD. */
export const changesTarget = ({ repo, operation, checkoutVersion, files }: GitStatus) =>
  JSON.stringify([checkoutHead(repo), operation, checkoutVersion, files.map(fileState).sort()])

export const operationTarget = (status: GitStatus) =>
  status.operation && status.operation !== "bisect" ? changesTarget(status) : undefined

/** A file can disappear from one side of Changes while its diff stays open. */
export function stageTarget(status: GitStatus, staged: boolean, file?: string) {
  const affected = status.files.filter(
    (f) => (file === undefined || f.path === file) && (staged ? f.staged : f.unstaged),
  )
  if (!affected.length || (file !== undefined && affected[0].label === "conflicted")) return
  return changesTarget({ ...status, files: affected })
}

/** The working tree may change beside the index without changing what is to be committed. */
export function commitTarget(status: GitStatus, push: boolean) {
  const { repo, files, identity, operation } = status
  const staged = files
    .filter((f) => f.staged || f.label === "conflicted")
    .map((f) => JSON.stringify([f.path, f.from, f.index, f.label === "conflicted"]))
    .sort()
  return JSON.stringify([
    checkoutHead(repo),
    push && pushTarget(status),
    operation,
    identity.name,
    identity.email,
    staged,
  ])
}

export type Discard = "tracked" | "everything" | { file: string }

/** The confirmation shows the same paths the final check covers. */
export function discardFiles({ files }: GitStatus, what: Discard) {
  return files.filter((f) =>
    typeof what === "object"
      ? f.path === what.file && f.unstaged && f.label !== "conflicted"
      : what === "everything" || f.label !== "untracked",
  )
}

/** Include exactly the paths that would lose work, independent of their order in the list. */
export function discardTarget(status: GitStatus, what: Discard) {
  const { repo, operation } = status
  const affected = discardFiles(status, what)
  if (!affected.length || (typeof what === "string" && !repo.head)) return undefined
  return JSON.stringify([checkoutHead(repo), operation, what, affected.map(fileState).sort()])
}

/** Even a recent status can predate a checkout in a terminal. Ask Git at the press. */
export async function checkChanges(
  path: string,
  status: PollState<GitStatus>,
  session: AbortSignal,
  target: (reading: GitStatus) => string | undefined,
) {
  const reviewed = status.data && target(status.data)
  if (!currentCheckout(path, status) || !reviewed)
    throw new Error("Wait for the current checkout status before trying again.")
  const now = await writes.inTurn(
    ["/git"],
    (signal) => get<GitStatus>("/git/status", { path }, signal),
    { session, mark: answers.mark },
  )
  if (now.repo.path !== path || target(now) !== reviewed) {
    status.refresh()
    throw new Error("The checkout changed. Review the branch and changes before trying again.")
  }
  return { path, expectedCheckout: now.checkoutVersion }
}
