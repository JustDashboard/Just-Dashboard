import { describe, expect, test } from "bun:test"
import {
  itemRepository,
  listedPull,
  mergeChanged,
  pullTarget,
  repositoryLabel,
  repositoryMergeTarget,
  samePull,
} from "./git-pull-target"

const headSha = "a".repeat(40)
const pull = {
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  head: "feature",
  base: "release",
  headSha,
  state: "open",
  draft: false,
  fork: true,
  headRepository: "ada/app",
}
const forkPull = { ...pull, url: "https://github.com/ada/app/pull/7" }

describe("the target of a Local Git pull request", () => {
  test("the request names its own repository, independently of the fork", () => {
    expect(pullTarget(pull)).toEqual({
      repository: "https://github.com/acme/app",
      base: "release",
      headSha,
    })
    expect(repositoryLabel(itemRepository(pull))).toBe("acme/app")
    const enterprise = { ...pull, url: "https://git.example:8443/acme/app/pull/7" }
    expect(repositoryLabel(itemRepository(enterprise))).toBe("git.example:8443/acme/app")
    expect(samePull(pull, enterprise)).toBe(false)
    expect(samePull(pull, forkPull)).toBe(false)
    expect(samePull(pull, { ...pull, url: "https://github.com/Acme/App/pull/7" })).toBe(true)
    expect(samePull(pull, { ...pull, number: 8 })).toBe(false)
  })

  test("an issue or malformed address cannot identify a pull request", () => {
    for (const url of [
      "",
      "https://github.com/acme/app/pull/70",
      "https://github.com/acme/app/issues/7",
      "https://github.com/acme/app/pull/7?redirect=1",
      "https://github.com/acme/app/pull/7/files",
      "https://token@github.com/acme/app/pull/7",
      "https://github.com/acme%2Fapp/pull/7",
      "http://github.com/acme/app/pull/7",
    ]) {
      expect(itemRepository({ ...pull, url })).toBeUndefined()
    }
    expect(
      itemRepository({ number: 7, url: "https://github.com/ada/app/issues/7" }, "issues"),
    ).toBe("https://github.com/ada/app")
  })

  test("a project must confirm both the repository and the request before a preview", () => {
    const moved = { ...pull, headSha: "b".repeat(40) }
    const listed = { repository: "Acme/app", pulls: [forkPull, moved] }
    expect(listedPull(pull, listed)).toBe(moved)
    expect(listedPull(forkPull, listed)).toBeUndefined()
    expect(listedPull(pull, { ...listed, host: "github.example" })).toBeUndefined()
    expect(listedPull(pull, { ...listed, pulls: [forkPull] })).toBeUndefined()
    expect(listedPull(pull, { ...listed, pulls: [] })).toBeUndefined()
    expect(listedPull(pull)).toBeUndefined()
  })

  test("polling invalidates an old merge even when the head has not moved", () => {
    expect(mergeChanged(pull, { ...pull, comments: 8 })).toBe(false)
    expect(mergeChanged(pull)).toBe(true)
    for (const change of [
      { base: "main" },
      { headSha: "b".repeat(40) },
      { head: "other" },
      { headRepository: "grace/app" },
      { number: 8 },
      { url: forkPull.url },
      { state: "closed" },
      { merged: true },
      { draft: true },
      { mergeable: "conflicting" },
    ]) {
      expect(mergeChanged(pull, { ...pull, ...change })).toBe(true)
    }
    for (const incomplete of [
      { url: "" },
      { url: "https://github.com/acme/../pull/7" },
      { base: "" },
      { base: "main " },
      { base: "refs/heads/main" },
      { base: "release/.hidden" },
      { headSha: "" },
      { headSha: "abc" },
    ]) {
      const request = { ...pull, ...incomplete }
      expect(mergeChanged(request, request)).toBe(true)
    }
  })
})

describe("the GitHub repository merge dialog", () => {
  const reviewed = {
    number: 7,
    head: { ref: "feature", repo: "ada/app", sha: headSha },
    base: { ref: "release/v1", repo: "acme/app" },
  }

  test("the base repository and branch travel with the head reviewed on a fork", () => {
    expect(repositoryMergeTarget(reviewed, "Acme/App")).toEqual({
      repository: "acme/app",
      base: "release/v1",
      sha: headSha,
    })
    expect(repositoryMergeTarget(reviewed, "ada/app")).toBeUndefined()
    const dotRepo = { ...reviewed, base: { ref: "更新", repo: "acme/.github" } }
    expect(repositoryMergeTarget(dotRepo, "acme/.github")?.base).toBe("更新")
  })

  test("even a matching page cannot turn incomplete or malformed values into a merge", () => {
    for (const repo of [undefined, "", "acme/..", "acme/app/fork", "acme/app?x=1", "-acme/app"]) {
      const request = { ...reviewed, base: { ...reviewed.base, repo } }
      expect(repositoryMergeTarget(request, repo ?? "acme/app")).toBeUndefined()
    }
    for (const ref of ["", " main", "foo..bar", "a/.b", "refs/heads/main", "é".repeat(128)]) {
      const request = { ...reviewed, base: { ...reviewed.base, ref } }
      expect(repositoryMergeTarget(request, "acme/app")).toBeUndefined()
    }
    for (const sha of [
      undefined,
      "",
      "a".repeat(39),
      "b".repeat(64),
      "z".repeat(40),
      headSha + " ",
    ]) {
      const request = { ...reviewed, head: { ...reviewed.head, sha } }
      expect(repositoryMergeTarget(request, "acme/app")).toBeUndefined()
    }
  })
})
