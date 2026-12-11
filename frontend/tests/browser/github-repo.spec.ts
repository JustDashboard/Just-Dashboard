import { expect, test, type Locator } from "@playwright/test"
import { HEAD_SHA, commits, mockGitHubRepo } from "./github-repo-fixture"
import { risen } from "./risen"

/**
 * One GitHub repository's page (`/github/[owner]/[repo]`), against the
 * shared GitHub fixture: the page alone (no rail since 0.9.3), each view, and every
 * control the repository's abilities hold back saying why.
 */

const API = "/github/northwind/api?account=1"

async function heights(rows: Locator) {
  return rows.evaluateAll((all) =>
    all.map((each) => Math.round(each.getBoundingClientRect().height)),
  )
}

async function oneHeight(rows: Locator) {
  const seen = await heights(rows)
  expect(seen.length).toBeGreaterThan(0)
  expect(new Set(seen).size, `row heights ${seen.join(", ")}`).toBe(1)
}

test.describe("the frame", () => {
  test("the page is the repository alone: no rail, no walk, its line and its views", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(API)

    const identity = page.locator("[data-slot=github-repo-identity]")
    await expect(identity).toContainText("api")
    await expect(identity).toContainText("private")
    // A checkout of it is on this server, so the command opens it in Local Git.
    await expect(identity.getByRole("link", { name: "Open in Local Git" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
    // The GitHub page's repositories are one press back, not a rail beside it.
    await expect(page.getByRole("link", { name: "GitHub", exact: true })).toHaveAttribute(
      "href",
      "/github?account=1",
    )
    await expect(page.locator("[data-slot=github-repo-rail]")).toHaveCount(0)
    await expect(page.getByRole("list", { name: "Repositories to open" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Next repository" })).toHaveCount(0)
    await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)

    // Alt+↓ walked the list; nothing walks it now.
    await page.keyboard.press("Alt+ArrowDown")
    await page.waitForTimeout(400)
    await expect(page).toHaveURL(/\/github\/northwind\/api\?account=1$/)

    const views = page.getByRole("tablist", { name: "Views of northwind/api" })
    await expect(views.getByRole("tab")).toHaveText([
      "Overview",
      "Commits",
      "Pull requests",
      /^Issues/,
      "Actions",
      "Access",
      "Settings",
    ])
    // The views run the sheet's width: the strip starts where the line does.
    const strip = (await views.boundingBox())!
    const line = (await identity.boundingBox())!
    expect(Math.abs(strip.x - line.x)).toBeLessThan(2)
  })

  test("an old address lands on the view that holds it now", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=branches`)
    await expect(page.getByRole("tab", { name: "Commits" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await page.goto(`${API}&tab=collaborators`)
    await expect(page.getByRole("tab", { name: "Access" })).toHaveAttribute("aria-selected", "true")
  })

  test("moving to another view leaves the last view's place in the address behind", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=pulls&pull=42`)
    await page.getByRole("tab", { name: /^Issues/ }).click()
    await expect(page).toHaveURL(/\?account=1&tab=issues$/)
  })

  test("the line says only what is not the expected answer", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    const identity = page.locator("[data-slot=github-repo-identity]")
    await expect(identity).toContainText(/pushed \d+\w ago|pushed just now/)
    // Its stars and language are the Overview's.
    await expect(identity).not.toContainText("stars")
  })

  test("on a phone nothing scrolls sideways", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(API)
    await expect(page.locator("[data-slot=github-repo-identity]")).toContainText("api")
    for (const tab of ["overview", "commits", "pulls", "issues", "actions", "access", "settings"]) {
      await page.goto(`${API}&tab=${tab}`)
      await expect(page.locator("[data-slot=github-repo-identity]")).toBeVisible()
      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      )
      expect(sideways, `${tab} scrolls sideways`).toBe(false)
    }
  })

  test("a repository no connection reaches says so, with the way back", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/nobody/nothing?account=1")
    await expect(page.getByText("nobody/nothing is not reachable")).toBeVisible()
    await expect(page.getByRole("link", { name: "Back to GitHub" })).toHaveAttribute(
      "href",
      "/github?account=1",
    )
  })

  test("without an account in the address the first connection that lists it is used", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/northwind/api")
    await expect(page.locator("[data-slot=github-repo-identity]")).toContainText("private")
  })
})

