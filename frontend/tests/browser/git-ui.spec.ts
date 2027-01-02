import { expect, test, type Page, type Route } from "@playwright/test"
import { changeRead, INTERNAL, leave, nextRound, open, slowly } from "./instant-fixture"
import { expectPressBox } from "./press-box"
import { heldResponse } from "./progress-recording"
import { watchGitPane } from "./git-layout"
import { colouredPills } from "./coloured-pills"

/**
 * The Git page's claims, checked in a browser.
 *
 * Two of them were bugs a unit test could not see, because each was a true
 * answer rendered so that it read as a false one:
 *
 *   a file staged and then edited again was listed once, under "ready to
 *   commit", so the second edit was invisible until the commit went out
 *   without it;
 *
 *   the list page said "3 changes" and nothing about which of the thirty
 *   repositories were behind their remote, so the question the page is
 *   opened with — is anything waiting — was answered by reading a column.
 *
 * Discarding a file asks for ordinary confirmation.
 */

const now = new Date().toISOString()

const user = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

const app = {
  path: "/srv/app",
  name: "app",
  branch: "main",
  upstream: "origin/main",
  remote: "https://github.com/acme/app.git",
  head: "abc1234",
  subject: "Ship the thing",
  author: "Ada",
  commitAt: now,
  dirty: true,
  changes: 3,
  staged: 2,
  untracked: 1,
  conflicts: 0,
  ahead: 1,
  behind: 2,
  detached: false,
}

const lib = {
  path: "/srv/lib",
  name: "lib",
  branch: "main",
  upstream: "origin/main",
  head: "def5678",
  subject: "Tidy",
  author: "Ada",
  commitAt: now,
  dirty: false,
  changes: 0,
  staged: 0,
  untracked: 0,
  conflicts: 0,
  ahead: 0,
  behind: 0,
  detached: false,
}

/** a.txt is staged *and* edited again; new.txt has never been committed. */
const status = {
  repo: app,
  files: [
    { path: "a.txt", index: "M", worktree: "M", label: "modified", staged: true, unstaged: true },
    { path: "b.txt", index: "A", worktree: "", label: "added", staged: true, unstaged: false },
    {
      path: "new.txt",
      index: "?",
      worktree: "?",
      label: "untracked",
      staged: false,
      unstaged: true,
    },
  ],
  clean: false,
  stashes: 1,
  identity: { name: "Ada", email: "ada@example.com" },
}

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

type Seen = {
  method: string
  path: string
  query: URLSearchParams
  headers: Record<string, string>
  body?: unknown
}

/** An open pull request as the summary lists one: enough for a card's strip. */
const pr = (number: number, title: string) => ({
  number,
  title,
  url: `https://github.com/acme/app/pull/${number}`,
  state: "open",
  draft: false,
  head: `feature-${number}`,
  base: "main",
  author: "Ada",
  createdAt: now,
  comments: 0,
  headSha: "a".repeat(40),
  checks: "success",
})

/** A preview ready at #12's head, which holds "Test this pull request" back on its row. */
const readyPreview = {
  id: 1,
  triggerId: 2,
  providerRef: "12",
  environmentId: 12,
  environmentSlug: "pr-12",
  state: "open",
  updatedAt: now,
  number: 12,
  projectId: 4,
  revision: "a".repeat(40),
  headRevision: "a".repeat(40),
  liveReleaseId: 3,
  address: { kind: "tailnet", url: "https://vps.tail.ts.net:21000", port: 21000, published: true },
}

type Summary = { available: boolean; repos: ({ path: string } & Record<string, unknown>)[] }

async function mockGit(
  page: Page,
  pulls: Summary = { available: true, repos: [] },
  checkouts: Record<string, unknown>[] = [app, lib],
) {
  const seen: Seen[] = []
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    seen.push({
      method: req.method(),
      path,
      query: url.searchParams,
      headers: req.headers(),
      body: req.postData() ? req.postDataJSON() : undefined,
    })
    switch (path) {
      case "/auth/session":
        return json(route, user)
      case "/git/":
        return json(route, { available: true, repos: checkouts })
      case "/git/pull-requests": {
        // The workspace asks for its own checkout; the list asks for all.
        const one = url.searchParams.get("path")
        return json(
          route,
          one ? { ...pulls, repos: pulls.repos.filter((r) => r.path === one) } : pulls,
        )
      }
      case "/git/github/pulls/12":
        return json(route, pr(12, "Add caching"))
      case "/git/github/pulls/12/files":
        return json(route, { headSha: "a".repeat(40), hasMore: false, limited: false, files: [] })
      case "/git/github/pulls/12/conversation":
        return json(route, { entries: [], hasMore: false })
      case "/git/github/":
        return json(route, { available: true, account: { loggedIn: false, gitConfigured: false } })
      case "/git/status":
        return json(route, status)
      case "/git/stashes":
        return json(route, [
          { index: 0, sha: "s0", at: now, branch: "main", message: "parked work" },
        ])
      case "/git/diff":
        return json(route, { diff: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-one\n+two\n" })
      case "/git/discard":
      case "/git/stage":
      case "/git/unstage":
        return json(route, { command: "git", output: "Done.", ok: true })
      case "/files/list":
        return json(route, { path: "/srv/app", entries: [] })
      case "/updates/self":
        return json(route, { current: "0.6.7", latest: "0.6.7" })
    }
    return json(route, [])
  })
  return seen
}

test("the list answers what is waiting before the rows are read", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockGit(page)
  await page.goto("/git")
  await expect(page.getByRole("heading", { name: "Git" })).toBeVisible()

  // The page opens on its name line: what waits, how many and where, one command.
  const line = page.getByRole("region", { name: "About Local Git" })
  await expect(line.locator("[data-slot=identity-state]")).toHaveText("1 uncommitted, 1 behind")
  await expect(line.locator("[data-slot=identity-facts]")).toContainText("2 repositories")
  await expect(line.locator("[data-slot=identity-facts]")).toContainText("under /srv")
  await expect(line.getByRole("button", { name: "Add repository", exact: true })).toBeVisible()
  await expect(line.getByRole("button", { name: "Rescan", exact: true })).toBeVisible()

  // The readings are on the chips, which is where the four stat tiles went:
  // each one names a state and carries its count, and pressing it is how the
  // answer is acted on. A state nothing is in gets no chip at all.
  await expect(page.getByRole("button", { name: "Uncommitted 1" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Behind 1" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Unpushed 1" })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Detached/ })).toHaveCount(0)

  // The checkouts are shelved by the account their remote belongs to — `app`
  // is acme's on github.com, `lib` has no remote — and the shelf with
  // something wrong on it comes first without being asked: `app` is dirty.
  const names = page.getByRole("button", { name: /^(app|lib)$/ })
  await expect(names.first()).toHaveText("app")
  const shelves = page.getByRole("list", { name: /^(acme|No remote)$/ })
  await expect(shelves).toHaveCount(2)
  await expect(shelves.first()).toHaveAttribute("aria-label", "acme")
  await expect(
    page.getByRole("list", { name: "acme" }).getByRole("button", { name: "app", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("list", { name: "No remote" }).getByRole("button", { name: "lib", exact: true }),
  ).toBeVisible()

  await page.getByRole("button", { name: "Behind 1" }).click()
  await expect(page.getByRole("button", { name: "app", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "lib", exact: true })).toHaveCount(0)

  // Opening a repository is a link, not a state: the address carries it.
  await page.getByRole("button", { name: "app", exact: true }).click()
  await expect(page).toHaveURL(/repo=%2Fsrv%2Fapp/)
  await expect(page.getByRole("button", { name: "Back to repositories" })).toBeVisible()
})

