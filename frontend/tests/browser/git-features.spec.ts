import { expect, test, type Page } from "@playwright/test"
import { heldResponse, recordProgress } from "./progress-recording"
import { risen } from "./risen"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectPhoneBack } from "./phone-screen"
import { editorKey } from "./editor-key"

const now = "2026-09-22T12:00:00Z"
const sha = "a".repeat(40)
const previous = "b".repeat(40)
const repo = {
  path: "/srv/app",
  name: "app",
  branch: "main",
  head: sha,
  upstream: "origin/main",
  remote: "https://github.com/acme/app.git",
  dirty: false,
  changes: 0,
  staged: 0,
  untracked: 0,
  conflicts: 0,
  ahead: 0,
  behind: 0,
  detached: false,
  author: "Ada",
  subject: "Initial version",
  commitAt: now,
}
const commit = {
  sha,
  short: sha.slice(0, 7),
  subject: "Initial version",
  author: "Ada",
  email: "ada@example.com",
  at: now,
  insertions: 1,
  deletions: 0,
  files: 1,
  isMerge: false,
  parents: [],
}
const change = { path: "a.txt", status: "modified", insertions: 1, deletions: 1 }
const branch = {
  name: "main",
  current: true,
  remote: false,
  ahead: 0,
  behind: 0,
  upstream: "origin/main",
  subject: "Initial version",
}
type Request = { path: string; body: Record<string, unknown>; query: URLSearchParams }

async function fixture(
  page: Page,
  readonly = false,
  mode: "normal" | "conflict" | "partial" | "staged" | "github" | "gitlab" | "gitea" = "normal",
  opts: {
    fork?: boolean
    preview?: boolean
    cleanupFailed?: boolean
    twoProjects?: boolean
    pullState?: () => string
    pullBase?: () => string
    trackingWarning?: string
    projectRepository?: string
    origin?: string
    conflictVersion?: () => string
  } = {},
) {
  const requests: Request[] = []
  let resolved = false
  let operation = mode === "conflict" ? "merge" : ""
  let patchVersion = 0
  let forge = {
    configured: mode === "gitlab" || mode === "gitea",
    revision: "connection-one",
    kind: mode === "gitea" ? "gitea" : "gitlab",
    url: "https://git.example.com",
    project: "acme/app",
    login: "ada",
    defaultBranch: "main",
  }
  const pull = {
    number: 7,
    title: "Review this change",
    body: "Description",
    state: "open",
    head: "feature",
    base: "main",
    sha,
    headSha: sha,
    baseSha: previous,
    url: "https://github.com/acme/app/pull/7",
    draft: false,
    files: 1,
    additions: 1,
    deletions: 1,
    comments: 1,
    fork: opts.fork,
    headRepository: opts.fork ? "mallory/app" : "acme/app",
  }
  const preview = {
    id: 1,
    triggerId: 2,
    providerRef: "7",
    environmentId: 12,
    environmentSlug: "pr-7",
    state: "open",
    updatedAt: now,
    number: 7,
    projectId: 4,
    origin: "dashboard",
    title: pull.title,
    revision: sha,
    headRevision: sha,
    liveReleaseId: 3,
    address: {
      kind: "tailnet",
      url: "https://vps.tail.ts.net:21000",
      port: 21000,
      published: true,
    },
    // Closed, and the run that was to remove it was cancelled: its
    // containers are still there, which is the thing to retry.
    ...(opts.cleanupFailed
      ? {
          state: "closed",
          liveReleaseId: undefined,
          address: {
            kind: "tailnet",
            url: "https://vps.tail.ts.net:21000",
            port: 21000,
            published: false,
          },
          lastRun: {
            id: 77,
            runNumber: 2,
            state: "cancelled",
            operation: "preview_remove",
            requestedAt: now,
          },
        }
      : {}),
  }
  const built = opts.preview || opts.cleanupFailed
  // The pull-request summary: the checkout's open requests joined to the
  // project deploying it, which is what puts "Test this pull request" on a row.
  const summary = {
    available: true,
    repos: [
      {
        path: "/srv/app",
        repository: "acme/app",
        pulls: [{ ...pull, preview: built ? preview : null }],
        deployments: [
          { projectId: 4, name: "app", environmentId: 9 },
          ...(opts.twoProjects ? [{ projectId: 5, name: "app", environmentId: 14 }] : []),
        ],
      },
    ],
  }
  const project = {
    repository: opts.projectRepository ?? "acme/app",
    host: "github.com",
    available: true,
    identity: "cli",
    checkoutPath: "/srv/app",
    pulls: opts.projectRepository
      ? [
          {
            ...pull,
            title: "Another repository's request",
            url: `https://github.com/${opts.projectRepository}/pull/7`,
          },
        ]
      : [pull],
    previews: built ? [preview] : [],
    production: {
      environmentId: 9,
      automatic: true,
      intervalSeconds: 5,
      awaitingFirstDeployment: false,
    },
    tailnet: { available: true, running: true, hostname: "vps.tail.ts.net", httpsEnabled: true },
    compose: false,
    localCheckout: false,
    internalPort: 3000,
    releaseTasks: 0,
  }
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const body = req.postDataJSON() ?? {}
    requests.push({ path, body, query: url.searchParams })
    if (path === "/git/conflict/resolve" && req.method() === "POST") resolved = true
    if (
      (path === "/git/operation/continue" || path === "/git/operation/abort") &&
      req.method() === "POST"
    )
      operation = ""
    if (path === "/git/patch/stage" && req.method() === "POST") patchVersion++
    let response: unknown = []
    if (req.method() === "POST") response = { command: "git", output: "Done.", ok: true }
    else
      switch (path) {
        case "/auth/session":
          response = {
            authenticated: true,
            needsTotp: false,
            needsEnrollment: false,
            require2fa: false,
            capabilities: readonly
              ? ["read"]
              : [
                  "read",
                  "file.write",
                  "service.control",
                  "destructive",
                  "terminal",
                  "system.admin",
                ],
            user: {
              id: 1,
              username: "operator",
              role: readonly ? "readonly" : "admin",
              totpEnabled: true,
              disabled: false,
              mustChangePassword: false,
              createdAt: now,
            },
          }
          break
        case "/updates/self":
          response = { current: "0.6.7", latest: "0.6.7" }
          break
        case "/git/":
          response = { available: true, repos: [{ ...repo, remote: opts.origin ?? repo.remote }] }
          break
        case "/git/status":
          response = {
            repo,
            operation,
            files:
              mode === "conflict" && !resolved
                ? [
                    {
                      path: "a.txt",
                      index: "U",
                      worktree: "U",
                      label: "conflicted",
                      staged: false,
                      unstaged: true,
                    },
                  ]
                : mode === "partial" || mode === "staged"
                  ? [
                      {
                        path: "a.txt",
                        index: mode === "staged" ? "M" : "",
                        worktree: mode === "partial" ? "M" : "",
                        label: "modified",
                        staged: mode === "staged",
                        unstaged: mode === "partial",
                      },
                    ]
                  : [],
            clean: true,
            stashes: 0,
            identity: { name: "Ada", email: "ada@example.com" },
          }
          break
        case "/git/conflict":
          response = {
            file: "a.txt",
            version: opts.conflictVersion?.() ?? "conflict0",
            operation: "merge",
            editable: true,
            base: { present: true, content: "one\n", binary: false },
            ours: { present: true, content: "current\n", binary: false },
            theirs: { present: true, content: "incoming\n", binary: false },
            result: "<<<<<<< HEAD\ncurrent\n=======\nincoming\n>>>>>>> feature\n",
          }
          break
        case "/git/patch":
          response = {
            file: "a.txt",
            staged: mode === "staged",
            version: `patch-${patchVersion}`,
            lines: [5, 6],
            body: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,3 @@\n one\n+second\n+third\n",
          }
          break
        case "/git/github/":
          response = {
            available: true,
            account: { loggedIn: mode === "github", login: "ada", gitConfigured: true },
          }
          break
        case "/git/github/repo":
          response = {
            nameWithOwner: "acme/app",
            defaultBranch: "main",
            url: "https://github.com/acme/app",
            private: true,
          }
          break
        case "/git/github/pulls":
          response = [pull]
          break
        case "/git/github/pulls/7":
          response = {
            ...pull,
            state: opts.pullState?.() ?? pull.state,
            base: opts.pullBase?.() ?? pull.base,
          }
          break
        case "/git/pull-requests":
          response = mode === "github" ? summary : { available: true, repos: [] }
          break
        case "/deploy/4/pull-requests":
          response = project
          break
        case "/git/github/issues":
          response = [
            {
              number: 9,
              title: "Crash on start",
              url: "https://github.com/acme/app/issues/9",
              state: "open",
              author: "Ada",
              createdAt: now,
              updatedAt: now,
              comments: 2,
              labels: ["bug"],
            },
          ]
          break
        case "/git/github/pulls/7/checks":
          response = [
            {
              name: "unit-tests",
              status: "completed",
              conclusion: "success",
              url: "https://github.com/acme/app/runs/1",
              app: "GitHub Actions",
            },
            { name: "lint-check", status: "in_progress", app: "GitHub Actions" },
          ]
          break
        case "/git/github/pulls/7/files":
          response = {
            headSha: sha,
            hasMore: false,
            limited: false,
            files: [
              {
                filename: "a.txt",
                status: "modified",
                additions: 1,
                deletions: 1,
                patch: "@@ -1 +1 @@\n-old\n+reviewed",
              },
            ],
          }
          break
        case "/git/github/pulls/7/conversation":
          response = {
            entries: [
              { id: 1, kind: "comments", author: "Ada", body: "Existing conversation", at: now },
            ],
            hasMore: false,
          }
          break
        case "/git/github/runs":
          response = [
            {
              id: 11,
              name: "Build",
              workflow: "Build workflow",
              status: "completed",
              conclusion: "failure",
              url: "https://github.com/acme/app/actions/runs/11",
            },
          ]
          break
        case "/git/github/runs/11":
          response = {
            name: "Build workflow",
            status: "completed",
            conclusion: "failure",
            url: "https://github.com/acme/app/actions/runs/11",
            jobs: [
              {
                databaseId: 12,
                name: "Unit tests",
                conclusion: "failure",
                status: "completed",
                steps: [
                  { number: 1, name: "Run tests", conclusion: "failure", status: "completed" },
                ],
              },
            ],
          }
          break
        case "/git/github/runs/11/log":
          response = { body: "Test failed: expected 42, received 1" }
          break
        case "/git/rebase/plan":
          response = {
            head: sha,
            base: previous,
            items: [
              { sha, action: "pick", message: "First local commit" },
              { sha: "c".repeat(40), action: "pick", message: "Second local commit" },
            ],
          }
          break
        case "/git/submodules":
          response = [
            {
              name: "lib",
              path: "vendor/lib",
              url: "https://example.com/lib.git",
              initialized: true,
              head: sha,
              expected: sha,
              dirty: false,
            },
          ]
          break
        case "/git/lfs":
          response = {
            available: true,
            version: "git-lfs/3.6.1",
            status: "Objects to be committed",
            files: "asset.bin",
            patterns: "*.bin",
          }
          break
        case "/git/patch/export":
          response = {
            body: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n",
          }
          break
        case "/git/forge/":
          response = forge
          break
        case "/git/forge/requests":
          response = { requests: [pull], hasMore: false }
          break
        case "/git/forge/requests/7":
          response = pull
          break
        case "/git/forge/requests/7/files":
          response = {
            files: [{ path: "a.txt", diff: "@@ -1 +1 @@\n-old\n+provider", omitted: false }],
            hasMore: false,
          }
          break
        case "/git/forge/requests/7/conversation":
          response = {
            comments: [{ id: 1, author: "Ada", body: "Provider discussion", at: now }],
            hasMore: false,
          }
          break
        case "/git/roots":
          response = { roots: ["/srv"] }
          break
        case "/git/match-remote":
          response = {
            remote: "origin",
            branch: "main",
            stash: 0,
            delete: [{ name: "finished", head: sha }],
            update: [],
            unique: [{ name: "only-here", head: sha, commits: 2 }],
            inUse: [],
            staleRefs: ["pr/1"],
            staleRemotes: ["pr"],
          }
          break
        case "/git/log":
          response = [commit]
          break
        case "/git/branches":
          response = [
            branch,
            { ...branch, name: "feature", current: false, upstream: "" },
            {
              ...branch,
              name: "origin/release",
              current: false,
              remote: true,
              upstream: "",
              remoteName: "origin",
              local: "release",
            },
          ]
          break
        case "/git/commit":
          response = { ...commit, changes: [change] }
          break
        case "/git/signature":
          response = { status: "N" }
          break
        case "/git/reflog":
          response = [
            {
              sha: previous,
              selector: "HEAD@{0}",
              message: "reset: moving to HEAD~1",
              author: "Ada",
              at: now,
            },
          ]
          break
        case "/git/blame":
          response = {
            ref: sha,
            file: "a.txt",
            hasMore: false,
            lines: [
              {
                sha,
                line: 1,
                originalLine: 1,
                author: "Ada",
                at: now,
                subject: "Initial version",
                content: "one",
              },
            ],
          }
          break
        case "/git/worktrees":
          response = [
            {
              path: "/srv/app",
              branch: "main",
              head: sha,
              current: true,
              main: true,
              accessible: true,
            },
            {
              path: "/srv/hotfix",
              branch: "hotfix",
              head: sha,
              current: false,
              main: false,
              accessible: true,
            },
          ]
          break
        case "/git/remotes":
          response = [{ name: "origin", fetchUrl: "https://github.com/acme/app.git" }]
          break
        case "/git/compare":
          response = {
            base: "main",
            head: "feature",
            baseSha: previous,
            headSha: sha,
            ahead: 1,
            behind: 0,
            commits: [commit],
            files: 1,
            insertions: 1,
            deletions: 1,
            changes: [change],
          }
          break
        case "/git/compare/diff":
          response = {
            diff: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n",
          }
          break
        case "/git/graph": {
          // Two commits, a page each: the tip on the first page with an edge
          // running off its foot, and its parent arriving on the second.
          const skip = Number(url.searchParams.get("skip"))
          response = {
            commits: [
              skip === 0
                ? { ...commit, parents: [previous], col: 0, parentLanes: [0] }
                : { ...commit, sha: previous, short: previous.slice(0, 7), col: 0 },
            ],
            lanes: 1,
            skip,
            hasMore: skip === 0,
            total: skip === 0 ? 2 : undefined,
          }
          break
        }
        case "/files/list":
          response = {
            path: "/srv/app",
            entries: [
              {
                name: "a.txt",
                path: "/srv/app/a.txt",
                size: 4,
                isDir: false,
                mode: "0644",
                modified: now,
              },
            ],
          }
          break
        case "/files/read":
          response = {
            path: "/srv/app/a.txt",
            content: "one\n",
            revision: "opened",
            size: 4,
            binary: false,
            language: "plaintext",
          }
          break
      }
    if (path === "/git/clone" && req.method() === "POST")
      response = { path: "/srv/new", result: { ok: true } }
    if (path === "/git/patch/check" && req.method() === "POST")
      response = { version: "checked-patch", summary: "1 file changed", files: ["a.txt"] }
    if (path === "/git/forge/account" && req.method() === "POST") {
      forge = {
        ...forge,
        kind: String(body.kind),
        url: String(body.url),
        project: String(body.project),
        configured: true,
        revision: "connection-two",
      }
      response = forge
    }
    if (path === "/git/forge/requests" && req.method() === "POST") response = pull
    if (path === "/git/github/pulls" && req.method() === "POST")
      response = { ...pull, trackingWarning: opts.trackingWarning }
    if (path === "/deploy/4/pull-requests/7/preview" && req.method() === "POST")
      response = {
        preview,
        runId: 42,
        copied: ["DATABASE_URL"],
        skipped: [],
        address: { ...preview.address, published: false },
        variablesFromProduction: true,
      }
    if (path === "/deploy/4/runs/77/retry" && req.method() === "POST")
      response = { id: 78, runNumber: 3, state: "queued", operation: "preview_remove" }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  return requests
}

