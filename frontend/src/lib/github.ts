import { parseRemote } from "@/lib/git-repos"
import type { GitRepo } from "@/lib/types"
import type { GitHubSetup } from "@/lib/github-types"

/**
 * The GitHub page's addresses, and how a repository there is matched to a
 * checkout on this server.
 *
 * Two address spaces meet here. The page's own routes are
 * `/github/<owner>/<name>?account=<connection>&tab=<view>` and the API's are
 * `/github/connections/<connection>/repos/<owner>/<name>/…` under `/api/v1`.
 * Both are built only here, so an owner or name is escaped once.
 */

/** Where GitHub sends the browser back after a sign-in or creating the App. */
export const GITHUB_CALLBACK_PATH = "/github/callback"

/** The callback address for the dashboard as this browser reaches it. */
export function githubCallbackUrl(origin: string): string {
  return origin.replace(/\/+$/, "") + GITHUB_CALLBACK_PATH
}

/**
 * Whether GitHub would send a sign-in started from `origin` back here.
 * GitHub only redirects to a callback address registered on the App, so a
 * dashboard opened at another address (an IP, a tailnet name) cannot use the
 * web sign-in until that address is added on GitHub; the code sign-in works
 * from anywhere.
 */
export function githubCallbackRegistered(setup: GitHubSetup | undefined, origin: string): boolean {
  const wanted = githubCallbackUrl(origin).toLowerCase()
  return (setup?.app?.callbackUrls ?? []).some((url) => url.toLowerCase() === wanted)
}

function splitFullName(fullName: string): [string, string] {
  const slash = fullName.indexOf("/")
  if (slash <= 0 || slash === fullName.length - 1) throw new Error(`${fullName} is not owner/name`)
  return [fullName.slice(0, slash), fullName.slice(slash + 1)]
}

/** The API path of one repository through one connection, with `suffix` appended. */
export function githubRepoApi(connection: number, fullName: string, suffix = ""): string {
  const [owner, name] = splitFullName(fullName)
  return `/github/connections/${connection}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${suffix}`
}

/** The page of one repository. The first view and a missing account are the bare address. */
export function githubRepoHref(
  fullName: string,
  options: { account?: number; tab?: string } = {},
): string {
  const [owner, name] = splitFullName(fullName)
  const query = new URLSearchParams()
  if (options.account) query.set("account", String(options.account))
  if (options.tab && options.tab !== "overview") query.set("tab", options.tab)
  const search = query.toString()
  return `/github/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${search ? `?${search}` : ""}`
}

const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "ssh.github.com"])

/**
 * The repository a remote points at on github.com, as `owner/name` in lower
 * case, whichever way the remote is written (https, ssh, scp, with or without
 * `.git` and scrubbed credentials). Anything else — another forge, a path on
 * this host, a remote with no owner — is undefined. GitHub's names are case
 * insensitive, so the key is too.
 */
export function githubRemoteKey(remote: string | undefined): string | undefined {
  const origin = parseRemote(remote)
  if (!origin || !GITHUB_HOSTS.has(origin.host) || !origin.owner || origin.owner.includes("/")) {
    return undefined
  }
  return `${origin.owner}/${origin.name}`.toLowerCase()
}

/**
 * The checkouts on this server of one GitHub repository, matched by remote
 * rather than by folder name: a folder called `api` is not `acme/api` unless
 * its remote says so. Main checkouts come before linked worktrees.
 */
export function localCheckoutsOf(repos: GitRepo[] | undefined, fullName: string): GitRepo[] {
  const key = fullName.toLowerCase()
  return (repos ?? [])
    .filter((repo) => githubRemoteKey(repo.remote) === key)
    .sort(
      (a, b) =>
        Number(Boolean(a.worktree)) - Number(Boolean(b.worktree)) || a.path.localeCompare(b.path),
    )
}

