import { describe, expect, test } from "bun:test"
import {
  checkoutMoves,
  githubCallbackRegistered,
  githubCallbackUrl,
  githubRemoteKey,
  githubRepoApi,
  githubRepoHref,
  localCheckoutsOf,
  localGitHref,
  renamedRemote,
} from "./github"

describe("a remote as a GitHub repository", () => {
  test("every way of writing one github.com remote is one key", () => {
    for (const remote of [
      "https://github.com/Acme/API.git",
      "https://***@github.com/acme/api",
      "git@github.com:acme/api.git",
      "ssh://git@github.com/acme/api.git",
      "ssh://git@ssh.github.com:443/acme/api.git",
      "https://www.github.com/acme/api/",
    ]) {
      expect(githubRemoteKey(remote)).toBe("acme/api")
    }
  })

  test("another forge, a path or a remote without an owner is not GitHub", () => {
    for (const remote of [
      undefined,
      "",
      "https://gitlab.com/acme/api.git",
      "/srv/mirrors/api.git",
      "https://github.com/api.git",
      "https://github.com.evil.example/acme/api.git",
      "https://gitlab.com/group/sub/api.git",
    ]) {
      expect(githubRemoteKey(remote)).toBeUndefined()
    }
  })

  test("checkouts are matched by remote, not by folder name, mains first", () => {
    const repo = (path, remote, worktree) => ({
      path,
      name: path.split("/").pop(),
      remote,
      worktree,
    })
    const repos = [
      repo("/srv/api", "https://github.com/other/api.git"),
      repo("/srv/work/.worktrees/x", "git@github.com:acme/api.git", true),
      repo("/srv/acme-api", "git@github.com:Acme/Api.git"),
      repo("/srv/web", "https://github.com/acme/web.git"),
    ]
    expect(localCheckoutsOf(repos, "acme/api").map((r) => r.path)).toEqual([
      "/srv/acme-api",
      "/srv/work/.worktrees/x",
    ])
    expect(localCheckoutsOf(undefined, "acme/api")).toEqual([])
  })
})