test.describe("the views", () => {
  test("Overview: About, the checkouts, the languages and the checks beside the main column", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(API)
    const about = page.getByRole("complementary", { name: "About this repository" })
    const facts = about.locator("[data-slot=github-about]")
    await expect(facts).toContainText("Orders and billing service")
    await expect(facts.locator("[data-slot=github-label]")).toHaveText(["billing", "grpc"])
    await expect(facts.getByRole("definition")).toContainText(["main", "Go", "21", "2", "4 open"])
    // A fact without a value is not drawn, nor what the identity line says.
    await expect(facts).not.toContainText("Template")
    await expect(facts).not.toContainText("Fork of")
    await expect(facts).not.toContainText("private")

    const checkouts = about.locator("[data-slot=github-checkouts]")
    await expect(checkouts.getByRole("link", { name: "/srv/northwind-api" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
    await expect(checkouts.getByRole("listitem")).toHaveCount(1)

    const languages = about.locator("[data-slot=github-languages]")
    await expect(languages.getByRole("img", { name: /^Go 8\d%/ })).toBeVisible()
    await expect(languages).toContainText("TypeScript")

    // Each workflow's latest run on main: CI's is the one running, Deploy's succeeded.
    const checks = about.locator("[data-slot=github-checks-latest]")
    await expect(checks.getByRole("listitem")).toHaveCount(2)
    await expect(checks.getByRole("listitem").first()).toContainText("CI")
    await expect(checks.getByRole("listitem").first()).toContainText("running")
    await expect(checks.getByRole("listitem").nth(1)).toContainText("Deploy")
    await expect(checks.getByRole("listitem").nth(1)).toContainText("succeeded")
    await oneHeight(checks.getByRole("listitem"))

    // No picture, no tiles, and what you may do is the Access view's.
    const overview = page.locator("[data-slot=github-repo-overview]")
    await expect(overview.locator("[data-slot=wire-flow]")).toHaveCount(0)
    await expect(overview.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await expect(page.locator("[data-slot=github-abilities]")).toHaveCount(0)
    // GitHub's pages open in the same tab, with no arrow out (the README's own
    // links are drawn by the shared Markdown renderer).
    await expect(about.locator("a[target=_blank]")).toHaveCount(0)
    await expect(
      overview.locator("[data-slot=github-recent-commits] a[target=_blank]"),
    ).toHaveCount(0)
  })

  test("Overview: the recent commits, the open pull requests and the README in the main column", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(API)
    const recent = page.locator("[data-slot=github-recent-commits]")
    const rows = recent.locator("[data-slot=github-commit-row]")
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText(commits[0].message.split("\n")[0])
    await expect(rows.first()).not.toContainText("The old date drifted")
    await expect(rows.first().getByLabel("Verified signature")).toBeVisible()
    await expect(rows.nth(1)).toContainText("Sam K")
    await oneHeight(rows)

    const pulls = page.locator("[data-slot=github-open-pulls]")
    await expect(pulls.locator("[data-slot=choice-row]")).toHaveCount(2)
    await expect(pulls).toContainText("Send invoices as PDF")
    await expect(pulls).toContainText("feature/invoices → main")
    await expect(pulls).not.toContainText("Old refactor")
    await oneHeight(pulls.locator("[data-slot=choice-row]"))

    const readme = page.locator("[data-slot=github-readme]")
    await expect(readme.getByRole("heading", { name: "api" })).toBeVisible()
    await expect(readme.getByRole("heading", { name: "Getting started" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "README.md" })).toBeVisible()
    // A link beside the README goes to GitHub's page of that file.
    await expect(readme.getByRole("link", { name: "CONTRIBUTING.md" })).toHaveAttribute(
      "href",
      "https://github.com/northwind/api/blob/main/CONTRIBUTING.md",
    )

    // The side column stands beside the main one on a desk and above it on a phone.
    const about = page.getByRole("complementary", { name: "About this repository" })
    const aside = (await about.boundingBox())!
    const main = (await recent.boundingBox())!
    expect(aside.x).toBeGreaterThan(main.x + main.width - 1)
    expect(Math.abs(aside.y - main.y)).toBeLessThan(60)
    await page.setViewportSize({ width: 390, height: 844 })
    await risen(page)
    const phoneAside = (await about.boundingBox())!
    const phoneMain = (await recent.boundingBox())!
    expect(phoneAside.y + phoneAside.height).toBeLessThanOrEqual(phoneMain.y)
  })

  test("Overview: All commits and a pull request open their views, and Back returns", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    await page.getByRole("link", { name: "All commits" }).click()
    await expect(page).toHaveURL(/[?&]tab=commits(&|$)/)
    await page.goBack()
    await expect(page.locator("[data-slot=github-open-pulls]")).toBeVisible()

    await page.getByRole("link", { name: "Open pull request #42" }).click()
    await expect(page).toHaveURL(/[?&]tab=pulls&pull=42$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/github\/northwind\/api\?account=1$/)

    await page.locator("[data-slot=github-checks-latest]").waitFor()
    await page.getByRole("link", { name: "Actions", exact: true }).click()
    await expect(page).toHaveURL(/[?&]tab=actions$/)
  })

  for (const width of [1440, 390]) {
    test(`Overview holds still while its reads land at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockGitHubRepo(page)
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      const hold = async (route: import("@playwright/test").Route) => {
        await held
        return route.fallback()
      }
      // Registered after the mock, so they answer first.
      for (const each of ["commits", "pulls", "readme", "languages", "actions/runs"]) {
        await page.route(`**/api/v1/github/connections/1/repos/northwind/api/${each}*`, hold)
      }
      await page.route("**/api/v1/git/", hold)
      await page.goto(API)
      const languages = page.getByRole("heading", { name: "Languages" })
      const commitsHead = page.getByRole("heading", { name: "Recent commits" })
      await expect(
        page.locator("[data-slot=github-recent-commits] [data-slot=skeleton]").first(),
      ).toBeVisible()
      await risen(page)
      const before = {
        languages: (await languages.boundingBox())!.y,
        commits: (await commitsHead.boundingBox())!.y,
      }
      release()
      await expect(page.locator("[data-slot=github-commit-row]")).toHaveCount(2)
      await expect(page.locator("[data-slot=github-checkouts]")).toBeVisible()
      await expect(page.locator("[data-slot=github-languages]").getByRole("img")).toBeVisible()
      await risen(page)
      expect((await languages.boundingBox())!.y).toBe(before.languages)
      expect((await commitsHead.boundingBox())!.y).toBe(before.commits)
    })
  }

  test("Overview on a phone: one column, nothing sideways, commits cut to one line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockGitHubRepo(page)
    await page.goto(API)
    await expect(page.locator("[data-slot=github-commit-row]")).toHaveCount(2)
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(sideways).toBe(false)
    await oneHeight(page.locator("[data-slot=github-commit-row]"))
  })

  test("a repository without a README or languages says so in one line", async ({ page }) => {
    await mockGitHubRepo(page)
    // Registered after the mock, so it answers first.
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/readme", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: '{"found":false}' }),
    )
    await page.goto("/github/mira-dev/notes?account=1")
    await expect(page.locator("[data-slot=github-readme]")).toHaveText("No README yet.")
    await expect(page.locator("[data-slot=github-languages]")).toHaveCount(0)
  })

  test("an empty README says it is empty, and a read that failed says so with Try again", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    // Registered after the mock, so they answer first.
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/readme", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          found: true,
          path: "README.md",
          htmlUrl: "https://github.com/mira-dev/notes/blob/main/README.md",
        }),
      }),
    )
    let failing = true
    const answer = (route: import("@playwright/test").Route, body: unknown) =>
      failing
        ? route.fulfill({
            status: 502,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "github_unavailable", message: "GitHub is down" },
            }),
          })
        : route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(body),
          })
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/languages", (route) =>
      answer(route, { languages: [{ name: "Go", bytes: 100 }] }),
    )
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/pulls*", (route) =>
      answer(route, { pulls: [], hasMore: false }),
    )
    await page.goto("/github/mira-dev/notes?account=1")
    const readme = page.locator("[data-slot=github-readme]")
    await expect(readme).toContainText("README.md is empty.")
    await expect(readme).not.toContainText("too long")
    const languages = page.locator("[data-slot=github-languages]")
    await expect(languages).toContainText("GitHub did not hand over the languages.")
    const pulls = page.locator("[data-slot=github-open-pulls]")
    await expect(pulls).toContainText("GitHub did not hand over the pull requests.")
    failing = false
    await languages.getByRole("button", { name: "Try again" }).click()
    await expect(languages.getByRole("img", { name: /^Go 100%/ })).toBeVisible()
    await pulls.getByRole("button", { name: "Try again" }).click()
    await expect(pulls).toHaveText("No open pull requests.")
  })

  test("a repository with no checkout offers Clone", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/mira-dev/notes?account=1")
    const none = page.locator("[data-slot=github-no-checkout]")
    await expect(none).toContainText("No checkout yet.")
    await expect(none.getByRole("button", { name: "Clone" })).toBeVisible()
    await expect(
      page
        .locator("[data-slot=github-repo-identity]")
        .getByRole("button", { name: "Clone to server" }),
    ).toBeVisible()
  })

  test("Branches: the default and protected marked, protection in a popover, one height", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=branches`)
    const list = page.locator("[data-slot=github-branches]")
    await expect(list.getByRole("listitem")).toHaveCount(3)
    // The default branch comes first.
    await expect(list.getByRole("listitem").first()).toHaveAttribute("data-branch", "main")
    await oneHeight(list.locator("[data-slot=row] > *"))
    await list.getByRole("button", { name: "Protection of main" }).click()
    const rules = page.locator("[data-slot=github-protection]")
    await expect(rules).toContainText("1 approving review before merging")
    await expect(rules).toContainText("Checks must pass: build, test")
    await expect(rules).toContainText("Deletion is blocked")
  })

  test("a branch is created from another and deleted, and the default is refused", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=branches`)
    const list = page.locator("[data-slot=github-branches]")
    await expect(list.getByRole("listitem")).toHaveCount(3)

    await page.getByRole("button", { name: "New branch" }).click()
    const dialog = page.getByRole("dialog", { name: "New branch" })
    await dialog.getByLabel("Name").fill("fix/rounding")
    await dialog.getByRole("button", { name: "Create" }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.method === "POST")).toMatchObject({
      path: "/branches",
      body: { name: "fix/rounding", from: "main" },
    })

    // The default branch's delete is off, with the reason.
    const held = list.locator("[data-branch=main] [data-slot=blocked]")
    await expect(held).toHaveAttribute("aria-label", /default branch cannot be deleted/)
    await expect(list.getByRole("button", { name: "Delete main" })).toBeDisabled()

    await list.getByRole("button", { name: "Delete feature/invoices" }).click()
    await page
      .getByRole("dialog", { name: "Delete feature/invoices" })
      .getByRole("button", { name: "Delete" })
      .click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "DELETE"))
      .toMatchObject({
        path: "/branches",
        query: { name: "feature/invoices" },
      })
  })

  test("Commits: the subject line, the author, the verified mark and older pages", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=commits`)
    const list = page.locator("[data-slot=github-commits]")
    await expect(list.getByRole("listitem")).toHaveCount(2)
    await expect(list).toContainText("Bill annual plans on the renewal date")
    await expect(list).not.toContainText("The old date drifted")
    await expect(list.getByLabel("Verified signature")).toHaveCount(1)
    await page.getByRole("button", { name: "Show older" }).click()
    await expect(page.getByRole("button", { name: "Show older" })).toBeHidden()
  })

  test("Pull requests: chips, cards of one height, a request opened in place and merged with the sha shown", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=pulls`)
    const list = page.locator("[data-slot=github-pulls]")
    await expect(list.getByRole("listitem")).toHaveCount(2)
    await oneHeight(list.locator("[data-slot=choice-row]"))
    await page.getByRole("button", { name: "Merged", exact: true }).click()
    await expect(list.getByRole("listitem")).toHaveCount(1)
    await expect(list).toContainText("Move to Go 1.26")
    await page.getByRole("button", { name: "Open", exact: true }).click()

    await list.getByRole("button", { name: "Open pull request #42" }).click()
    await expect(page).toHaveURL(/tab=pulls&pull=42$/)
    const detail = page.locator("[data-slot=github-pull]")
    await expect(detail.getByText("Invoices go out as")).toBeVisible()
    await expect(detail.locator("[data-slot=github-checks]").getByRole("listitem")).toHaveCount(2)
    await expect(detail.locator("[data-slot=github-reviews]")).toContainText("approved")

    await detail.getByRole("button", { name: "Merge" }).click()
    const dialog = page.getByRole("dialog", { name: "Merge #42" })
    await dialog.getByRole("button", { name: "Merge", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/pulls/42/merge")?.body).toEqual({
      method: "squash",
      sha: HEAD_SHA,
    })

    await detail.getByRole("button", { name: "Pull requests" }).click()
    await expect(page).toHaveURL(/tab=pulls$/)
  })

  test("Issues: by state and label, opened in place, closed as not planned", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=issues`)
    const list = page.locator("[data-slot=github-issues]")
    await expect(list.getByRole("listitem")).toHaveCount(2)
    await oneHeight(list.locator("[data-slot=choice-row]"))
    await page.getByRole("combobox", { name: "Label" }).click()
    await page.getByRole("option", { name: "bug" }).click()
    await expect(list.getByRole("listitem")).toHaveCount(1)

    await list.getByRole("button", { name: "Open issue #51" }).click()
    const detail = page.locator("[data-slot=github-issue]")
    await expect(detail.getByText("for a GBP refund")).toBeVisible()
    await detail.getByRole("button", { name: "Close", exact: true }).click()
    await page.getByRole("menuitem", { name: "As not planned" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PATCH")?.body)
      .toEqual({
        state: "closed",
        stateReason: "not_planned",
      })
  })

  test("a new issue sends its title, body and labels", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=issues`)
    await page.getByRole("button", { name: "New issue" }).click()
    const dialog = page.getByRole("dialog", { name: "New issue" })
    await dialog.getByLabel("Title").fill("Totals round down")
    await dialog.getByLabel("Description").fill("By a cent.")
    await dialog.getByText("billing", { exact: true }).click()
    await dialog.getByRole("button", { name: "Open", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/issues")?.body).toEqual({
      title: "Totals round down",
      body: "By a cent.",
      labels: ["billing"],
    })
    await expect(page).toHaveURL(/issue=60$/)
  })

  test("Actions: Run only for a dispatchable workflow, with its inputs; runs re-run and cancel", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=actions`)
    const workflows = page.locator("[data-slot=github-workflows]")
    await expect(workflows.getByRole("listitem")).toHaveCount(2)
    await expect(workflows.getByRole("button", { name: /^Run / })).toHaveCount(1)
    await expect(
      workflows.locator("[data-workflow='.github/workflows/ci.yml'] [data-slot=no-dispatch]"),
    ).toBeVisible()

    const runs = page.locator("[data-slot=github-runs]")
    await expect(runs.getByRole("listitem")).toHaveCount(4)
    await oneHeight(runs.locator("[data-slot=row] > *"))
    await expect(runs.getByText("running", { exact: true })).toBeVisible()
    await expect(runs.getByText("failed", { exact: true })).toBeVisible()
    await expect(runs.getByRole("button", { name: "Cancel run 103" })).toBeVisible()

    await workflows.getByRole("button", { name: "Run Deploy" }).click()
    const dialog = page.getByRole("dialog", { name: "Run Deploy" })
    await expect(dialog.getByRole("switch")).toBeChecked()
    await dialog.getByLabel("note").fill("hotfix")
    await dialog.getByRole("button", { name: "Run", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/actions/workflows/701/dispatch")?.body).toEqual({
      ref: "main",
      inputs: { environment: "staging", dry_run: "true", note: "hotfix" },
    })

    await runs.getByRole("button", { name: "Re-run run 102" }).click()
    await page.getByRole("menuitem", { name: "Re-run failed jobs" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/actions/runs/9102/rerun")?.body)
      .toEqual({
        failedOnly: true,
      })
  })

  test("Collaborators: roles, invitations, and the unreadable state", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=collaborators`)
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("listitem")).toHaveCount(2)
    await expect(page.locator("[data-slot=github-invitations]")).toContainText("lee-ops")
    await people.getByRole("combobox", { name: "Role of sam-k" }).click()
    await page.getByRole("option", { name: "Maintain" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PUT"))
      .toMatchObject({
        path: "/collaborators/sam-k",
        body: { role: "maintain" },
      })

    await page.goto("/github/acme-labs/design-system?account=1&tab=collaborators")
    await expect(page.locator("[data-slot=github-collaborators-unreadable]")).toContainText(
      "push access or more",
    )
    await expect(page.getByRole("button", { name: "Invite" })).toHaveCount(0)
  })
})

test.describe("abilities", () => {
  test("a read-only role sees every control off with its reason", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/acme-labs/design-system?account=1&tab=branches")
    const held = page.locator("[data-slot=blocked]").filter({ hasText: "New branch" })
    await expect(held).toHaveAttribute(
      "aria-label",
      /Your role on acme-labs\/design-system is read/,
    )
    await expect(page.getByRole("button", { name: "New branch" })).toBeDisabled()

    await page.goto("/github/acme-labs/design-system?account=1&tab=settings")
    const form = page.getByRole("form", { name: "Repository settings" })
    await expect(form.getByLabel("Description")).toBeDisabled()
    await expect(form).toContainText("this needs admin")
    // GitHub states the merge settings only to people who may change them.
    await expect(form.getByText("Squash merging")).toHaveCount(0)
  })

  test("an archived repository without the administration grant holds its danger verbs with the reason", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/acme-labs/legacy-portal?account=1")
    const identity = page.locator("[data-slot=github-repo-identity]")
    await expect(identity).toContainText("archived")
    await page.getByRole("button", { name: "More actions for acme-labs/legacy-portal" }).click()
    const remove = page.getByRole("menuitem", { name: "Delete" })
    await expect(remove).toHaveAttribute("aria-disabled", "true")
    await expect(remove).toHaveAttribute("aria-description", /not granted administration/)
    await remove.hover()
    await expect(page.getByRole("tooltip")).toContainText("not granted administration")
    await remove.click({ force: true })
    await expect(page.getByRole("dialog")).toHaveCount(0)
  })
})

test.describe("settings and the danger zone", () => {
  test("a save sends only the changed field", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    await form.getByLabel("Description").fill("Orders, billing and refunds")
    await form.getByRole("switch", { name: "Wiki" }).click()
    await expect(page.getByText("2 unsaved changes")).toBeVisible()
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PATCH")?.body)
      .toEqual({
        description: "Orders, billing and refunds",
        hasWiki: true,
      })
  })

  test("a rename lands on the new address", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    await form.getByLabel("Name").fill("api-v2")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page).toHaveURL(/\/github\/northwind\/api-v2\?account=1&tab=settings$/)
    expect(mock.calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "api-v2" })
    await expect(page.locator("[data-slot=github-repo-identity]")).toContainText("api-v2")
  })

  test("making it public says what that shows, then sends the change", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    await page.getByRole("button", { name: "Make public" }).click()
    const dialog = page.getByRole("dialog", { name: "Make api public" })
    await expect(dialog).toContainText("whole history")
    await dialog.getByRole("button", { name: "Make public" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/visibility")?.body)
      .toEqual({
        visibility: "public",
      })
  })

  test("deleting asks for the full name, sends it as X-Confirm and returns to the list", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    await page.getByRole("button", { name: "Delete", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Delete northwind/api" })
    await expect(dialog).toContainText("cannot be undone from here")
    const confirm = dialog.getByRole("button", { name: "Delete" })
    await expect(confirm).toBeDisabled()
    await dialog.getByPlaceholder("Type the phrase above").fill("northwind/api")
    await confirm.click()
    await expect(page).toHaveURL(/\/github\?account=1$/)
    expect(mock.calls.find((c) => c.method === "DELETE" && c.path === "")?.confirm).toBe(
      "northwind/api",
    )
  })
})