/**
 * A remote of `from` written for `to`: the same address in the same form
 * (https or ssh, a URL or scp's `host:path`, its host, port, user and
 * `.git`), with only the owner and the name changed, an owner that stays
 * keeping its own spelling. Undefined for a remote that is not `from` on
 * GitHub, or one written in a way this would have to guess at (a query, a
 * doubled slash, an escaped name).
 */
export function renamedRemote(
  remote: string | undefined,
  from: string,
  to: string,
): string | undefined {
  if (!remote || githubRemoteKey(remote) !== from.toLowerCase()) return undefined
  if (/[?#\s]/.test(remote)) return undefined
  // The path starts after a URL's host (and port), or after scp's colon.
  const scheme = remote.indexOf("://")
  const start = scheme > 0 ? remote.indexOf("/", scheme + 3) : remote.indexOf(":") + 1
  if (start <= 0) return undefined
  let path = remote.slice(start)
  const lead = path.startsWith("/") ? "/" : ""
  const trail = path.length > 1 && path.endsWith("/") ? "/" : ""
  path = path.slice(lead.length, path.length - trail.length)
  const git = /\.git$/i.exec(path)?.[0] ?? ""
  const parts = path.slice(0, path.length - git.length).split("/")
  const [fromOwner, fromName] = splitFullName(from)
  const [toOwner, toName] = splitFullName(to)
  if (
    parts.length !== 2 ||
    parts[0].toLowerCase() !== fromOwner.toLowerCase() ||
    parts[1].toLowerCase() !== fromName.toLowerCase()
  ) {
    return undefined
  }
  const owner = toOwner.toLowerCase() === fromOwner.toLowerCase() ? parts[0] : toOwner
  const next = `${remote.slice(0, start)}${lead}${owner}/${toName}${git}${trail}`
  return githubRemoteKey(next) === to.toLowerCase() ? next : undefined
}

/** One repository on this server to point at a renamed one: where to ask, and what it carries. */
export type CheckoutMove = {
  /** The checkout the request names: the main one where it is listed. */
  path: string
  /** Its `origin` at the new name. */
  url: string
  /**
   * Its `origin` as Local Git listed it, which the change is made from only
   * while the repository is still set to it (a rewrite by the account's
   * `insteadOf` is listed rewritten, and is not written back).
   */
  from: string
  /** It and its linked worktrees, which share its remotes. */
  checkouts: GitRepo[]
}

/**
 * What a rename from `from` to `to` asks of this server's checkouts of it:
 * one remote change per repository (a linked worktree shares its main
 * checkout's configuration, so the two are one change), and the checkouts
 * whose remote cannot be rewritten here. A remote Local Git lists with its
 * credentials scrubbed (`https://***@…`) is one: writing it back without
 * them would lose them, so it stays as it is.
 */
export function checkoutMoves(
  repos: GitRepo[] | undefined,
  from: string,
  to: string,
): { moves: CheckoutMove[]; stuck: GitRepo[] } {
  const moves: CheckoutMove[] = []
  const stuck: GitRepo[] = []
  if (from.toLowerCase() === to.toLowerCase()) return { moves, stuck }
  const repositories = new Map<string, GitRepo[]>()
  for (const checkout of localCheckoutsOf(repos, from)) {
    const key = (checkout.worktree && checkout.main) || checkout.path
    repositories.set(key, [...(repositories.get(key) ?? []), checkout])
  }
  for (const [main, checkouts] of repositories) {
    const at = checkouts.find((checkout) => checkout.path === main) ?? checkouts[0]
    const url = at.remote?.includes("***@") ? undefined : renamedRemote(at.remote, from, to)
    if (url && at.remote) moves.push({ path: at.path, url, from: at.remote, checkouts })
    else stuck.push(...checkouts)
  }
  return { moves, stuck }
}

/** The Local Git page opened on one checkout. */
export function localGitHref(path: string): string {
  return `/git?repo=${encodeURIComponent(path)}`
}
