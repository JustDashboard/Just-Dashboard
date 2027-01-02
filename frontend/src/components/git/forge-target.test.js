import { afterEach, expect, test } from "bun:test"
import { answers } from "@/lib/answers"
import { checkForgeAccount, readForgeAccount, reviewChoice, sameForgeAccount } from "./forge-target"

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  answers.forget()
})

const account = {
  configured: true,
  kind: "gitlab",
  url: "https://git.example.com/team",
  project: "owner/repo",
  login: "ada",
  defaultBranch: "main",
}

test("the saved connection includes the server subpath and the token revision", () => {
  expect(sameForgeAccount(account, { ...account })).toBe(true)
  for (const change of [
    { configured: false },
    { kind: "gitea" },
    { url: "https://git.example.com" },
    { project: "owner/other" },
    { login: "bob" },
    { revision: "rotated" },
  ]) {
    expect(sameForgeAccount(account, { ...account, ...change })).toBe(false)
  }
  expect(sameForgeAccount({ ...account, revision: "one" }, { ...account, revision: "two" })).toBe(
    false,
  )
})

test("opening setup and confirming a change both bypass a just-remembered connection", async () => {
  const text = JSON.stringify(account)
  const address = "/git/forge/?path=%2Fsrv%2Fapp"
  answers.keep(address, { text, size: text.length }, answers.mark())
  const seen = []
  globalThis.fetch = async (url) => {
    seen.push(url)
    return Response.json({ ...account, url: "https://elsewhere.example.com" })
  }
  for (const purpose of ["editor", "write"]) {
    await expect(
      checkForgeAccount("/srv/app", account, answers.session(), purpose),
    ).rejects.toMatchObject({
      code: "forge_account_changed",
    })
  }
  expect(seen).toEqual(["/api/v1" + address, "/api/v1" + address])
})

test("an unreadable or incomplete connection never opens a token form", async () => {
  for (const reply of [
    {},
    { ...account, url: "" },
    { ...account, project: 42 },
    { ...account, login: "" },
    { ...account, revision: "" },
  ]) {
    globalThis.fetch = async () => Response.json(reply)
    await expect(readForgeAccount("/srv/app", answers.session())).rejects.toThrow(
      "could not be read",
    )
  }
  globalThis.fetch = async () => Response.json({ configured: false })
  expect(await readForgeAccount("/srv/app", answers.session())).toEqual({ configured: false })
})

test("approving, requesting changes and merging all need a new choice after a push", () => {
  const sha = "a".repeat(40)
  const next = "b".repeat(40)
  for (const action of ["approve", "request_changes", "merge"]) {
    const choice = { action, sha }
    expect(reviewChoice(choice, sha)).toBe(choice)
    const changed = reviewChoice(choice, next)
    expect(changed).toEqual({ action: "", sha: next })
    expect(reviewChoice(changed, sha).action).toBe("")
    expect(reviewChoice({ action, sha: next }, next).action).toBe(action)
  }
  const comment = { action: "comment", sha }
  expect(reviewChoice(comment, next)).toBe(comment)
})
