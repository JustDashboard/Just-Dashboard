import { describe, expect, test } from "bun:test"
import { checkedOutPull, checkoutIdentity } from "./checkout-pull"

const head = "a".repeat(40)
const repo = { branch: "main", head: head.slice(0, 7), detached: false }
const branch = {
  name: "main",
  current: true,
  remote: false,
  upstream: "origin/main",
  pushRemote: "personal",
  head: repo.head,
}
const remotes = [
  { name: "origin", fetchUrl: "https://github.com/acme/app.git" },
  { name: "personal", fetchUrl: "git@github.com:ada/App.git" },
]
const pull = {
  url: "https://github.com/acme/app/pull/42",
  number: 42,
  head: "main",
  headSha: head,
  fork: true,
  headRepository: "Ada/app",
}

describe("Terminal's checked-out pull request", () => {
  test("a personal push remote distinguishes same-name forks at the same commit", () => {
    const checkout = checkoutIdentity(repo, [branch], remotes, head)
    expect(checkedOutPull(pull, checkout)).toBe(true)
    for (const change of [
      { headRepository: "grace/app" },
      { headRepository: "acme/app", fork: false },
      { headRepository: undefined },
      { url: "https://git.example/acme/app/pull/42" },
      { head: "Main" },
      { headSha: head.slice(0, 39) + "b" },
      { headSha: repo.head },
      { headSha: undefined },
    ]) {
      expect(checkedOutPull({ ...pull, ...change }, checkout)).toBe(false)
    }
  })

  test("incomplete or inconsistent local reads leave Check out available", () => {
    for (const checkout of [
      checkoutIdentity({ ...repo, detached: true }, [branch], remotes, head),
      checkoutIdentity({ ...repo, head: undefined }, [branch], remotes, head),
      checkoutIdentity({ ...repo, head: "bbbbbbb" }, [branch], remotes, head),
      checkoutIdentity(repo, [{ ...branch, head: "bbbbbbb" }], remotes, head),
      checkoutIdentity(repo, [{ ...branch, current: false }], remotes, head),
      checkoutIdentity(repo, [{ ...branch, pushRemote: "" }], remotes, head),
      checkoutIdentity(repo, [branch], [], head),
      checkoutIdentity(repo, [branch], remotes, repo.head),
      checkoutIdentity(repo, [branch], remotes),
    ]) {
      expect(checkout).toBeUndefined()
      expect(checkedOutPull(pull, checkout)).toBe(false)
    }
  })
})
