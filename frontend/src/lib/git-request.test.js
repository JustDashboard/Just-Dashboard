import { describe, expect, test } from "bun:test"
import {
  comparisonProblem,
  forgeFieldError,
  forgeRequestProblem,
  githubRequestPlan,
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