/**
 * What GitHub says is waiting on a checkout sits on its card, and is a filter.
 *
 * The pull requests used to live one click and a tab away, inside the
 * workspace, where the question the list page is opened with — is anything
 * waiting — could not see them. Now a card carries the first of them, in its
 * state's colour and a choice of its own that opens the checkout *on* that
 * request in one history entry, and counts the rest. The foot must not
 * disturb what the card already promised: the repository's name is still the
 * only button called that, and the card is the height of every other card —
 * a list of requests or worktrees inside one stretched its whole row.
 */
test("open pull requests sit on the card and open the checkout on them", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const web = { ...lib, path: "/srv/web", name: "web", remote: "https://github.com/acme/web.git" }
  const pulls: Summary = {
    available: true,
    repos: [
      {
        path: "/srv/app",
        repository: "acme/app",
        pulls: [
          { ...pr(12, "Add caching"), preview: readyPreview },
          pr(13, "Fix login"),
          pr(14, "Bump dependencies"),
          pr(15, "Write docs"),
        ],
        deployments: [{ projectId: 4, name: "app", environmentId: 9 }],
      },
      {
        path: "/srv/lib",
        repository: "acme/lib",
        pulls: [],
        deployments: [],
        error: "not signed in",
      },
      {
        path: "/srv/web",
        repository: "acme/web",
        pulls: [{ ...pr(20, "Fix the header"), url: "https://github.com/acme/web/pull/20" }],
        deployments: [{ projectId: 5, name: "web", environmentId: 10 }],
      },
    ],
  }
  await mockGit(page, pulls, [app, lib, web])
  await page.goto("/git")
  await expect(page.getByRole("button", { name: "Pull requests 2" })).toBeVisible()

  // The first on the card, and a count for the rest.
  await expect(page.getByRole("button", { name: "Open pull request #12" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Open pull request #13" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "3 more pull requests" })).toBeVisible()
  // A checkout gh could not answer for says so in one quiet word.
  await expect(page.getByText("pull requests unavailable")).toBeVisible()
  // The foot adds no button named like a repository.
  await expect(page.getByRole("button", { name: /^(app|lib|web)$/ })).toHaveCount(3)

  // Four requests, one, or a word for none: every card is one height, on
  // either shelf.
  const cards = page.locator("ul[aria-label='acme'] > li, ul[aria-label='No remote'] > li")
  await expect(cards).toHaveCount(3)
  const heights = await cards.evaluateAll((lis) =>
    lis.map((li) => Math.round(li.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)

  // The foot's verbs follow the Overview's rule: a request whose preview is
  // ready at this commit has nothing to test, and one without a preview has.
  await page.getByRole("button", { name: "More actions for #12" }).click()
  await expect(page.getByRole("menuitem", { name: /^Merge/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Test this pull request/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "More actions for #20" }).click()
  await expect(page.getByRole("menuitem", { name: /^Test this pull request/ })).toBeVisible()
  await page.keyboard.press("Escape")

  // The chip narrows to the checkouts with something to merge, and the
  // search box finds a pull request by its number, drawn on the card or not.
  await page.getByRole("button", { name: "Pull requests 2" }).click()
  await expect(page.getByRole("button", { name: "lib", exact: true })).toHaveCount(0)
  await page.getByPlaceholder("Filter by name, path, branch or pull request").fill("#13")
  await expect(page.getByRole("button", { name: "app", exact: true })).toBeVisible()
  await page.getByPlaceholder("Filter by name, path, branch or pull request").fill("#99")
  await expect(page.getByRole("button", { name: "app", exact: true })).toHaveCount(0)
  await page.getByPlaceholder("Filter by name, path, branch or pull request").fill("")

  // A pull request opens the checkout on its GitHub tab, with the request in
  // the preview column — one history entry, so Back leaves the workspace.
  await page.getByRole("button", { name: "Open pull request #12" }).click()
  await expect(page).toHaveURL(/\?repo=%2Fsrv%2Fapp&pull=12$/)
  await expect(page.getByRole("tab", { name: "GitHub" })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator("[data-slot=git-preview]")).toContainText("Add caching")
  await page.goBack()
  await expect(page).toHaveURL(/\/git$/)
  await expect(page.getByRole("button", { name: "Open pull request #12" })).toBeVisible()
})

/**
 * Worktrees are a section of their own, and taking a checkout off the
 * server says what is lost before it asks for the name.
 *
 * Worktrees were cards of their own beside their main checkout, reading as a
 * second repository with the first one's name; inside the card, a long list
 * stretched every card in its row. The card counts them and the section lists
 * them, each naming its repository, each with its removal. Deleting a repository's folder is the one act on this page
 * that cannot be undone, so the dialog counts what exists only on this disk
 * from the server's own answer and the request carries the typed name.
 */
test("worktrees are listed apart from the cards and checkouts are removed knowingly", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const tree = {
    ...app,
    path: "/srv/app/.worktrees/fix-login",
    name: "fix-login",
    branch: "fix/login",
    dirty: false,
    changes: 0,
    staged: 0,
    untracked: 0,
    ahead: 0,
    behind: 0,
    worktree: true,
    main: "/srv/app",
    languages: [{ name: "Go", share: 0.7 }],
  }
  const withLanguages = {
    ...app,
    languages: [
      { name: "Go", share: 0.6 },
      { name: "TypeScript", share: 0.4 },
    ],
  }
  const posted: { path: string; query: string; body: unknown; confirm?: string }[] = []
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (req.method() === "POST") {
      posted.push({
        path,
        query: url.searchParams.toString(),
        body: req.postDataJSON(),
        confirm: req.headers()["x-confirm"],
      })
      return json(route, { command: "git", output: "", ok: true, path: "/srv/lib", removed: true })
    }
    switch (path) {
      case "/auth/session":
        return json(route, user)
      case "/git/":
        return json(route, { available: true, repos: [withLanguages, tree, lib] })
      case "/git/pull-requests":
        return json(route, { available: true, repos: [] })
      case "/git/github/":
        return json(route, { available: true, account: { loggedIn: false, gitConfigured: false } })
      case "/git/removal":
        return json(
          route,
          url.searchParams.get("path") === "/srv/lib"
            ? {
                path: "/srv/lib",
                name: "lib",
                worktrees: [],
                nested: [],
                changes: 2,
                untracked: 1,
                conflicts: 0,
                stashes: 1,
                unpushed: 3,
                localBranches: [{ name: "spike", unpushed: 3 }],
                remotes: 0,
              }
            : {
                path: "/srv/app",
                name: "app",
                worktrees: [{ path: tree.path, branch: "fix/login", dirty: false }],
                nested: [],
                changes: 0,
                untracked: 0,
                conflicts: 0,
                stashes: 0,
                unpushed: 0,
                localBranches: [],
                remotes: 1,
                protected: "1 worktree is still attached: /srv/app/.worktrees/fix-login",
              },
        )
    }
    return json(route, [])
  })
  await page.goto("/git")

  // One card for the repository, counting its worktree; the worktree is a
  // row of the Worktrees section naming the repository, and the cards keep
  // one height. The language strip says what the repository is made of.
  await expect(page.getByRole("button", { name: "app", exact: true })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "fix-login", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "1 worktree" })).toBeVisible()
  const trees = page.getByRole("list", { name: "Worktrees" })
  await expect(
    trees.getByRole("button", { name: "Open the worktree on fix/login", exact: true }),
  ).toBeVisible()
  await expect(trees).toContainText("app")
  await expect(trees).toContainText(".worktrees/fix-login")
  await expect(page.getByRole("img", { name: "Go 60%, TypeScript 40%" })).toBeVisible()
  const heights = await page
    .locator("[data-workspace-item='/srv/app'], [data-workspace-item='/srv/lib']")
    .evaluateAll((lis) => lis.map((li) => Math.round(li.getBoundingClientRect().height)))
  expect(new Set(heights).size).toBe(1)
  // The chip shows the section alone.
  await page.getByRole("button", { name: "Worktrees 1" }).click()
  await expect(page.getByRole("button", { name: "app", exact: true })).toHaveCount(0)
  await expect(trees).toBeVisible()
  await page.getByRole("button", { name: /^All/ }).click()

  // A clean worktree is removed with an ordinary confirmation, against the
  // repository it belongs to.
  await trees.getByRole("button", { name: "Remove the worktree on fix/login" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove worktree" }).click()
  await expect
    .poll(() => posted.find((p) => p.path === "/git/worktree/remove"))
    .toMatchObject({ query: "path=%2Fsrv%2Fapp", body: { path: tree.path } })

  // A repository with a worktree attached cannot be deleted under it: the
  // dialog offers to remove the worktree first instead of asking for a name.
  await page.getByRole("button", { name: "More for app" }).click()
  await page.getByRole("menuitem", { name: /Delete from server/ }).click()
  const blocked = page.getByRole("dialog")
  await expect(blocked).toContainText("app cannot be deleted yet")
  await expect(blocked).toContainText(tree.path)
  await blocked.getByRole("button", { name: "Close" }).first().click()

  // Deleting says what exists only here, and the button waits for the name.
  await page.getByRole("button", { name: "More for lib" }).click()
  await page.getByRole("menuitem", { name: /Delete from server/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("No remote")
  await expect(dialog).toContainText("2 uncommitted changes")
  await expect(dialog).toContainText("3 commits pushed nowhere")
  await expect(dialog).toContainText("1 stash")
  const go = dialog.getByRole("button", { name: "Delete forever" })
  await expect(go).toBeDisabled()
  await dialog.getByRole("textbox").fill("lib")
  await go.click()
  await expect
    .poll(() => posted.find((p) => p.path === "/git/repository/delete"))
    .toMatchObject({ body: { path: "/srv/lib" }, confirm: "lib" })
})

test("a file staged and edited again is listed on both sides", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")

  await expect(page.getByText("Ready to commit")).toBeVisible()
  await expect(page.getByText("Changes", { exact: true }).first()).toBeVisible()
  // Once under each heading — the second edit is no longer hidden behind
  // the first — while the one-sided files appear once.
  await expect(page.getByRole("button", { name: "a.txt", exact: true })).toHaveCount(2)
  await expect(page.getByRole("button", { name: "b.txt", exact: true })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "new.txt", exact: true })).toHaveCount(1)
  // Both actions belong to the file menu on the unstaged side only.
  await expect(page.getByRole("button", { name: "Actions for a.txt" })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Actions for new.txt" })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Actions for b.txt" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Discard|Delete)$/ })).toHaveCount(0)
  // What was set aside is on the same screen as what is not yet committed.
  await expect(page.getByText("Set aside")).toBeVisible()
  await expect(page.getByRole("button", { name: /parked work/ })).toBeVisible()
  // Who the commit is recorded as, beside the button that records it.
  await expect(page.getByRole("button", { name: /^as Ada/ })).toBeVisible()
})

