import { answers } from "@/lib/answers"
import { ApiError, get } from "@/lib/api"
import { writes } from "@/lib/in-turn"

export type ForgeAccount = {
  configured: boolean
  revision?: string
  kind: string
  url: string
  project: string
  login: string
  defaultBranch: string
}

const present = (value: unknown) => typeof value === "string" && value.trim() !== ""

export function readForgeAccount(path: string, signal: AbortSignal) {
  return get<ForgeAccount>("/git/forge/", { path }, signal).then((account) => {
    if (
      typeof account?.configured !== "boolean" ||
      (account.revision !== undefined && !present(account.revision)) ||
      (account.configured &&
        (!["gitlab", "gitea"].includes(account.kind) ||
          ![account.url, account.project, account.login].every(present)))
    )
      throw new Error("The server's answer for this repository's account could not be read.")
    return account
  })
}

// Older servers have no revision. Check their public fields too, even on a
// recent reading: another operator can replace the account in a separate tab.
export function sameForgeAccount(a: ForgeAccount, b: ForgeAccount) {
  return (
    a.revision === b.revision &&
    a.configured === b.configured &&
    a.kind === b.kind &&
    a.url === b.url &&
    a.project === b.project &&
    a.login === b.login
  )
}

export async function checkForgeAccount(
  path: string,
  reviewed: ForgeAccount,
  session: AbortSignal,
  purpose: "editor" | "write",
) {
  const read = (signal: AbortSignal) => readForgeAccount(path, signal)
  const guard = { session, mark: answers.mark }
  const current = await (purpose === "write"
    ? writes.inTurn(["/git/forge"], read, guard)
    : writes.afterWrites(["/git/forge"], read, guard))
  if (!sameForgeAccount(reviewed, current))
    throw new ApiError(
      409,
      "forge_account_changed",
      "The provider account changed. Review the current connection and try again.",
    )
  return current
}

export type ForgeChoice = { action: string; sha: string }

// Keep the words, but never turn a verdict into a comment or carry it over
// to another commit. An empty choice needs an explicit new selection.
export function reviewChoice(choice: ForgeChoice, sha: string) {
  return choice.action !== "comment" && choice.sha !== sha ? { action: "", sha } : choice
}
