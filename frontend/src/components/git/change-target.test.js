import { expect, test } from "bun:test"
import {
  checkChanges,
  checkoutHead,
  commitTarget,
  currentCheckout,
  discardTarget,
  operationTarget,
  pushTarget,
  stageTarget,
  standalonePushTarget,
} from "./change-target"

const repo = { path: "/srv/app", branch: "main", head: "abc1234", remote: "origin" }
const tracked = {
  path: "a",
  index: "M",
  worktree: "M",
  label: "modified",
  staged: true,
  unstaged: true,
}
const other = { path: "b", label: "untracked", staged: false, unstaged: true }
const status = {
  repo,
  files: [tracked, other],
  identity: { name: "Ada", email: "ada@example.com" },
}

test("a discard and a commit follow the checkout, branch and tip independently", () => {
  for (const change of [
    { path: "/srv/lib" },
    { branch: "next" },
    { head: "def5678" },
    { detached: true },
    { worktree: true, main: "/srv/other" },
  ]) {
    const moved = { ...status, repo: { ...repo, ...change } }
    expect(checkoutHead(moved.repo)).not.toBe(checkoutHead(repo))
    for (const action of ["tracked", "everything", { file: "a" }]) {
      expect(discardTarget(moved, action)).not.toBe(discardTarget(status, action))
    }
    expect(commitTarget(moved, false)).not.toBe(commitTarget(status, false))
  }
})

test("a discard tracks work at risk and refuses a missing or no longer actionable target", () => {
  const more = { ...status, files: [tracked, { ...other, path: "c" }] }
  expect(discardTarget(more, "tracked")).toBe(discardTarget(status, "tracked"))
  expect(discardTarget(more, "everything")).not.toBe(discardTarget(status, "everything"))
  expect(discardTarget(more, { file: "b" })).toBeUndefined()
  expect(discardTarget({ ...status, files: [other] }, "tracked")).toBeUndefined()
  expect(discardTarget({ ...status, files: [] }, "everything")).toBeUndefined()
  expect(
    discardTarget({ ...status, repo: { ...repo, head: undefined } }, "everything"),
  ).toBeUndefined()
  for (const change of [{ label: "conflicted" }, { unstaged: false }]) {
    const changed = { ...status, files: [{ ...tracked, ...change }] }
    expect(discardTarget(changed, { file: "a" })).toBeUndefined()
  }
})

test("a commit checks its index and identity, and a push checks where it will go", () => {
  const commit = commitTarget(status, false)
  expect(commitTarget({ ...status, files: [tracked] }, false)).toBe(commit)
  for (const change of [
    { files: [{ ...tracked, path: "b" }] },
    { files: [{ ...tracked, index: "D" }] },
    { files: [tracked, { ...other, label: "conflicted" }] },
    { identity: { ...status.identity, email: "other@example.com" } },
    { operation: "merge" },
  ]) {
    expect(commitTarget({ ...status, ...change }, false)).not.toBe(commit)
  }
  const moved = { ...status, repo: { ...repo, upstream: "origin/next" } }
  expect(commitTarget(moved, false)).toBe(commit)
  expect(commitTarget(moved, true)).not.toBe(commitTarget(status, true))
  expect(pushTarget(moved)).not.toBe(pushTarget(status))
  expect(pushTarget({ ...status, repo: { ...repo, head: "def5678" } })).toBe(pushTarget(status))
})

test("standalone Push, stage, unstage and the operation follow the reviewed checkout", () => {
  const merge = { ...status, operation: "merge", checkoutVersion: "first" }
  for (const target of [
    standalonePushTarget,
    operationTarget,
    (s) => stageTarget(s, false, "a"),
    (s) => stageTarget(s, true, "a"),
    (s) => stageTarget(s, false),
    (s) => stageTarget(s, true),
  ]) {
    expect(target(merge)).toBeDefined()
    for (const update of [
      { repo: { ...repo, branch: "next" } },
      { repo: { ...repo, head: "abc4567" } },
      { operation: "rebase" },
      { checkoutVersion: "another merge at the same HEAD" },
    ]) {
      expect(target({ ...merge, ...update })).not.toBe(target(merge))
    }
  }
  expect(operationTarget(status)).toBeUndefined()
  expect(operationTarget({ ...status, operation: "bisect" })).toBeUndefined()
  expect(operationTarget({ ...merge, files: [tracked] })).not.toBe(operationTarget(merge))
  for (const update of [
    { repo: { ...repo, remote: "fork" } },
    { repo: { ...repo, upstream: "fork/next" } },
    { repo: { ...repo, gone: true } },
    { pushVersion: "changed-push-url" },
  ]) {
    const changed = { ...status, ...update }
    expect(standalonePushTarget(changed)).not.toBe(standalonePushTarget(status))
    expect(pushTarget(changed)).not.toBe(pushTarget(status))
  }
})

test("the requested side must still have work to stage or unstage", () => {
  const more = { ...status, files: [...status.files, { ...other, path: "c" }] }
  expect(stageTarget(more, false)).not.toBe(stageTarget(status, false))
  expect(stageTarget(more, true)).toBe(stageTarget(status, true))
  expect(stageTarget(status, true, "b")).toBeUndefined()
  expect(stageTarget(status, false, "missing")).toBeUndefined()
  expect(stageTarget({ ...status, files: [other] }, true)).toBeUndefined()
  const conflict = { ...status, files: [{ ...tracked, label: "conflicted" }] }
  expect(stageTarget(conflict, false, "a")).toBeUndefined()
  expect(stageTarget(conflict, true, "a")).toBeUndefined()
})

test("a fresh status is required at the press and supplies the server precondition", async () => {
  const real = globalThis.fetch
  const { signal } = new AbortController()
  let refreshed = 0
  let reads = 0
  const data = { ...status, operation: "merge", checkoutVersion: "reviewed" }
  const poll = { data, loading: false, refresh: () => refreshed++ }
  let answer = data
  globalThis.fetch = async () => {
    reads++
    return Response.json(answer)
  }
  try {
    for (const update of [{ loading: true }, { error: new Error() }, { data: undefined }]) {
      const waiting = { ...poll, ...update }
      expect(currentCheckout(repo.path, waiting)).toBe(false)
      await expect(checkChanges(repo.path, waiting, signal, operationTarget)).rejects.toThrow(
        "Wait for the current checkout",
      )
    }
    expect(reads).toBe(0)
    expect(await checkChanges(repo.path, poll, signal, operationTarget)).toEqual({
      path: repo.path,
      expectedCheckout: "reviewed",
    })
    answer = { ...data, operation: "rebase" }
    await expect(checkChanges(repo.path, poll, signal, operationTarget)).rejects.toThrow(
      "The checkout changed",
    )
    expect(reads).toBe(2)
    expect(refreshed).toBe(1)
  } finally {
    globalThis.fetch = real
  }
})