/**
 * A folder coloured in Files is that colour in a checkout's tree too.
 *
 * The labels were only ever provided on the Files page, so every other tree
 * drew the default blue however the folders had been coloured — and coming
 * back from Files, where the colour was just changed, must show the new one.
 */
test("the tree draws folders in the colours chosen in Files", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockGit(page)
  const palette: { defaultColour: string; colours: Record<string, string> } = {
    defaultColour: "yellow",
    colours: { "/srv/app/docs": "red" },
  }
  const folder = (name: string) => ({
    name,
    path: `/srv/app/${name}`,
    size: 0,
    mode: "drwxr-xr-x",
    isDir: true,
    isSymlink: false,
    modified: now,
  })
  await page.route("**/api/v1/files/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/files/places") {
      return json(route, { home: "/srv/app", roots: ["/"], places: [], bookmarks: [], ...palette })
    }
    if (path === "/files/list") {
      return json(route, { path: "/srv/app", entries: [folder("docs"), folder("src")] })
    }
    if (path === "/files/colours/default") {
      palette.defaultColour = route.request().postDataJSON().colour
      palette.colours = {}
      return json(route, palette)
    }
    return route.fallback()
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")

  const drawn = (name: string) => page.locator(`[data-entry-path='/srv/app/${name}'] [data-folder]`)
  await expect(drawn("src")).toHaveAttribute("style", /--folder-yellow/)
  await expect(drawn("docs")).toHaveAttribute("style", /--folder-red/)

  await page.getByRole("link", { name: "Files", exact: true }).click()
  await page.getByRole("button", { name: "Colour all folders" }).click()
  await page.getByRole("menuitem", { name: "Green" }).click()
  await expect.poll(() => palette.defaultColour).toBe("green")
  await page.goBack()

  await expect(drawn("src")).toHaveAttribute("style", /--folder-green/)
  await expect(drawn("docs")).toHaveAttribute("style", /--folder-green/)
})