describe("a checkout's remote after a rename", () => {
  test("every form GitHub remotes take keeps its form, only the name changing", () => {
    const cases = [
      ["https://github.com/acme/api.git", "https://github.com/acme/api-v2.git"],
      ["https://github.com/acme/api", "https://github.com/acme/api-v2"],
      ["https://github.com/acme/api/", "https://github.com/acme/api-v2/"],
      ["https://github.com/acme/api.git/", "https://github.com/acme/api-v2.git/"],
      ["http://github.com/acme/api.git", "http://github.com/acme/api-v2.git"],
      ["https://user@github.com/acme/api.git", "https://user@github.com/acme/api-v2.git"],
      [
        "https://x-access-token:ghs_abc@github.com/acme/api.git",
        "https://x-access-token:ghs_abc@github.com/acme/api-v2.git",
      ],
      ["https://www.github.com/acme/api", "https://www.github.com/acme/api-v2"],
      ["git@github.com:acme/api.git", "git@github.com:acme/api-v2.git"],
      ["git@github.com:acme/api", "git@github.com:acme/api-v2"],
      ["git@github.com:/acme/api.git", "git@github.com:/acme/api-v2.git"],
      ["github.com:acme/api.git", "github.com:acme/api-v2.git"],
      ["ssh://git@github.com/acme/api", "ssh://git@github.com/acme/api-v2"],
      ["ssh://git@github.com:22/acme/api.git", "ssh://git@github.com:22/acme/api-v2.git"],
      ["ssh://git@ssh.github.com:443/acme/api.git", "ssh://git@ssh.github.com:443/acme/api-v2.git"],
      ["git://github.com/acme/api.git", "git://github.com/acme/api-v2.git"],
      // Mixed case: the owner keeps the spelling it was written in, `.GIT` its own.
      ["https://GitHub.com/Acme/API.GIT", "https://GitHub.com/Acme/api-v2.GIT"],
      ["git@GITHUB.COM:ACME/Api.git", "git@GITHUB.COM:ACME/api-v2.git"],
    ]
    for (const [before, after] of cases) {
      expect(renamedRemote(before, "acme/api", "acme/api-v2")).toBe(after)
    }
    // A new owner is written as GitHub spells it.
    expect(renamedRemote("git@github.com:acme/api.git", "acme/api", "Acme-Labs/api")).toBe(
      "git@github.com:Acme-Labs/api.git",
    )
  })

  test("another repository, another forge or a remote it would have to guess at is left alone", () => {
    for (const remote of [
      undefined,
      "",
      "https://github.com/acme/api-old.git",
      "https://github.com/other/api.git",
      "https://gitlab.com/acme/api.git",
      "https://github.com.evil.example/acme/api.git",
      "/srv/mirrors/acme/api.git",
      "https://github.com//acme/api.git",
      "https://github.com/acme/api.git?ref=main",
      "https://github.com/acme/%61pi.git",
      // An escape that decodes to nothing is no repository, not a failure.
      "https://github.com/acme/%zz.git",
    ]) {
      expect(renamedRemote(remote, "acme/api", "acme/api-v2")).toBeUndefined()
    }
  })

  test("one change per repository, its worktrees with it, and a scrubbed remote left as it is", () => {
    const repo = (path, remote, extra = {}) => ({
      path,
      name: path.split("/").pop(),
      remote,
      ...extra,
    })
    const repos = [
      repo("/srv/api", "git@github.com:acme/api.git"),
      repo("/srv/.worktrees/api-fix", "git@github.com:acme/api.git", {
        worktree: true,
        main: "/srv/api",
      }),
      // Its main checkout is outside what Local Git lists: asked through the worktree.
      repo("/home/mira/.worktrees/api-b", "https://github.com/acme/api", {
        worktree: true,
        main: "/opt/elsewhere/api",
      }),
      // Local Git hides the credentials: written back, they would be lost.
      repo("/srv/api-token", "https://***@github.com/acme/api.git"),
      repo("/srv/web", "https://github.com/acme/web.git"),
    ]
    const { moves, stuck } = checkoutMoves(repos, "acme/api", "acme/api-v2")
    expect(moves.map((m) => [m.path, m.url, m.checkouts.map((c) => c.path)])).toEqual([
      ["/srv/api", "git@github.com:acme/api-v2.git", ["/srv/api", "/srv/.worktrees/api-fix"]],
      [
        "/home/mira/.worktrees/api-b",
        "https://github.com/acme/api-v2",
        ["/home/mira/.worktrees/api-b"],
      ],
    ])
    // Each is changed from the address listed, which the backend holds the change to.
    expect(moves.map((m) => m.from)).toEqual([
      "git@github.com:acme/api.git",
      "https://github.com/acme/api",
    ])
    expect(stuck.map((c) => c.path)).toEqual(["/srv/api-token"])
    // A rename of only the letters' case finds the checkouts where they are.
    expect(checkoutMoves(repos, "acme/api", "Acme/API")).toEqual({ moves: [], stuck: [] })
    expect(checkoutMoves(undefined, "acme/api", "acme/api-v2")).toEqual({ moves: [], stuck: [] })
  })
})

describe("addresses", () => {
  test("the API path escapes owner and name once", () => {
    expect(githubRepoApi(3, "acme/my.repo", "/branches")).toBe(
      "/github/connections/3/repos/acme/my.repo/branches",
    )
    expect(githubRepoApi(3, "acme/a b")).toBe("/github/connections/3/repos/acme/a%20b")
    expect(() => githubRepoApi(3, "acme")).toThrow()
  })

  test("the page keeps the first view and no account as the bare address", () => {
    expect(githubRepoHref("acme/api")).toBe("/github/acme/api")
    expect(githubRepoHref("acme/api", { account: 2, tab: "overview" })).toBe(
      "/github/acme/api?account=2",
    )
    expect(githubRepoHref("acme/api", { account: 2, tab: "pulls" })).toBe(
      "/github/acme/api?account=2&tab=pulls",
    )
    expect(localGitHref("/srv/a b")).toBe("/git?repo=%2Fsrv%2Fa%20b")
  })

  test("a callback is registered only for the exact address", () => {
    const setup = {
      configured: true,
      app: { callbackUrls: ["https://dash.example.com/github/callback"] },
    }
    expect(githubCallbackUrl("https://dash.example.com/")).toBe(
      "https://dash.example.com/github/callback",
    )
    expect(githubCallbackRegistered(setup, "https://dash.example.com")).toBe(true)
    expect(githubCallbackRegistered(setup, "http://10.0.0.5:8443")).toBe(false)
    expect(githubCallbackRegistered(undefined, "https://dash.example.com")).toBe(false)
  })
})