async function openAction(page: Page, name: string) {
  await page.getByRole("button", { name: "More git actions" }).click()
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click()
}

for (const [width, reducedMotion] of [
  [390, "reduce"],
  [1440, "no-preference"],
] as const) {
  test(`pull review controls wait for the reading above them at ${width}`, async ({ page }) => {
    await fixture(page, false, "github")
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ reducedMotion })
    const base = "/git/github/pulls/7"
    const checks = await heldResponse(page, base + "/checks", [], 200, "GET")
    const comments = await heldResponse(
      page,
      base + "/conversation",
      { entries: [], hasMore: false },
      200,
      "GET",
    )
    const conversation = page.getByRole("tab", { name: "Conversation" })
    const box = page.getByRole("form", { name: "Comment on #7" })
    try {
      await page.goto("/git?repo=%2Fsrv%2Fapp&pull=7")
      // Both reads start together. Each answer releases only the controls below it.
      await expect.poll(() => [checks.calls(), comments.calls()]).toEqual([1, 1])
      await expect(conversation).toBeHidden()
      checks.release()
      await expect(conversation).toBeVisible()
      await expect(box).toBeHidden()
      const tab = (await conversation.boundingBox())!
      comments.release()
      await expect(box).toBeVisible()
      expect((await conversation.boundingBox())!.y).toBeCloseTo(tab.y, 0)
    } finally {
      checks.release()
      comments.release()
    }
    await box.getByRole("textbox", { name: "Comment", exact: true }).fill("Keep this draft")
    await page.getByRole("tab", { name: /Files changed/ }).click()
    await conversation.click()
    await expect(box.getByRole("textbox", { name: "Comment", exact: true })).toHaveValue(
      "Keep this draft",
    )
  })
}

test("pull request files and conversation stay in the preview", async ({ page }) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: /Review this change/ }).click()
  // The conversation is what a request opens on; the files are a tab beside it.
  await expect(page.getByText("Existing conversation")).toBeVisible()
  await page.getByRole("tab", { name: /Files changed/ }).click()
  await page.getByRole("button", { name: /a.txt.*\+1/ }).click()
  await expect(page.locator("pre").filter({ hasText: "+reviewed" })).toBeVisible()
  const query = seen.find((r) => r.path === "/git/github/pulls/7/files")?.query
  expect(query?.get("head")).toBe(sha)
  expect(query?.get("repository")).toBe("https://github.com/acme/app")
  expect(query?.get("base")).toBe("main")
  await page.getByRole("tab", { name: /Conversation/ }).click()
  await expect(page.getByText("Existing conversation")).toBeVisible()
})

// A verdict is pinned to the commit the files were read at; a comment is not
// a verdict and goes to the conversation as one. Both are written in the box
// under the conversation rather than in a dialog over it.
for (const [label, event] of [
  ["Approve", "APPROVE"],
  ["Request changes", "REQUEST_CHANGES"],
]) {
  test(`GitHub ${label.toLowerCase()} publishes the reviewed commit`, async ({ page }) => {
    const seen = await fixture(page, false, "github")
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await page.getByRole("tab", { name: "GitHub" }).click()
    await page.getByRole("button", { name: /Review this change/ }).click()
    const box = page.getByRole("form", { name: "Comment on #7" })
    await box.getByRole("radio", { name: label, exact: true }).click()
    await box.getByRole("textbox", { name: "Comment", exact: true }).fill("Reviewed these changes")
    await box.getByRole("button", { name: label, exact: true }).click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Publish review", exact: true })
      .click()
    await expect
      .poll(() => seen.find((r) => r.path.endsWith("/review"))?.body)
      .toEqual({
        event,
        body: "Reviewed these changes",
        headSha: sha,
        base: "main",
        repository: "https://github.com/acme/app",
      })
  })
}

test("the shelf merges the listed repository even when origin is its fork", async ({ page }) => {
  const seen = await fixture(page, false, "github", { origin: "https://github.com/ada/app.git" })
  await page.goto("/git")
  await expect(page.getByText("ada/app", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "More actions for #7" }).click()
  await page.getByRole("menuitem", { name: /^Merge/ }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #7" })
  await expect(dialog).toContainText("acme/app")
  await expect(dialog).not.toContainText("ada/app")
  await expect(dialog).toContainText(sha)
  await dialog.getByRole("button", { name: "Merge on GitHub" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/github/pulls/7/merge")?.body)
    .toEqual({
      method: "merge",
      deleteBranch: true,
      repository: "https://github.com/acme/app",
      base: "main",
      headSha: sha,
    })
})

test("a server-side target change blocks retrying the same confirmation", async ({ page }) => {
  await fixture(page, false, "github")
  let attempts = 0
  await page.route("**/api/v1/git/github/pulls/7/merge**", (route) => {
    attempts++
    return route.fulfill({
      status: 409,
      json: { error: { code: "pull_request_changed", message: "Repository changed" } },
    })
  })
  await page.goto("/git")
  await page.getByRole("button", { name: "More actions for #7" }).click()
  await page.getByRole("menuitem", { name: /^Merge/ }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #7" })
  const confirm = dialog.getByRole("button", { name: "Merge on GitHub" })
  await confirm.click()
  await expect(dialog.getByRole("alert")).toContainText("review #7 again")
  await expect(confirm).toBeDisabled()
  expect(attempts).toBe(1)
})

test("a same-commit retarget blocks an open merge and the pending verdict", async ({ page }) => {
  let base = "release"
  const seen = await fixture(page, false, "github", { pullBase: () => base })
  await page.goto("/git?repo=%2Fsrv%2Fapp&pull=7")
  const preview = page.locator("[data-slot=git-preview]")
  const box = page.getByRole("form", { name: "Comment on #7" })
  await box.getByRole("radio", { name: "Approve", exact: true }).click()
  await preview.getByRole("button", { name: "Merge", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #7" })
  const confirm = dialog.getByRole("button", { name: "Merge on GitHub" })
  await expect(dialog).toContainText("release")
  await expect(confirm).toBeEnabled()
  base = "main"
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(dialog.getByRole("alert")).toContainText("review #7 again")
  await expect(dialog).toContainText("release")
  await expect(confirm).toBeDisabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(box.getByRole("button", { name: "Approve" })).toBeDisabled()
  await preview.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(box.getByRole("button", { name: "Approve" })).toBeEnabled()
  await preview.getByRole("button", { name: "Merge", exact: true }).click()
  await expect(dialog).toContainText("main")
  await expect(confirm).toBeEnabled()
  expect(seen.some((r) => /\/(merge|review)$/.test(r.path))).toBe(false)
})

test("a project with another repository's #7 cannot build the selected request", async ({
  page,
}) => {
  const seen = await fixture(page, false, "github", { projectRepository: "ada/app" })
  await page.goto("/git")
  await page.getByRole("button", { name: "More actions for #7" }).click()
  await page.getByRole("menuitem", { name: /^Test this pull request/ }).click()
  const dialog = page.getByRole("dialog", { name: "Test #7" })
  await expect(dialog).toContainText("could not confirm the same open pull request")
  await expect(dialog).toContainText("acme/app")
  await expect(dialog).not.toContainText("ada/app")
  await expect(dialog).toContainText("Review this change")
  await expect(dialog).not.toContainText("Another repository's request")
  await expect(dialog.getByRole("button", { name: "Build preview" })).toBeDisabled()
  expect(seen.some((r) => r.path.endsWith("/preview"))).toBe(false)
})

test("a closed pull keeps its review draft and requires an explicit switch to comment", async ({
  page,
}) => {
  let state = "open"
  const seen = await fixture(page, false, "github", { pullState: () => state })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: /Review this change/ }).click()
  const box = page.getByRole("form", { name: "Comment on #7" })
  const text = box.getByRole("textbox", { name: "Comment", exact: true })
  await box.getByRole("radio", { name: "Approve", exact: true }).click()
  await text.fill("Keep this text")
  state = "closed"
  await page.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(box).toContainText("no longer open")
  await expect(box.getByRole("button", { name: "Approve" })).toBeDisabled()
  await text.press("Control+Enter")
  await box.getByRole("radio", { name: "Comment", exact: true }).click()
  await expect(text).toHaveValue("Keep this text")
  await text.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true })
  await text.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, repeat: true })
  await expect(text).toHaveValue("Keep this text")
  expect(seen.some((r) => /\/(comment|review)$/.test(r.path))).toBe(false)
  await text.press("Control+Enter")
  await expect
    .poll(() => seen.filter((r) => r.path.endsWith("/comment")).map((r) => r.body))
    .toEqual([{ body: "Keep this text", repository: "https://github.com/acme/app" }])
})

test("Actions jobs expose step logs and failure filtering", async ({ page }) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("tab", { name: "Actions" }).click()
  await page.getByRole("button", { name: /Build workflow/ }).click()
  await page.getByRole("button", { name: /Unit tests/ }).click()
  await expect(page.getByText("Test failed: expected 42, received 1")).toBeVisible()
  await page.getByRole("combobox", { name: "Workflow step" }).click()
  await page.getByRole("option", { name: /Run tests/ }).click()
  await page.getByRole("button", { name: "Failed only" }).click()
  await expect
    .poll(() =>
      seen
        .filter((r) => r.path.endsWith("/11/log"))
        .at(-1)
        ?.query.get("step"),
    )
    .toBe("Run tests")
  await expect
    .poll(() =>
      seen
        .filter((r) => r.path.endsWith("/11/log"))
        .at(-1)
        ?.query.get("failed"),
    )
    .toBe("true")
  const before = seen.filter((r) => r.path.endsWith("/11/log")).length
  await page.getByRole("button", { name: "Reload log" }).click()
  await expect
    .poll(() => seen.filter((r) => r.path.endsWith("/11/log")).length)
    .toBeGreaterThan(before)
  const selected = seen.filter((r) => r.path.endsWith("/11/log")).at(-1)!.query
  expect(selected.get("step")).toBe("Run tests")
  expect(selected.get("failed")).toBe("true")
  expect(selected.get("job")).toBeTruthy()
})

test("local rebase preserves the chosen order and edited message", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Edit local history")
  await page.getByRole("textbox", { name: "Rebase base" }).fill("origin/main")
  await page.getByRole("button", { name: "Load commits" }).click()
  await page.getByRole("button", { name: "Move commit 2 earlier" }).click()
  await page.getByRole("combobox", { name: "Action for commit 1" }).click()
  await page.getByRole("option", { name: "Edit message", exact: true }).click()
  await page.getByRole("textbox", { name: "Message for commit 1" }).fill("Reworded commit")
  await page.getByRole("button", { name: "Apply rebase", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Apply rebase" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/rebase")?.body)
    .toEqual({
      head: sha,
      base: previous,
      items: [
        { sha: "c".repeat(40), action: "reword", message: "Reworded commit" },
        { sha, action: "pick", message: "First local commit" },
      ],
    })
})