test("Enter in who commits are recorded as saves it, and not while an address is missing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  const sent = () => seen.filter(({ path }) => path === "/git/identity").map(({ body }) => body)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "as Ada", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const email = dialog.getByLabel("Email")
  await email.fill("ada")
  await email.press("Enter")
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  await email.fill("ada@lovelace.example")
  await email.press("Enter")
  await expect
    .poll(sent)
    .toEqual([expect.objectContaining({ name: "Ada", email: "ada@lovelace.example" })])
})

test("discarding a file asks again when git would delete it by now", async ({ page }) => {
  // The round after one that failed waits its turn, which is most of the time this takes.
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await page.getByRole("button", { name: "Actions for a.txt" }).click()
  await page.getByRole("menuitem", { name: "Discard", exact: true }).click()
  const question = page.getByRole("dialog")
  await expect(question).toContainText("Restores a.txt to the version you staged.")
  await slowly(question.getByRole("button", { name: "Discard", exact: true })).toBeEnabled()

  // A round of the reading that fails does not put the question away, nor make a new one of it.
  const status = "**/api/v1/git/status?*"
  await page.route(status, (route) => route.fulfill({ json: INTERNAL, status: 500 }))
  await nextRound(page)
  await slowly(page.getByText("The store did not answer.")).toBeVisible()
  await expect(question).toContainText("Restores a.txt to the version you staged.")
  await page.unroute(status)
  ;(
    await changeRead(page, "/git/status", ({ files }) => {
      Object.assign(files[0], { index: "?", worktree: "?", label: "untracked", staged: false })
    })
  )()
  await nextRound(page)
  await slowly(question).toContainText(
    "a.txt has never been committed, so discarding it deletes it",
  )
  const press = question.getByRole("button", { name: "Delete", exact: true })
  await expect(press).toBeDisabled()
  expect(seen.some(({ path }) => path === "/git/discard")).toBe(false)
  await question.getByRole("button", { name: "I have read it" }).click()
  await press.click()
  await expect
    .poll(() => seen.filter(({ path }) => path === "/git/discard").map(({ body }) => body))
    .toEqual([{ file: "a.txt" }])
})

test("a stash is dropped and popped by what it is, and not by the number it had", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  const sent = () =>
    seen.filter(({ path }) => path.startsWith("/git/stash/") && path !== "/git/stash/diff")
  const stash = (index: number, sha: string, message: string) => ({
    index,
    sha,
    at: now,
    branch: "main",
    message,
  })
  const parked = (index: number) => stash(index, "s0", "parked work")
  let stashes = [parked(0)]
  await page.route("**/api/v1/git/stashes?*", (route) => json(route, stashes))
  const previews: URLSearchParams[] = []
  await page.route("**/api/v1/git/stash/diff?*", (route) => {
    const query = new URL(route.request().url()).searchParams
    previews.push(query)
    const shown = stashes[Number(query.get("index"))]
    return json(route, { diff: `@@ -1 +1 @@\n-old\n+contents of ${shown.message}\n` })
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const pop = page.getByRole("button", { name: "Pop this stash" })
  await slowly(pop).toBeVisible()
  // The number has already moved by the time the preview is opened.
  stashes = [stash(0, "s1", "somebody's work"), parked(1)]
  await page.getByRole("button", { name: /^parked work/ }).click()
  const preview = page.locator("[data-slot=git-preview]")
  await expect(preview).toContainText("contents of parked work")
  expect(previews.at(-1)?.get("sha")).toBe("s0")
  expect(previews.at(-1)?.get("index")).toBe("1")
  await preview.getByRole("button", { name: "More actions" }).click()
  await page.getByRole("menuitem", { name: "Drop", exact: true }).click()
  const question = page.getByRole("dialog")
  await expect(question).toContainText("“parked work” is thrown away.")
  await expect(question).toContainText("s0")

  // Another one appears in a terminal while the question is open.
  stashes = [stash(0, "s2", "latest"), stash(1, "s1", "somebody's work"), parked(2)]
  await question.getByRole("button", { name: "Drop", exact: true }).click()
  await expect.poll(() => sent().map(({ body }) => body)).toEqual([{ index: 2 }])
  expect(sent()[0].query.get("sha")).toBe("s0")

  // And where it is gone, no other one is taken in its place.
  stashes = [stash(0, "s1", "somebody's work")]
  await pop.click()
  await expect(page.getByText("It was removed since this page read it")).toBeVisible()
  expect(sent()).toHaveLength(1)
})

test("a missing stash at preview time leaves no diff or enabled action at the old index", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const parked = page.getByRole("button", { name: /^parked work/ })
  await expect(parked).toBeVisible()
  const list = await heldResponse(page, "/git/stashes", [{ index: 0, sha: "s1" }], 200, "GET")
  await parked.click()
  const preview = page.locator("[data-slot=git-preview]")
  await expect(preview.getByRole("button", { name: "Apply", exact: true })).toBeDisabled()
  await expect(preview.getByRole("button", { name: "Pop", exact: true })).toBeDisabled()
  list.release()
  await expect(preview).toContainText("It was removed since this page read it")
  await preview.getByRole("button", { name: "More actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Drop", exact: true })).toBeDisabled()
  expect(seen.some((r) => r.path.startsWith("/git/stash/"))).toBe(false)
})

