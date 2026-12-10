import { expect, test, type Locator } from "@playwright/test"
import { HEAD_SHA, commits, mockGitHubRepo } from "./github-repo-fixture"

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
  test("Overview says where it is on this server and what you can do", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    await expect(page.getByRole("link", { name: "/srv/northwind-api" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
    const abilities = page.locator("[data-slot=github-abilities]")
    await expect(abilities.getByRole("listitem")).toHaveCount(8)
    await expect(page.getByText("for selected repositories only")).toBeVisible()
  })

  test("Overview draws the README under the last commit, About and the languages", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(API)
    const readme = page.locator("[data-slot=github-readme]")
    await expect(readme.getByRole("heading", { name: "api" })).toBeVisible()
    await expect(readme.getByRole("heading", { name: "Getting started" })).toBeVisible()
    // A link beside the README goes to GitHub's page of that file.
    await expect(readme.getByRole("link", { name: "CONTRIBUTING.md" })).toHaveAttribute(
      "href",
      "https://github.com/northwind/api/blob/main/CONTRIBUTING.md",
    )
    await expect(readme).toContainText(commits[0].message.split("\n")[0])
    const languages = page.locator("[data-slot=github-languages]")
    await expect(languages.getByRole("img", { name: /^Go 8\d%/ })).toBeVisible()
    await expect(languages).toContainText("TypeScript")
    // The side column stands beside the README on a desk and above it on a phone.
    const about = page.getByRole("complementary", { name: "About this repository" })
    const aside = (await about.boundingBox())!
    const pane = (await readme.boundingBox())!
    expect(aside.x).toBeGreaterThan(pane.x + pane.width - 1)
    await page.setViewportSize({ width: 390, height: 844 })
    const phoneAside = (await about.boundingBox())!
    const phonePane = (await readme.boundingBox())!
    expect(phoneAside.y + phoneAside.height).toBeLessThanOrEqual(phonePane.y)
  })

  test("a repository without a README or languages says so in one line", async ({ page }) => {
    await mockGitHubRepo(page)
    // Registered after the mock, so it answers first.
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/readme", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: '{"found":false}' }),
    )
    await page.goto("/github/mira-dev/notes?account=1")
    await expect(page.locator("[data-slot=github-readme]")).toContainText(
      "mira-dev/notes has no README yet.",
    )
    await expect(page.locator("[data-slot=github-languages]")).toHaveCount(0)
  })

  test("an empty README says it is empty, and a languages read that failed says so", async ({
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
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/languages", (route) =>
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
            body: JSON.stringify({ languages: [{ name: "Go", bytes: 100 }] }),
          }),
    )
    await page.goto("/github/mira-dev/notes?account=1")
    const readme = page.locator("[data-slot=github-readme]")
    await expect(readme).toContainText("README.md is empty.")
    await expect(readme).not.toContainText("too long")
    const languages = page.locator("[data-slot=github-languages]")
    await expect(languages).toContainText("GitHub did not hand over the languages.")
    failing = false
    await languages.getByRole("button", { name: "Try again" }).click()
    await expect(languages.getByRole("img", { name: /^Go 100%/ })).toBeVisible()
  })

  test("a repository with no checkout offers Clone", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/mira-dev/notes?account=1")
    await expect(page.locator("[data-slot=github-no-checkout]")).toContainText("no checkout")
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

  test("Actions: the workflows beside their runs, held to the window, rows of one height", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    const runs = page.locator("[data-slot=github-runs]")
    await expect(runs.getByRole("listitem")).toHaveCount(3)

    // "All workflows" first and picked, then each workflow with its file.
    const items = page.locator("[data-slot=github-workflows] > li")
    await expect(items).toHaveCount(4)
    await expect(items.first()).toHaveText("All workflows")
    await expect(items.first().getByRole("button")).toHaveAttribute("aria-current", "true")
    await expect(items.nth(1)).toContainText(".github/workflows/deploy.yml")
    // A disabled workflow says so; an active one says nothing.
    await expect(items.nth(3)).toContainText("disabled")
    await expect(items.nth(1)).not.toContainText("active")
    await oneHeight(items.getByRole("button"))

    // Side by side, the runs the rest of the width.
    const side = await page.locator("[data-slot=pane][aria-label=Workflows]").boundingBox()
    const work = await page.locator("[data-slot=pane][aria-label=Runs]").boundingBox()
    expect(side && work && work.x).toBeGreaterThanOrEqual((side?.x ?? 0) + (side?.width ?? 0) - 1)
    expect(Math.abs((side?.y ?? 0) - (work?.y ?? 1))).toBeLessThan(1)

    // The runs' state is a dot and its word in one column; their titles line up.
    await expect(runs.getByText("running", { exact: true })).toBeVisible()
    await expect(runs.getByText("failed", { exact: true })).toBeVisible()
    await oneHeight(runs.getByRole("listitem"))
    const titles = await runs
      .getByRole("listitem")
      .getByRole("link")
      .evaluateAll((all) => all.map((a) => Math.round(a.getBoundingClientRect().x)))
    expect(new Set(titles).size).toBe(1)
    // With every workflow listed, each run names its own.
    await expect(runs.getByRole("listitem").first()).toContainText("CI ·")
    // The title opens the run on GitHub, in this tab, with no arrow.
    const link = runs.getByRole("link", { name: "Bill annual plans on the renewal date" }).first()
    await expect(link).toHaveAttribute("href", "https://github.com/northwind/api/actions/runs/9103")
    await expect(link).not.toHaveAttribute("target", /.*/)

    // Only the runs pane scrolls; the shell holds still.
    const shell = await page.evaluate(() => {
      const main = document.scrollingElement!
      return main.scrollHeight - main.clientHeight
    })
    expect(shell).toBeLessThanOrEqual(0)
  })

  test("Actions: picking a workflow narrows the runs and writes the address", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=actions`)
    const runsRead: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname.endsWith("/actions/runs"))
        runsRead.push(url.searchParams.get("workflow") ?? "")
    })
    await page.getByRole("button", { name: /^CI/ }).click()
    await expect(page).toHaveURL(/tab=actions&workflow=702$/)
    await expect(page.locator("[data-slot=pane][aria-label=Runs]").getByRole("heading")).toHaveText(
      "CI",
    )
    await expect.poll(() => runsRead.at(-1)).toBe("702")
    // One workflow's runs do not repeat its name.
    await expect(page.locator("[data-slot=github-runs] li").first()).not.toContainText("CI ·")
    // GitHub's page for the workflow, in this tab.
    await page.getByRole("button", { name: "More for CI" }).click()
    await expect(page.getByRole("menuitem", { name: "Open on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/northwind/api/actions/workflows/ci.yml",
    )
    await page.keyboard.press("Escape")

    // The address opens it, and Back returns to every workflow.
    await page.goto(`${API}&tab=actions&workflow=701`)
    await expect(page.locator("[data-slot=pane][aria-label=Runs]").getByRole("heading")).toHaveText(
      "Deploy",
    )
    await page.getByRole("button", { name: "All workflows" }).click()
    await expect(page).toHaveURL(/tab=actions$/)
    await page.goBack()
    await expect(page).toHaveURL(/workflow=701$/)
  })

  test("Actions: Run only for a dispatchable workflow, with its inputs; re-run and cancel", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=actions&workflow=702`)
    const head = page.locator("[data-slot=pane][aria-label=Runs] [data-slot=pane-header]")
    await expect(head.locator("[data-slot=no-dispatch]")).toHaveText("Runs on its triggers")
    await expect(head.getByRole("button", { name: /^Run / })).toHaveCount(0)
    await head.locator("[data-slot=no-dispatch]").focus()
    await expect(page.getByRole("tooltip")).toContainText("push and pull_request")

    await page.getByRole("button", { name: /^Deploy/ }).click()
    await head.getByRole("button", { name: "Run Deploy" }).click()
    const dialog = page.getByRole("dialog", { name: "Run Deploy" })
    await expect(dialog.getByRole("switch")).toBeChecked()
    await dialog.getByLabel("note").fill("hotfix")
    await dialog.getByRole("button", { name: "Run", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/actions/workflows/701/dispatch")?.body).toEqual({
      ref: "main",
      inputs: { environment: "staging", dry_run: "true", note: "hotfix" },
    })

    await page.getByRole("button", { name: "All workflows" }).click()
    const runs = page.locator("[data-slot=github-runs]")
    await runs.getByRole("button", { name: "Re-run run 102" }).click()
    await expect(page.getByRole("menuitem")).toHaveText(["Re-run all jobs", "Re-run failed jobs"])
    await page.getByRole("menuitem", { name: "Re-run failed jobs" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/actions/runs/9102/rerun")?.body)
      .toEqual({ failedOnly: true })

    // A run that succeeded is run again whole, with no menu.
    await runs.getByRole("button", { name: "Re-run run 101" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/actions/runs/9101/rerun")?.body)
      .toEqual({ failedOnly: false })

    await runs.getByRole("button", { name: "Cancel run 103" }).click()
    const confirm = page.getByRole("dialog", { name: "Cancel run 103" })
    await confirm.getByRole("button", { name: "Cancel run" }).click()
    await expect
      .poll(() => mock.calls.some((c) => c.path === "/actions/runs/9103/cancel"))
      .toBe(true)
  })

  test("Actions: workflows GitHub would not list say why in one line", async ({ page }) => {
    await mockGitHubRepo(page, { unreadableWorkflows: true })
    await page.goto(`${API}&tab=actions`)
    await expect(page.locator("[data-slot=github-workflows-unreadable]")).toHaveText(
      "GitHub lists the workflows only to people with push access or more.",
    )
    await expect(page.locator("[data-slot=github-workflows] > li")).toHaveCount(1)
    await expect(page.locator("[data-slot=github-runs] li")).toHaveCount(3)
  })

  test("Actions: on a phone one pane at a time, the bar at the foot, nothing sideways", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${API}&tab=actions`)
    const bar = page.getByRole("navigation", { name: "Actions" })
    const runs = page.locator("[data-slot=pane][aria-label=Runs]")
    const workflows = page.locator("[data-slot=pane][aria-label=Workflows]")
    await expect(runs).toBeVisible()
    await expect(workflows).toBeHidden()
    await expect(bar.getByRole("button", { name: "Runs" })).toHaveAttribute("aria-current", "page")

    await bar.getByRole("button", { name: "Workflows" }).click()
    await expect(workflows).toBeVisible()
    await expect(runs).toBeHidden()
    await workflows.getByRole("button", { name: /^CI/ }).click()
    await expect(runs).toBeVisible()
    await expect(runs.getByRole("heading")).toHaveText("CI")
    await expect(page).toHaveURL(/workflow=702$/)
    // A run's verbs are there to press without a pointer to hover.
    await expect(runs.getByRole("button", { name: "Re-run run 101" })).toBeVisible()

    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(wide).toBeLessThanOrEqual(0)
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

    // Actions: Run and a run's verbs are held with the same reason.
    await page.goto("/github/acme-labs/design-system?account=1&tab=actions&workflow=701")
    const runs = page.locator("[data-slot=pane][aria-label=Runs]")
    await expect(runs.getByRole("button", { name: "Run Deploy" })).toBeDisabled()
    await expect(runs.locator("[data-slot=pane-header] [data-slot=blocked]")).toHaveAttribute(
      "aria-label",
      /Your role on acme-labs\/design-system is read/,
    )
    await expect(runs.getByRole("button", { name: "Re-run run 102" })).toBeDisabled()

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