test("submodules update and confirm deinitialization", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Submodules")
  const actions = page.getByRole("button", { name: "Actions for vendor/lib" })
  await actions.click()
  await page.getByRole("menuitem", { name: "Update to recorded commit" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/submodule")?.body)
    .toEqual({ action: "update", path: "vendor/lib" })
  await actions.click()
  await page.getByRole("menuitem", { name: "Deinitialize", exact: true }).click()
  const confirm = page.getByRole("dialog", { name: "Deinitialize submodule?" })
  await expect(confirm).toContainText("/srv/app/vendor/lib")
  await expect(confirm).toContainText("At the recorded commit")
  await confirm.getByRole("button", { name: "Deinitialize", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/submodule/remove")?.body)
    .toEqual({ action: "deinit", path: "vendor/lib" })
})

for (const [how, send] of [
  ["its button", (page: Page) => page.getByRole("button", { name: "Add submodule" }).click()],
  [
    "Enter in a field",
    (page: Page) => page.getByRole("textbox", { name: "Submodule URL" }).press("Enter"),
  ],
] as const)
  test(`a submodule is added once by ${how}`, async ({ page }) => {
    const seen = await fixture(page)
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "Submodules")
    await page
      .getByRole("textbox", { name: "Submodule URL" })
      .fill("https://example.com/library.git")
    await page.getByRole("textbox", { name: "Submodule directory" }).fill("vendor/new")
    await send(page)
    const added = () => seen.filter((r) => r.path === "/git/submodule").map((r) => r.body)
    await expect
      .poll(added)
      .toEqual([{ action: "add", path: "vendor/new", url: "https://example.com/library.git" }])
  })

test("LFS tracking uses the typed pattern", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Git LFS")
  await expect(page.getByText("asset.bin", { exact: true })).toBeVisible()
  await page.getByRole("textbox", { name: "LFS file pattern" }).fill("*.psd")
  await page.getByRole("button", { name: "Track pattern", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/lfs" && r.body.action)?.body)
    .toEqual({ action: "track", pattern: "*.psd" })
})

test("patch import sends the checked snapshot and exports a download", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Patch exchange")
  await page.getByRole("button", { name: "Prepare patch" }).click()
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download patch" }).click()
  expect((await download).suggestedFilename()).toBe("changes.patch")
  await page.getByRole("button", { name: "Import", exact: true }).click()
  await page.getByRole("textbox", { name: "Patch content" }).fill("sample patch")
  await page.getByRole("button", { name: "Check patch" }).click()
  await expect(page.getByText("1 file changed", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Export", exact: true }).click()
  await page.getByRole("button", { name: "Import", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Patch content" })).toHaveValue("sample patch")
  await expect(page.getByRole("button", { name: "Apply patch", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Check patch", exact: true }).click()
  await page.getByRole("button", { name: "Apply patch", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("/srv/app")
  await page.getByRole("dialog").getByRole("button", { name: "Apply patch" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/patch/import")?.body)
    .toEqual({ body: "sample patch", staged: true, version: "checked-patch" })
})

for (const kind of ["gitlab", "gitea"] as const) {
  test(`${kind} requests expose diffs and publish a pinned review`, async ({ page }) => {
    const seen = await fixture(page, false, kind)
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "GitLab and Gitea")
    await page.getByRole("button", { name: /Review this change/ }).click()
    // The file tree carries an a.txt of its own; wait for the request's before
    // taking the last one, or the click lands in the tree.
    const files = page.getByRole("button", { name: "a.txt", exact: true })
    await expect(files).toHaveCount(2)
    await files.last().click()
    await expect(page.locator("pre").filter({ hasText: "+provider" })).toBeVisible()
    const draft = page.getByRole("textbox", { name: "Provider comment" })
    await draft.fill("Provider review")
    await page.getByRole("tab", { name: "Conversation" }).click()
    await expect(
      page.getByRole("article").filter({ hasText: "Provider discussion" }),
    ).toContainText("Ada")
    await page.getByRole("button", { name: "Reload", exact: true }).click()
    await page.getByRole("tab", { name: "Changed files" }).click()
    await expect(page.locator("pre").filter({ hasText: "+provider" })).toBeVisible()
    await expect(draft).toHaveValue("Provider review")
    await page.getByRole("button", { name: "Publish review", exact: true }).click()
    const review = page.getByRole("dialog")
    await expect(review).toContainText("acme/app #7 · as @ada")
    await expect(review).toContainText(sha)
    await review.getByRole("button", { name: "Publish review" }).click()
    await expect
      .poll(() => seen.find((r) => r.path === "/git/forge/requests/7/action")?.body)
      .toEqual({ action: "comment", method: "merge", body: "Provider review", sha })
  })

  test(`${kind} requires a new approval when a remembered request gets another commit`, async ({
    page,
  }) => {
    // The cache keeps the Date.now function it sees when the page loads.
    const now = Date.now()
    await page.clock.setFixedTime(now)
    const seen = await fixture(page, false, kind)
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "GitLab and Gitea")
    const open = page.getByRole("button", { name: /Review this change/ })
    await open.click()
    await expect(page.getByRole("button", { name: "a.txt", exact: true })).toHaveCount(2)
    await page.getByRole("button", { name: "Back to requests" }).click()
    await page.clock.setFixedTime(now + 10_000)
    const path = "/git/forge/requests/7"
    const detail = await heldResponse(
      page,
      path,
      {
        number: 7,
        title: "Revised change",
        state: "open",
        head: "feature",
        base: "main",
        sha: previous,
        url: "https://git.example.com/acme/app/7",
        body: "Another commit",
        draft: false,
      },
      200,
      "GET",
    )
    await open.click()
    await expect.poll(detail.calls).toBe(1)
    const preview = page.locator("[data-slot=git-preview]")
    await expect(preview.getByText(sha.slice(0, 7), { exact: true })).toBeVisible()
    const draft = page.getByRole("textbox", { name: "Provider comment" })
    await draft.fill("Keep these words")
    const publish = page.getByRole("button", { name: "Publish review", exact: true })
    await expect(publish).toBeDisabled()
    const choice = page.getByRole("combobox", { name: "Provider request action" })
    const approve = async () => {
      await choice.click()
      await page.getByRole("option", { name: "Approve", exact: true }).click()
    }
    await approve()
    await expect(publish).toBeDisabled()
    const files = await heldResponse(
      page,
      path + "/files",
      {
        files: [{ path: "b.txt", diff: "+new", omitted: false }],
        hasMore: false,
      },
      200,
      "GET",
    )
    try {
      detail.release()
      await expect.poll(files.calls).toBe(1)
      await expect(choice).toContainText("Choose an action")
      await expect(page.getByText(/Review commit bbbbbbb/)).toBeVisible()
      await expect(draft).toHaveValue("Keep these words")
      await expect(publish).toBeDisabled()
      await approve()
      await expect(publish).toBeDisabled()
    } finally {
      detail.release()
      files.release()
    }
    await expect(page.getByRole("button", { name: "b.txt" })).toBeVisible()
    await publish.click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText(previous)
    await dialog.getByRole("button", { name: "Publish review" }).click()
    const sent = () => seen.find((r) => r.path === path + "/action")
    await expect
      .poll(() => sent()?.body)
      .toEqual({
        action: "approve",
        method: "merge",
        sha: previous,
        body: kind === "gitlab" ? "" : "Keep these words",
      })
    expect(sent()?.query.get("expectedAccount")).toBe("connection-one")
  })
}

test("a previous provider cannot fill setup while the account is being read", async ({ page }) => {
  const seen = await fixture(page, false, "gitlab")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "GitLab and Gitea")
  const change = page.getByRole("button", { name: "Change account" })
  await expect(change).toBeVisible()
  await page
    .locator("[data-slot=git-preview]")
    .getByRole("button", { name: "Close", exact: true })
    .click()
  const replacement = {
    configured: true,
    revision: "connection-two",
    kind: "gitea",
    login: "bea",
    url: "https://another.example.com/git",
    project: "other/app",
    defaultBranch: "stable",
  }
  const next = await heldResponse(page, "/git/forge/", replacement, 200, "GET")
  try {
    await openAction(page, "GitLab and Gitea")
    await expect.poll(next.calls).toBe(1)
    await expect(change).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0)
  } finally {
    next.release()
  }
  await change.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("combobox", { name: "Git provider" })).toContainText("Gitea")
  await expect(dialog.getByLabel("Provider server URL")).toHaveValue(replacement.url)
  await expect(dialog.getByLabel("Provider project")).toHaveValue(replacement.project)
  await dialog.getByLabel("Provider access token").fill("never-forward")
  const changed = await heldResponse(
    page,
    "/git/forge/",
    { ...replacement, revision: "connection-three", login: "cal" },
    200,
    "GET",
  )
  changed.release()
  await dialog.getByRole("button", { name: "Connect account", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText("Signed in as cal", { exact: true })).toBeVisible()
  expect(seen.some((r) => r.path === "/git/forge/account")).toBe(false)
})

test("disconnect checks the reviewed connection again and leaves a replacement alone", async ({
  page,
}) => {
  const seen = await fixture(page, false, "gitea")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "GitLab and Gitea")
  const disconnect = page.getByRole("button", { name: "Disconnect", exact: true })
  await disconnect.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("https://git.example.com")
  const replacement = await heldResponse(
    page,
    "/git/forge/",
    {
      configured: true,
      revision: "new-token",
      kind: "gitea",
      login: "ada",
      url: "https://git.example.com",
      project: "acme/app",
      defaultBranch: "main",
    },
    200,
    "GET",
  )
  const submit = dialog.getByRole("button", { name: "Disconnect", exact: true })
  try {
    await submit.click()
    await expect.poll(replacement.calls).toBe(1)
    await expect(submit).toBeDisabled()
  } finally {
    replacement.release()
  }
  await expect.poll(replacement.calls).toBeGreaterThanOrEqual(2)
  const sent = () => seen.filter((r) => r.path === "/git/forge/disconnect")
  expect(sent()).toHaveLength(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await disconnect.click()
  await submit.click()
  await expect.poll(() => sent().map((r) => r.query.get("expectedAccount"))).toEqual(["new-token"])
})

test("an account that could not be read is not offered as one to connect", async ({ page }) => {
  await fixture(page, false, "gitea")
  let down = true
  await page.route(
    ({ pathname }) => pathname === "/api/v1/git/forge/",
    (route) =>
      down
        ? route.fulfill({
            status: 500,
            json: { error: { code: "internal", message: "No answer." } },
          })
        : route.fallback(),
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "GitLab and Gitea")
  const unread = page.getByRole("alert").filter({ hasText: "this repository's account" })
  await expect(unread).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect account", exact: true })).toHaveCount(0)
  down = false
  await unread.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("button", { name: "Change account", exact: true })).toBeVisible()
})

test("provider setup submits the token once and reads the connected account", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "GitLab and Gitea")
  await page.getByRole("button", { name: "Connect account", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Provider access token").fill("will-be-discarded")
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Connect account", exact: true }).click()
  await expect(dialog.getByLabel("Provider access token")).toHaveValue("")
  await expect(dialog).toContainText("/srv/app")
  await dialog
    .getByRole("textbox", { name: "Provider server URL" })
    .fill("https://gitlab.example.com")
  await dialog.getByRole("textbox", { name: "Provider project" }).fill("team/app")
  await dialog.getByLabel("Provider access token").fill("test-token")
  await dialog.getByRole("button", { name: "Connect account", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/forge/account")?.body)
    .toEqual({
      kind: "gitlab",
      url: "https://gitlab.example.com",
      project: "team/app",
      token: "test-token",
    })
  await expect(dialog).not.toBeVisible()
  expect(seen.find((r) => r.path === "/git/forge/account")?.query.get("expectedAccount")).toBe(
    "connection-one",
  )
  await expect(page.getByText("Signed in as ada", { exact: true })).toBeVisible()
})

test("read-only users cannot publish reviews or configure providers", async ({ page }) => {
  await fixture(page, true, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: /Review this change/ }).click()
  await expect(page.getByRole("button", { name: "Publish review" })).toHaveCount(0)
  await openAction(page, "GitLab and Gitea")
  await expect(page.getByRole("button", { name: "Connect account" })).toHaveCount(0)
  await openAction(page, "Patch exchange")
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0)
})

test("amend can change only the message with a clean index", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("checkbox", { name: "Amend the previous commit" }).check()
  await page
    .getByPlaceholder("New message — leave empty to keep the old one")
    .fill("Corrected message")
  await page.getByRole("button", { name: "Commit", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/commit" && r.body.amend)?.body)
    .toEqual({ message: "Corrected message", amend: true })
})

test("author filter reaches the history API and signatures appear on commits", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "History", exact: true }).click()
  await page.getByRole("button", { name: "Filter by author" }).click()
  await page.getByRole("textbox", { name: "Filter commits by author" }).fill("ada@example.com")
  await expect
    .poll(() =>
      seen.some((r) => r.path === "/git/log" && r.query.get("author") === "ada@example.com"),
    )
    .toBe(true)
  await page.getByRole("button", { name: /Initial version/ }).click()
  await expect(page.getByText("Unsigned commit", { exact: true })).toBeVisible()
})

test("recovery creates a branch from the selected lost commit", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Recovery timeline")
  await page.getByRole("button", { name: "Rescue", exact: true }).click()
  await page.getByLabel("New branch name", { exact: true }).fill("rescued")
  await page.getByRole("button", { name: "Create recovery branch" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/recover")?.body)
    .toEqual({ name: "rescued", ref: previous })
})

test("worktrees expose navigation and confirm removal of the chosen checkout", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Worktrees")
  const dialog = page.getByRole("dialog", { name: "Worktrees", exact: true })
  await expect(dialog.getByRole("link", { name: "Open", exact: true })).toHaveAttribute(
    "href",
    "/git?repo=%2Fsrv%2Fhotfix",
  )
  await dialog.getByRole("button", { name: "Actions for /srv/hotfix" }).click()
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Remove hotfix" })).toContainText("/srv/hotfix")
  await page.getByRole("button", { name: "Remove worktree", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/worktree/remove")?.body)
    .toEqual({ path: "/srv/hotfix" })
})

test("worktree creation keeps every selected field", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Worktrees")
  await page.getByLabel("Folder name", { exact: true }).fill("review")
  await page.getByLabel("Branch", { exact: true }).fill("review/one")
  await page.getByLabel("Start from", { exact: true }).fill("feature")
  await page.getByRole("button", { name: "Create worktree" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/worktree")?.body)
    .toEqual({
      parent: "/srv",
      name: "review",
      branch: "review/one",
      from: "feature",
      create: true,
    })
})

test("remote URLs can be edited in the existing form", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Remotes")
  await page.getByRole("button", { name: "Edit origin", exact: true }).click()
  await page.getByLabel("URL", { exact: true }).fill("https://github.com/acme/new.git")
  await page.getByRole("button", { name: "Save remote" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/remote/update")?.body)
    .toEqual({ name: "origin", url: "https://github.com/acme/new.git" })
})

test("clone options are sent through the Add repository dialog", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git")
  await page.getByRole("button", { name: "Add repository", exact: true }).click()
  await page.getByLabel("Repository URL", { exact: true }).fill("https://github.com/acme/new.git")
  const folder = page.getByLabel("Folder name", { exact: true })
  await folder.fill(".hidden")
  await expect(page.getByRole("button", { name: "Clone", exact: true })).toBeDisabled()
  await folder.fill("")
  await page.getByText("Clone options", { exact: true }).click()
  await page.getByLabel("Branch or tag", { exact: true }).fill("feature")
  await page.getByLabel("History depth", { exact: true }).fill("10")
  await page.getByLabel("Sparse folders", { exact: true }).fill("src\npackages/shared")
  await page.getByRole("button", { name: "Clone", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/clone")?.body)
    .toMatchObject({ branch: "feature", depth: 10, sparse: ["src", "packages/shared"] })
})

test("graph loads the whole history as one scroll and searches it", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "Branch graph", exact: true }).click()
  // The foot of the first page is on screen, so the next one is fetched
  // without a click and lands under it rather than replacing it.
  await expect
    .poll(() => seen.some((r) => r.path === "/git/graph" && r.query.get("skip") === "1"))
    .toBe(true)
  await expect(page.getByText("All 2 commits", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /Initial version/ })).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Next", exact: true })).toHaveCount(0)

  await page.getByRole("textbox", { name: "Search graph commits" }).fill("version")
  await expect
    .poll(() =>
      seen.some(
        (r) =>
          r.path === "/git/graph" &&
          r.query.get("search") === "version" &&
          r.query.get("skip") === "1",
      ),
    )
    .toBe(true)
  await expect(page.getByText("All 2 matches", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Back to repositories" })).toBeVisible()
})

test("file blame opens the commit responsible for a line", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "a.txt", exact: true }).click()
  await page
    .locator("[data-slot=git-preview]")
    .getByRole("button", { name: "Actions for a.txt" })
    .click()
  await page.getByRole("menuitem", { name: "Blame", exact: true }).click()
  await page.getByRole("button", { name: /aaaaaaa · Ada/ }).click()
  await expect
    .poll(() => seen.some((r) => r.path === "/git/commit" && r.query.get("ref") === sha))
    .toBe(true)
})

test("read-only users can inspect recovery and worktrees without mutation controls", async ({
  page,
}) => {
  await fixture(page, true)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await openAction(page, "Recovery timeline")
  await expect(page.getByText("reset: moving to HEAD~1", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Rescue", exact: true })).toHaveCount(0)
  await openAction(page, "Worktrees")
  await expect(page.getByRole("dialog", { name: "Worktrees", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create worktree" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
})

test("branch comparison opens a file diff at the reviewed revisions", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const feature = page.locator("li").filter({ has: page.getByText("feature", { exact: true }) })
  await feature.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Compare with main/ }).click()
  await page.getByRole("button", { name: "All files", exact: true }).click()
  await expect
    .poll(() =>
      seen.some(
        (r) =>
          r.path === "/git/compare/diff" &&
          r.query.get("base") === previous &&
          r.query.get("head") === sha,
      ),
    )
    .toBe(true)
  await expect(page.locator("pre").filter({ hasText: "+two" })).toBeVisible()
})

test("the branches tab is searched by name, and keeps its search", async ({ page }) => {
  await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const search = panel.getByRole("textbox", { name: "Search branches and tags by name" })
  const row = (name: string) =>
    panel.locator("li").filter({ has: page.getByText(name, { exact: true }) })
  await expect(row("main")).toBeVisible()
  await expect(row("origin/release")).toBeVisible()

  await search.fill("FEAT")
  await expect(row("feature")).toBeVisible()
  await expect(row("main")).toHaveCount(0)
  await expect(row("origin/release")).toHaveCount(0)
  // A group with nothing in it under a search is left out, not called empty.
  await expect(panel.getByText("Remote", { exact: true })).toHaveCount(0)
  await expect(panel.getByText("No local branches yet.")).toHaveCount(0)

  // Every word counts, in any order.
  await search.fill("release origin")
  await expect(row("origin/release")).toBeVisible()
  await expect(panel.getByText("Local", { exact: true })).toHaveCount(0)

  // The panel unmounts with its tab; the search is still there on the way back.
  await page.getByRole("tab", { name: "History", exact: true }).click()
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  await expect(search).toHaveValue("release origin")
  await expect(row("feature")).toHaveCount(0)

  await search.fill("nothing-like-this")
  const none = panel.locator('[data-slot="empty-state"]')
  await expect(none.getByText("No branch or tag matches")).toBeVisible()
  await none.getByRole("button", { name: "Clear the search", exact: true }).click()
  await expect(search).toHaveValue("")
  await expect(row("main")).toBeVisible()
  // The button goes with the state it stood in; the keyboard is left in the box.
  await expect(search).toBeFocused()

  // Escape empties the box first, and only then leaves it.
  await search.fill("main")
  await expect(row("feature")).toHaveCount(0)
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await expect(search).toBeFocused()
  await expect(row("feature")).toBeVisible()
})

test("find reaches the branches search, and leaves a hidden pane's box to the browser", async ({
  page,
}) => {
  await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const search = page.getByRole("textbox", { name: "Search branches and tags by name" })
  await expect(search).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("Control+f")
  await expect(search).toBeFocused()
  // History keeps its own box.
  await page.getByRole("tab", { name: "History", exact: true }).click()
  const commits = page.getByRole("textbox", { name: "Search commit messages" })
  await expect(commits).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("Control+f")
  await expect(commits).toBeFocused()

  // When the list and the tree share a column, Find must leave a
  // mounted but hidden Branches search alone.
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  await expect(search).toBeVisible()
  await page.getByRole("button", { name: "Show file tree" }).click()
  await expect(search).toBeHidden()
  const swallowed = () =>
    page.evaluate(() => {
      const press = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.body.dispatchEvent(press)
      return press.defaultPrevented
    })
  expect(await swallowed()).toBe(false)
  // On the phone the bar takes over, keeping the tree open.
  await page.setViewportSize({ width: 390, height: 844 })
  const bar = page.getByRole("navigation", { name: "Repository" })
  await expect(bar.getByRole("button", { name: "Files" })).toHaveAttribute("aria-current", "page")
  expect(await swallowed()).toBe(false)
  await bar.getByRole("button", { name: "Branches" }).click()
  await expect(search).toBeVisible()
  expect(await swallowed()).toBe(true)
  await expect(search).toBeFocused()
})

test("the branches search narrows after a pause, not on every key", async ({ page }) => {
  await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  await expect(panel.getByText("origin/release", { exact: true })).toBeVisible()
  // A key redrew every row, a second a letter over thousands of branches; the
  // list is narrowed once the typing stops. Each read waits a task, so React
  // has drawn what the key asked for: read in the same task as the key, the
  // list was whole whether the key redrew it or not.
  const type = (text: string, enter = false) =>
    panel.evaluate(
      async (node, { text, enter }) => {
        const input = node.querySelector<HTMLInputElement>(
          "[aria-label='Search branches and tags by name']",
        )!
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        const drawn = () => new Promise((done) => setTimeout(done, 0))
        setter.call(input, text)
        input.dispatchEvent(new Event("input", { bubbles: true }))
        await drawn()
        if (enter) {
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
          await drawn()
        }
        return { release: !!node.textContent?.includes("origin/release") }
      },
      { text, enter },
    )
  expect(await type("feat")).toEqual({ release: true })
  await expect(panel.getByText("origin/release", { exact: true })).toHaveCount(0)
  await expect(panel.getByText("feature", { exact: true })).toBeVisible()
  // Enter does not wait for the pause.
  expect(await type("release", true)).toEqual({ release: true })
  await expect(panel.getByText("feature", { exact: true })).toHaveCount(0)
  expect(await type("feat", true)).toEqual({ release: false })
})

test("a branch made under a search that would hide it lets go of the search", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const search = panel.getByRole("textbox", { name: "Search branches and tags by name" })
  const create = async (name: string) => {
    await panel.getByRole("button", { name: "New branch", exact: true }).click()
    await panel.getByRole("textbox", { name: "New branch name" }).fill(name)
    await panel.getByRole("button", { name: "Create", exact: true }).click()
    await expect
      .poll(() => seen.some((r) => r.path === "/git/branch" && r.body.ref === name))
      .toBe(true)
    await expect(panel.getByRole("textbox", { name: "New branch name" })).toHaveCount(0)
  }
  await search.fill("feat")
  await expect(panel.getByText("main", { exact: true })).toHaveCount(0)
  // A name the search still finds keeps it.
  await create("feat-two")
  await expect(search).toHaveValue("feat")
  // One it would hide lets it go, so the new branch is not nowhere.
  await create("hotfix-login")
  await expect(search).toHaveValue("")
  await expect(panel.getByText("main", { exact: true })).toBeVisible()
})

test("the branches tab holds its search and verbs in place while the list is read", async ({
  page,
}) => {
  await fixture(page)
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === "/api/v1/git/branches",
    async (route) => {
      await held
      await route.fallback()
    },
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const search = panel.getByRole("textbox", { name: "Search branches and tags by name" })
  const create = panel.getByRole("button", { name: "New branch", exact: true })
  await expect(panel.locator("[data-slot=loading-rows]")).toBeVisible()
  await expect(search).toBeVisible()
  await expect(create).toBeVisible()
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  const place = async () => ({
    search: await search.boundingBox(),
    create: await create.boundingBox(),
  })
  const loading = await place()
  release()
  await expect(panel.getByText("feature", { exact: true })).toBeVisible()
  await expect(panel.locator("[data-slot=loading-rows]")).toHaveCount(0)
  await risen(page)
  expect(await place()).toEqual(loading)
})

test("a checkout with no commits draws no search box while its list is read", async ({ page }) => {
  await fixture(page)
  const empty = { ...repo, head: undefined, subject: undefined, commitAt: undefined, empty: true }
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => ["/api/v1/git/", "/api/v1/git/status", "/api/v1/git/branches"].includes(url.pathname),
    async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === "/api/v1/git/branches") {
        await held
        return route.fulfill({ json: [] })
      }
      if (path === "/api/v1/git/")
        return route.fulfill({ json: { available: true, repos: [empty] } })
      await route.fulfill({
        json: {
          repo: empty,
          operation: "",
          files: [],
          clean: true,
          stashes: 0,
          identity: { name: "Ada", email: "ada@example.com" },
        },
      })
    },
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const create = panel.getByRole("button", { name: "New branch", exact: true })
  await expect(panel.locator("[data-slot=loading-rows]")).toBeVisible()
  await expect(create).toBeVisible()
  // Nothing to search: a box drawn while the list is read went once it landed.
  await expect(
    panel.getByRole("textbox", { name: "Search branches and tags by name" }),
  ).toHaveCount(0)
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  const loading = await create.boundingBox()
  release()
  await expect(panel.getByText("No branches", { exact: true })).toBeVisible()
  await risen(page)
  expect(await create.boundingBox()).toEqual(loading)
})

/**
 * A checkout whose head moves: a switch or a check out changes the branch the
 * status reports, which draws the Branches panel again from nothing, and a
 * branch or tag made, renamed or deleted is in the next list.
 */
async function movingHead(
  page: Page,
  opts: { holdCheckout?: Promise<void>; tagsRead?: { held?: Promise<void> } } = {},
) {
  let head = "main"
  let local = ["main", "feature"]
  let tags: string[] = []
  // Each list of branches says which read it was, so a spec can tell it drawn.
  let reads = 0
  await page.route(
    (url) =>
      /^\/api\/v1\/git\/(status|branches|checkout|branch|branch\/rename|branch\/delete|tags|tag|tag\/delete)$/.test(
        url.pathname,
      ),
    async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, "")
      const body = req.postDataJSON() ?? {}
      if (req.method() === "POST") {
        if (path === "/git/checkout") {
          await opts.holdCheckout
          if (body.local) local = [...local, body.local]
          head = body.local ?? body.ref
        }
        if (path === "/git/branch") local = [...local, body.ref]
        if (path === "/git/branch/rename") {
          local = local.map((name) => (name === body.ref ? body.name : name))
          if (head === body.ref) head = body.name
        }
        if (path === "/git/branch/delete") local = local.filter((name) => name !== body.ref)
        if (path === "/git/tag") tags = [...tags, body.name]
        if (path === "/git/tag/delete") tags = tags.filter((name) => name !== body.name)
        return route.fallback()
      }
      if (path === "/git/tags") {
        await opts.tagsRead?.held
        return route.fulfill({
          json: tags.map((name) => ({ name, commit: sha.slice(0, 7), annotated: false, at: now })),
        })
      }
      if (path === "/git/status")
        return route.fulfill({
          json: {
            repo: { ...repo, branch: head },
            operation: "",
            files: [],
            clean: true,
            stashes: 0,
            identity: { name: "Ada", email: "ada@example.com" },
          },
        })
      reads++
      await route.fulfill({
        json: [
          ...local.map((name) => ({
            ...branch,
            name,
            current: name === head,
            upstream: "",
            subject: `Read ${reads}`,
          })),
          {
            ...branch,
            name: "origin/release",
            current: false,
            remote: true,
            upstream: "",
            remoteName: "origin",
            local: "release",
          },
        ],
      })
    },
  )
}

test("after a switch or a check out the keyboard lands on the branch, or on the search", async ({
  page,
}) => {
  await fixture(page)
  await movingHead(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const row = (name: string) => panel.locator(`li[data-branch="${name}"]`)
  const search = panel.getByRole("textbox", { name: "Search branches and tags by name" })
  // Marks the panel as drawn, so a panel drawn again from nothing is told apart.
  const mark = () =>
    panel
      .locator("ul")
      .first()
      .evaluate((list) => list.setAttribute("data-before", ""))
  await expect(row("feature")).toBeVisible()
  await mark()
  await row("feature").getByRole("button", { name: "Switch", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(row("feature").getByText("current", { exact: true })).toBeVisible()
  // The panel is keyed on the head: the Switch pressed went with it, and the
  // keyboard fell to the page until it was given the branch switched to.
  await expect(panel.locator("[data-before]")).toHaveCount(0)
  await expect(row("feature")).toBeFocused()
  // Drawn inside the row: focused, it is no taller.
  const focused = (await row("feature").boundingBox())!.height
  await row("feature").evaluate((node) => (node as HTMLElement).blur())
  expect((await row("feature").boundingBox())!.height).toBe(focused)

  // A branch checked out where the search hides it leaves the keyboard in the box.
  await search.fill("origin release")
  await expect(row("main")).toHaveCount(0)
  await mark()
  await panel.getByRole("button", { name: "Check out", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(panel.locator("[data-before]")).toHaveCount(0)
  await expect(search).toBeFocused()
  await expect(search).toHaveValue("origin release")
  await search.fill("")
  await expect(row("release").getByText("current", { exact: true })).toBeVisible()
})

test("a press while a switch runs is the reader's, and the landing gives way to it", async ({
  page,
}) => {
  await fixture(page)
  let release!: () => void
  await movingHead(page, { holdCheckout: new Promise<void>((resolve) => (release = resolve)) })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const row = (name: string) => panel.locator(`li[data-branch="${name}"]`)
  await row("feature").getByRole("button", { name: "Switch", exact: true }).focus()
  await page.keyboard.press("Enter")
  // The reader moves on while it runs. The box they pressed goes with the
  // panel too, but where the keyboard goes was theirs to say, not the verb's.
  await panel.getByRole("textbox", { name: "Search branches and tags by name" }).click()
  await panel
    .locator("ul")
    .first()
    .evaluate((list) => list.setAttribute("data-before", ""))
  release()
  await expect(panel.locator("[data-before]")).toHaveCount(0)
  await expect(row("feature").getByText("current", { exact: true })).toBeVisible()
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  await expect(row("feature")).not.toBeFocused()
})

test("a dialog still up when the list is read holds the landing back", async ({ page }) => {
  await fixture(page)
  let release!: () => void
  await movingHead(page, { holdCheckout: new Promise<void>((resolve) => (release = resolve)) })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const row = (name: string) => panel.locator(`li[data-branch="${name}"]`)
  await row("feature").getByRole("button", { name: "Switch", exact: true }).focus()
  await page.keyboard.press("Enter")
  // Something the page put over itself while the switch ran, with the keyboard
  // on nothing and no key or press from the reader: the landing waits for it
  // to go (its own hand-back comes first) rather than focusing behind it.
  await page.evaluate(() => {
    const layer = document.createElement("div")
    layer.setAttribute("role", "dialog")
    layer.textContent = "Still deciding"
    document.body.append(layer)
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  await panel
    .locator("ul")
    .first()
    .evaluate((list) => list.setAttribute("data-before", ""))
  release()
  await expect(panel.locator("[data-before]")).toHaveCount(0)
  await expect(row("feature").getByText("current", { exact: true })).toBeVisible()
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  await expect(row("feature")).not.toBeFocused()
})

test("a branch made, renamed or deleted, or a create let go of, leaves the keyboard in place", async ({
  page,
}) => {
  await fixture(page)
  await movingHead(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const row = (name: string) => panel.locator(`li[data-branch="${name}"]`)
  await expect(row("feature")).toBeVisible()

  // A create row let go of goes back to what opened it.
  const newBranch = panel.getByRole("button", { name: "New branch", exact: true })
  const newTag = panel.getByRole("button", { name: "New tag", exact: true })
  await newBranch.click()
  await panel.getByRole("textbox", { name: "New branch name" }).press("Escape")
  await expect(newBranch).toBeFocused()
  await newTag.click()
  await panel.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(newTag).toBeFocused()

  // The create row closes with the branch made.
  await panel.getByRole("button", { name: "New branch", exact: true }).click()
  await panel.getByRole("textbox", { name: "New branch name" }).fill("hotfix-login")
  await page.keyboard.press("Enter")
  await expect(row("hotfix-login")).toBeFocused()

  // The row the menu was opened from goes with its old name.
  await row("feature").getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Rename", exact: true }),
  ).toBeDisabled()
  await page.getByRole("dialog").getByRole("textbox").fill("feature-two")
  await page.keyboard.press("Enter")
  await expect(row("feature-two")).toBeFocused()

  // A deleted row is nowhere to land: the search box is.
  await row("hotfix-login").getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete branch", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(row("hotfix-login")).toHaveCount(0)
  await expect(
    panel.getByRole("textbox", { name: "Search branches and tags by name" }),
  ).toBeFocused()
})

test("a tag made lands once the tags are read again, and one deleted on the search", async ({
  page,
}) => {
  await fixture(page)
  const tagsRead: { held?: Promise<void> } = {}
  await movingHead(page, { tagsRead })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Branches" })
  const main = panel.locator('li[data-branch="main"]')
  const tag = panel.locator('li[data-tag="v1.0.0"]')
  const search = panel.getByRole("textbox", { name: "Search branches and tags by name" })
  await expect(main).toContainText(/Read \d+/)
  const drawn = (await main.textContent())!.match(/Read (\d+)/)![1]

  let release!: () => void
  tagsRead.held = new Promise<void>((resolve) => (release = resolve))
  await panel.getByRole("button", { name: "New tag", exact: true }).click()
  await panel.getByRole("textbox", { name: "Tag name" }).fill("v1.0.0")
  await page.keyboard.press("Enter")
  // The branches are read again before the tags: the tag is in neither list
  // yet, and the keyboard waits on nothing for it rather than taking the search.
  await expect(panel.getByRole("textbox", { name: "Tag name" })).toHaveCount(0)
  await expect(main).not.toContainText(new RegExp(`Read ${drawn}(?!\\d)`))
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  await expect(search).not.toBeFocused()
  release()
  await expect(tag).toBeFocused()

  await tag.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete tag", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete tag", exact: true }).click()
  await expect(tag).toHaveCount(0)
  await expect(search).toBeFocused()
})

test("branches can change and unset their upstream", async ({ page }) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  const main = page.locator("li").filter({ has: page.getByText("main", { exact: true }) })
  await main.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Set upstream/ }).click()
  const upstream = page.getByLabel("Upstream branch", { exact: true })
  await upstream.fill(" origin/main ")
  await expect(page.getByRole("button", { name: "Set upstream", exact: true })).toBeDisabled()
  await upstream.fill("origin/release")
  await page.getByRole("button", { name: "Set upstream", exact: true }).click()
  await expect
    .poll(() =>
      seen.some(
        (r) =>
          r.path === "/git/upstream" && r.body.name === "main" && r.body.ref === "origin/release",
      ),
    )
    .toBe(true)
  await main.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Stop tracking upstream/ }).click()
  await expect
    .poll(() => seen.some((r) => r.path === "/git/upstream" && r.body.ref === ""))
    .toBe(true)
})

test("matching the remote fetches, shows the plan and only discards what is ticked", async ({
  page,
}) => {
  const seen = await fixture(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "Branches", exact: true }).click()
  await page.getByRole("button", { name: "Match origin", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("finished", { exact: true })).toBeVisible()
  await expect(dialog.getByText("2 commits only here")).toBeVisible()
  expect(seen.some((r) => r.path === "/git/fetch")).toBe(true)
  await dialog.getByRole("checkbox").check()
  await dialog.getByRole("button", { name: "Match origin", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/match-remote" && r.body.discard)?.body)
    .toEqual({ discard: [{ name: "only-here", head: sha }] })
})

test("a conflict is resolved in the preview and the merge can continue", async ({ page }) => {
  const seen = await fixture(page, false, "conflict")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await expect(page.getByRole("button", { name: "Continue merge", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Stage all", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "a.txt", exact: true }).last().click()
  await page.getByRole("tab", { name: "Incoming", exact: true }).click()
  await expect(page.locator("pre").filter({ hasText: "incoming" })).toBeVisible()
  await page.getByRole("button", { name: "Use incoming", exact: true }).click()
  await page.getByRole("button", { name: "Save and mark resolved", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/conflict/resolve")?.body)
    .toEqual({ file: "a.txt", version: "conflict0", choice: "result", content: "incoming\n" })
  await page.getByRole("button", { name: "Continue merge", exact: true }).click()
  await expect.poll(() => seen.some((r) => r.path === "/git/operation/continue")).toBe(true)
})

test("aborting an operation uses ordinary confirmation", async ({ page }) => {
  const seen = await fixture(page, false, "conflict")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "Abort", exact: true }).click()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await page.getByRole("button", { name: "Abort operation", exact: true }).click()
  await expect.poll(() => seen.some((r) => r.path === "/git/operation/abort")).toBe(true)
})

async function expectPatchTargets(page: Page, size: number) {
  const boxes = page.getByRole("checkbox", { name: /^Select (chunk at|added line)/ })
  await expect(boxes).toHaveCount(3)
  await expectPressBoxes(boxes, size)
}

test("individual line staging sends only the selected line and snapshot", async ({ page }) => {
  const seen = await fixture(page, false, "partial")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await expect(page.getByRole("button", { name: "Stage all", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "a.txt", exact: true }).last().click()
  await expectPatchTargets(page, 24)
  await page.getByRole("checkbox", { name: "Select added line 2", exact: true }).check()
  await page.getByRole("button", { name: "Stage selected (1)", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/patch/stage")?.body)
    .toEqual({ file: "a.txt", staged: false, version: "patch-0", lines: [5] })
})

test.describe("line staging on touch", () => {
  test.use({ hasTouch: true })

  for (const width of [390, 1440]) {
    test(`a tap near the bottom of a checkbox stages its own line at ${width}px`, async ({
      page,
    }) => {
      const seen = await fixture(page, false, "partial")
      // The fixture starts at desktop width. Check both the phone and the
      // three-column layout with its resize handle next to the first box.
      await page.setViewportSize({ width, height: 844 })
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      await page.locator("[data-workspace-item='unstaged:a.txt']").tap()
      const line = page.getByRole("checkbox", { name: "Select added line 2" })
      await expectPatchTargets(page, 44)
      await expect(line).toBeVisible()
      // A locator tap retries when the next checkbox overlaps this one.
      const box = (await line.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 20)
      await page.getByRole("button", { name: "Stage selected (1)", exact: true }).tap()
      await expect
        .poll(() => seen.find((r) => r.path === "/git/patch/stage")?.body)
        .toEqual({ file: "a.txt", staged: false, version: "patch-0", lines: [5] })
    })
  }
})

test("a chunk can be selected for unstaging", async ({ page }) => {
  const seen = await fixture(page, false, "staged")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await expect(page.getByRole("button", { name: "Unstage all", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "a.txt", exact: true }).last().click()
  await expectPatchTargets(page, 24)
  await page.getByRole("checkbox", { name: /^Select chunk at/ }).check()
  await page.getByRole("button", { name: "Unstage selected (2)", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/patch/stage")?.body)
    .toEqual({ file: "a.txt", staged: true, version: "patch-0", lines: [5, 6] })
})

/**
 * Testing a pull request is the administrator's approval of one exact commit,
 * so the route is told the head the dialog showed and what the reader decided
 * about production's variables — the two things the server refuses to guess.
 */
test("Test this pull request posts the exact head with the variable choice", async ({ page }) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  // The verb needs the project deploying the checkout, which arrives with the
  // summary; the link across to it is the sign that it has.
  await expect(page.getByRole("link", { name: "deployed as app" })).toBeVisible()
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Test this pull request/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(
    dialog.getByRole("checkbox", { name: "Copy production variables into this preview" }),
  ).toBeChecked()
  await expect(dialog).toContainText("reachable only on your tailnet at")
  await expect(dialog).toContainText("vps.tail.ts.net")
  await expect(dialog).toContainText("Production environment 9")
  await expect(dialog).toContainText(sha)
  await dialog.getByRole("button", { name: "Build preview" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/deploy/4/pull-requests/7/preview")?.body)
    .toEqual({ revision: sha, copyVariables: true, acceptFork: false })
  // The build is watched where every other run is.
  await expect(page).toHaveURL(/\/deploy\/4\/runs\/42$/)
})

test("a fork is read before it is built and never receives production's variables", async ({
  page,
}) => {
  const seen = await fixture(page, false, "github", { fork: true })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await expect(page.getByRole("link", { name: "deployed as app" })).toBeVisible()
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Test this pull request/ }).click()
  const dialog = page.getByRole("dialog")
  const copy = dialog.getByRole("checkbox", { name: "Copy production variables into this preview" })
  await expect(copy).toBeDisabled()
  await expect(copy).not.toBeChecked()
  await expect(dialog).toContainText("comes from a fork")
  await expect(dialog.getByRole("button", { name: "Build preview" })).toBeDisabled()
  await dialog.getByRole("checkbox", { name: "I have reviewed this fork's changes" }).check()
  await dialog.getByRole("button", { name: "Build preview" }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/deploy/4/pull-requests/7/preview")?.body)
    .toEqual({ revision: sha, copyVariables: false, acceptFork: true })
})

test("a preview's state is on its row and closing it is confirmed against its project", async ({
  page,
}) => {
  const seen = await fixture(page, false, "github", { preview: true })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await expect(page.getByText("preview ready")).toBeVisible()
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: /^Open preview/ })).toBeVisible()
  // Ready at this commit: nothing to test, so the verb is held here as the
  // Overview holds it, rather than announcing a build that does not happen.
  await expect(page.getByRole("menuitem", { name: /^Test this pull request/ })).toHaveCount(0)
  await page.getByRole("menuitem", { name: /^Close preview/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Production is untouched")
  await dialog.getByRole("button", { name: "Close preview" }).click()
  await expect
    .poll(() => seen.some((r) => r.path === "/deploy/4/pull-requests/7/preview/close"))
    .toBe(true)
  // One action, one toast: the dialog's own.
  await expect(page.getByText("Close the preview of #7 completed")).toBeVisible()
  await expect(page.getByText("Closing the preview of #7")).toHaveCount(0)
})

test("a preview whose cleanup failed is retried from its row rather than tested again", async ({
  page,
}) => {
  const seen = await fixture(page, false, "github", { cleanupFailed: true })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  // A cancelled removal reads as a failed cleanup, as the server reads it.
  await expect(page.getByText("preview cleanup failed")).toBeVisible()
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  // The route refuses a test until the removal has run again, so the row
  // offers the retry and not the build it would refuse — through the run's
  // own retry route, watched where every other run is.
  await expect(page.getByRole("menuitem", { name: /^Retry cleanup/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Test this pull request/ })).toHaveCount(0)
  await page.getByRole("menuitem", { name: /^Retry cleanup/ }).click()
  await expect.poll(() => seen.some((r) => r.path === "/deploy/4/runs/77/retry")).toBe(true)
  await expect(page).toHaveURL(/\/deploy\/4\/runs\/78$/)
})

test("the checks on a pull request are read against its head", async ({ page }) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: /Review this change/ }).click()
  await expect(page.getByText("unit-tests", { exact: true })).toBeVisible()
  await expect(page.getByText("passed", { exact: true })).toBeVisible()
  await expect(page.getByText("in progress", { exact: true })).toBeVisible()
  expect(seen.find((r) => r.path === "/git/github/pulls/7/checks")?.query.get("head")).toBe(sha)
})

test("a comment on a pull request goes to its conversation as the checkout's owner", async ({
  page,
}) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: /Review this change/ }).click()
  const box = page.getByRole("form", { name: "Comment on #7" })
  await box.getByRole("textbox", { name: "Comment", exact: true }).fill("Looks good to me")
  // Preview draws the comment as it will be read.
  await box.getByRole("tab", { name: "Preview" }).click()
  await expect(box.getByText("Looks good to me")).toBeVisible()
  await expect(box).toContainText("Draft preview · unpublished")
  await expect(box).toContainText("as ada")
  await page.getByRole("tab", { name: /Files changed/ }).click()
  await page.getByRole("button", { name: /a.txt.*\+1/ }).click()
  await page.getByRole("tab", { name: /Conversation/ }).click()
  await page.getByRole("button", { name: "Reload", exact: true }).click()
  await page.getByRole("tab", { name: /Files changed/ }).click()
  await expect(page.locator("pre").filter({ hasText: "+reviewed" })).toBeVisible()
  await box.getByRole("tab", { name: "Write" }).click()
  await expect(box.getByRole("textbox", { name: "Comment", exact: true })).toHaveValue(
    "Looks good to me",
  )
  expect(seen.some((r) => r.path.endsWith("/comment"))).toBe(false)
  await box.getByRole("button", { name: "Comment", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/github/pulls/7/comment")?.body)
    .toEqual({ body: "Looks good to me", repository: "https://github.com/acme/app" })
  expect(seen.find((r) => r.path === "/git/github/pulls/7/comment")?.query.get("path")).toBe(
    "/srv/app",
  )
})

test("posting a comment keeps the next review written while it was sending", async ({ page }) => {
  await fixture(page, false, "github")
  const held = await heldResponse(page, "/git/github/pulls/7/comment", { ok: true })
  await page.goto("/git?repo=%2Fsrv%2Fapp&pull=7")
  const box = page.getByRole("form", { name: "Comment on #7" })
  const text = box.getByRole("textbox", { name: "Comment", exact: true })
  const comment = box.getByRole("button", { name: "Comment", exact: true })
  const changes = box.getByRole("radio", { name: "Request changes" })
  try {
    await text.fill("First comment")
    await comment.click()
    await expect.poll(held.calls).toBe(1)
    await expect(comment).toBeDisabled()
    await text.fill("Keep the next sentence.")
    await changes.click()
    await text.press("Control+Enter")
    await expect(page.getByRole("dialog")).toHaveCount(0)
  } finally {
    held.release()
  }
  await expect(page.getByText("Commented on #7")).toBeVisible()
  await expect(changes).toBeChecked()
  await expect(text).toHaveValue("Keep the next sentence.")
  await box.getByRole("radio", { name: "Comment", exact: true }).click()
  await comment.click()
  await expect.poll(held.calls).toBe(2)
  await expect(text).toHaveValue("")
})

test("open issues are listed beside the pull requests and can be answered", async ({ page }) => {
  const seen = await fixture(page, false, "github")
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("tab", { name: /Issues/ }).click()
  const row = page.locator("li").filter({ hasText: "Crash on start" })
  await expect(row.getByLabel("2 comments")).toBeVisible()
  await row.getByRole("button", { name: "Comment", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("acme/app #9 Crash on start · as @ada")
  await expect(page.getByRole("dialog")).toContainText("Markdown works.")
  await page.getByRole("textbox", { name: "Comment", exact: true }).fill("On it")
  await page.getByRole("dialog").getByRole("button", { name: "Comment", exact: true }).click()
  await expect
    .poll(() => seen.find((r) => r.path === "/git/github/pulls/9/comment")?.body)
    .toEqual({ body: "On it", repository: "https://github.com/acme/app" })
})

test("inline file drafts survive another preview and retain their opened revision", async ({
  page,
}) => {
  await fixture(page)
  let revision = "opened"
  let content = "one\n"
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/files/read**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        path: "/srv/app/a.txt",
        content,
        revision,
        size: content.length,
        language: "plaintext",
        binary: false,
        modeOctal: "0644",
      }),
    }),
  )
  await page.route("**/api/v1/files/write", (route) => {
    const body = route.request().postDataJSON()
    writes.push(body)
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "content_conflict", message: "Changed on disk" } }),
    })
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "a.txt", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press(editorKey("End"))
  await page.keyboard.insertText("UNSAVED DRAFT")
  const draft = page.getByRole("button", { name: "1 unsaved file", exact: true })
  await expectPressBox(draft, 24)
  await expectPressBox(page.getByRole("link", { name: "acme/app", exact: true }), 24)
  await page
    .locator("[data-slot=git-preview]")
    .getByRole("button", { name: "Actions for a.txt" })
    .click()
  await page.getByRole("menuitem", { name: "Blame", exact: true }).click()
  revision = "external"
  content = "native edit\n"
  await page.route(
    "**/api/v1/files/read**",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Revision unavailable" } },
      }),
    { times: 1 },
  )
  await page.getByRole("button", { name: "a.txt", exact: true }).first().click()
  const retry = page.locator("[data-slot=git-preview]").getByRole("button", { name: "Try again" })
  await expect(retry).toBeVisible()
  await expect(page.locator(".monaco-editor")).toContainText("UNSAVED DRAFT")
  await retry.click()
  await expect(page.locator(".monaco-editor")).toContainText("UNSAVED DRAFT")
  await expect(page.getByRole("alert").filter({ hasText: "Your draft is kept" })).toContainText(
    "Your draft is kept",
  )
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].expectedRevision).toBe("opened")
  const storage = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  )
  expect(storage).not.toContain("UNSAVED DRAFT")
  expect(
    await page.evaluate(
      () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true)
  await page.getByRole("button", { name: "Discard draft and reload", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click()
  await expect(page.getByRole("button", { name: "1 unsaved file", exact: true })).toHaveCount(0)
  // The guard goes in an effect, a moment after the button has left the head.
  await expect
    .poll(() =>
      page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
    )
    .toBe(false)
})

test("a late file save keeps edits made after reopening the pending draft", async ({ page }) => {
  await fixture(page)
  const path = "/srv/app/a.txt"
  let disk = { content: "one", revision: "opened" }
  const writes: unknown[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/files/read**", (route) =>
    route.fulfill({ json: { path, ...disk, binary: false, language: "plaintext" } }),
  )
  await page.route("**/api/v1/files/write", async (route) => {
    const body = route.request().postDataJSON()
    writes.push(body)
    if (writes.length === 1) await held
    disk = { content: body.content, revision: `saved-${writes.length}` }
    await route.fulfill({ json: { revision: disk.revision } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "a.txt", exact: true }).click()
  const pane = page.locator("[data-slot=git-preview]")
  const editor = pane.locator(".monaco-editor")
  const save = pane.getByRole("button", { name: "Save", exact: true })
  const reopen = page.getByRole("button", { name: "1 unsaved file", exact: true })
  await editor.click()
  await page.keyboard.press(editorKey("End"))
  await page.keyboard.insertText(" two")
  await save.click()
  try {
    await expect.poll(() => writes.length).toBe(1)
    await reopen.click()
    await expect(editor).toContainText("one two")
    await editor.click()
    await page.keyboard.press(editorKey("End"))
    await page.keyboard.insertText(" three")
    await expect(editor).toContainText("one two three")
    await expect(save).toBeDisabled()
    await page.keyboard.press(editorKey("S"))
  } finally {
    release()
  }
  await expect(save).toBeEnabled()
  await pane.getByRole("button", { name: "Close", exact: true }).click()
  await reopen.click()
  await expect(editor).toContainText("one two three")
  await expect(pane.getByText("The file changed on disk")).toHaveCount(0)
  await save.click()
  await expect(reopen).toHaveCount(0)
  expect(writes).toEqual([
    { path, content: "one two", expectedRevision: "opened" },
    { path, content: "one two three", expectedRevision: "saved-1" },
  ])
})

test("a delayed review of the current file cannot clear or replace a newer draft", async ({
  page,
}) => {
  await fixture(page)
  const path = "/srv/app/a.txt"
  let disk = { path, content: "one", revision: "opened", binary: false, language: "plaintext" }
  await page.route("**/api/v1/files/read**", (route) => route.fulfill({ json: disk }))
  const writes: unknown[] = []
  await page.route("**/api/v1/files/write", (route) => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { revision: "saved" } })
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "a.txt", exact: true }).click()
  const pane = page.locator("[data-slot=git-preview]")
  const editor = pane.locator(".monaco-editor")
  const reopen = page.getByRole("button", { name: "1 unsaved file", exact: true })
  const review = pane.getByRole("button", { name: "Review current file" })
  const append = async (text: string) => {
    await editor.click()
    await page.keyboard.press(editorKey("End"))
    await page.keyboard.insertText(text)
  }
  const delayReview = async () => {
    // Let the response arrive even after cancellation, as if parsing had already started.
    await page.evaluate((file) => {
      const fetch = window.fetch
      window.fetch = (...args) => {
        if (!String(args[0]).includes("/files/read")) return fetch(...args)
        window.fetch = fetch
        return new Promise<Response>((resolve) => {
          Reflect.set(window, "finishGitRead", async () => {
            const aborted = args[1]?.signal?.aborted
            resolve(Response.json(file))
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
            return aborted
          })
        })
      }
    }, disk)
    await review.click()
    return async () => {
      expect(await page.evaluate(() => Reflect.get(window, "finishGitRead")())).toBe(true)
      await expect(review).toBeVisible()
    }
  }

  await append(" two")
  disk = { ...disk, content: "one two", revision: "external" }
  await reopen.click()
  await expect(review).toBeVisible()
  const afterEdit = await delayReview()
  await append(" three")
  await afterEdit()

  const afterReopen = await delayReview()
  disk = { ...disk, content: "native edit", revision: "latest" }
  await pane.getByRole("button", { name: "Close", exact: true }).click()
  await reopen.click()
  await expect(review).toBeVisible()
  await append(" four")
  await afterReopen()
  await reopen.click()
  await expect(editor).toContainText("one two three four")
  await expect(review).toBeVisible()

  const beforeDiscard = await delayReview()
  await pane.getByRole("button", { name: "Discard draft and reload" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click()
  await beforeDiscard()

  const afterReset = await delayReview()
  await page.evaluate(() => window.dispatchEvent(new Event("jd-working-state-cleared")))
  await afterReset()
  await review.click()
  await expect(pane.getByRole("button", { name: "Edit draft" })).toBeVisible()
  await pane.getByRole("button", { name: "Save", exact: true }).click()
  await expect(reopen).toHaveCount(0)
  expect(writes).toEqual([{ path, content: "one two three four", expectedRevision: "latest" }])
})

test("progress: cloning a repository keeps the task and elapsed time visible", async ({ page }) => {
  await fixture(page)
  const held = await heldResponse(page, "/git/clone", {
    path: "/srv/new",
    result: { command: "git clone", output: "Cloned", ok: true },
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/git")
  await page.getByRole("button", { name: "Add repository", exact: true }).click()
  await page.getByLabel("Repository URL", { exact: true }).fill("https://github.com/acme/new.git")
  const dialog = page.getByRole("dialog", { name: "Add a repository" })
  await recordProgress(
    page,
    "git-clone",
    () => dialog.getByRole("button", { name: "Clone", exact: true }).click(),
    dialog.locator("[data-slot=operation-progress]"),
    async () => {
      held.release()
      await expect(dialog).toHaveCount(0)
    },
  )
  expect(held.calls()).toBe(1)
})

test("a split editor keeps its cursor and undo stack across review and saves the current draft from the keyboard", async ({
  page,
}) => {
  await fixture(page)
  const content = Array.from({ length: 180 }, (_, i) => `line ${i}`).join("\n")
  const saved: unknown[] = []
  await page.route("**/api/v1/files/read**", (route) =>
    route.fulfill({
      json: {
        path: "/srv/app/a.txt",
        content,
        revision: "first",
        binary: false,
        language: "plaintext",
      },
    }),
  )
  await page.route("**/api/v1/files/write", (route) => {
    saved.push(route.request().postDataJSON())
    return route.fulfill({ json: { revision: "second" } })
  })
  await page.setViewportSize({ width: 1150, height: 680 })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "a.txt", exact: true }).click()
  const pane = page.locator("[data-slot=git-preview]")
  const editor = pane.locator(".monaco-editor")
  const save = pane.getByRole("button", { name: "Save", exact: true })
  await editor.click()
  await page.keyboard.press(editorKey("End"))
  await expect(editor.locator(".view-lines")).toContainText("line 179")
  await page.keyboard.insertText(" revised")
  const input = editor.locator(":focus")
  const title = pane.locator("[title='a.txt']")
  await expect(title).toBeVisible()
  expect((await title.boundingBox())!.width).toBeGreaterThan(100)
  await expect(pane.getByText("Unsaved", { exact: true })).toBeVisible()
  await pane.getByRole("button", { name: "Review changes" }).click()
  await expect(pane.locator("pre")).toContainText("line 179 revised")
  await expect(editor).not.toBeVisible()
  await pane.getByRole("button", { name: "Edit draft" }).click()
  await expect(editor).toContainText("line 179")
  await expect(input).toHaveCount(1)
  await page.keyboard.press(editorKey("Z"))
  await expect(save).toBeDisabled()
  await page.keyboard.insertText(" checked")
  await expect(save).toBeEnabled()
  await page.keyboard.press(editorKey("S"))
  await expect
    .poll(() => saved)
    .toEqual([{ path: "/srv/app/a.txt", content: content + " checked", expectedRevision: "first" }])
  await expect(save).toBeDisabled()
})

test.describe("Git preview on touch", () => {
  test.use({ hasTouch: true, isMobile: true })

  test("Back keeps a conflict result for the same revision until discarded", async ({ page }) => {
    let version = "first"
    const seen = await fixture(page, false, "conflict", { conflictVersion: () => version })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    const file = page.getByRole("button", { name: "a.txt", exact: true }).last()
    const pane = page.locator("[data-slot=git-preview]")
    const editor = pane.locator(".monaco-editor")
    const back = pane.getByRole("button", { name: "Back to the list" })
    const discard = pane.getByRole("button", { name: "Discard draft", exact: true })
    const held = () =>
      page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))

    await file.tap()
    await expect(editor).toBeVisible({ timeout: 20_000 })
    await editor.tap()
    await page.keyboard.press(editorKey("Home"))
    await page.keyboard.insertText("MERGED_DRAFT")
    await expect(discard).toBeVisible()
    await back.tap()
    await expect(file).toBeVisible()
    expect(await held()).toBe(true)
    expect(
      await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }])),
    ).not.toContain("MERGED_DRAFT")

    await file.tap()
    await expect(editor).toContainText("MERGED_DRAFT")
    await discard.tap()
    const question = page.getByRole("dialog", { name: "Discard conflict result" })
    await expect(question).toContainText("a.txt")
    await page.keyboard.press("Escape")
    await expect(question).toBeHidden()
    await expect(editor).toContainText("MERGED_DRAFT")
    await discard.tap()
    await question.getByRole("button", { name: "Discard", exact: true }).tap()
    await expect(editor).not.toContainText("MERGED_DRAFT")
    await expect(discard).toHaveCount(0)
    await expect.poll(held).toBe(false)

    await pane.getByRole("button", { name: "Use incoming", exact: true }).tap()
    await expect(discard).toBeVisible()
    await back.tap()
    await expect(file).toBeVisible()
    version = "second"
    await file.tap()
    await expect(editor).toContainText("HEAD")
    await expect(discard).toHaveCount(0)
    await expect.poll(held).toBe(false)
    expect(seen.filter((request) => request.path.startsWith("/git/conflict/"))).toEqual([])
  })

  test("a draft stays reachable with the keyboard up and Back returns through blame to Files", async ({
    page,
  }) => {
    await fixture(page)
    const file = "production-rules-for-a-very-long-module.config.ts"
    const path = `/srv/app/${file}`
    await page.route("**/api/v1/files/list**", (route) =>
      route.fulfill({
        json: {
          path: "/srv/app",
          entries: [{ path, name: file, size: 4, isDir: false, mode: "0644", modified: now }],
        },
      }),
    )
    await page.route("**/api/v1/files/write", (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: "write_failed", message: "Disk full" } },
      }),
    )
    await page.setViewportSize({ width: 390, height: 840 })
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await page
      .getByRole("navigation", { name: "Repository", exact: true })
      .getByRole("button", { name: "Files" })
      .tap()
    const open = page.getByRole("button", { name: file, exact: true })
    await open.tap()
    const pane = page.locator("[data-slot=git-preview]")
    const editor = pane.locator(".monaco-editor")
    await editor.tap()
    await page.keyboard.press(editorKey("End"))
    await page.keyboard.insertText("keep me")
    const back = pane.getByRole("button", { name: "Back to the list" })
    const save = pane.getByRole("button", { name: "Save", exact: true })
    const review = pane.getByRole("button", { name: "Review changes" })
    const menu = pane.getByRole("button", { name: `Actions for ${file}` })
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 344 })
      for (const control of [back, save, review, menu]) await expectPressBox(control)
      expect((await pane.locator(`[title="${file}"]`).boundingBox())!.width).toBeGreaterThan(100)
      await expect(pane.getByText("Unsaved", { exact: true })).toBeVisible()
    }
    await review.tap()
    await expect(pane.locator("pre")).toContainText("keep me")
    await save.tap()
    await expect(page.getByText("Could not save")).toBeVisible()
    await expect(pane.locator("pre")).toContainText("keep me")
    await page.setViewportSize({ width: 390, height: 844 })
    await menu.tap()
    await page.getByRole("menuitem", { name: "Blame", exact: true }).tap()
    const line = pane.getByRole("button", { name: /aaaaaaa · Ada/ })
    await expectPressBox(line)
    await line.tap()
    await expectPressBox(pane.getByRole("button", { name: "All files", exact: true }))
    await expectPressBox(pane.getByRole("button", { name: "History of a.txt" }))
    await back.tap()
    await expect(line).toBeFocused()
    await back.tap()
    await expect(pane.locator("pre")).toContainText("keep me")
    await back.tap()
    await expect(open).toBeVisible()
    await expectPressBox(page.getByRole("button", { name: "1 unsaved file" }))
    await expectPressBox(page.getByRole("link", { name: "acme/app", exact: true }))
    await open.tap()
    await expect(pane.locator("pre")).toContainText("keep me")
    await menu.tap()
    await page.getByRole("menuitem", { name: "Discard draft" }).tap()
    await expect(page.getByRole("dialog")).toContainText(path)
    await page.getByRole("button", { name: "Cancel", exact: true }).tap()
    await expect(pane.locator("pre")).toContainText("keep me")
  })

  test("each graph commit owns its entire touch row", async ({ page }) => {
    await fixture(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "Branch graph")
    const commits = page.getByRole("button", { name: /Initial version/ })
    await expect(commits).toHaveCount(2)
    await expectPressBoxes(commits)
    await commits.nth(1).tap()
    await page.getByRole("button", { name: "Back to the list" }).tap()
    await expect(commits.nth(1)).toBeFocused()
  })
})

