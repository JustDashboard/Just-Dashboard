import { describe, expect, test } from "bun:test"
import {
  comparisonProblem,
  forgeFieldError,
  forgeRequestProblem,
  githubPushSource,
  githubRequestPlan,
  pullFromCheckout,
} from "./git-request"

test("published branch and title limits follow the UTF-8 request, including the fork owner", () => {
  const edge = "é".repeat(127) + "x"
  for (const field of ["title", "head", "base"]) {
    expect(forgeFieldError(field, "  " + edge + "  ")).toBeUndefined()
    expect(forgeFieldError(field, edge + "x")).toContain("255 UTF-8 bytes")
  }
  const fork = "ada:" + "é".repeat(125) + "x"
  expect(forgeFieldError("head", fork)).toBeUndefined()
  expect(forgeFieldError("head", fork + "x")).toContain("source branch")
  const body = "😀".repeat(15000)
  expect(forgeFieldError("body", body)).toBeUndefined()
  expect(forgeFieldError("body", body + " ")).toContain("60,000 UTF-8 bytes")
})

const repo = {
  nameWithOwner: "acme/app",
  url: "https://github.com/acme/app",
  permission: "WRITE",
  defaultBranch: "main",
}
const origin = { name: "origin", fetchUrl: "git@github.com:Acme/App.git" }
const branch = { name: "main", current: true, upstream: "origin/main", head: "aa12345" }
const release = {
  name: "origin/release",
  local: "release",
  remoteName: "origin",
  remote: true,
  head: "bb45678",
}
const main = { ...release, name: "origin/main", local: "main" }