test("discarding a file uses ordinary confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  await expect(page.getByRole("button", { name: "a.txt", exact: true })).toHaveCount(2)

  await page.getByRole("button", { name: "Actions for a.txt" }).click()
  await page.getByRole("menuitem", { name: "Discard", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Discard changes to a.txt" })
  await expect(dialog).toContainText("Restores a.txt to the version you staged.")
  await expect(dialog).toContainText("The unstaged edits are not recoverable.")
  await expect(dialog.getByPlaceholder("Type the phrase above")).toHaveCount(0)
  expect(seen.some((r) => r.path === "/git/discard")).toBe(false)
  await dialog.getByRole("button", { name: "Discard" }).click()

  await expect.poll(() => seen.some((r) => r.path === "/git/discard")).toBe(true)
  const discard = seen.find((r) => r.path === "/git/discard")!
  expect(discard.method).toBe("POST")
  expect(discard.body).toEqual({ file: "a.txt" })
  expect(discard.headers["x-confirm"]).toBeUndefined()
})

test.describe("changed files on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const width of [320, 360, 390, 430]) {
    test(`the repository filters keep every press box and the shelf stays put at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 925 })
      await mockGit(page, undefined, [
        app,
        lib,
        { ...lib, path: "/srv/web", name: "web", remote: "https://github.com/acme/web.git" },
      ])
      const summary = await heldResponse(
        page,
        "/git/pull-requests",
        {
          available: true,
          repos: [
            {
              path: app.path,
              repository: "acme/app",
              pulls: [pr(12, "Add caching"), pr(13, "Fix login")],
              deployments: [],
            },
          ],
        },
        200,
        "GET",
      )
      await page.goto("/git")
      const group = page.getByRole("group", { name: "Repository filters" })
      const all = group.getByRole("button", { name: "All 3" })
      const pull = group.getByRole("button", { name: /^Pull requests/ })
      const appCard = page.locator('[data-workspace-item="/srv/app"]')
      await expect(pull).toBeDisabled()
      await expect(appCard).toBeVisible()
      await all.focus()
      await expectPressBox(all)
      const before = await Promise.all([appCard.boundingBox(), pull.boundingBox()])
      summary.release()
      await expect(pull).toHaveAccessibleName("Pull requests 1")
      await expect(all).toBeFocused()
      expect((await appCard.boundingBox())!.y).toBe(before[0]!.y)
      expect(await pull.boundingBox()).toEqual(before[1])
      // The filters are one line that scrolls sideways, as over every list, so
      // each chip is asked for its press box once it has been swiped into view.
      for (const chip of await group.getByRole("button").all()) {
        await chip.scrollIntoViewIfNeeded()
        await expectPressBox(chip)
      }
      await pull.tap()
      await expect(page.getByRole("button", { name: "lib", exact: true })).toHaveCount(0)
      await all.scrollIntoViewIfNeeded()
      const box = (await all.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 20)
      await expect(all).toHaveAttribute("aria-pressed", "true")
      await expect(page.getByRole("button", { name: "lib", exact: true })).toBeVisible()
    })
  }

  test("the edge of Stage still stages, and only the file menu can ask to delete", async ({
    page,
  }) => {
    const seen = await mockGit(page)
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    const row = page.locator("[data-workspace-item='unstaged:new.txt']").locator("..")
    const stage = row.getByRole("button", { name: "Stage", exact: true })
    await expect(stage).toBeVisible()
    const box = (await stage.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await stage.tap({ position: { x: box.width - 2, y: box.height / 2 } })
    await expect
      .poll(() => seen.find((r) => r.path === "/git/stage")?.body)
      .toEqual({
        files: ["new.txt"],
      })
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)

    await row.getByRole("button", { name: "Actions for new.txt" }).tap()
    await expect(page.getByRole("menu").locator("svg")).toHaveCount(0)
    await page.getByRole("menuitem", { name: "Delete", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "Delete new.txt" })
    await expect(dialog).toContainText("has never been committed")
    await expect(dialog).toContainText("It is not recoverable.")
    await dialog.getByRole("button", { name: "Cancel" }).tap()
    await expect(dialog).toHaveCount(0)
    expect(seen.some((r) => r.path === "/git/discard")).toBe(false)
  })

  test("an operator without destructive rights can stage without a discard menu", async ({
    page,
  }) => {
    const seen = await mockGit(page)
    await page.route(/\/api\/v1\/auth\/session(?:\?|$)/, (route) =>
      json(route, { ...user, capabilities: ["read", "service.control"] }),
    )
    await page.goto("/git?repo=%2Fsrv%2Fapp")
    const panel = page.locator("[data-slot=changes-panel]")
    await expect(panel.getByRole("button", { name: "Stage", exact: true })).toHaveCount(2)
    await expect(panel.getByRole("button", { name: /^(Actions for|Discard all)/ })).toHaveCount(0)
    await panel.getByRole("button", { name: "Stage", exact: true }).first().press("Enter")
    await expect
      .poll(() => seen.filter((r) => r.path === "/git/stage").map((r) => r.body))
      .toEqual([{ files: ["a.txt"] }])
  })
})

/**
 * A pull that cannot start offers the ways past it instead of git's paragraph.
 *
 * The case it was built for: an update run as root had left a folder git —
 * running as the checkout's owner — could not write into, so a pull wrote
 * half its files and stopped, and every later pull was refused for the files
 * the first one left. The dialog meets the folder first, then the leftovers
 * the same way, and the pull goes through without a terminal.
 */
test("a blocked pull offers to give folders back, then to stash, instead of an error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockGit(page)
  const refuse = (route: Route, blocked: unknown) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "pull_blocked", message: "Nothing has been changed." },
        blocked,
      }),
    })
  const pulls: string[] = []
  const bodies: string[] = []
  const pull = /^\/api\/v1\/git\/pull(\/(own|stash|discard))?$/
  await page.route(
    (url) => pull.test(url.pathname),
    async (route) => {
      const path = new URL(route.request().url()).pathname
      pulls.push(path.replace(/^\/api\/v1/, ""))
      bodies.push(route.request().postData() ?? "")
      switch (path) {
        case "/api/v1/git/pull":
          return refuse(route, {
            owner: "ubuntu",
            unwritable: [{ path: "frontend/src/components/network/drift", owner: "root" }],
          })
        case "/api/v1/git/pull/own":
          return refuse(route, {
            changed: ["docs/internal/boards.md"],
            untracked: ["docs/screenshots/after.png"],
          })
        case "/api/v1/git/pull/stash":
          return json(route, { command: "git stash && git pull", output: "Fast-forward", ok: true })
      }
      return route.fallback()
    },
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")

  await page.getByRole("button", { name: /^Pull( \d+)?$/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("The pull would stop halfway")
  await expect(dialog).toContainText("frontend/src/components/network/drift")
  await expect(page.getByText("Pulled failed")).toHaveCount(0)

  await dialog.getByRole("button", { name: "Give them to ubuntu and pull" }).click()
  await expect(dialog).toContainText("Local changes are in the way")
  await expect(dialog).toContainText("docs/internal/boards.md")
  await expect(dialog).toContainText("docs/screenshots/after.png")
  await expect(dialog.getByRole("button", { name: "Discard and pull" })).toBeVisible()

  await dialog.getByRole("button", { name: "Stash and pull" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Pull( \d+)?$/ })).toBeFocused()
  expect(pulls).toEqual(["/git/pull", "/git/pull/own", "/git/pull/stash"])
  // The server works out again what is in the way; the page sends no paths.
  expect(bodies.every((body) => body === "")).toBe(true)
})

test("a narrow repository shares the list column with the tree and keeps the diff", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const preview = page.locator("[data-slot=git-preview]")
  const tree = page.getByRole("separator", { name: "File tree width" })
  const work = page.getByRole("separator", { name: "Changes panel width" })
  await expect(work).toBeVisible()
  await expect(tree).toBeHidden()
  expect((await preview.boundingBox())!.width).toBeGreaterThanOrEqual(360)
  await page.getByRole("button", { name: "Show file tree" }).click()
  await expect(tree).toBeVisible()
  await expect(work).toBeHidden()
  expect((await preview.boundingBox())!.width).toBeGreaterThanOrEqual(360)
  await page.getByRole("button", { name: "Show repository views" }).click()
  await expect(work).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(tree).toBeVisible()
  await expect(work).toBeVisible()
  expect((await preview.boundingBox())!.width).toBeGreaterThanOrEqual(360)
})

/**
 * Dragging a column wider has a floor, and the floor is the other column.
 *
 * The widths were stored raw: `usePanelSize` deliberately does not clamp
 * ("only the page knows what else is on the row") and this page did no
 * clamping at all, so the tree and the changes list could each be dragged to
 * any width at all and the preview — `flex-1 min-w-0`, so it yields to
 * everything — was squeezed to nothing and the diff disappeared.
 */
test("a column cannot be dragged over the preview", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")

  const preview = page.locator("[data-slot=git-preview]")
  await expect(preview).toBeVisible()
  const before = (await preview.boundingBox())!.width

  const handle = page.getByRole("separator", { name: "Changes panel width" })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 2000, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()

  const after = (await preview.boundingBox())!.width
  // The drag did something — and stopped where the diff still has room.
  expect(after).toBeLessThan(before)
  expect(after).toBeGreaterThan(320)
  // The separator reports the width it actually has, not the one asked for.
  expect(Number(await handle.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(640)
})

/**
 * And a width stored on a wider monitor gives way on arrival, not a frame
 * later. The fit is applied from a ref callback rather than an effect for
 * exactly this: an effect runs after the browser has painted, so the collapsed
 * layout would be drawn once before the correction.
 */
test("a width left over from a wider screen is fitted on arrival", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockGit(page)
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "jd.panel.sizes",
      JSON.stringify({ "git.tree": 2400, "git.work": 2400 }),
    )
  })
  await page.goto("/git?repo=%2Fsrv%2Fapp")

  const preview = page.locator("[data-slot=git-preview]")
  await expect(preview).toBeVisible()
  expect((await preview.boundingBox())!.width).toBeGreaterThan(320)
})

/**
 * The column's four views are whole at a laptop's width with the column at its
 * default: "Branches" sat under the strip's fade and "GitHub" was reached only
 * by scrolling the strip. Measured with a count on Changes and on GitHub, the
 * widest the labels get, in every view. The graph's toggle left the strip for
 * the head, beside the branch.
 */
test("the four views fit the strip at 1440 with the default column", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const pulls: Summary = {
    available: true,
    repos: [
      {
        path: "/srv/app",
        repository: "acme/app",
        pulls: [pr(12, "Add caching"), pr(13, "Fix login"), pr(14, "Bump dependencies")],
        deployments: [],
      },
    ],
  }
  await mockGit(page, pulls)
  // Signed in, so the GitHub view counts its requests.
  await page.route(
    (url) => url.pathname === "/api/v1/git/github/",
    (route) =>
      json(route, {
        available: true,
        account: { loggedIn: true, login: "octo", gitConfigured: true },
      }),
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const strip = page.getByRole("tablist", { name: "Repository views" })
  await expect(strip.getByRole("tab", { name: /GitHub/ })).toContainText("3")
  await expect(strip.getByRole("tab", { name: /Changes/ })).toHaveAttribute("data-state", "active")
  const measure = () =>
    strip.evaluate((list) => {
      const tabs = [...list.querySelectorAll<HTMLElement>("[role=tab]")]
      const box = list.getBoundingClientRect()
      return {
        names: tabs.map((tab) => tab.textContent?.trim()),
        right: Math.round(box.right),
        last: Math.round(tabs.at(-1)!.getBoundingClientRect().right),
        scroll: list.scrollWidth - list.clientWidth,
      }
    })
  const changes = await measure()
  expect(changes.names).toHaveLength(4)
  expect(changes.last, JSON.stringify(changes)).toBeLessThanOrEqual(changes.right)
  expect(changes.scroll).toBeLessThanOrEqual(0)

  // Every view, not only the one the strip opens on.
  for (const name of ["History", "Branches", "GitHub"]) {
    await strip.getByRole("tab", { name: new RegExp(name) }).click()
    const shown = await measure()
    expect(shown.last, `${name}: ${JSON.stringify(shown)}`).toBeLessThanOrEqual(shown.right)
    expect(shown.scroll).toBeLessThanOrEqual(0)
  }
  // The graph's toggle is in the head, on the branch's row; git-features.spec.ts opens it.
  const graph = page.getByRole("button", { name: "Branch graph", exact: true })
  await expect(graph).toHaveAttribute("aria-pressed", "false")
  await expect(strip.locator("..").getByRole("button", { name: "Branch graph" })).toHaveCount(0)
  const toggle = (await graph.boundingBox())!
  const branch = (await page.getByRole("button", { name: /main/ }).first().boundingBox())!
  expect(
    Math.abs(toggle.y + toggle.height / 2 - (branch.y + branch.height / 2)),
  ).toBeLessThanOrEqual(1)
})

/**
 * The design system's structural rules, on both faces of the page: every
 * icon-only control carries an accessible name, and nothing is a coloured pill.
 */
for (const path of ["/git", "/git?repo=%2Fsrv%2Fapp"] as const) {
  test(`${path} labels its icon-only controls and draws no pill`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGit(page)
    await page.goto(path)
    await expect(
      page.getByRole("button", { name: path.includes("?") ? "Back to repositories" : "Rescan" }),
    ).toBeVisible()

    const unnamed = await page.evaluate(() => {
      const bad: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
        if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
        const text = (el.textContent ?? "").trim()
        if (text.length > 0) continue
        const named =
          el.getAttribute("aria-label") ||
          el.getAttribute("aria-labelledby") ||
          el.querySelector(".sr-only")
        if (!named) bad.push(el.outerHTML.slice(0, 160))
      }
      return bad
    })
    expect(unnamed, `unlabelled icon-only controls on ${path}`).toEqual([])

    expect(await colouredPills(page), `coloured pills on ${path}`).toEqual([])
  })
}

test("workspace: Git retains its commit draft and walks changed files without a mouse", async ({
  page,
}) => {
  await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const message = page.getByPlaceholder("Describe what you changed…")
  await message.fill("Keep this draft while reviewing history")
  await page.getByRole("tab", { name: "History", exact: true }).click()
  await page.getByRole("tab", { name: /^Changes/ }).click()
  await expect(message).toHaveValue("Keep this draft while reviewing history")
  await page.reload()
  await expect(message).toHaveValue("Keep this draft while reviewing history")
  const rows = page.locator("button[data-workspace-item]")
  await rows.first().click()
  await page.keyboard.press("Alt+ArrowDown")
  await expect(rows.nth(1)).toBeFocused()
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await expect(rows.nth(1)).toBeFocused()
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "false")
})

for (const reducedMotion of ["reduce", "no-preference"] as const) {
  test(
    "workspace first paint holds the loaded column widths · " + reducedMotion,
    async ({ page }) => {
      await page.emulateMedia({ reducedMotion })
      await page.setViewportSize({ width: 1440, height: 900 })
      await mockGit(page)
      const hold = await heldResponse(
        page,
        "/git/",
        { available: true, repos: [app, lib] },
        200,
        "GET",
      )
      await page.goto("/git?repo=%2Fsrv%2Fapp")
      await expect.poll(hold.calls).toBeGreaterThan(0)
      const stable = await watchGitPane(page, "[data-slot=git-preview]")
      hold.release()
      await stable()
    },
  )

  test(
    "a direct pull keeps its identity, distinguishes empty files and preserves the address · " +
      reducedMotion,
    async ({ page }) => {
      await page.emulateMedia({ reducedMotion })
      await page.setViewportSize({ width: 390, height: 844 })
      await mockGit(page)
      const hold = await heldResponse(
        page,
        "/git/github/pulls/12",
        pr(12, "Add caching"),
        200,
        "GET",
      )
      const address = "/git?repo=%2Fsrv%2Fapp&pull=12"
      await page.goto(address)
      const pane = page.locator("[data-slot=git-preview]")
      const before = pane.getByText("#12", { exact: true })
      await expect(before).toBeVisible()
      const x = (await before.boundingBox())!.x
      hold.release()
      await expect(pane.getByText("Add caching", { exact: true })).toBeVisible()
      await expect(pane.getByText("#12", { exact: true })).toBeVisible()
      expect(
        Math.abs((await pane.getByText("#12", { exact: true }).boundingBox())!.x - x),
      ).toBeLessThanOrEqual(1)
      await pane.getByRole("tab", { name: /Files changed/ }).click()
      await expect(pane).toContainText("No changed files on this revision.")
      await page.reload()
      await expect(page).toHaveURL(address)
      await expect(pane.getByText("Add caching", { exact: true })).toBeVisible()
    },
  )
}

test("Discard all identifies the checkout, the staged work and whether untracked files remain", async ({
  page,
}) => {
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const panel = page.locator("[data-slot=changes-panel]")
  for (const [action, consequence] of [
    ["Discard tracked changes", "Untracked files are left alone."],
    ["Discard everything", "Untracked files are deleted as well."],
  ] as const) {
    await panel.getByRole("button", { name: "Discard all", exact: true }).click()
    await page.getByRole("menuitem", { name: action }).click()
    const dialog = page.getByRole("dialog", { name: action })
    await expect(dialog).toContainText("/srv/app")
    await expect(dialog).toContainText("staged and unstaged")
    await expect(dialog).toContainText("main")
    await expect(dialog).toContainText(consequence)
    await dialog.getByRole("button", { name: /Affected files/ }).click()
    await expect(dialog.getByText("b.txt", { exact: true })).toBeVisible()
    await expect(dialog.getByText("new.txt", { exact: true })).toHaveCount(
      action === "Discard everything" ? 1 : 0,
    )
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  }
  expect(seen.some((r) => r.path === "/git/reset")).toBe(false)
})

test("a remembered checkout waits for status and asks again for a different branch and tip", async ({
  page,
}) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  const path = "/git?repo=%2Fsrv%2Fapp"
  await page.goto(path)
  const panel = page.locator("[data-slot=changes-panel]")
  const message = panel.getByRole("textbox", { name: "Commit message", exact: true })
  await message.fill("Keep the reviewed changes")
  await leave(page)
  const next = { ...status, repo: { ...app, branch: "release" } }
  const held = await heldResponse(page, "/git/status", next, 200, "GET")
  await open(page, path)
  await slowly(message).toHaveValue("Keep the reviewed changes")
  await expect(panel.getByRole("button", { name: "Commit", exact: true })).toBeDisabled()
  await expect(panel.getByRole("button", { name: "Commit & push" })).toBeDisabled()
  await expect(panel.getByRole("checkbox", { name: "Amend the previous commit" })).toBeDisabled()
  for (const name of ["Stage", "Stage all", "Unstage", "Unstage all", "Pop this stash"]) {
    await expect(panel.getByRole("button", { name, exact: true }).first()).toBeDisabled()
  }
  await expect(
    page
      .getByRole("group", { name: "Sync with the remote" })
      .getByRole("button", { name: /^Push/ }),
  ).toBeDisabled()
  await message.press("Control+Enter")
  await panel.getByRole("button", { name: "Discard all", exact: true }).click()
  await page.getByRole("menuitem", { name: "Discard everything" }).click()
  const dialog = page.getByRole("dialog", { name: "Discard everything" })
  const discard = dialog.getByRole("button", { name: "Discard all" })
  const read = dialog.getByRole("button", { name: "I have read it" })
  const writes = () => seen.filter((r) => r.method === "POST" && r.path.startsWith("/git/"))
  await expect(dialog).toContainText("main")
  await expect(discard).toBeDisabled()
  expect(writes()).toHaveLength(0)
  held.release()
  await slowly(dialog).toContainText("release")
  await expect(dialog).toContainText(app.head)
  await expect(discard).toBeDisabled()
  await read.click()
  await expect(discard).toBeEnabled()

  // HEAD can also move on the same branch between the last poll and the press.
  next.repo.head = "de45f67"
  await discard.click()
  await slowly(dialog).toContainText("de45f67")
  await expect(discard).toBeDisabled()
  expect(writes()).toHaveLength(0)
  await read.click()
  await discard.click()
  await expect
    .poll(() => writes().map((r) => [r.path, r.body]))
    .toEqual([["/git/reset", { ref: "HEAD", hard: true, clean: true }]])
})

test("Abort waits for a remembered operation and requires review again when it changes", async ({
  page,
}) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  const path = "/git?repo=%2Fsrv%2Fapp"
  const merge = { ...status, operation: "merge", checkoutVersion: "initial" }
  await page.route("**/api/v1/git/status?*", (route) => json(route, merge))
  await page.goto(path)
  const proceed = page.getByRole("button", { name: "Continue merge", exact: true })
  await expect(proceed).toBeEnabled()
  await leave(page)
  const next = {
    ...merge,
    operation: "rebase",
    repo: { ...app, branch: "topic", head: "d123456" },
    checkoutVersion: "replacement",
  }
  const held = await heldResponse(page, "/git/status", next, 200, "GET")
  await open(page, path)
  await slowly(proceed).toBeDisabled()
  await page.getByRole("button", { name: "Abort", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const abort = dialog.getByRole("button", { name: "Abort operation", exact: true })
  const read = dialog.getByRole("button", { name: "I have read it" })
  const writes = () => seen.filter((r) => r.method === "POST" && r.path.startsWith("/git/"))
  await expect(dialog).toHaveAccessibleName("Abort merge")
  await expect(abort).toBeDisabled()
  held.release()
  await slowly(dialog).toHaveAccessibleName("Abort rebase")
  await expect(dialog).toContainText("topic")
  await expect(dialog).toContainText("d123456")
  await expect(abort).toBeDisabled()
  await read.click()
  // It can change once more without another poll before this press.
  next.operation = "cherry-pick"
  next.checkoutVersion = "latest"
  await abort.click()
  await slowly(dialog).toHaveAccessibleName("Abort cherry-pick")
  await expect(abort).toBeDisabled()
  expect(writes()).toHaveLength(0)
  await read.click()
  await abort.click()
  await expect
    .poll(() => writes().map((r) => [r.path, r.query.get("expectedCheckout")]))
    .toEqual([["/git/operation/abort", "latest"]])
})

test("Continue, stage, unstage and standalone Push refuse a changed checkout at the press", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seen = await mockGit(page)
  const next = { ...status, repo: { ...app }, operation: "merge", pushVersion: "original" }
  await page.route("**/api/v1/git/status?*", (route) => json(route, next))
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const proceed = page.getByRole("button", { name: "Continue merge", exact: true })
  await expect(proceed).toBeEnabled()
  next.operation = "revert"
  await proceed.click()
  await expect(page.getByRole("button", { name: "Continue revert" })).toBeVisible()
  const panel = page.locator("[data-slot=changes-panel]")
  for (const [action, branch] of [
    ["Stage", "release"],
    ["Unstage", "topic"],
  ]) {
    next.repo.branch = branch
    await panel.getByRole("button", { name: action, exact: true }).first().click()
    await expect(page.getByRole("button", { name: new RegExp(`^${branch}`) })).toBeVisible()
  }
  const push = page
    .getByRole("group", { name: "Sync with the remote" })
    .getByRole("button", { name: /^Push/ })
  next.pushVersion = "new-destination"
  await push.click()
  await expect(page.getByText("Pushed failed", { exact: true })).toBeVisible()
  expect(seen.filter((r) => r.method === "POST" && r.path.startsWith("/git/"))).toEqual([])
})

test("a failed last status read sends no reset, commit or push", async ({ page }) => {
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const panel = page.locator("[data-slot=changes-panel]")
  const message = panel.getByRole("textbox", { name: "Commit message", exact: true })
  await message.fill("Check first")
  await panel.getByRole("button", { name: "Discard all", exact: true }).click()
  await page.getByRole("menuitem", { name: "Discard tracked changes" }).click()
  const dialog = page.getByRole("dialog", { name: "Discard tracked changes" })
  await page.route("**/api/v1/git/status?*", (route) =>
    route.fulfill({ json: INTERNAL, status: 500 }),
  )
  await dialog.getByRole("button", { name: "Discard all" }).click()
  await expect(page.getByText("Discard tracked changes failed")).toBeVisible()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await panel.getByRole("button", { name: "Commit & push" }).click()
  await expect(page.getByText("Committed failed")).toBeVisible()
  expect(seen.filter((r) => r.method === "POST" && r.path.startsWith("/git/"))).toEqual([])
})

test("Amend cannot silently follow a new HEAD and keeps the message for review", async ({
  page,
}) => {
  const seen = await mockGit(page)
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const panel = page.locator("[data-slot=changes-panel]")
  const amend = panel.getByRole("checkbox", { name: "Amend the previous commit" })
  await amend.check()
  const message = panel.getByRole("textbox", { name: "Amended commit message" })
  await message.fill("Revise one commit")
  const changed = await changeRead(page, "/git/status", ({ repo }) => {
    repo.head = "ba45e67"
  })
  changed()
  await message.press("Control+Enter")
  await expect(panel).toContainText("The previous commit changed")
  await expect(message).toHaveValue("Revise one commit")
  await expect(panel.getByRole("button", { name: "Commit", exact: true })).toBeDisabled()
  await message.press("Control+Enter")
  expect(seen.some((r) => r.path === "/git/commit" && r.method === "POST")).toBe(false)
  await amend.uncheck()
  await amend.check()
  await message.press("Control+Enter")
  await expect
    .poll(() =>
      seen.filter((r) => r.path === "/git/commit" && r.method === "POST").map((r) => r.body),
    )
    .toEqual([{ message: "Revise one commit", amend: true }])
})

test("Commit from the keyboard waits for the first request to finish", async ({ page }) => {
  await mockGit(page)
  const held = await heldResponse(
    page,
    "/git/commit",
    { command: "git commit", ok: true, output: "Done." },
    200,
    "POST",
  )
  await page.goto("/git?repo=%2Fsrv%2Fapp")
  const field = page.getByRole("textbox", { name: "Commit message", exact: true })
  await field.fill("Fix the checkout")
  await field.press("Control+Enter")
  await expect.poll(held.calls).toBe(1)
  await expect(page.getByRole("button", { name: "Commit", exact: true })).toBeDisabled()
  await field.press("Control+Enter")
  held.release()
  await expect(field).toHaveValue("")
  expect(held.calls()).toBe(1)
})