test.describe("local checkout destinations on touch", () => {
  test.use({ hasTouch: true, isMobile: true })

  test("opening a module, changing a pinned version and removing it have separate targets", async ({
    page,
  }) => {
    const seen = await fixture(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "Submodules")
    const open = page.getByRole("button", { name: "Open in Git" })
    const menu = page.getByRole("button", { name: "Actions for vendor/lib" })
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await expectPressBox(open)
      await expectPressBox(menu)
      // The entry stands on the pane's own edge, so it keeps the side space
      // every other list in the pane has.
      const inset = await page
        .getByRole("listitem")
        .filter({ hasText: "vendor/lib" })
        .evaluate((el) => {
          const { paddingLeft, paddingRight } = getComputedStyle(el)
          return [paddingLeft, paddingRight]
        })
      expect(inset, `submodule entry at ${width}`).toEqual(["12px", "12px"])
    }
    await menu.tap()
    await page.getByRole("menuitem", { name: "Remove", exact: true }).tap()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("/srv/app/vendor/lib")
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeFocused()
    const face = (await open.boundingBox())!
    await page.touchscreen.tap(face.x + face.width / 2, face.y + face.height - 1)
    await expect(page).toHaveURL(/repo=%2Fsrv%2Fapp%2Fvendor%2Flib/)
    expect(seen.some((r) => r.path === "/git/submodule/remove")).toBe(false)
  })

  test("worktree paths wrap above their actions and locked and dirty checkouts keep their guards", async ({
    page,
  }) => {
    const seen = await fixture(page)
    const path = "/srv/long/checkout/with-a-very-long-name-for-the-current-hotfix"
    const name = "feature/preserve-the-full-worktree-name-even-when-narrow"
    await page.route(/\/api\/v1\/git\/$/, (route) =>
      route.fulfill({
        json: {
          available: true,
          repos: [
            repo,
            {
              ...repo,
              path,
              name: "worktree",
              branch: name,
              worktree: true,
              main: repo.path,
              dirty: true,
            },
          ],
        },
      }),
    )
    await page.route("**/api/v1/git/worktrees**", (route) =>
      route.fulfill({
        json: [
          { path, branch: name, head: sha, accessible: true },
          {
            path: "/srv/locked",
            branch: "locked-branch",
            head: sha,
            accessible: true,
            locked: true,
          },
          { path: "/private/missing", branch: "outside", head: sha, accessible: false },
        ],
      }),
    )
    await page.setViewportSize({ width: 320, height: 840 })
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    await openAction(page, "Worktrees")
    const dialog = page.getByRole("dialog", { name: "Worktrees", exact: true })
    const entry = dialog.getByRole("listitem").filter({ hasText: path })
    await expect(entry).toContainText("uncommitted changes")
    for (const value of [name, path]) {
      const text = entry.getByText(value, { exact: true })
      expect(
        await text.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true)
    }
    await expectPressBox(entry.getByRole("link", { name: "Open" }))
    const actions = entry.getByRole("button", { name: /Actions for/ })
    await expectPressBox(actions)
    await actions.tap()
    await expect(page.getByRole("menuitem", { name: /Remove/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
    await expect(page.getByRole("menuitem", { name: /Delete/ })).toBeVisible()
    await page.keyboard.press("Escape")
    await dialog.getByRole("button", { name: "Actions for /srv/locked" }).tap()
    await expect(page.getByRole("menuitem", { name: /Remove|Delete/ })).toHaveCount(0)
    await page.keyboard.press("Escape")
    const outside = dialog.getByRole("listitem").filter({ hasText: "/private/missing" })
    await expect(outside.getByRole("link")).toHaveCount(0)
    await expect(outside.getByRole("button")).toHaveCount(0)
    expect(
      seen.some((r) => r.path.startsWith("/git/worktree/") || r.path === "/git/repository/delete"),
    ).toBe(false)
  })
})

test("a pull request waits for the current comparison and never pushes an empty one", async ({
  page,
}) => {
  const trackingWarning = "The branch was pushed, but Git could not set its upstream."
  const seen = await fixture(page, false, "github", { trackingWarning })
  const refreshed = "c".repeat(40)
  const pushes = () => seen.filter((r) => r.path === "/git/github/pulls" && !!r.body.head)
  const remote = (name: string) => ({
    ...branch,
    current: false,
    remote: true,
    name: "origin/" + name,
    remoteName: "origin",
    local: name,
    head: previous.slice(0, 7),
  })
  await page.route(/\/api\/v1\/git\/branches\?/, (route) =>
    route.fulfill({ json: [branch, remote("main"), remote("release"), remote("topic")] }),
  )
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  let checks = 0
  await page.route(/\/api\/v1\/git\/compare\?/, async (route) => {
    const base = new URL(route.request().url()).searchParams.get("base")
    let tip = previous
    if (base === "origin/topic") {
      ++checks
      if (checks === 1) tip = sha
      if (checks === 2) await waiting
    }
    await route.fulfill({
      json: {
        base,
        head: "main",
        headSha: checks >= 3 ? refreshed : sha,
        baseSha: tip,
        ahead: base === "origin/topic" ? 2 : 0,
        files: 1,
      },
    })
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await page.getByRole("button", { name: "New pull request" }).click()
  const dialog = page.getByRole("dialog", { name: "New pull request" })
  const select = dialog.getByRole("combobox", { name: "Merge into" })
  const submit = dialog.getByRole("button", { name: "Push and open" })
  await expect(select).toContainText("release")
  await dialog.getByRole("textbox", { name: "Title" }).fill("Add caching")
  await expect(dialog).toContainText("No new commits")
  await expect(submit).toBeDisabled()
  await select.click()
  await expect(page.getByRole("option", { name: "main" })).toHaveCount(0)
  await page.getByRole("option", { name: "topic" }).click()
  await expect(dialog).toContainText("These branches changed")
  await expect(submit).toBeDisabled()
  await dialog.getByRole("button", { name: "Check again" }).click()
  await expect(dialog).toContainText("Checking changes into topic")
  await expect(submit).toBeDisabled()
  await expect(select).toContainText("topic")
  await dialog.getByRole("textbox", { name: "Title" }).press("Enter")
  expect(pushes()).toHaveLength(0)
  release()
  await expect(dialog).toContainText("2 commits")
  await dialog.getByRole("switch", { name: "Open as a draft" }).click()
  // The comparison can become stale while the title is being written.
  // Rechecking must read the branches again without replaying the push.
  let refused = 0
  await page.route(/\/api\/v1\/git\/github\/pulls\?/, (route) => {
    if (route.request().method() !== "POST" || refused === 2) return route.fallback()
    refused++
    return route.fulfill({
      status: 400,
      json: { error: { code: "bad_request", message: "The comparison changed." } },
    })
  })
  await submit.click()
  await expect(dialog).toContainText("The comparison changed.")
  await expect(submit).toBeDisabled()
  await dialog.getByRole("button", { name: "Check branches again" }).click()
  await expect.poll(() => checks).toBe(3)
  await expect(submit).toBeEnabled()
  await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Add caching")
  await expect(dialog.getByRole("switch", { name: "Open as a draft" })).toBeChecked()
  expect(refused).toBe(1)
  expect(pushes()).toHaveLength(0)
  // Choosing a different target starts a fresh comparison. A refusal
  // for the old pair must not disable that new result.
  await submit.click()
  await expect(dialog).toContainText("The comparison changed.")
  await select.click()
  await page.getByRole("option", { name: "release" }).click()
  await expect(dialog).toContainText("No new commits")
  await expect(dialog.getByRole("button", { name: "Check branches again" })).toHaveCount(0)
  await select.click()
  await page.getByRole("option", { name: "topic" }).click()
  await expect.poll(() => checks).toBe(4)
  await expect(submit).toBeEnabled()
  expect(refused).toBe(2)
  expect(pushes()).toHaveLength(0)
  await submit.click()
  await expect(page.getByText(trackingWarning)).toBeVisible()
  await expect
    .poll(() => pushes().map((r) => r.body))
    .toEqual([
      {
        head: "main",
        base: "topic",
        title: "Add caching",
        body: "",
        draft: true,
        review: {
          repository: "https://github.com/acme/app",
          baseRef: "origin/topic",
          baseSha: previous,
          headSha: refreshed,
        },
      },
    ])
})

test("Yours and this branch follow the push override when both repositories have main", async ({
  page,
}) => {
  await fixture(page, false, "github")
  await page.route(/\/api\/v1\/git\/branches\?/, (route) =>
    route.fulfill({ json: [{ ...branch, pushRemote: "personal" }] }),
  )
  await page.route(/\/api\/v1\/git\/remotes\?/, (route) =>
    route.fulfill({
      json: [
        { name: "origin", fetchUrl: repo.remote },
        { name: "personal", fetchUrl: "git@github.com:ada/app.git" },
      ],
    }),
  )
  await page.route(/\/api\/v1\/git\/github\/pulls\?/, (route) =>
    route.fulfill({
      json: ["acme/app", "ada/app"].map((headRepository, index) => ({
        number: 7 + index,
        title: "Changes from " + headRepository,
        state: "open",
        head: "main",
        base: "release",
        headSha: sha,
        headRepository,
        fork: index === 1,
        url: "https://github.com/acme/app/pull/" + (7 + index),
        comments: 0,
      })),
    }),
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("tab", { name: "GitHub" }).click()
  await expect(page.getByRole("button", { name: "Yours is #8" })).toBeVisible()
  await expect(page.locator('[data-pull="8"]')).toContainText("this branch")
  await expect(page.locator('[data-pull="7"]')).not.toContainText("this branch")
})

for (const issue of ["missing target", "read only", "split remote", "fork"] as const) {
  test(
    "the GitHub source and target are tied to their repositories · " + issue,
    async ({ page }) => {
      const seen = await fixture(page, false, "github")
      await page.route(/\/api\/v1\/git\/github\/repo\?/, (route) =>
        route.fulfill({
          json: {
            nameWithOwner: "acme/app",
            url: "https://github.com/acme/app",
            defaultBranch: "main",
            permission: issue === "missing target" ? "WRITE" : "READ",
          },
        }),
      )
      await page.route(/\/api\/v1\/git\/branches\?/, (route) =>
        route.fulfill({
          json: [
            { ...branch, pushRemote: issue === "fork" ? "personal" : "origin" },
            {
              ...branch,
              remote: true,
              current: false,
              name: "origin/main",
              local: "main",
              remoteName: "origin",
            },
          ],
        }),
      )
      if (issue === "split remote") {
        await page.route(/\/api\/v1\/git\/remotes\?/, (route) =>
          route.fulfill({
            json: [
              { name: "origin", fetchUrl: repo.remote, pushUrl: "git@github.com:ada/app.git" },
            ],
          }),
        )
      }
      if (issue === "fork") {
        await page.route(/\/api\/v1\/git\/remotes\?/, (route) =>
          route.fulfill({
            json: [
              { name: "origin", fetchUrl: repo.remote },
              { name: "personal", fetchUrl: "git@github.com:ada/app.git" },
            ],
          }),
        )
        await page.route(/\/api\/v1\/git\/compare\?/, (route) =>
          route.fulfill({
            json: {
              base: "origin/main",
              head: "main",
              headSha: sha,
              baseSha: previous,
              ahead: 1,
              files: 1,
            },
          }),
        )
      }
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      await page.getByRole("tab", { name: "GitHub" }).click()
      await page.getByRole("button", { name: "New pull request" }).click()
      const dialog = page.getByRole("dialog", { name: "New pull request" })
      const submit = dialog.getByRole("button", { name: "Push and open" })
      await dialog.getByRole("textbox", { name: "Title" }).fill("Propose a change")
      const pushes = () => seen.filter((r) => r.path === "/git/github/pulls" && r.body.head)
      if (issue === "fork") {
        await expect(dialog).toContainText("ada/app:main")
        await expect(dialog).toContainText("acme/app")
        await submit.click()
        await expect
          .poll(() => pushes()[0]?.body)
          .toMatchObject({
            head: "main",
            base: "main",
            headOwner: "ada",
            review: { baseRef: "origin/main", baseSha: previous, headSha: sha },
          })
      } else {
        const reason = {
          "missing target": "no other target",
          "read only": "cannot push",
          "split remote": "separate remotes",
        }
        await expect(dialog).toContainText(reason[issue])
        await expect(submit).toBeDisabled()
        await dialog.getByRole("button", { name: "Cancel" }).click()
        expect(pushes()).toHaveLength(0)
      }
    },
  )
}

for (const kind of ["gitlab", "gitea"] as const) {
  test(
    kind + " uses published branches and never sends a same-branch request",
    async ({ page }) => {
      const seen = await fixture(page, false, kind)
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      await openAction(page, "GitLab and Gitea")
      await page.getByRole("button", { name: "New request" }).click()
      await page.setViewportSize({ width: 360, height: 740 })
      const dialog = page.getByRole("dialog", { name: "New request" })
      const send = dialog.getByRole("button", { name: "Open request" })
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport()
      await dialog.getByRole("textbox", { name: "Request title" }).fill("Propose a change")
      await expect(dialog).toContainText("Choose different")
      await expect(send).toBeDisabled()
      await dialog.getByRole("textbox", { name: "Request target branch" }).fill("")
      await expect(send).toBeDisabled()
      await dialog.getByRole("textbox", { name: "Request target branch" }).fill("main")
      await dialog.getByRole("textbox", { name: "Request source branch" }).fill(" feature ")
      await expect(dialog).toContainText("feature into main")
      const requests = () => seen.filter((r) => r.path === "/git/forge/requests" && r.body.head)
      const title = dialog.getByRole("textbox", { name: "Request title" })
      const description = dialog.getByRole("textbox", { name: "Request description" })
      for (const [label, value, valid] of [
        ["title", "é".repeat(128), "  Propose a change  "],
        ["source branch", "a".repeat(256), " feature "],
        ["target branch", "é".repeat(128), "main"],
      ]) {
        const field = dialog.getByRole("textbox", { name: "Request " + label })
        await field.fill(value)
        await expect(field).toHaveValue(value)
        await expect(field).toHaveAttribute("aria-invalid", "true")
        await expect(field).toHaveAccessibleDescription(
          "Use at most 255 UTF-8 bytes for the " + label + ".",
        )
        await expect(send).toBeDisabled()
        await title.press("Enter")
        expect(requests()).toHaveLength(0)
        await field.fill(valid)
        await expect(send).toBeEnabled()
      }
      await description.fill(" Keep the spaces. ")
      await dialog.getByRole("switch", { name: "Open as a draft" }).click()
      await send.click()
      await expect
        .poll(() => requests().map((r) => r.body))
        .toEqual([
          {
            head: "feature",
            base: "main",
            title: "Propose a change",
            body: " Keep the spaces. ",
            draft: true,
          },
        ])
      expect(seen.some((r) => r.path === "/git/push")).toBe(false)
    },
  )
}

for (const origin of ["shelf", "checkout"]) {
  test(
    origin + " preserves the chosen review project, environment and nested return focus",
    async ({ page }) => {
      const seen = await fixture(page, false, "github", { twoProjects: true })
      await page.goto(origin === "shelf" ? "/git" : "/git?repo=%2Fsrv%2Fapp")
      if (origin === "checkout") {
        await page.getByRole("tab", { name: "GitHub" }).click()
        await expect(page.getByRole("link", { name: "deployed as app" })).toHaveCount(2)
      }
      const opener = page.getByRole("button", {
        name: origin === "shelf" ? "More actions for #7" : "More actions",
        exact: true,
      })
      await opener.press("Enter")
      await page.getByRole("menuitem", { name: /^Test this pull request/ }).press("Enter")
      const picker = page.getByRole("dialog", { name: "Which project tests #7?" })
      const project = picker.getByRole("button", {
        name: /Test in app, project 4, production environment 9/i,
      })
      await expect(picker).toContainText("Production environment 14")
      await project.press("Enter")
      const dialog = page.getByRole("dialog", { name: "Test #7" })
      await expect(dialog).toContainText("Project 4 · Production environment 9")
      await expect(dialog).toContainText(sha)
      await dialog.getByRole("button", { name: "Cancel" }).press("Enter")
      await expect(project).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(opener).toBeFocused()
      expect(seen.some((r) => r.path.endsWith("/preview"))).toBe(false)
    },
  )
}

test.describe("GitHub CLI sign-in on touch", () => {
  test.use({ hasTouch: true, isMobile: true })

  test("an expired code retries without exposing the old one and cancelling clears a token", async ({
    page,
  }) => {
    const seen = await fixture(page)
    let flow = 0
    await page.route("**/api/v1/git/github/auth/device**", (route) => {
      flow++
      return route.fulfill({
        json: {
          id: String(flow),
          userCode: flow === 1 ? "ABCD-EFGH" : "WXYZ-KLMN",
          verificationUri: "https://github.com/login/device",
          expiresIn: flow === 1 ? 2 : 900,
          interval: 120,
        },
      })
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto("/git")
    const signIn = page.getByRole("button", { name: /^Sign in( to GitHub)?$/ })
    await signIn.tap()
    const dialog = page.getByRole("dialog", { name: "Sign in to GitHub" })
    await dialog.getByRole("button", { name: "Get a one-time code" }).tap()
    const code = dialog.locator("[data-slot=device-code]")
    await expect(code).toHaveText("ABCD-EFGH")
    const again = dialog.getByRole("button", { name: "Try again" })
    await expect(again).toBeVisible({ timeout: 10000 })
    await expect(code).toHaveCount(0)
    await again.tap()
    await expect(code).toHaveText("WXYZ-KLMN")
    const launch = dialog.getByRole("link", { name: "Open GitHub" })
    await expect(launch).toHaveAttribute("href", "https://github.com/login/device")
    await expectPressBox(launch)
    await expectPressBox(dialog.getByRole("button", { name: "Copy code" }))
    const cancel = dialog.getByRole("button", { name: "Cancel" })
    await cancel.tap()
    await signIn.tap()
    const fallback = dialog.getByRole("button", { name: "Use a token instead" })
    await fallback.tap()
    const token = dialog.getByLabel("Personal access token")
    const host = dialog.locator("#gh-host")
    await host.fill("git.example.test")
    await token.fill("clear-on-back")
    const back = await expectPhoneBack(dialog)
    await back.tap()
    await expect(dialog.getByRole("button", { name: "Get a one-time code" })).toBeVisible()
    await expect(token).toHaveCount(0)
    await fallback.tap()
    await expect(host).toHaveValue("git.example.test")
    await expect(token).toHaveValue("")
    await token.fill("discard-this-input")
    await cancel.tap()
    await signIn.tap()
    await fallback.tap()
    await expect(token).toHaveValue("")
    await cancel.tap()
    expect(flow).toBe(2)
    expect(seen.some((r) => r.path === "/git/github/auth/token")).toBe(false)
  })
})

test("sign-in keeps commit identity visible until Close and returns to the account", async ({
  page,
}) => {
  await fixture(page)
  let loggedIn = false
  const account = { login: "ada", committerName: "Ada Byron", gitConfigured: true }
  await page.route("**/api/v1/git/github/**", (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/auth/device"))
      return route.fulfill({
        json: {
          id: "first",
          userCode: "TEST-CODE",
          verificationUri: "https://github.com/login/device",
          expiresIn: 900,
          interval: 1,
        },
      })
    if (path.endsWith("/auth/device/first")) {
      loggedIn = true
      return route.fulfill({ json: { status: "complete", account } })
    }
    if (path.endsWith("/git/github/"))
      return route.fulfill({ json: { available: true, account: { ...account, loggedIn } } })
    return route.fallback()
  })
  await page.goto("/git")
  await page.getByRole("button", { name: /^Sign in( to GitHub)?$/ }).click()
  const dialog = page.getByRole("dialog", { name: "Sign in to GitHub" })
  await dialog.getByRole("button", { name: "Get a one-time code" }).click()
  await expect(dialog).toContainText("Signed in as ada", { timeout: 15000 })
  await expect(dialog).toContainText("Ada Byron")
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click()
  await expect(page.getByRole("button", { name: /^(GitHub account )?ada$/ })).toBeFocused()
})

for (const touch of [false, true]) {
  test.describe(`Git commit and patch actions on ${touch ? "a phone" : "desktop"}`, () => {
    test.use({ hasTouch: touch, isMobile: touch })

    test("the history row and preview name the same revision when branching and tagging", async ({
      page,
    }) => {
      await fixture(page)
      if (touch) await page.setViewportSize({ width: 390, height: 844 })
      // A tip-only log cannot distinguish using HEAD from using the selected commit.
      const older = {
        ...commit,
        sha: previous,
        short: previous.slice(0, 7),
        subject: "Earlier revision",
      }
      await page.route(/\/api\/v1\/git\/log\?/, (route) =>
        route.fulfill({ json: [{ ...commit, parents: [previous] }, older] }),
      )
      await page.route(/\/api\/v1\/git\/commit\?/, (route) =>
        new URL(route.request().url()).searchParams.get("ref") === previous
          ? route.fulfill({ json: { ...older, changes: [change] } })
          : route.fallback(),
      )
      const writes: string[] = []
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname
        if (path.startsWith("/api/v1/git/") && request.method() !== "GET") writes.push(path)
      })
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      if (touch) {
        await page
          .getByRole("navigation", { name: "Repository", exact: true })
          .getByRole("button", { name: "History" })
          .tap()
      } else {
        await page.getByRole("tab", { name: "History", exact: true }).click()
      }
      const pick = page.getByRole("button", { name: /Earlier revision/ })
      const row = page.getByRole("listitem").filter({ has: pick })
      const preview = page.locator("[data-slot=git-preview]")
      for (const entry of [row, preview]) {
        if (entry === preview) {
          const detail = page.waitForRequest(/\/api\/v1\/git\/commit\?/)
          if (touch) await pick.tap()
          else await pick.click()
          const query = new URL((await detail).url()).searchParams
          expect(query.get("path")).toBe(repo.path)
          expect(query.get("ref")).toBe(previous)
          await expect(preview.getByText(older.subject, { exact: true })).toBeVisible()
          await expect(preview.getByText(older.short, { exact: true })).toBeVisible()
        }
        const menu = entry.getByRole("button", { name: "More actions", exact: true })
        for (const branch of [true, false]) {
          const branchAction = entry === row ? "Branch from here" : "Branch here"
          const name = branch ? branchAction : "Tag this commit"
          if (touch) await menu.tap()
          else await menu.click()
          await page.getByRole("menuitem", { name, exact: true }).click()
          const dialog = page.getByRole("dialog", {
            name: branch ? "Branch from this commit" : "Tag this commit",
            exact: true,
          })
          await expect(dialog.getByText(branch ? "from" : "at", { exact: true })).toBeVisible()
          await expect(dialog.getByText(older.short, { exact: true })).toBeVisible()
          const field = dialog.getByRole("textbox", {
            name: branch ? "Branch name" : "Tag name",
            exact: true,
          })
          await expect(field).toBeFocused()
          await field.fill(branch ? "fix/earlier" : "v1.0.1")
          if (!branch) await dialog.getByRole("textbox", { name: "Message" }).fill("Reviewed")
          await expect(
            dialog.getByRole("button", { name: branch ? "Create and switch" : "Create tag" }),
          ).toBeEnabled()
          await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
          await expect(dialog).toHaveCount(0)
          await expect(menu).toBeFocused()
          expect(writes).toEqual([])
        }
      }
    })

    test("a prepared patch belongs to the selected source and commit", async ({ page }) => {
      const seen = await fixture(page)
      if (touch) await page.setViewportSize({ width: 390, height: 844 })
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      await openAction(page, "Patch exchange")
      const preview = page.locator("[data-slot=git-preview]")
      const source = preview.getByRole("combobox", { name: "Patch source" })
      const prepare = preview.getByRole("button", { name: "Prepare patch" })
      const download = preview.getByRole("button", { name: "Download patch" })
      const exportRequests = () => seen.filter((request) => request.path === "/git/patch/export")
      const prepareFor = async (mode: string, ref?: string) => {
        const count = exportRequests().length
        await expect(download).toHaveCount(0)
        await prepare.click()
        await expect(download).toBeVisible()
        const sent = exportRequests()
        expect(sent).toHaveLength(count + 1)
        expect(sent[count].query.get("path")).toBe(repo.path)
        expect(sent[count].query.get("mode")).toBe(mode)
        if (ref) expect(sent[count].query.get("ref")).toBe(ref)
      }
      await expect(source).toContainText("Staged changes")
      await prepareFor("staged")
      await source.click()
      await page.getByRole("option", { name: "Unstaged tracked changes" }).click()
      await expect(source).toContainText("Unstaged tracked changes")
      await prepareFor("working")
      await source.click()
      await page.getByRole("option", { name: "One commit" }).click()
      await expect(source).toContainText("One commit")
      const ref = preview.getByRole("textbox", { name: "Patch commit" })
      await expect(ref).toHaveValue("HEAD")
      await prepareFor("commit", "HEAD")
      await ref.fill(" ")
      await expect(download).toHaveCount(0)
      await expect(prepare).toBeDisabled()
      await ref.fill(previous)
      await prepareFor("commit", previous)
      const file = page.waitForEvent("download")
      await download.click()
      expect((await file).suggestedFilename()).toBe("changes.patch")
      expect(exportRequests()).toHaveLength(4)
    })
  })
}