describe("the branches a pull request can actually use", () => {
  test("prefer the fetched tip and keep local-only, gone and foreign refs out", () => {
    const branches = [
      branch,
      main,
      { name: "scratch" },
      release,
      { ...release, gone: true, local: "gone" },
      { ...release, remoteName: "elsewhere", local: "foreign" },
    ]
    const plan = githubRequestPlan(repo, branches, [origin], "main")
    expect(plan.problem).toBeUndefined()
    expect(plan.head).toEqual({ name: "main", ref: "main", sha: "aa12345" })
    expect(plan.targets).toEqual([{ name: "release", ref: "origin/release", sha: "bb45678" }])
    const other = githubRequestPlan(
      repo,
      [{ ...branch, name: "topic" }, { name: "main" }, release, main],
      [origin],
      "topic",
    )
    expect(other.targets.map((b) => b.ref)).toEqual(["origin/main", "origin/release"])
  })
  test("the same branch, a changed checkout, a missing target and read-only access stay blocked", () => {
    expect(githubRequestPlan(repo, [branch, main], [origin], "main").problem).toContain(
      "no other target",
    )
    expect(githubRequestPlan(repo, [branch, release], [origin], "topic").problem).toContain(
      "changed",
    )
    expect(githubRequestPlan(repo, [main, release], [origin], "").problem).toContain("Check out")
    expect(githubRequestPlan(repo, [branch, release], [], "main").problem).toContain("push remote")
    for (const permission of ["READ", "TRIAGE", "NONE"]) {
      expect(
        githubRequestPlan({ ...repo, permission }, [branch, release], [origin], "main").problem,
      ).toContain("cannot push")
    }
  })
  test("a same-name fork must use its parent's own tracking ref and the connected account", () => {
    const remotes = [
      { ...origin, fetchUrl: "https://github.com/Ada/app.git" },
      { name: "upstream", fetchUrl: repo.url },
    ]
    const tracked = { ...main, remoteName: "upstream", name: "upstream/main" }
    const fork = githubRequestPlan(
      { ...repo, permission: "READ" },
      [branch, main, tracked],
      remotes,
      "main",
      "ada",
    )
    expect(fork.headOwner).toBe("Ada")
    expect(fork.source).toBe("Ada/app")
    expect(fork.targets).toEqual([{ name: "main", ref: "upstream/main", sha: "bb45678" }])
    expect(
      githubRequestPlan(repo, [branch, main, tracked], remotes, "main", "ben").problem,
    ).toContain("connected account")
    expect(githubRequestPlan(repo, [branch, main], remotes, "main", "ada").targets).toEqual([])
  })
  test("a local default cannot stand in for another repository or another branch", () => {
    const remotes = [origin, { name: "other", fetchUrl: "https://github.com/other/app" }]
    const targets = (upstream) =>
      githubRequestPlan(
        repo,
        [
          { ...branch, name: "topic" },
          { name: "main", upstream },
        ],
        remotes,
        "topic",
      ).targets
    expect(targets(undefined)).toHaveLength(1)
    expect(targets("origin/main")).toHaveLength(1)
    expect(targets("other/main")).toEqual([])
    expect(targets("origin/release/main")).toEqual([])
  })
  test("a push override takes precedence over the tracking remote, even when missing", () => {
    const fork = { name: "personal", fetchUrl: "git@github.com:ada/App.git" }
    const plan = (pushRemote) =>
      githubRequestPlan(repo, [{ ...branch, pushRemote }, main], [origin, fork], "main", "ada")
    expect(plan("personal").headOwner).toBe("ada")
    expect(plan("personal").targets[0].ref).toBe("origin/main")
    for (const remote of ["", "missing"]) {
      expect(plan(remote).problem).toContain("push remote")
    }
  })
  test("the checkout and the request dialog agree on a personal push override", () => {
    const remotes = [origin, { name: "personal", fetchUrl: "git@github.com:ada/App.git" }]
    const branches = [{ ...branch, pushRemote: "personal" }, main]
    const source = githubPushSource(branches, remotes, "main")
    expect(source.slug).toBe(githubRequestPlan(repo, branches, remotes, "main", "ada").source)
    const request = { head: "main", number: 7, url: repo.url + "/pull/7" }
    const parent = { ...request, headRepository: "acme/app", fork: false }
    const fork = { ...request, headRepository: "Ada/app", fork: true }
    const mine = (pull) => pullFromCheckout(pull, "main", source)
    expect(mine(parent)).toBe(false)
    expect(mine(fork)).toBe(true)
    expect(mine({ ...fork, head: "Main" })).toBe(false)
    expect(mine({ ...fork, headRepository: undefined })).toBe(false)
    expect(mine({ ...parent, headRepository: undefined })).toBe(false)
    const parentSource = githubPushSource([branch], remotes, "main")
    expect(pullFromCheckout(parent, "main", parentSource)).toBe(true)
    expect(pullFromCheckout(request, "main", parentSource)).toBe(true)
    expect(mine({ ...fork, url: "https://mirror.test/acme/app/pull/7" })).toBe(false)
    expect(mine({ ...fork, url: undefined })).toBe(false)
    expect(githubPushSource(branches, remotes, "topic")).toBeUndefined()
    expect(githubPushSource(branches, [origin], "main")).toBeUndefined()
    expect(githubPushSource([{ ...branch, pushRemote: "" }], remotes, "main")).toBeUndefined()
    expect(pullFromCheckout(parent, "main", undefined)).toBe(false)
  })
  test("one remote can use two transports only for the same repository", () => {
    const plan = (pushUrl) =>
      githubRequestPlan(repo, [branch, main, release], [{ ...origin, pushUrl }], "main", "ada")
    expect(plan("https://***@github.com/acme/app.git").problem).toBeUndefined()
    const split = plan("git@github.com:ada/app.git")
    expect(split.source).toBe("ada/app")
    expect(split.problem).toContain("separate remotes")
    expect(split.targets).toEqual([])
  })
  test("the source limit applies to the branch without a ref namespace", () => {
    const plan = (name) => githubRequestPlan(repo, [{ ...branch, name }, main], [origin], name)
    for (const length of [244, 245, 249, 250, 255]) {
      expect(plan("a".repeat(length)).problem).toBeUndefined()
    }
    expect(plan("a".repeat(256)).problem).toContain("branch")
  })
  test("a target branch and its remote have separate name limits", () => {
    const targets = (remoteName, local, name = remoteName + "/" + local) =>
      githubRequestPlan(
        repo,
        [branch, { ...release, name, local, remoteName }],
        [origin, { ...origin, name: remoteName }],
        "main",
      ).targets
    for (const length of [248, 249, 250, 255]) {
      const local = "release/" + "x".repeat(length - "release/".length)
      expect(targets("origin", local)).toEqual([
        { name: local, ref: "origin/" + local, sha: "bb45678" },
      ])
    }
    expect(targets("r".repeat(255), "release")).toHaveLength(1)
    expect(targets("origin", "x".repeat(256))).toEqual([])
    expect(targets("origin", "main", "other/main")).toEqual([])
    for (const remote of ["r".repeat(256), "-flag", "../origin", "origin/other", "bad name"]) {
      expect(targets(remote, "release")).toEqual([])
    }
  })
  test("the comparison only counts for this pair of names at these commits", () => {
    const plan = githubRequestPlan(repo, [branch, main, release], [origin], "main")
    const compare = {
      head: "main",
      base: "origin/release",
      headSha: "aa12345ef",
      baseSha: "bb45678ab",
      ahead: 1,
    }
    const check = (patch) => comparisonProblem({ ...compare, ...patch }, plan.head, plan.targets[0])
    expect(check({})).toBeUndefined()
    expect(check({ ahead: 0 })).toContain("No new commits")
    for (const changed of [
      { head: "other" },
      { base: "release" },
      { headSha: "ab1" },
      { baseSha: "cc0" },
      { headSha: undefined },
      { baseSha: undefined },
    ]) {
      expect(check(changed)).toContain("changed")
    }
  })
  test("provider branch names stay case sensitive and only Gitea accepts a qualified fork", () => {
    for (const kind of ["gitlab", "gitea"]) {
      const check = (head, base = "main") => forgeRequestProblem(kind, "acme/app", head, base)
      expect(check("main")).toContain("different")
      expect(check("Main")).toBeUndefined()
      expect(check("feature/a")).toBeUndefined()
      expect(check("feature", "")).toContain("both")
      for (const name of ["--no-verify", "bad name", "bad//ref", "../bad", "HEAD", "a:bad:name"]) {
        expect(check(name)).toBeTruthy()
      }
      expect(check("acme:main")).toBeTruthy()
    }
    expect(forgeRequestProblem("gitea", "acme/app", "ada:main", "main")).toBeUndefined()
    expect(forgeRequestProblem("gitlab", "acme/app", "ada:main", "main")).toBeTruthy()
  })
})
