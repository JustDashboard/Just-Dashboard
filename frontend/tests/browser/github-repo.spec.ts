import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { frameFoot, tabBar } from "./phone-frame"
import { expectSettingsColumn, expectToolFrame } from "./detail-frame"
import { apiError, json, localRepos, repositories, repositoryDetail } from "./github-fixture-data"
import {
  HEAD_SHA,
  branches,
  commits,
  issues,
  mockGitHubRepo,
  pullDetail,
  pulls,
  runs as fixtureRuns,
} from "./github-repo-fixture"
import { risen, stillFrame } from "./risen"
import { watchGitPane } from "./git-layout"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { duringRefresh } from "./instant-fixture"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * One GitHub repository's page (`/github/[owner]/[repo]`), against the
 * shared GitHub fixture: the page alone (no rail since 0.9.22), each view, and every
 * control the repository's abilities hold back saying why.
 */

const API = "/github/northwind/api?account=1"

async function heights(rows: Locator) {
  return rows.evaluateAll((all) =>
    all.map((each) => Math.round(each.getBoundingClientRect().height)),
  )
}

/**
 * The page's clock held still once it has loaded, so a timer fires only when
 * the test moves it (`runFor`). Installed before the page opens; the hold
 * jumps it two seconds on.
 */
async function holdClock(page: Page) {
  await page.clock.pauseAt(Date.now() + 2_000)
}

/**
 * Waits for the page to have read the runs `count` times and drawn that
 * answer (the spec's routes title each answer's first run `<titled> <n>`),
 * then for React to have run that drawing's effects, so the re-read it arms
 * is armed before the test moves the held clock past it. A real second's
 * wait stood here, which a loaded machine could outrun.
 */
async function readTimes(reads: () => number, count: number, page: Page, titled = "Read") {
  await expect.poll(reads).toBe(count)
  await expect(
    page
      .locator("[data-slot=github-runs]")
      .getByRole("link", { name: `${titled} ${count}`, exact: true }),
  ).toBeVisible()
  await settle(page)
}

/**
 * Lets the page's scheduled work run: React runs a drawing's effects in a
 * task it posts through a MessageChannel, which the held clock does not hold,
 * and a message posted after it lands after it. Twice, for an effect's own
 * drawing.
 */
async function settle(page: Page) {
  for (let i = 0; i < 2; i++) {
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          const channel = new MessageChannel()
          channel.port1.onmessage = () => done()
          channel.port2.postMessage(null)
        }),
    )
  }
}

/** The fixture's runs as the `n`th read answers them, its first run titled `<titled> <n>`. */
function runsRead(n: number, shown = fixtureRuns, titled = "Read") {
  return shown.map((run, i) => (i === 0 ? { ...run, title: `${titled} ${n}` } : run))
}

async function oneHeight(rows: Locator) {
  const seen = await heights(rows)
  expect(seen.length).toBeGreaterThan(0)
  expect(new Set(seen).size, `row heights ${seen.join(", ")}`).toBe(1)
}

test.describe("the frame", () => {
  test("Focus keeps repository drafts and restores the reading column", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.goto(API + "&tab=settings")
    const settings = page.locator("[data-slot=settings-column]")
    const description = settings.getByLabel("Description")
    await description.fill("Keep this draft")
    await risen(page)
    const view = page.getByRole("tabpanel", { name: /^Settings/ })
    await expectSettingsColumn(settings, view)
    const column = (await settings.boundingBox())!
    // The scroll area extends past the reading column to keep edge switches tappable.
    // The tool starts where it does, on the edges of the content inside it.
    const before = (await view.boundingBox())!
    const { x, width } = (await view.locator(":scope > div").boundingBox())!
    expect((await page.locator("[data-slot=page]").boundingBox())!.width).toBe(1640)
    await page.getByRole("tab", { name: "Commits" }).click()
    const panel = page.getByRole("tabpanel", { name: "Commits", exact: true })
    await expect(panel).toBeVisible()
    // Same edges and top. The tool's own frame decides where it ends, which
    // is the next line's.
    expect(await panel.boundingBox()).toMatchObject({ x, y: before.y, width })
    await expectToolFrame(page, panel, { group: true })
    await page.getByRole("tab", { name: /^Settings/ }).click()
    await expect(description).toHaveValue("Keep this draft")
    await risen(page)
    expect((await settings.boundingBox())!.x).toBe(column.x)
  })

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
    await expect(
      page.getByRole("main").getByRole("link", { name: "GitHub", exact: true }),
    ).toHaveAttribute("href", "/github?account=1")
    await expect(page.locator("[data-slot=github-repo-rail]")).toHaveCount(0)
    await expect(page.getByRole("list", { name: "Repositories to open" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Next repository" })).toHaveCount(0)
    await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)

    // Alt+↓ walked the list; nothing walks it now.
    await page.keyboard.press("Alt+ArrowDown")
    // Fixed wait for a non-event: Alt+ArrowDown walks nowhere.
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
    // The list starts at the left edge of the repository header.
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

  test("Back from a view the Overview opened returns to the Overview, and Forward goes again", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    const views = page.getByRole("tablist", { name: "Views of northwind/api" })
    await page.getByRole("link", { name: "Open pull request #42" }).click()
    await expect(page).toHaveURL(/[?&]tab=pulls&pull=42$/)
    // Another view pressed: the request's place is left behind, and the view is remembered.
    await views.getByRole("tab", { name: /^Issues/ }).click()
    await expect(page).toHaveURL(/\?account=1&tab=issues$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/github\/northwind\/api\?account=1$/)
    await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page.locator("[data-slot=github-recent-commits]")).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(/\?account=1&tab=issues$/)
    await expect(views.getByRole("tab", { name: /^Issues/ })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  test("the view a bare address opened on is written into it, so Back returns to that view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    const views = page.getByRole("tablist", { name: "Views of northwind/api" })
    // Pull requests last left: the next bare address opens on it, and says so (replaced).
    await page.goto(API)
    await views.getByRole("tab", { name: "Pull requests" }).click()
    await expect(page).toHaveURL(/\?account=1&tab=pulls$/)
    await page.goto(API)
    await expect(views.getByRole("tab", { name: "Pull requests" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page).toHaveURL(/\?account=1&tab=pulls$/)
    // A request pressed, then another view: Back is the list the request was pressed in,
    // not the Overview a bare address would be.
    await page.locator("[data-slot=github-list-row][data-number='41'] button").click()
    await expect(page).toHaveURL(/\?account=1&tab=pulls&pull=41$/)
    await views.getByRole("tab", { name: "Commits" }).click()
    await expect(page).toHaveURL(/\?account=1&tab=commits$/)
    await page.goBack()
    await expect(page).toHaveURL(/\?account=1&tab=pulls$/)
    await expect(views.getByRole("tab", { name: "Pull requests" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await page.goForward()
    await expect(page).toHaveURL(/\?account=1&tab=commits$/)
    await expect(views.getByRole("tab", { name: "Commits" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  test("a reload of the Overview's address after moving about opens the Overview", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    const views = page.getByRole("tablist", { name: "Views of northwind/api" })
    await page.getByRole("link", { name: "Open pull request #42" }).click()
    await expect(page).toHaveURL(/[?&]tab=pulls&pull=42$/)
    await views.getByRole("tab", { name: /^Issues/ }).click()
    await expect(page).toHaveURL(/\?account=1&tab=issues$/)
    await page.goBack()
    await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    // The Overview shown is the view remembered, so the reload stays on it.
    await page.reload()
    await expect(page).toHaveURL(/\/github\/northwind\/api\?account=1$/)
    await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page.locator("[data-slot=github-recent-commits]")).toBeVisible()
    // A view reached by a link is the view last left too.
    await page.getByRole("link", { name: "All commits" }).click()
    await expect(page).toHaveURL(/\?account=1&tab=commits$/)
    await page.goto(API)
    await expect(views.getByRole("tab", { name: "Commits" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  test("an address naming a request but no view opens the request in its view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&pull=42`)
    await expect(
      page.getByRole("tablist", { name: "Views of northwind/api" }).getByRole("tab", {
        name: "Pull requests",
      }),
    ).toHaveAttribute("aria-selected", "true")
    await expect(page.locator("[data-slot=github-detail-pane] h2")).toContainText(
      "Send invoices as PDF",
    )
    await expect(page).toHaveURL(/\?account=1&pull=42&tab=pulls$/)
  })

  test("a view reached by a link is remembered without writing the address it landed on again", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(API)
    await expect(page.locator("[data-slot=github-recent-commits]")).toBeVisible()
    // The page's own history writes, not the router's (which carry its state): any of them
    // made once a link has landed drops the navigation the reader's next press started.
    await page.evaluate(() => {
      const seen = window as unknown as { writes: string[] }
      seen.writes = []
      const replace = window.history.replaceState.bind(window.history)
      window.history.replaceState = (data, unused, url) => {
        if (!(data as { __NA?: boolean } | null)?.__NA) seen.writes.push(String(url))
        replace(data, unused, url)
      }
    })
    await page.getByRole("link", { name: "Open pull request #42" }).click()
    await expect(page).toHaveURL(/\?account=1&tab=pulls&pull=42$/)
    await expect(page.locator("[data-slot=github-detail-pane] h2")).toContainText(
      "Send invoices as PDF",
    )
    await settle(page)
    expect(await page.evaluate(() => (window as unknown as { writes: string[] }).writes)).toEqual(
      [],
    )
    // Remembered all the same: the bare address opens on it.
    await page.goto(API)
    await expect(
      page.getByRole("tablist", { name: "Views of northwind/api" }).getByRole("tab", {
        name: "Pull requests",
      }),
    ).toHaveAttribute("aria-selected", "true")
  })

  test("an address naming no view opens the Overview", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=wiki`)
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page.locator("[data-slot=github-recent-commits]")).toBeVisible()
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
    // Seven views, each opened from its own address.
    test.setTimeout(120_000)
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

type OverviewRead = "commits" | "pulls" | "readme" | "runs" | "languages" | "git"

/** Each section head on the Overview and where it stands, read once the page has risen. */
async function headTops(page: Page): Promise<Record<string, number>> {
  return page.locator("[data-slot=github-repo-overview] h2:visible").evaluateAll((heads) =>
    Object.fromEntries(
      heads.map((head) => [
        // The README's head is its file's name once read: one head all the same.
        head.closest("section")?.querySelector("[data-slot=github-readme]")
          ? "README"
          : (head.textContent ?? ""),
        head.getBoundingClientRect().top,
      ]),
    ),
  )
}

/**
 * Every read the Overview makes held until its release is called, then answered with the
 * numbers asked for (the fixture's where none is given). Registered after the mock, so these
 * answer first. A release settles once its answer has reached the page (at once for a read
 * the page never made), since the held others keep the network from ever going quiet.
 */
async function holdOverview(
  page: Page,
  shape: {
    language?: false
    commits?: number
    pulls?: number
    runs?: false
    readme?: "none" | "long"
    checkouts?: number
  },
): Promise<Record<OverviewRead, () => Promise<void>>> {
  const releases = {} as Record<OverviewRead, () => Promise<void>>
  const held = {} as Record<OverviewRead, Promise<void>>
  const asked = new Set<OverviewRead>()
  const address: Record<OverviewRead, RegExp> = {
    commits: /\/repos\/northwind\/api\/commits(\?|$)/,
    pulls: /\/repos\/northwind\/api\/pulls(\?|$)/,
    readme: /\/repos\/northwind\/api\/readme$/,
    runs: /\/repos\/northwind\/api\/actions\/runs(\?|$)/,
    languages: /\/repos\/northwind\/api\/languages$/,
    git: /\/api\/v1\/git\/$/,
  }
  for (const read of ["commits", "pulls", "readme", "runs", "languages", "git"] as const) {
    let open = () => {}
    held[read] = new Promise<void>((resolve) => (open = resolve))
    releases[read] = async () => {
      const landed = asked.has(read)
        ? page.waitForResponse((response) => address[read].test(response.url()))
        : undefined
      open()
      await landed
    }
  }
  const repoPath = "**/api/v1/github/connections/1/repos/northwind/api"
  const answer = (route: Route, body: unknown) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
  if (shape.language === false) {
    const repo = repositories.find((each) => each.fullName === "northwind/api")!
    await page.route(repoPath, (route) =>
      route.request().method() === "GET"
        ? answer(route, { ...repositoryDetail(repo), language: undefined })
        : route.fallback(),
    )
  }
  const commitsOf = (n: number) =>
    Array.from({ length: n }, (_, index) => ({
      ...commits[index % commits.length],
      sha: index === 0 ? HEAD_SHA : `${String(index).padStart(2, "0")}${HEAD_SHA.slice(2)}`,
    }))
  await page.route(`${repoPath}/commits*`, async (route) => {
    asked.add("commits")
    await held.commits
    if (shape.commits === undefined) return route.fallback()
    return answer(route, { commits: commitsOf(shape.commits), hasMore: false })
  })
  await page.route(`${repoPath}/pulls*`, async (route) => {
    asked.add("pulls")
    await held.pulls
    if (shape.pulls === undefined) return route.fallback()
    const pulls = Array.from({ length: shape.pulls }, (_, index) => ({
      number: 100 + index,
      title: `Pull request ${100 + index}`,
      state: "open",
      draft: false,
      author: "sam-k",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      head: { ref: "feature/invoices", sha: HEAD_SHA },
      base: { ref: "main" },
      fork: false,
      htmlUrl: `https://github.com/northwind/api/pull/${100 + index}`,
      labels: [],
    }))
    return answer(route, { pulls, hasMore: false })
  })
  await page.route(`${repoPath}/readme`, async (route) => {
    asked.add("readme")
    await held.readme
    if (shape.readme === "none") return answer(route, { found: false })
    if (shape.readme === "long") {
      return answer(route, {
        found: true,
        path: "README.md",
        htmlUrl: "https://github.com/northwind/api/blob/main/README.md",
        content: Array.from({ length: 60 }, (_, n) => `## Part ${n}\n\nWords for part ${n}.`).join(
          "\n\n",
        ),
      })
    }
    return route.fallback()
  })
  await page.route(`${repoPath}/actions/runs*`, async (route) => {
    asked.add("runs")
    await held.runs
    if (shape.runs === false) return answer(route, { runs: [], hasMore: false })
    return route.fallback()
  })
  await page.route(`${repoPath}/languages`, async (route) => {
    asked.add("languages")
    await held.languages
    return route.fallback()
  })
  await page.route("**/api/v1/git/", async (route) => {
    asked.add("git")
    await held.git
    if (shape.checkouts === undefined) return route.fallback()
    const repos = Array.from({ length: shape.checkouts }, (_, index) => ({
      ...localRepos[0],
      path: index === 0 ? "/srv/northwind-api" : `/srv/northwind-api-wt${index}`,
      worktree: index > 0,
      main: index > 0 ? "/srv/northwind-api" : undefined,
    }))
    return answer(route, { available: true, repos })
  })
  // A repository without a language is never asked for its languages: nothing to hold.
  if (shape.language === false) releases.languages = async () => {}
  return releases
}

test.describe("the views", () => {
  test("Overview: About, the checkout and the languages beside the main column", async ({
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

    await expectPressBox(page.getByRole("link", { name: "All commits" }), 24)
    const checkouts = about.locator("[data-slot=github-checkouts]")
    await expect(checkouts.getByRole("link", { name: "/srv/northwind-api" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
    await expectPressBox(checkouts.getByRole("link", { name: "/srv/northwind-api" }), 24)
    // One checkout: no count in the head.
    await expect(about.getByRole("heading", { name: "On this server" })).toHaveText(
      "On this server",
    )

    const languages = about.locator("[data-slot=github-languages]")
    await expect(languages.getByRole("img", { name: /^Go 8\d%/ })).toBeVisible()
    await expect(languages).toContainText("TypeScript")
    // How the checks stand is each commit's, in the main column, not a section of its own.
    await expect(about.getByRole("heading", { name: "Checks" })).toHaveCount(0)

    // No picture, no tiles, and what you may do is the Access view's.
    const overview = page.locator("[data-slot=github-repo-overview]")
    await expect(overview.locator("[data-slot=wire-flow]")).toHaveCount(0)
    await expect(overview.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await expect(page.locator("[data-slot=github-abilities]")).toHaveCount(0)
    // GitHub's pages open in the same tab, with no arrow out, the README's own links too.
    await expect(overview.locator("[data-slot=github-readme] a").first()).toBeVisible()
    await expect(page.getByRole("main").locator("a[target=_blank]")).toHaveCount(0)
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
    // The head commit's checks as the worst of each workflow's latest run there (CI running,
    // Deploy failed, an older Deploy that succeeded not counted), opening Deploy in Actions;
    // the commit without a run says nothing.
    const checks = rows.first().locator("[data-slot=github-commit-checks]")
    await expect(checks).toHaveText("failed")
    await expect(checks).toHaveAttribute("aria-label", "Checks: CI running · Deploy failed")
    await expect(checks).toHaveAttribute("href", /[?&]tab=actions&workflow=701$/)
    await expect(rows.nth(1).locator("[data-slot=github-commit-checks]")).toHaveCount(0)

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
    // A link beside the README goes to GitHub's page of that file, in this tab.
    const contributing = readme.getByRole("link", { name: "CONTRIBUTING.md" })
    await expect(contributing).toHaveAttribute(
      "href",
      "https://github.com/northwind/api/blob/main/CONTRIBUTING.md",
    )
    await expect(contributing).toHaveAttribute("rel", "noopener noreferrer")
    await expect(readme.locator("a[target=_blank]")).toHaveCount(0)

    // The facts stand beside recent commits on a desk and just below them on a phone.
    const about = page.getByRole("complementary", { name: "About this repository" })
    const aside = (await about.boundingBox())!
    const main = (await recent.boundingBox())!
    expect(aside.x).toBeGreaterThan(main.x + main.width - 1)
    expect(Math.abs(aside.y - main.y)).toBeLessThan(60)
    await page.setViewportSize({ width: 390, height: 844 })
    await risen(page)
    const phoneAside = (await about.boundingBox())!
    const phoneMain = (await recent.boundingBox())!
    expect(phoneMain.y + phoneMain.height).toBeLessThanOrEqual(phoneAside.y)
    expect(phoneAside.y + phoneAside.height).toBeLessThanOrEqual((await pulls.boundingBox())!.y)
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

    // A commit's checks open the workflow that said the worst of them.
    await page.getByRole("link", { name: "Checks: CI running · Deploy failed" }).click()
    await expect(page).toHaveURL(/[?&]tab=actions&workflow=701$/)
  })

  test("Overview keeps the language names and percentages apart at 200% text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockGitHubRepo(page)
    const release = await holdOverview(page, {})
    await page.goto(API)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await Promise.all([
      release.commits(),
      release.pulls(),
      release.readme(),
      release.runs(),
      release.git(),
    ])
    const languages = page.locator("[data-slot=github-languages]")
    const next = page.locator("[data-slot=github-open-pulls]")
    await expect(languages.locator("[data-slot=skeleton]").first()).toBeVisible()
    await expect(next).toBeVisible()
    await risen(page)
    const top = (await next.boundingBox())!.y
    await release.languages()
    await expect(languages.getByText("+2", { exact: true })).toBeVisible()
    await risen(page)
    expect((await next.boundingBox())!.y).toBe(top)
    const box = (await languages.boundingBox())!
    let previous = box.y
    for (const [name, percent] of [
      ["Go", "87%"],
      ["TypeScript", "10%"],
    ]) {
      const label = (await languages.getByText(name, { exact: true }).boundingBox())!
      const value = (await languages.getByText(percent, { exact: true }).boundingBox())!
      expect(label.y).toBeGreaterThanOrEqual(previous)
      expect(value.y).toBe(label.y)
      expect(value.x).toBeGreaterThanOrEqual(label.x + label.width)
      expect(value.x + value.width).toBeLessThanOrEqual(box.x + box.width + 1)
      previous = value.y + value.height
    }
    expect(previous).toBeLessThanOrEqual(box.y + box.height + 1)
  })

  for (const width of [1440, 390]) {
    test(`Overview holds still while its reads land at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockGitHubRepo(page)
      const release = await holdOverview(page, {})
      await page.goto(API)
      const languages = page.getByRole("heading", { name: "Languages" })
      const commitsHead = page.getByRole("heading", { name: "Recent commits" })
      await expect(
        page.locator("[data-slot=github-recent-commits] [data-slot=skeleton]").first(),
      ).toBeVisible()
      await risen(page)
      const commitsTop = (await commitsHead.boundingBox())!.y
      // In one column the facts first appear when the number of commits is known.
      if (width === 390) await expect(languages).toBeHidden()
      else await expect(languages).toBeVisible()
      const alongside = width === 1440 ? (await languages.boundingBox())!.y : undefined
      await release.commits()
      await expect(page.locator("[data-slot=github-commit-row]")).toHaveCount(2)
      await expect(languages).toBeVisible()
      await risen(page)
      const languagesTop = (await languages.boundingBox())!.y
      if (alongside !== undefined) expect(languagesTop).toBe(alongside)
      expect((await commitsHead.boundingBox())!.y).toBe(commitsTop)
      await Promise.all([
        release.pulls(),
        release.readme(),
        release.languages(),
        release.runs(),
        release.git(),
      ])
      await expect(page.locator("[data-slot=github-checkouts]")).toBeVisible()
      await expect(page.locator("[data-slot=github-languages]").getByRole("img")).toBeVisible()
      await risen(page)
      expect((await languages.boundingBox())!.y).toBe(languagesTop)
      expect((await commitsHead.boundingBox())!.y).toBe(commitsTop)
    })
  }

  // Every read held, then let go one at a time in an order, with the numbers a repository
  // may have; after each, every section head drawn before stands where it stood.
  const STILL: {
    name: string
    order: OverviewRead[]
    language?: false
    commits?: number
    pulls?: number
    runs?: false
    readme?: "none" | "long"
    checkouts?: number
  }[] = [
    {
      name: "the fixture's numbers, the side column's reads last",
      order: ["commits", "pulls", "readme", "runs", "languages", "git"],
    },
    {
      name: "no runs, no languages, no README, one commit, no pull request, no checkout",
      order: ["readme", "git", "pulls", "commits", "runs", "languages"],
      language: false,
      commits: 1,
      pulls: 0,
      runs: false,
      readme: "none",
      checkouts: 0,
    },
    {
      name: "no commits, many pull requests, a long README, many checkouts",
      order: ["pulls", "readme", "runs", "git", "languages", "commits"],
      commits: 0,
      pulls: 7,
      readme: "long",
      checkouts: 4,
    },
    {
      name: "many commits, one pull request, the main column's reads last",
      order: ["git", "languages", "runs", "readme", "pulls", "commits"],
      commits: 9,
      pulls: 1,
    },
  ]
  for (const width of [390, 820, 1440]) {
    for (const each of STILL) {
      test(`Overview holds still at ${width}px with ${each.name}`, async ({ page }) => {
        test.setTimeout(90_000)
        await page.setViewportSize({ width, height: 900 })
        await mockGitHubRepo(page)
        const releases = await holdOverview(page, each)
        await page.goto(API)
        const overview = page.locator("[data-slot=github-repo-overview]")
        await expect(overview.getByRole("heading", { name: "Recent commits" })).toBeVisible()
        if (width === 820) await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
        await risen(page)
        let seen = await headTops(page)
        for (const read of each.order) {
          await releases[read]()
          // What landed is drawn, and the page has come to rest.
          await stillFrame(page)
          const now = await headTops(page)
          for (const [head, top] of Object.entries(seen)) {
            expect(now[head], `"${head}" after ${read} landed`).toBe(top)
          }
          seen = now
        }
        // Everything landed: the README's head is the last drawn, and nothing waits.
        await expect(overview.locator("[data-slot=github-readme]")).toBeVisible()
        await expect(overview.locator("[data-slot=skeleton]")).toHaveCount(0)
        // And nothing moved as the last of them was drawn, however late it was drawn.
        await risen(page)
        const end = await headTops(page)
        for (const [head, top] of Object.entries(seen)) {
          expect(end[head], `"${head}" once everything landed`).toBe(top)
        }
      })
    }
  }

  test("Overview on a phone: one column, nothing sideways, commits cut to one line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockGitHubRepo(page)
    await page.goto(API)
    const rows = page.locator("[data-slot=github-commit-row]")
    await expect(rows).toHaveCount(2)
    const failed = rows.first().getByRole("link", { name: "Checks: CI running · Deploy failed" })
    await expect(failed).toHaveText("failed")
    await expect(rows.first()).toBeInViewport({ ratio: 1 })
    await expect(failed).toBeInViewport({ ratio: 1 })
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(sideways).toBe(false)
    await oneHeight(rows)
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
    // Registered after the mock, so they answer first. GitHub gave this one a language, so its
    // Languages section is drawn and its read can fail.
    const notes = repositories.find((each) => each.fullName === "mira-dev/notes")!
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ...repositoryDetail(notes), language: "Go" }),
          })
        : route.fallback(),
    )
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

  test("a README too long to read here says so, with the way to it on GitHub", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.route("**/api/v1/github/connections/1/repos/mira-dev/notes/readme", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          found: true,
          path: "README.md",
          truncated: true,
          htmlUrl: "https://github.com/mira-dev/notes/blob/main/README.md",
        }),
      }),
    )
    await page.goto("/github/mira-dev/notes?account=1")
    const readme = page.locator("[data-slot=github-readme]")
    await expect(readme).toHaveText("The README is too long to read here; it is on GitHub.")
    await expect(readme.getByRole("link", { name: "on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/mira-dev/notes/blob/main/README.md",
    )
  })

  test("the line holds its command's place until Local Git says whether it is here", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let failing = true
    await page.route("**/api/v1/git/", async (route) => {
      await held
      if (!failing) return route.fallback()
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "git_unavailable", message: "down" } }),
      })
    })
    await page.goto(API)
    const identity = page.locator("[data-slot=github-repo-identity]")
    await expect(identity).toContainText("private")
    // Neither Clone nor Open while it is not known which; the place is held.
    await expect(identity.locator("[data-waiting=command]")).toBeVisible()
    await expect(identity.getByRole("button", { name: "Clone to server" })).toHaveCount(0)
    await expect(identity.getByRole("link", { name: "Open in Local Git" })).toHaveCount(0)
    release()
    // Local Git did not answer: said in one line with Try again, and no "No checkout yet."
    const here = page.locator("[data-slot=github-on-this-server]")
    await expect(here).toContainText("Local Git did not hand over the checkouts.")
    await expect(here).not.toContainText("No checkout yet.")
    failing = false
    await here.getByRole("button", { name: "Try again" }).click()
    await expect(here.getByRole("link", { name: "/srv/northwind-api" })).toBeVisible()
    await expect(identity.getByRole("link", { name: "Open in Local Git" })).toBeVisible()
  })

  test("Refresh reads the Overview again with what it shows kept up", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    const rows = page.locator("[data-slot=github-commit-row]")
    await expect(rows).toHaveCount(2)
    await expect(page.locator("[data-slot=github-checkouts]")).toBeVisible()
    await expect(page.locator("[data-slot=github-readme]")).toContainText("Getting started")
    // Every read held from here: a Refresh that dropped what it showed would draw ghosts.
    let asked = 0
    const never = new Promise<void>(() => {})
    for (const each of ["commits", "pulls", "readme", "languages", "actions/runs"]) {
      await page.route(`**/api/v1/github/connections/1/repos/northwind/api/${each}*`, async () => {
        asked++
        await never
      })
    }
    await page.route("**/api/v1/git/", async () => {
      asked++
      await never
    })
    await page.keyboard.press("F5")
    await expect.poll(() => asked).toBe(6)
    await expect(rows).toHaveCount(2)
    await expect(page.locator("[data-slot=github-repo-overview] [data-slot=skeleton]")).toHaveCount(
      0,
    )
    await expect(page.locator("[data-slot=github-checkouts]")).toBeVisible()
    await expect(
      page
        .locator("[data-slot=github-repo-identity]")
        .getByRole("link", { name: "Open in Local Git" }),
    ).toBeVisible()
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

  test("Commits: the branches beside the default's history, the default picked and first, rows one height", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits`)
    const branchPane = page
      .getByLabel("Branches", { exact: true })
      .and(page.locator("[data-slot=pane]"))
    const commitPane = page
      .getByLabel("Commits", { exact: true })
      .and(page.locator("[data-slot=pane]"))
    const branchList = page.locator("[data-slot=github-branches]")
    const commitList = page.locator("[data-slot=github-commits]")
    await expect(branchList.getByRole("listitem")).toHaveCount(3)
    await expect(commitList.getByRole("listitem")).toHaveCount(2)

    // Side by side, their head strips one height so the hairlines meet.
    const left = (await branchPane.boundingBox())!
    const right = (await commitPane.boundingBox())!
    expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1)
    expect(Math.abs(left.y - right.y)).toBeLessThan(1)
    const heads = await heights(page.locator("[data-slot=pane] > [data-slot=pane-header]"))
    expect(new Set(heads).size, `head heights ${heads.join(", ")}`).toBe(1)

    // The default branch is first and picked, as the accent fill.
    const main = branchList.getByRole("listitem").first()
    await expect(main).toHaveAttribute("data-branch", "main")
    await expect(main.getByRole("button", { name: /^main/ })).toHaveAttribute(
      "aria-current",
      "true",
    )
    await expect(commitPane.getByRole("heading", { name: "main" })).toBeVisible()
    await oneHeight(branchList.getByRole("listitem"))
    await oneHeight(commitList.getByRole("listitem"))

    // A row is the commit's link, in the same tab, the full message on hover.
    const first = commitList.getByRole("listitem").first()
    await expect(first).toContainText("Bill annual plans on the renewal date")
    await expect(first).not.toContainText("The old date drifted")
    const link = first.getByRole("link")
    await expect(link).toHaveAttribute(
      "href",
      `https://github.com/northwind/api/commit/${HEAD_SHA}`,
    )
    await expect(link).toHaveAttribute("title", /The old date drifted/)
    await expect(page.locator("[data-slot=pane] [target=_blank]")).toHaveCount(0)
    await expect(commitList.getByLabel("Verified signature")).toHaveCount(1)
    await expect(first.getByRole("button", { name: `Copy ${HEAD_SHA.slice(0, 7)}` })).toBeVisible()

    // Protected branches carry the shield; the rules are read when it opens.
    await expect(branchList.getByRole("button", { name: /^Protection of / })).toHaveCount(2)
    await branchList.getByRole("button", { name: "Protection of main" }).click()
    const rules = page.locator("[data-slot=github-protection]")
    await expect(rules).toContainText("1 approving review before merging")
    await expect(rules).toContainText("Checks must pass: build, test")
    await expect(rules).toContainText("Deletion is blocked")
    await page.keyboard.press("Escape")

    // Older pages, the rows still one height with them.
    await commitPane.getByRole("button", { name: "Show older" }).click()
    await expect(commitPane.getByRole("button", { name: "Show older" })).toBeHidden()
    await oneHeight(commitList.getByRole("listitem"))
  })

  test("a branch picked reads its own history, moves the address, and Back returns", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits`)
    const commitList = page.locator("[data-slot=github-commits]")
    await expect(commitList).toContainText("Bill annual plans on the renewal date")

    const read = page.waitForRequest(
      (request) =>
        request.url().includes("/commits?") &&
        new URL(request.url()).searchParams.get("sha") === "release/2.4",
    )
    await page.getByRole("button", { name: /^release\/2\.4/ }).click()
    await read
    await expect(page).toHaveURL(/[?&]branch=release%2F2\.4/)
    await expect(commitList).toContainText("Pin the 2.4 tax tables")
    await expect(commitList).not.toContainText("Bill annual plans")
    await expect(page.locator("[data-branch='release/2.4'] button").first()).toHaveAttribute(
      "aria-current",
      "true",
    )
    // Only the default branch's history runs to a second page.
    await expect(page.getByRole("button", { name: "Show older" })).toHaveCount(0)

    await page.goBack()
    await expect(page).not.toHaveURL(/branch=/)
    await expect(commitList).toContainText("Bill annual plans on the renewal date")

    // The address alone picks it, too.
    const direct = page.waitForRequest(
      (request) =>
        request.url().includes("/commits?") &&
        new URL(request.url()).searchParams.get("sha") === "release/2.4",
    )
    await page.goto(`${API}&tab=commits&branch=release%2F2.4`)
    await direct
    await expect(commitList).toContainText("Pin the 2.4 tax tables")
    await expect(
      page.getByLabel("Commits", { exact: true }).getByRole("heading", { name: "release/2.4" }),
    ).toBeVisible()
  })

  test("a branch is created from another and deleted, and the default is refused", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits`)
    const list = page.locator("[data-slot=github-branches]")
    await expect(list.getByRole("listitem")).toHaveCount(3)

    await page.getByRole("button", { name: "New branch" }).click()
    const dialog = page.getByRole("dialog", { name: "New branch" })
    await dialog.getByLabel("Name").fill("main")
    await expect(dialog).toContainText("That name is taken.")
    await dialog.getByLabel("Name").fill("fix/rounding")
    await dialog.getByLabel("From").click()
    await page.getByRole("option", { name: "release/2.4" }).click()
    await dialog.getByRole("button", { name: "Create" }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.method === "POST")).toMatchObject({
      path: "/branches",
      body: { name: "fix/rounding", from: "release/2.4" },
    })
    // The new branch is the one picked.
    await expect(page).toHaveURL(/[?&]branch=fix%2Frounding/)

    // The default branch's delete is held, with the reason.
    await list.locator("[data-branch=main]").hover()
    await list.getByRole("button", { name: "More for main" }).click()
    const held = page.getByRole("menuitem", { name: "Delete" })
    await expect(held).toHaveAttribute("aria-disabled", "true")
    await expect(held).toHaveAttribute("aria-description", /default branch cannot be deleted/)
    // A menu of words, with Open on GitHub in the same tab.
    const github = page.getByRole("menuitem", { name: "Open on GitHub" })
    await expect(github).toHaveAttribute("href", "https://github.com/northwind/api/tree/main")
    await expect(github).not.toHaveAttribute("target", /.+/)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)

    await list.locator("[data-branch='feature/invoices']").hover()
    await list.getByRole("button", { name: "More for feature/invoices" }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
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

  test("Commits on a phone: one pane over the bar, a branch pressed shows its history", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${API}&tab=commits`)
    const bar = page.getByRole("navigation", { name: "Commits" })
    const commitList = page.locator("[data-slot=github-commits]")
    const branchList = page.locator("[data-slot=github-branches]")
    await expect(commitList).toContainText("Bill annual plans on the renewal date")
    await expect(bar.getByRole("button", { name: "Commits" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(branchList).toBeHidden()

    await bar.getByRole("button", { name: "Branches" }).click()
    await expect(branchList).toBeVisible()
    await expect(commitList).toBeHidden()
    await expect(bar.getByRole("button", { name: "Branches" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    // The bar is over the pane, which has the rest of the height.
    const over = (await bar.boundingBox())!
    const pane = (await page.locator('[aria-label="Branches"]').first().boundingBox())!
    expect(Math.round(pane.y)).toBe(Math.round(over.y + over.height))
    expect(Math.round(pane.y + pane.height)).toBe(await frameFoot(page))
    await oneHeight(branchList.getByRole("listitem"))

    const shield = branchList.getByRole("button", { name: "Protection of main" })
    await shield.click()
    const rules = page.getByRole("dialog", { name: "Protection of main" })
    await expectPhoneScreen(rules, "task", 390, 844)
    await expect(rules).toContainText("1 approving review before merging")
    await expect(rules).toContainText("Checks must pass: build, test")
    await rules.getByRole("button", { name: "Close", exact: true }).click()
    await expect(shield).toBeFocused()
    await expect(commitList).toBeHidden()

    await page.getByRole("button", { name: /^release\/2\.4/ }).click()
    await expect(commitList).toContainText("Pin the 2.4 tax tables")
    await expect(branchList).toBeHidden()
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(sideways).toBe(false)

    // The old Branches address opens on the Branches stop.
    await page.goto(`${API}&tab=branches`)
    await expect(branchList.getByRole("listitem")).toHaveCount(3)
    await expect(bar.getByRole("button", { name: "Branches" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    // The pane is the whole width: no handle to widen it, and no stop for it in the Tab order.
    await expect(page.getByRole("separator", { name: "Branches width" })).toBeHidden()
  })

  test("a phone keeps Branches through reload and returns to it after a branch visit", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    const list = `${API}&tab=branches`
    const history = `${API}&tab=commits&branch=release%2F2.4`
    const bar = page.getByRole("navigation", { name: "Commits" })
    const branches = bar.getByRole("button", { name: "Branches" })
    const entries = page.locator("[data-slot=github-branches]")
    const log = page.locator("[data-slot=github-commits]")
    await page.goto(list)
    await expect(entries).toBeVisible()
    await expect(page).toHaveURL(list)
    await page.reload()
    await expect(branches).toHaveAttribute("aria-current", "page")
    await entries.getByRole("button", { name: /^release\/2\.4/ }).click()
    await expect(log).toContainText("Pin the 2.4 tax tables")
    await expect(log).toBeVisible()
    await expect(page).toHaveURL(history)
    await page.goBack()
    await expect(page).toHaveURL(list)
    await expect(entries).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(history)
    await expect(log).toBeVisible()
    await branches.click()
    await expect(page).toHaveURL(`${list}&branch=release%2F2.4`)
    await entries.getByRole("button", { name: /^release\/2\.4/ }).click()
    await expect(page).toHaveURL(history)
    await expect(log).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(list)
    await expect(entries).toBeVisible()
  })

  test("a branch the address names that GitHub does not know says so, with the way to the default", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.route(/\/repos\/northwind\/api\/commits\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("sha") === "gone/away") {
        await apiError(route, 404, "github_not_found", "GitHub has no such thing.")
      } else await route.fallback()
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits&branch=gone%2Faway`)
    const missing = page.locator("[data-slot=github-no-branch]")
    await expect(missing).toContainText("No branch gone/away.")
    // Try again could never help, so it is not offered.
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0)
    await missing.getByRole("button", { name: "Show main" }).click()
    await expect(page).not.toHaveURL(/branch=/)
    await expect(page.locator("[data-slot=github-commits]")).toContainText(
      "Bill annual plans on the renewal date",
    )
  })

  test("deleting the picked branch picks the default, out of the address, with the keyboard on it; a protected one is held", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits&branch=feature%2Finvoices`)
    const list = page.locator("[data-slot=github-branches]")
    await expect(list.locator("[data-branch='feature/invoices'] > button")).toHaveAttribute(
      "aria-current",
      "true",
    )

    // GitHub refuses a protected branch's delete; it is held with why, not confirmed and refused.
    await list.locator("[data-branch='release/2.4']").hover()
    await list.getByRole("button", { name: "More for release/2.4" }).click()
    const held = page.getByRole("menuitem", { name: "Delete" })
    await expect(held).toHaveAttribute("aria-disabled", "true")
    // Not "lift its protection": one that allows deletions is deleted there as it stands.
    await expect(held).toHaveAttribute(
      "aria-description",
      "It is protected. Delete it on GitHub if its rules allow that.",
    )
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)

    await list.locator("[data-branch='feature/invoices']").hover()
    await list.getByRole("button", { name: "More for feature/invoices" }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await page
      .getByRole("dialog", { name: "Delete feature/invoices" })
      .getByRole("button", { name: "Delete" })
      .click()
    await expect(list.locator("[data-branch='feature/invoices']")).toHaveCount(0)
    expect(mock.calls.filter((c) => c.method === "DELETE")).toHaveLength(1)
    // The default is picked, as the address without a branch rather than `?branch=main`.
    await expect(page).not.toHaveURL(/branch=/)
    const main = list.locator("[data-branch=main] > button").first()
    await expect(main).toHaveAttribute("aria-current", "true")
    await expect(main).toBeFocused()
  })

  test("New branch says what the server would refuse before Create, its refusal goes with the name, and the keyboard lands on the new one", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let refuse = true
    await page.route(/\/repos\/northwind\/api\/branches$/, async (route) => {
      if (route.request().method() === "POST" && refuse) {
        refuse = false
        await apiError(route, 422, "github_validation", "Reference already exists")
      } else await route.fallback()
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits`)
    await page.getByRole("button", { name: "New branch" }).click()
    const dialog = page.getByRole("dialog", { name: "New branch" })
    const name = dialog.getByLabel("Name")
    const create = dialog.getByRole("button", { name: "Create" })
    // The backend's rule, said here: a part starting with a dot was sent and refused.
    await name.fill("feature/.hidden")
    await expect(dialog).toContainText("No part may start with '.' or end with '.lock'.")
    await expect(create).toBeDisabled()
    await name.fill("HEAD")
    await expect(dialog).toContainText("Git reads that as a revision.")

    await name.fill("fix/taken-on-github")
    await create.click()
    await expect(dialog).toContainText("Reference already exists")
    // A new name has not been asked about yet.
    await name.fill("fix/rounding")
    await expect(dialog).not.toContainText("Reference already exists")
    await create.click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/[?&]branch=fix%2Frounding/)
    // Picked, and the keyboard on its row once the list holds it, not back on New branch.
    const made = page
      .locator("[data-slot=github-branches] [data-branch='fix/rounding'] > button")
      .first()
    await expect(made).toHaveAttribute("aria-current", "true")
    await expect(made).toBeFocused()
  })

  test("the branches' count says GitHub has more, and an empty repository holds New branch with why", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let empty = false
    await page.route(/\/repos\/northwind\/api\/branches\?/, async (route) => {
      if (empty) await json(route, { branches: [], hasMore: false })
      else
        await json(route, {
          branches: new URL(route.request().url()).searchParams.get("page") === "1" ? branches : [],
          hasMore: true,
        })
    })
    await page.route(/\/repos\/northwind\/api\/commits\?/, async (route) => {
      if (empty) await json(route, { commits: [], hasMore: false })
      else await route.fallback()
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=commits`)
    const head = page.getByLabel("Branches", { exact: true }).locator("[data-slot=pane-header]")
    await expect(head).toContainText("3+")
    const create = page.getByRole("button", { name: "New branch" })
    await expect(create).toBeEnabled()
    const edge = async () => {
      const box = (await create.boundingBox())!
      return box.x + box.width
    }
    const live = await edge()

    empty = true
    await page.goto(`${API}&tab=commits`)
    await expect(page.getByText("No branches yet.")).toBeVisible()
    await expect(create).toBeDisabled()
    await expect(
      page.locator("[data-slot=blocked]").filter({ hasText: "New branch" }),
    ).toHaveAttribute("aria-label", "The repository has no commits yet.")
    // Held, it stays at the head's edge rather than moving in beside the title.
    expect(Math.abs((await edge()) - live)).toBeLessThan(1)
  })

  test("a refresh of the branches and the history that fails keeps both as the last reading", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=commits`)
    const branchRows = page.locator("[data-slot=github-branches] > li")
    const commitRows = page.locator("[data-slot=github-commits] > li")
    await expect(commitRows).toHaveCount(2)
    const branchesShown = await branchRows.count()
    expect(branchesShown).toBeGreaterThan(0)
    await page.route(/\/repos\/northwind\/api\/(branches|commits)\?/, (route) =>
      apiError(route, 502, "github_unavailable", "GitHub is down"),
    )
    await page.keyboard.press("F5")
    for (const [pane, subject] of [
      ["Branches", "the branches"],
      ["Commits", "the commits"],
    ]) {
      const strip = page.locator(`[data-slot=pane][aria-label=${pane}] [data-slot=stale]`)
      await expect(strip).toContainText(`last reading of ${subject}`)
      await expect(strip.getByRole("button", { name: "Try again" })).toBeVisible()
    }
    await expect(branchRows).toHaveCount(branchesShown)
    await expect(commitRows).toHaveCount(2)
    await expect(page.locator("[data-slot=error-state]")).toHaveCount(0)
  })

  test("a page more read under a last reading leaves it marked as the last reading", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=commits`)
    const history = page.locator("[data-slot=pane][aria-label=Commits]")
    await expect(history.locator("[data-slot=github-commits] > li")).toHaveCount(2)
    // Only the first page fails: the page more after it is answered.
    await page.route(/\/repos\/northwind\/api\/commits\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("page") === "1") {
        await apiError(route, 502, "github_unavailable", "GitHub is down")
      } else await route.fallback()
    })
    await page.keyboard.press("F5")
    const strip = history.locator("[data-slot=stale]")
    await expect(strip).toContainText("last reading of the commits")
    const older = history.getByRole("button", { name: "Show older" })
    await older.click()
    await expect(older).toHaveCount(0)
    await expect(history.locator("[data-slot=github-commits] > li")).toHaveCount(2)
    await expect(strip).toContainText("last reading of the commits")
  })

  test("a refresh that finds the picked branch deleted on GitHub says so, not the last reading", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=commits&branch=feature%2Finvoices`)
    const history = page.locator("[data-slot=pane][aria-label=Commits]")
    await expect(history.locator("[data-slot=github-commits] > li").first()).toBeVisible()
    await page.route(/\/repos\/northwind\/api\/commits\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("sha") === "feature/invoices") {
        await apiError(route, 404, "github_not_found", "GitHub has no such thing.")
      } else await route.fallback()
    })
    await page.keyboard.press("F5")
    const missing = history.locator("[data-slot=github-no-branch]")
    await expect(missing).toContainText("No branch feature/invoices.")
    await expect(history.locator("[data-slot=stale]")).toHaveCount(0)
    await expect(history.locator("[data-slot=github-commits]")).toHaveCount(0)
    await expect(history.getByRole("button", { name: "Show older" })).toHaveCount(0)
    await missing.getByRole("button", { name: "Show main" }).click()
    await expect(page).not.toHaveURL(/branch=/)
    await expect(history.locator("[data-slot=github-commits]")).toContainText(
      "Bill annual plans on the renewal date",
    )
  })

  test("branches kept wide give way on a narrow desk, so the history keeps its room", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem("jd.panel.sizes", JSON.stringify({ "github.repo.branches": 480 })),
    )
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 820, height: 900 })
    await page.goto(`${API}&tab=commits`)
    const side = page.locator("[data-slot=pane][aria-label=Branches]")
    const history = page.locator("[data-slot=pane][aria-label=Commits]")
    await expect(history.locator("[data-slot=github-commits] > li")).toHaveCount(2)
    await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
    await risen(page)
    // The picker leaves room for both panes with the saved width reduced.
    expect((await history.boundingBox())!.width).toBeGreaterThanOrEqual(359)
    expect((await side.boundingBox())!.width).toBeLessThan(480)
    await expect(history.getByRole("button", { name: "More for main's history" })).toBeInViewport({
      ratio: 1,
    })
    // The handle goes no further than the history allows here.
    const handle = page.getByRole("separator", { name: "Branches width" })
    expect(Number(await handle.getAttribute("aria-valuemax"))).toBeLessThan(480)
    // On wider desks the width asked for comes back.
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(async () => Math.round((await side.boundingBox())!.width)).toBe(480)
      expect((await history.boundingBox())!.width).toBeGreaterThanOrEqual(359)
      await expect(handle).toHaveAttribute("aria-valuemax", "480")
    }
  })

  test("Actions: the workflows beside their runs, held to the window, rows of one height", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    const runs = page.locator("[data-slot=github-runs]")
    await expect(runs.getByRole("listitem")).toHaveCount(4)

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
    // The count stands beside its title, as the Branches head has it, not at the far edge.
    const head = page.locator("[data-slot=pane][aria-label=Workflows] [data-slot=pane-header]")
    const title = (await head.getByRole("heading", { name: "Workflows" }).boundingBox())!
    const count = (await head.getByText("3", { exact: true }).boundingBox())!
    expect(count.x - (title.x + title.width)).toBeLessThan(16)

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
    // Keep the changing age in the description so the link has a stable name.
    const link = runs
      .getByRole("link", { name: "Bill annual plans on the renewal date", exact: true })
      .first()
    await expect(link).toHaveAccessibleDescription(/^CI · main · push · mira-dev · /)
    await expect(link).toHaveAttribute("href", "https://github.com/northwind/api/actions/runs/9103")
    await expect(link).not.toHaveAttribute("target", /.*/)
    await expectPressBox(link, 24)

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
    // Run 102 is also in Deploy. Wait for a CI run before opening the menu on the new list.
    await expect(runs.getByRole("button", { name: "Cancel run 103" })).toBeVisible()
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
    await expect(page.locator("[data-slot=github-runs] li")).toHaveCount(4)
  })

  test("Actions: on a phone one pane at a time, under its bar, nothing sideways", async ({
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

  test("Actions: workflows kept wide give way on a narrow desk, so the runs keep their room", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "jd.panel.sizes",
        JSON.stringify({ "github.repo.actions.workflows": 440 }),
      ),
    )
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 820, height: 900 })
    await page.goto(`${API}&tab=actions&workflow=701`)
    const side = page.locator("[data-slot=pane][aria-label=Workflows]")
    const runs = page.locator("[data-slot=pane][aria-label=Runs]")
    await expect(runs.locator("[data-slot=github-runs] > li")).toHaveCount(2)
    await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
    await risen(page)
    // The runs keep their minimum while the list gives up its saved width.
    expect((await runs.boundingBox())!.width).toBeGreaterThanOrEqual(359)
    expect((await side.boundingBox())!.width).toBeLessThan(440)
    await expect(runs.getByRole("button", { name: "Run Deploy" })).toBeInViewport({ ratio: 1 })
    const handle = page.getByRole("separator", { name: "Workflows width" })
    expect(Number(await handle.getAttribute("aria-valuemax"))).toBeLessThan(440)
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(async () => Math.round((await side.boundingBox())!.width)).toBe(440)
      expect((await runs.boundingBox())!.width).toBeGreaterThanOrEqual(359)
      await expect(handle).toHaveAttribute("aria-valuemax", "440")
    }
  })

  test("Actions: Refresh reads the workflows again with the list and the runs' head kept up", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions&workflow=701`)
    const listed = page.locator("[data-slot=github-workflows] > li[data-workflow]")
    const head = page.locator("[data-slot=pane][aria-label=Runs] [data-slot=pane-header]")
    await expect(listed).toHaveCount(4)
    await expect(head.getByRole("button", { name: "Run Deploy" })).toBeVisible()
    // The workflows' read held from here: a Refresh that dropped them would draw ghosts.
    let asked = 0
    await page.route(/\/repos\/northwind\/api\/actions\/workflows(\?|$)/, async () => {
      asked++
      await new Promise<void>(() => {})
    })
    await page.keyboard.press("F5")
    await expect.poll(() => asked).toBe(1)
    await expect(listed).toHaveCount(4)
    await expect(head.getByRole("heading", { name: "Deploy" })).toBeVisible()
    await expect(head.getByRole("button", { name: "Run Deploy" })).toBeVisible()
    await expect(page.locator("[data-slot=github-workflows] > li[aria-hidden]")).toHaveCount(0)
  })

  test("Actions: a switched-off workflow says so, one GitHub does not list says so, and none at all is one line", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("workflow") === "999") {
        await apiError(route, 404, "github_not_found", "GitHub has no such thing.")
      } else await route.fallback()
    })
    const head = page.locator("[data-slot=pane][aria-label=Runs] [data-slot=pane-header]")

    // Switched off, it runs on nothing; it said "Runs on its triggers".
    await page.goto(`${API}&tab=actions&workflow=703`)
    await expect(head.locator("[data-slot=no-dispatch]")).toHaveText("Disabled")
    await head.locator("[data-slot=no-dispatch]").focus()
    await expect(page.getByRole("tooltip")).toContainText("Turned off on GitHub")

    // An address to a workflow the list does not hold: one line and the way to all of them.
    await page.goto(`${API}&tab=actions&workflow=999`)
    const unknown = page.locator("[data-slot=github-workflow-unknown]")
    await expect(unknown).toContainText("No workflow 999.")
    // GitHub's 404 for its runs is not drawn over it with a Try again that cannot help.
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0)
    await unknown.getByRole("button", { name: "All workflows" }).click()
    await expect(page).toHaveURL(/tab=actions$/)
    await expect(page.locator("[data-slot=github-runs] li")).toHaveCount(4)

    // A repository with no workflows: no panes of nothing, no bar.
    await page.route(/\/repos\/northwind\/api\/actions\/workflows$/, (route) =>
      json(route, { workflows: [], readable: true }),
    )
    await page.goto(`${API}&tab=actions`)
    await expect(page.locator("[data-slot=github-no-workflows]")).toHaveText("No workflows.")
    await expect(page.locator("[data-slot=pane]")).toHaveCount(0)
    await expect(page.getByRole("navigation", { name: "Actions" })).toHaveCount(0)
  })

  test("Actions: a number input is checked, and one left blank is not sent", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=actions&workflow=701`)
    await page.getByRole("button", { name: "Run Deploy" }).click()
    const dialog = page.getByRole("dialog", { name: "Run Deploy" })
    const run = dialog.getByRole("button", { name: "Run", exact: true })
    await dialog.getByLabel("replicas").fill("three")
    await expect(dialog).toContainText("A number.")
    await expect(run).toBeDisabled()
    // A number the backend's ParseFloat refuses is said here too, not after Run.
    await dialog.getByLabel("replicas").fill("0x10")
    await expect(dialog).toContainText("A number.")
    await expect(run).toBeDisabled()
    await dialog.getByLabel("replicas").fill(" 3 ")
    await expect(dialog).not.toContainText("A number.")
    await run.click()
    await expect(dialog).toBeHidden()
    // The blank ones are left to their defaults ("" for a number was refused
    // by the backend), and a number goes without the spaces it refuses.
    expect(mock.calls.find((c) => c.path === "/actions/workflows/701/dispatch")?.body).toEqual({
      ref: "main",
      inputs: { environment: "staging", dry_run: "true", replicas: "3" },
    })
  })

  test("Actions: a re-run pressed twice is asked once", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    let release = () => {}
    await page.route(/\/actions\/runs\/9101\/rerun$/, async (route) => {
      await new Promise<void>((done) => (release = done))
      await route.fallback()
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    const rerun = page.getByRole("button", { name: "Re-run run 101" })
    await rerun.dblclick()
    await expect(rerun).toBeDisabled()
    release()
    await expect(rerun).toBeEnabled()
    expect(mock.calls.filter((c) => c.path === "/actions/runs/9101/rerun")).toHaveLength(1)
  })

  test("Actions: a late page of one workflow's runs does not land on another's", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let release = () => {}
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("workflow")) return route.fallback()
      if (url.searchParams.get("page") === "2") {
        await new Promise<void>((done) => (release = done))
        return json(route, {
          runs: [{ ...fixtureRuns[2], id: 8001, runNumber: 1 }],
          hasMore: false,
        })
      }
      return json(route, { runs: fixtureRuns, hasMore: true })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    const list = page.locator("[data-slot=github-runs]")
    await expect(list.getByRole("listitem")).toHaveCount(4)
    await page.getByRole("button", { name: "Show more" }).click()
    await page.getByRole("button", { name: /^Deploy/ }).click()
    await expect(list.getByRole("listitem")).toHaveCount(2)
    release()
    // Fixed wait for a non-event: All's page 2 does not land in Deploy's list.
    await page.waitForTimeout(1_000)
    // Deploy's two runs, not "loading" for good with All's page 2 added to them.
    await expect(list.getByRole("listitem")).toHaveCount(2)
    await expect(list.locator("[data-run='8001']")).toHaveCount(0)
  })

  test("Actions: a live run is read again every 15 s, and nothing is read once none is live or the view is left", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let reads = 0
    let live = true
    let slow: Promise<void> | undefined
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("branch") || url.searchParams.get("workflow"))
        return route.fallback()
      const n = ++reads
      if (slow) await slow
      const shown = live
        ? fixtureRuns
        : fixtureRuns.map((r) => ({ ...r, status: "completed", conclusion: "success" }))
      await json(route, { runs: runsRead(n, shown), hasMore: false })
    })
    await page.clock.install()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    await expect(page.locator("[data-slot=github-runs] li")).toHaveCount(4)
    await holdClock(page)
    expect(reads).toBe(1)

    // One read 15 s on, not before; and no second timer stacked on the first.
    await page.clock.runFor(10_000)
    expect(reads).toBe(1)
    await page.clock.runFor(5_500)
    await readTimes(() => reads, 2, page)
    await page.clock.runFor(15_500)
    await readTimes(() => reads, 3, page)

    // A read slower than the interval is not read over: the next is armed once it lands.
    let answer = () => {}
    slow = new Promise<void>((done) => (answer = done))
    await page.clock.runFor(15_500)
    await expect.poll(() => reads).toBe(4)
    await page.clock.runFor(31_000)
    expect(reads).toBe(4)
    slow = undefined
    answer()
    await readTimes(() => reads, 4, page)

    // A hidden tab is not read for; its return reads at once.
    const seen = (state: string) =>
      page.evaluate((state) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state })
        document.dispatchEvent(new Event("visibilitychange"))
      }, state)
    await seen("hidden")
    await page.clock.runFor(60_000)
    expect(reads).toBe(4)
    await seen("visible")
    await readTimes(() => reads, 5, page)
    await page.clock.runFor(15_500)
    await readTimes(() => reads, 6, page)

    // The run ends: the next read shows it, and then nothing is read again.
    live = false
    await page.clock.runFor(15_500)
    await readTimes(() => reads, 7, page)
    await expect(page.locator("[data-slot=github-runs]").getByText("running")).toHaveCount(0)
    await page.clock.runFor(60_000)
    expect(reads).toBe(7)

    // Live again, then the reader leaves for the Overview: the runs are not read behind it.
    live = true
    await page.getByRole("button", { name: /^CI/ }).click()
    await expect(page).toHaveURL(/workflow=702$/)
    await page.getByRole("button", { name: "All workflows", exact: true }).click()
    await readTimes(() => reads, 8, page)
    await page.getByRole("tab", { name: "Overview" }).click()
    await page.clock.runFor(60_000)
    expect(reads).toBe(8)
  })

  test("Actions: a list read further is left alone until it is read from its first page again, and a started run is looked for", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    let reads = 0
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("branch") || url.searchParams.get("workflow"))
        return route.fallback()
      const first = url.searchParams.get("page") === "1"
      if (first) reads++
      await json(route, { runs: first ? runsRead(reads) : [], hasMore: first })
    })
    await page.clock.install()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    await expect(page.locator("[data-slot=github-runs] li")).toHaveCount(4)
    await holdClock(page)
    await page.getByRole("button", { name: "Show more" }).click()
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0)
    await page.clock.runFor(31_000)
    expect(reads).toBe(1)
    // Another workflow and back: the list starts at its first page and is watched again.
    await page.getByRole("button", { name: /^CI/ }).click()
    await expect(page).toHaveURL(/workflow=702$/)
    await page.getByRole("button", { name: "All workflows", exact: true }).click()
    await readTimes(() => reads, 2, page)
    await page.clock.runFor(15_500)
    await readTimes(() => reads, 3, page)

    // Deploy's runs are all finished; a run started here is looked for a few
    // times soon after, as GitHub makes it a moment after it answers.
    let deployReads = 0
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("workflow") !== "701")
        return route.fallback()
      const deploys = fixtureRuns.filter((run) => run.workflowId === 701)
      await json(route, { runs: runsRead(++deployReads, deploys, "Deploy read"), hasMore: false })
    })
    await page.getByRole("button", { name: /^Deploy/ }).click()
    await readTimes(() => deployReads, 1, page, "Deploy read")
    await page.clock.runFor(30_000)
    expect(deployReads).toBe(1)
    await page.getByRole("button", { name: "Run Deploy" }).click()
    await page
      .getByRole("dialog", { name: "Run Deploy" })
      .getByRole("button", { name: "Run", exact: true })
      .click()
    await expect
      .poll(() => mock.calls.some((c) => c.path === "/actions/workflows/701/dispatch"))
      .toBe(true)
    await readTimes(() => deployReads, 2, page, "Deploy read")
    // Three more, 5 s apart, each once the last answer is in; then it rests.
    for (const read of [3, 4, 5]) {
      await page.clock.runFor(5_500)
      await readTimes(() => deployReads, read, page, "Deploy read")
    }
    await page.clock.runFor(30_000)
    expect(deployReads).toBe(5)
  })

  test("Actions: after Cancel beside a live run the runs are read again 5 s on, not at the live run's 15 s", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    let reads = 0
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("branch") || url.searchParams.get("workflow"))
        return route.fallback()
      await json(route, { runs: runsRead(++reads), hasMore: false })
    })
    await page.clock.install()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    await readTimes(() => reads, 1, page)
    await holdClock(page)
    const runs = page.locator("[data-slot=github-runs]")
    await runs.getByRole("button", { name: "Cancel run 103" }).click()
    await page
      .getByRole("dialog", { name: "Cancel run 103" })
      .getByRole("button", { name: "Cancel run" })
      .click()
    await expect
      .poll(() => mock.calls.some((c) => c.path === "/actions/runs/9103/cancel"))
      .toBe(true)
    await readTimes(() => reads, 2, page)
    // The three reads owed come 5 s apart, though a run is still live...
    for (const read of [3, 4, 5]) {
      await page.clock.runFor(5_500)
      await readTimes(() => reads, read, page)
    }
    // ...and then at the live run's own pace.
    await page.clock.runFor(10_000)
    expect(reads).toBe(5)
    await page.clock.runFor(5_500)
    await readTimes(() => reads, 6, page)
  })

  test("Actions: a re-read that fails keeps the runs as the last reading, and reads them again later", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let reads = 0
    let failing = false
    await page.route(/\/repos\/northwind\/api\/actions\/runs\?/, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("branch") || url.searchParams.get("workflow"))
        return route.fallback()
      const n = ++reads
      if (failing) return apiError(route, 502, "github_unavailable", "GitHub is down")
      await json(route, { runs: runsRead(n), hasMore: false })
    })
    await page.clock.install()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=actions`)
    await readTimes(() => reads, 1, page)
    await holdClock(page)
    const runs = page.locator("[data-slot=github-runs]")
    const strip = page.locator("[data-slot=pane][aria-label=Runs] [data-slot=stale]")
    // The live run's re-read fails: the rows read before stand, said to be the last reading.
    failing = true
    await page.clock.runFor(15_500)
    await expect.poll(() => reads).toBe(2)
    await expect(strip).toContainText("Not updating")
    await expect(strip).toContainText("last reading of the runs")
    await expect(runs.getByRole("link", { name: "Read 1", exact: true })).toBeVisible()
    await expect(runs.locator("li")).toHaveCount(4)
    await settle(page)
    // Asked again as a failed read is, no sooner than the live pace and by the backoff's 30 s.
    await page.clock.runFor(14_000)
    expect(reads).toBe(2)
    failing = false
    await page.clock.runFor(17_000)
    await readTimes(() => reads, 3, page)
    await expect(strip).toHaveCount(0)
  })
})

test.describe("access", () => {
  const ACCESS = `${API}&tab=access`

  test("an admin with everything allowed reads as one line, then the people and invitations", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(ACCESS)
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=panel-header]")).toContainText("admin")
    await expect(you.locator("[data-slot=github-access-allowed]")).toHaveText(
      "You can do everything here.",
    )
    await expect(you.locator("[data-slot=github-abilities]")).toHaveCount(0)
    await expect(you).toContainText("for selected repositories only")
    const change = you.getByRole("link", { name: "Change what the App reaches on GitHub" })
    await expect(change).toHaveAttribute(
      "href",
      "https://github.com/organizations/northwind/settings/installations/12",
    )
    await expect(change).not.toHaveAttribute("target", /.+/)

    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("listitem")).toHaveCount(2)
    await oneHeight(people.locator("[data-slot=row] > div"))
    await expect(page.getByRole("region", { name: "Collaborators" })).toContainText("2 people")
    // Side by side on a desk, the two heads' hairlines meet though only one carries a verb.
    const youHead = await you.locator("[data-slot=panel-header]").boundingBox()
    const peopleHead = await page
      .getByRole("region", { name: "Collaborators" })
      .locator("[data-slot=panel-header]")
      .boundingBox()
    expect(peopleHead!.x).toBeGreaterThan(youHead!.x + youHead!.width)
    const apart = peopleHead!.y + peopleHead!.height - (youHead!.y + youHead!.height)
    expect(Math.abs(apart)).toBeLessThanOrEqual(1)
    await people.getByRole("combobox", { name: "Role of sam-k" }).click()
    await page.getByRole("option", { name: "Maintain" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PUT"))
      .toMatchObject({ path: "/collaborators/sam-k", body: { role: "maintain" } })

    await people.getByRole("button", { name: "More actions for sam-k" }).click()
    await expect(page.getByRole("menuitem", { name: "Open on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/sam-k",
    )
    await page.getByRole("menuitem", { name: "Remove" }).click()
    await page
      .getByRole("dialog", { name: "Remove sam-k" })
      .getByRole("button", { name: "Remove" })
      .click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "DELETE")?.path)
      .toBe("/collaborators/sam-k")

    const invitations = page.locator("[data-slot=github-invitations]")
    await expect(invitations).toContainText("lee-ops")
    await expect(invitations).toContainText("Read · by mira-dev")
    await invitations.getByRole("button", { name: "Cancel the invitation to lee-ops" }).click()
    await page
      .getByRole("dialog", { name: "Cancel the invitation to lee-ops" })
      .getByRole("button", { name: "Cancel invitation" })
      .click()
    await expect
      .poll(() => mock.calls.some((c) => c.method === "DELETE" && c.path === "/invitations/301"))
      .toBe(true)
  })

  test("a new collaborator is invited with a role", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(ACCESS)
    await page.getByRole("button", { name: "Invite" }).click()
    const dialog = page.getByRole("dialog", { name: "Invite to api" })
    await expect(dialog).toContainText("northwind/api · Write access")
    await dialog.getByLabel("GitHub username").fill("@lee-new")
    await dialog.getByRole("button", { name: "Invite" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PUT"))
      .toMatchObject({ path: "/collaborators/lee-new", body: { role: "write" } })
    await expect(dialog).toHaveCount(0)
  })

  test("a read-only role sees what is held with each reason, and GitHub's word on the people", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/acme-labs/design-system?account=1&tab=access")
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=panel-header]")).toContainText("read only")
    await expect(you.locator("[data-slot=github-access-allowed]")).toHaveText(
      "You can open issues.",
    )
    const held = you.locator("[data-slot=github-abilities] [data-slot=row]")
    await expect(held).toHaveCount(7)
    await oneHeight(held.locator("> div"))
    await expect(
      held.filter({ hasText: "Change settings, visibility and collaborators" }),
    ).toContainText("Your role on acme-labs/design-system is read; this needs admin.")
    await expect(you).toContainText("The App may change code, issues")

    await expect(page.locator("[data-slot=github-collaborators-unreadable]")).toContainText(
      "GitHub lists collaborators to people with write access.",
    )
    await expect(page.getByRole("button", { name: "Invite" })).toHaveCount(0)
    await expect(page.locator("[data-slot=github-invitations]")).toHaveCount(0)
  })

  test("an archived repository without the administration grant holds every act with its reason", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto("/github/acme-labs/legacy-portal?account=1&tab=access")
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-access-allowed]")).toHaveText(
      "You can only read here.",
    )
    const held = you.locator("[data-slot=github-abilities] [data-slot=row]")
    await expect(held.filter({ hasText: "Delete the repository" })).toContainText(
      "not granted Administration",
    )
    // What the archive holds is one row of its sentence, after the grant's own rows.
    await expect(held.filter({ hasText: "Create and delete branches" })).toHaveCount(0)
    await expect(held.last()).toContainText("Everything else")
    await expect(held.last()).toContainText("is archived")
    // The people are listed, their roles as words: nothing here may change them.
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("listitem")).toHaveCount(2)
    await expect(people.getByRole("combobox")).toHaveCount(0)
    await expect(people.locator("[data-login=sam-k]")).toContainText("Write")
    await expect(page.getByRole("button", { name: "Invite" })).toBeDisabled()
    await expect(page.locator("[data-slot=github-invitations]").getByRole("button")).toHaveCount(0)
  })

  test("a dashboard account that may only read is told so once", async ({ page }) => {
    await mockGitHubRepo(page, { capabilities: ["read"] })
    await page.goto(ACCESS)
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-access-allowed]")).toHaveText(
      "You can only read here.",
    )
    const held = you.locator("[data-slot=github-abilities] [data-slot=row]")
    await expect(held).toHaveCount(1)
    await expect(held).toContainText("service control right")
  })

  test("a dashboard account without destructive is held from every destructive act", async ({
    page,
  }) => {
    await mockGitHubRepo(page, { capabilities: ["read", "service.control"] })
    await page.goto(ACCESS)
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-access-allowed]")).toContainText(
      "You can change settings",
    )
    const held = you.locator("[data-slot=github-abilities] [data-slot=row]")
    await expect(held).toHaveCount(1)
    await expect(held).toContainText(
      "Delete the repository, change its visibility, remove people and delete branches",
    )
    await expect(held).toContainText("may not take destructive actions")
    // Roles and Invite stay; removing someone and cancelling an invitation are held.
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("combobox", { name: "Role of sam-k" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Invite" })).toBeEnabled()
    await people.getByRole("button", { name: "More actions for sam-k" }).click()
    const remove = page.getByRole("menuitem", { name: "Remove" })
    await expect(remove).toHaveAttribute("aria-disabled", "true")
    await expect(remove).toHaveAttribute("aria-description", /destructive actions/)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(
      page.locator("[data-slot=github-invitations] [data-slot=blocked]"),
    ).toHaveAttribute("aria-label", /destructive actions/)
  })

  test("an archived repository an admin runs holds its people until it is unarchived", async ({
    page,
  }) => {
    await mockGitHubRepo(page, { patch: { "northwind/api": { archived: true } } })
    await page.goto(ACCESS)
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-access-allowed]")).toHaveText(
      "You can unarchive it and delete it.",
    )
    // Settings, visibility and people wait for the unarchive with every other act: one row.
    const held = you.locator("[data-slot=github-abilities] [data-slot=row]")
    await expect(held).toHaveCount(1)
    await expect(held).toContainText("Everything else")
    await expect(held).toContainText(
      "northwind/api is archived, so it is read-only until it is unarchived.",
    )
    // GitHub adds and removes no one on an archived repository.
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("listitem")).toHaveCount(2)
    await expect(people.getByRole("combobox")).toHaveCount(0)
    await expect(people.locator("[data-login=sam-k]")).toContainText("Write")
    await expect(page.getByRole("button", { name: "Invite" })).toBeDisabled()
    await expect(
      page.getByRole("region", { name: "Collaborators" }).locator("[data-slot=blocked]"),
    ).toHaveAttribute("aria-label", /is archived/)
    await people.getByRole("button", { name: "More actions for sam-k" }).click()
    await expect(page.getByRole("menuitem", { name: "Remove" })).toHaveAttribute(
      "aria-description",
      /is archived/,
    )
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(page.locator("[data-slot=github-invitations]").getByRole("button")).toBeDisabled()
  })

  test("a person's own repository has no roles, and its owner is no collaborator", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto("/github/mira-dev/dotfiles?account=1&tab=access")
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.getByRole("listitem")).toHaveCount(2)
    // GitHub gives every collaborator on a person's repository write access, and takes no role.
    await expect(people.getByRole("combobox")).toHaveCount(0)
    const owner = people.locator("[data-login=mira-dev]")
    await expect(owner).toContainText("Owner")
    await expect(owner).toContainText("you")
    await owner.getByRole("button", { name: "More actions for mira-dev" }).click()
    await expect(page.getByRole("menuitem", { name: "Open on GitHub" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /Remove/ })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(people.locator("[data-login=sam-k]")).toContainText("Write")

    await page.getByRole("button", { name: "Invite" }).click()
    const dialog = page.getByRole("dialog", { name: "Invite to dotfiles" })
    await expect(dialog.getByLabel("Role")).toHaveCount(0)
    await dialog.getByLabel("GitHub username").fill("lee-new")
    await dialog.getByRole("button", { name: "Invite" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PUT"))
      .toMatchObject({ path: "/collaborators/lee-new" })
  })

  test("Refresh retries a failed account lookup before allowing collaborator changes", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    const pending = Promise.withResolvers<void>()
    let reads = 0
    await page.route("**/api/v1/github/connections", async (route) => {
      if (++reads === 1) return apiError(route, 500, "internal", "Could not read the accounts.")
      await pending.promise
      await route.fallback()
    })
    const failed = page.waitForResponse("**/api/v1/github/connections")
    await page.goto(ACCESS)
    expect((await failed).status()).toBe(500)
    const people = page.locator("[data-slot=github-collaborators]")
    const actions = people.getByRole("button", { name: "More actions for mira-dev" })
    await expect(people.getByRole("listitem")).toHaveCount(2)
    await expect(people.getByRole("combobox")).toHaveCount(0)
    await actions.click()
    await expect(page.getByRole("menuitem", { name: "Open on GitHub" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /Remove/ })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)

    try {
      await page.keyboard.press("F5")
      await expect.poll(() => reads).toBe(2)
      await expect(people.getByRole("listitem")).toHaveCount(2)
      await expect(people.getByRole("combobox")).toHaveCount(0)
    } finally {
      pending.resolve()
    }
    await expect(people.locator("[data-login=mira-dev]")).toContainText("you")
    await expect(people.getByRole("combobox", { name: "Role of mira-dev" })).toBeVisible()
    await actions.click()
    await expect(page.getByRole("menuitem", { name: "Remove yourself" })).toBeVisible()
  })

  test("your own row asks first before a role change takes your own access", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(ACCESS)
    const people = page.locator("[data-slot=github-collaborators]")
    await expect(people.locator("[data-login=mira-dev]")).toContainText("you")
    await expect(people.locator("[data-login=sam-k]")).not.toContainText("you")
    await duringRefresh(page, "/github/connections", async () => {
      await expect(people.locator("[data-login=mira-dev]")).toBeVisible()
      await expect(people.getByRole("combobox")).toHaveCount(0)
    })
    await people.getByRole("combobox", { name: "Role of mira-dev" }).click()
    await page.getByRole("option", { name: "Write" }).click()
    const dialog = page.getByRole("dialog", { name: "Make your own role Write" })
    await expect(dialog).toContainText("only another admin can give back")
    expect(mock.calls.filter((c) => c.method === "PUT")).toHaveLength(0)
    await dialog.getByRole("button", { name: "Make it Write" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PUT"))
      .toMatchObject({ path: "/collaborators/mira-dev", body: { role: "write" } })
  })

  test("a held act's whole reason opens on a press, and a long list says it stops short", async ({
    page,
  }) => {
    await mockGitHubRepo(page, {
      people: {
        collaborators: [
          { login: "mira-dev", type: "User", role: "admin" },
          { login: "sam-k", type: "User", role: "write" },
          { login: "ci-helper", type: "Bot", role: "security-manager" },
        ],
        readable: true,
        message: "Only the first 3 collaborators are shown.",
        // GitHub gave neither the time nor the inviter of this one.
        invitations: [{ id: 302, invitee: "lee-ops", role: "write" }],
        invitationsReadable: true,
      },
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/github/acme-labs/design-system?account=1&tab=access")
    const row = page.locator("[data-slot=github-abilities] [data-ability=administer]")
    await row.getByRole("button", { name: /^Why not: Change settings/ }).click()
    const why = page.getByRole("dialog", { name: /^Why not: Change settings/ })
    await expect(why).toContainText("Change settings, visibility and collaborators")
    await expect(why).toContainText(
      "Your role on acme-labs/design-system is read; this needs admin.",
    )
    await page.keyboard.press("Escape")
    // Closed, the keyboard is back on the mark it was opened from.
    await expect(why).toHaveCount(0)
    await expect(row.getByRole("button", { name: /^Why not: Change settings/ })).toBeFocused()

    await page.goto(ACCESS)
    await expect(page.locator("[data-slot=github-collaborators-more]")).toHaveText(
      "Only the first 3 collaborators are shown.",
    )
    // An organisation's own role is said as GitHub names it, with no select to lose it,
    // and its row stands as tall as the rows with a select.
    const bot = page.locator("[data-login=ci-helper]")
    await expect(bot).toContainText("security-manager")
    await expect(bot.getByRole("combobox")).toHaveCount(0)
    await risen(page)
    await oneHeight(page.locator("[data-slot=github-collaborators] [data-slot=row] > div"))
    await expect(page.locator("[data-invitee=lee-ops]")).toContainText("Write")
    await expect(page.locator("[data-invitee=lee-ops]")).not.toContainText("·")
  })

  test("on a phone Access is one column and nothing scrolls sideways", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(ACCESS)
    await expect(
      page.locator("[data-slot=github-collaborators]").getByRole("listitem"),
    ).toHaveCount(2)
    const you = await page.getByRole("region", { name: "You" }).boundingBox()
    const people = await page.getByRole("region", { name: "Collaborators" }).boundingBox()
    expect(people!.y).toBeGreaterThan(you!.y + you!.height - 1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0)
  })
})

test.describe("Pull requests and Issues", () => {
  /** Nothing above the workbench scrolls: the window, the page and every box round it. */
  async function heldToTheWindow(page: Page, slot: string) {
    const scrolled = await page.locator(`[data-slot=${slot}]`).evaluate((node) => {
      const out: string[] = []
      for (let at = node.parentElement; at; at = at.parentElement) {
        if (at.scrollHeight > at.clientHeight + 1 && getComputedStyle(at).overflowY !== "visible") {
          out.push(`${at.tagName}.${at.className}`.slice(0, 80))
        }
      }
      const html = document.documentElement
      if (html.scrollHeight > html.clientHeight + 1) out.push("the window")
      return out
    })
    expect(scrolled, "boxes round the workbench that scroll").toEqual([])
  }

  test("Pull requests: the list beside the one read, the first on a desk until one is pressed", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    const rows = list.locator("[data-slot=github-list-row]")
    await expect(rows).toHaveCount(2)
    await oneHeight(rows)
    const detail = page.locator("[data-slot=github-detail-pane]")
    // Nothing in the address: the first is read beside the list, and the address is left alone.
    await expect(detail.getByRole("heading", { name: "#42 Send invoices as PDF" })).toBeVisible()
    await expect(page).toHaveURL(/tab=pulls$/)
    const first = list.getByRole("button", { name: /^Pull request [a-z ]+ #42 / })
    await expect(first).toHaveAttribute("aria-current", "true")
    await expect(first).toHaveClass(/\bbg-chosen\b/)

    // Side by side, the detail right of the list, and the shell holds still.
    const left = (await list.boundingBox())!
    const right = (await detail.boundingBox())!
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1)
    expect(Math.abs(right.y - left.y)).toBeLessThan(1)
    const heads = page.locator("[data-slot=github-pulls] [data-slot=pane-header]")
    const [a, b] = await heads.evaluateAll((all) =>
      all.map((each) => Math.round(each.getBoundingClientRect().height)),
    )
    expect(a, "the two head strips are one height").toBe(b)
    await heldToTheWindow(page, "github-pulls")

    // Another row moves the address, its row takes the fill, Back returns.
    await list.getByRole("button", { name: /^Pull request [a-z ]+ #41 / }).click()
    await expect(page).toHaveURL(/tab=pulls&pull=41$/)
    await expect(detail.getByRole("heading", { name: "#41 Draft: new tax tables" })).toBeVisible()
    await expect(list.getByRole("button", { name: /^Pull request [a-z ]+ #41 / })).toHaveAttribute(
      "aria-current",
      "true",
    )
    await expect(first).not.toHaveAttribute("aria-current", "true")
    await oneHeight(rows)
    // A draft holds Merge with the reason.
    await expect(
      detail.locator("[data-slot=blocked]").filter({ hasText: "Merge" }),
    ).toHaveAttribute("aria-label", /A draft cannot be merged/)
    await page.goBack()
    await expect(page).toHaveURL(/tab=pulls$/)
    await expect(detail.getByRole("heading", { name: "#42 Send invoices as PDF" })).toBeVisible()

    // The filter reads another list; the row heights hold.
    await page.getByRole("radio", { name: "Merged" }).click()
    await expect(rows).toHaveCount(1)
    await expect(list).toContainText("Move to Go 1.26")
    await expect(detail.getByRole("heading", { name: "#37 Move to Go 1.26" })).toBeVisible()
  })

  test("a request opened by its address is read with its checks and reviews, and merged with the target shown", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls&pull=42`)
    const detail = page.locator("[data-slot=github-pull]")
    await expect(detail.getByText("Invoices go out as")).toBeVisible()
    await expect(detail.locator("[data-slot=github-pull-facts]")).toContainText(
      "sam-k wants feature/invoices into main",
    )
    await expect(detail.locator("[data-slot=github-pull-facts]")).toContainText("merges cleanly")
    await expect(detail.locator("[data-slot=github-checks]").getByRole("listitem")).toHaveCount(2)
    await oneHeight(detail.locator("[data-slot=github-checks]").getByRole("listitem"))
    await expect(detail.locator("[data-slot=github-reviews]")).toContainText("approved")

    // No ↗ and no new tab: GitHub is a word in the ⋯, in the same tab.
    const pane = page.locator("[data-slot=github-detail-pane]")
    // One thing is blue: Merge. The page's own Open is grey over a view with a command.
    await expect(page.locator("main .command-face:visible")).toHaveText(["Merge"])
    await expect(pane.locator("a[target=_blank]")).toHaveCount(0)
    await pane.getByRole("button", { name: "More for #42" }).click()
    const github = page.getByRole("menuitem", { name: "Open on GitHub" })
    await expect(github).toHaveAttribute("href", "https://github.com/northwind/api/pull/42")
    await expect(github).not.toHaveAttribute("target", "_blank")
    await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible()
    await page.keyboard.press("Escape")

    await pane.getByRole("button", { name: "Merge", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Merge #42" })
    await expect(dialog).toContainText(HEAD_SHA)
    await expect(dialog).toContainText("northwind/api")
    await expect(dialog).toContainText("feature/invoices into main")
    // The same choice has the same name here and in a project's own dialog.
    await expect(dialog.getByRole("radiogroup", { name: "Merge method" })).toBeVisible()
    await dialog.getByRole("button", { name: "Merge", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/pulls/42/merge")?.body).toEqual({
      method: "squash",
      repository: "northwind/api",
      base: "main",
      sha: HEAD_SHA,
    })
  })

  test("a request's labels are among its facts, and its body's links open in the same tab", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.route(/\/repos\/northwind\/api\/pulls\/42(\?|$)/, (route) =>
      json(route, {
        ...pullDetail(42),
        body: "See [the docs](https://example.com/docs), #41 and @mira-dev.\n\n![plan](https://example.com/plan.png)",
      }),
    )
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls&pull=42`)
    const pane = page.locator("[data-slot=github-detail-pane]")
    // At its default width the list draws no labels, so the request says them.
    await expect(pane.locator("[data-slot=github-pull-facts]")).toContainText("billing")
    const body = pane.locator("[data-slot=github-pull]")
    await expect(body.getByRole("link", { name: "the docs" })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    )
    await expect(body.getByRole("link", { name: "#41" })).toHaveAttribute(
      "href",
      "https://github.com/northwind/api/issues/41",
    )
    await expect(body.getByRole("link", { name: "@mira-dev" })).toBeVisible()
    await expect(body.getByRole("link", { name: "plan" })).toBeVisible()
    await expect(pane.locator("a[target]")).toHaveCount(0)
  })

  test("a long branch name breaks on a phone rather than being cut off", async ({ page }) => {
    await mockGitHubRepo(page)
    const head = {
      ...pullDetail(42)!.head,
      ref: "dependabot/npm_and_yarn/frontend/scoped_package_name_that_goes_on_and_on",
    }
    await page.route(/\/repos\/northwind\/api\/pulls\/42(\?|$)/, (route) =>
      json(route, { ...pullDetail(42), head }),
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${API}&tab=pulls&pull=42`)
    const body = page.getByRole("region", { name: "Pull request #42" })
    await expect(body.locator("[data-slot=github-pull-facts]")).toContainText(head.ref)
    await risen(page)
    // The facts' line clips what does not fit, so a name that cannot break is cut, not scrolled.
    const facts = body.locator("[data-slot=github-pull-facts]")
    expect(await facts.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false)
    expect(await body.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false)
    await page
      .locator("[data-slot=github-detail-pane]")
      .getByRole("button", { name: "Merge", exact: true })
      .click()
    const dialog = page.getByRole("dialog", { name: "Merge #42" })
    await expect(dialog).toContainText(head.ref)
    expect(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false)
  })

  test("a number GitHub does not have fails in the reading pane alone, with no bar for its title", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls&pull=999`)
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(pane.locator("[data-slot=error-state]")).toBeVisible()
    await expect(pane.getByRole("heading", { name: "#999", exact: true })).toBeVisible()
    await expect(pane.locator("[data-slot=pane-header] [data-slot=skeleton]")).toHaveCount(0)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(2)
    await expect(list.locator("[aria-current=true]")).toHaveCount(0)
  })

  test("a request GitHub has not yet worked out is asked again until it says whether it merges", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let reads = 0
    await page.route(/\/repos\/northwind\/api\/pulls\/42(\?|$)/, (route) => {
      reads++
      return json(route, { ...pullDetail(42), mergeable: reads < 2 ? null : true })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls&pull=42`)
    const facts = page.locator("[data-slot=github-pull-facts]")
    await expect(facts).toContainText("still being worked out")
    await expect(facts).toContainText("merges cleanly", { timeout: 10_000 })
    // Once GitHub has said, it is not asked again.
    // Fixed wait for a non-event: a settled answer is not asked for again.
    await page.waitForTimeout(3_500)
    expect(reads).toBe(2)
  })

  test("an address to a merged or closed request opens it while the list shows the open ones", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls&pull=37`)
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(pane.getByRole("heading", { name: "#37 Move to Go 1.26" })).toBeVisible()
    await expect(pane.getByText("merged", { exact: true })).toBeVisible()
    // A merged request has nothing to merge, close or reopen.
    await expect(pane.getByRole("button", { name: "Merge", exact: true })).toHaveCount(0)
    await expect(pane.getByRole("button", { name: "Reopen" })).toHaveCount(0)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(2)
    await expect(list.locator("[aria-current=true]")).toHaveCount(0)

    await page.goto(`${API}&tab=pulls&pull=38`)
    await pane.getByRole("button", { name: "Reopen" }).click()
    await page
      .getByRole("dialog", { name: "Reopen #38" })
      .getByRole("button", { name: "Reopen" })
      .click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/pulls/38/state")?.body)
      .toEqual({ state: "open" })

    await page.goto(`${API}&tab=pulls&pull=42`)
    await pane.getByRole("button", { name: "Close", exact: true }).click()
    await page
      .getByRole("dialog", { name: "Close #42" })
      .getByRole("button", { name: "Close", exact: true })
      .first()
      .click()
    await expect
      .poll(() => mock.calls.find((c) => c.path === "/pulls/42/state")?.body)
      .toEqual({ state: "closed" })
  })

  test("Issues: by state and label, one read beside the list, closed as not planned", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=issues`)
    const list = page.getByRole("region", { name: "Issues", exact: true })
    const rows = list.locator("[data-slot=github-list-row]")
    await expect(rows).toHaveCount(2)
    await oneHeight(rows)
    await heldToTheWindow(page, "github-issues")
    await page.getByRole("combobox", { name: "Label" }).click()
    await page.getByRole("option", { name: "billing" }).click()
    await expect(rows).toHaveCount(1)
    await expect(list).toContainText("Export invoices as CSV")
    await page.getByRole("combobox", { name: "Label" }).click()
    await page.getByRole("option", { name: "Any label" }).click()
    await expect(rows).toHaveCount(2)

    await list.getByRole("button", { name: /^Issue [a-z ]+ #51 / }).click()
    await expect(page).toHaveURL(/tab=issues&issue=51$/)
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(
      pane.getByRole("heading", { name: "#51 Refunds show the wrong currency" }),
    ).toBeVisible()
    await expect(pane.getByText("for a GBP refund")).toBeVisible()
    await expect(list.getByRole("button", { name: /^Issue [a-z ]+ #51 / })).toHaveClass(
      /\bbg-chosen\b/,
    )
    await pane.getByRole("button", { name: "Close", exact: true }).click()
    await page.getByRole("menuitem", { name: "As not planned" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PATCH")?.body)
      .toEqual({ state: "closed", stateReason: "not_planned" })
  })

  test("a list's state and label are in the address: a reload keeps them, another view drops them", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const pullList = page.getByRole("region", { name: "Pull requests", exact: true })
    await expect(pullList.locator("[data-slot=github-list-row]")).toHaveCount(2)
    await page.getByRole("radio", { name: "Merged" }).click()
    await expect(page).toHaveURL(/tab=pulls&state=merged$/)
    await expect(pullList.locator("[data-slot=github-list-row]")).toHaveCount(1)
    await page.reload()
    await expect(page.getByRole("radio", { name: "Merged" })).toBeChecked()
    await expect(pullList).toContainText("Move to Go 1.26")
    // The default leaves the address.
    await page.getByRole("radio", { name: "Open" }).click()
    await expect(page).toHaveURL(/tab=pulls$/)

    await page.goto(`${API}&tab=issues&state=all&label=billing`)
    const issueList = page.getByRole("region", { name: "Issues", exact: true })
    await expect(issueList.locator("[data-slot=github-list-row]")).toHaveCount(1)
    await expect(issueList).toContainText("Export invoices as CSV")
    await expect(page.getByRole("combobox", { name: "Label" })).toContainText("billing")
    await expect(page.getByRole("radio", { name: "All" })).toBeChecked()
    await page.getByRole("tab", { name: /^Pull requests/ }).click()
    await expect(page).toHaveURL(/\?account=1&tab=pulls$/)
  })

  test("an act on the first one read keeps it in the pane when the list read again no longer has it", async ({
    page,
  }) => {
    const mock = await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=issues`)
    const list = page.getByRole("region", { name: "Issues", exact: true })
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(
      pane.getByRole("heading", { name: "#51 Refunds show the wrong currency" }),
    ).toBeVisible()
    await expect(page).toHaveURL(/tab=issues$/)
    // Closed, #51 is no longer among the open ones, and #49 is the first.
    await page.route(/\/repos\/northwind\/api\/issues\?/, (route) =>
      json(route, { issues: [issues[1]], hasMore: false }),
    )
    await pane.getByRole("button", { name: "Close", exact: true }).click()
    await expect(page).toHaveURL(/tab=issues&issue=51$/)
    await expect(page.getByRole("menu")).toContainText("Close #51")
    await page.getByRole("menuitem", { name: "As completed" }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PATCH")?.body)
      .toEqual({ state: "closed", stateReason: "completed" })
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(1)
    await expect(page).toHaveURL(/tab=issues&issue=51$/)
    await expect(pane.getByRole("heading", { name: /^#51 / })).toBeVisible()
    await expect(pane.getByRole("heading", { name: /^#49 / })).toHaveCount(0)

    // A request closed from the first row is written into the address the same way.
    await page.goto(`${API}&tab=pulls`)
    await expect(pane.getByRole("heading", { name: "#42 Send invoices as PDF" })).toBeVisible()
    await pane.getByRole("button", { name: "Close", exact: true }).click()
    await page
      .getByRole("dialog", { name: "Close #42" })
      .getByRole("button", { name: "Close", exact: true })
      .first()
      .click()
    await expect(page).toHaveURL(/tab=pulls&pull=42$/)
  })

  test("the page's refresh reads the issues' labels again with the rest", async ({ page }) => {
    await mockGitHubRepo(page)
    let reads = 0
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith("/repos/northwind/api/labels")) reads++
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=issues`)
    await expect(
      page.locator("[data-slot=github-issue]").getByText("for a GBP refund"),
    ).toBeVisible()
    await expect.poll(() => reads).toBe(1)
    await page.keyboard.press("F5")
    await expect.poll(() => reads).toBe(2)
  })

  test("the page's refresh keeps the labels and the issue read while it reads them again", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=issues&issue=51`)
    const select = page.getByRole("combobox", { name: "Label" })
    const create = page.getByRole("button", { name: "New issue" })
    const title = page.locator("[data-slot=github-detail-pane] h2")
    await expect(select).toBeVisible()
    await expect(title).toContainText("Refunds show the wrong currency")
    const where = (await create.boundingBox())!.x
    // Both reads held from here: a Refresh that dropped what it had would take the select
    // away (moving New) and draw the issue's head as a bar again.
    let asked = 0
    const never = new Promise<void>(() => {})
    for (const each of ["labels", "issues/51"]) {
      await page.route(`**/api/v1/github/connections/1/repos/northwind/api/${each}`, async () => {
        asked++
        await never
      })
    }
    await page.keyboard.press("F5")
    await expect.poll(() => asked).toBe(2)
    await expect(select).toBeVisible()
    expect((await create.boundingBox())!.x).toBe(where)
    await expect(title).toContainText("Refunds show the wrong currency")
    await expect(title.locator("[data-slot=skeleton]")).toHaveCount(0)
  })

  test("the page's refresh keeps the request read while it reads it again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=pulls&pull=42`)
    const title = page.locator("[data-slot=github-detail-pane] h2")
    await expect(title).toContainText("Send invoices as PDF")
    let asked = 0
    await page.route("**/api/v1/github/connections/1/repos/northwind/api/pulls/42", async () => {
      asked++
      await new Promise<void>(() => {})
    })
    await page.keyboard.press("F5")
    await expect.poll(() => asked).toBe(1)
    await expect(title).toContainText("Send invoices as PDF")
    await expect(title.locator("[data-slot=skeleton]")).toHaveCount(0)
    await expect(page.locator("[data-slot=github-pull-facts]")).toBeVisible()
  })

  test("the page's refresh keeps a list's rows while it reads them, and as the last reading when it fails", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    for (const [tab, list, subject] of [
      ["pulls", "Open pull requests", "the pull requests"],
      ["issues", "Open issues", "the issues"],
    ] as const) {
      await page.goto(`${API}&tab=${tab}`)
      const rows = page.getByRole("list", { name: list }).locator("[data-slot=github-list-row]")
      await expect(rows.first()).toBeVisible()
      const shown = await rows.count()
      // The list's read held, then failed: the rows stand through both, no ghosts, no red box.
      let answer: (fail: boolean) => void = () => {}
      let asked = 0
      await page.route(new RegExp(`/repos/northwind/api/${tab}\\?`), async (route) => {
        asked++
        const fail = await new Promise<boolean>((done) => (answer = done))
        if (fail) return apiError(route, 502, "github_unavailable", "GitHub is down")
        return route.fallback()
      })
      await page.keyboard.press("F5")
      await expect.poll(() => asked).toBe(1)
      await expect(rows).toHaveCount(shown)
      await expect(page.locator("[data-slot=github-list-pane] [data-slot=skeleton]")).toHaveCount(0)
      answer(true)
      const strip = page.locator("[data-slot=github-list-pane] [data-slot=stale]")
      await expect(strip).toContainText("Not updating")
      await expect(strip).toContainText(`last reading of ${subject}`)
      await expect(rows).toHaveCount(shown)
      await expect(
        page.locator("[data-slot=github-list-pane] [data-slot=error-state]"),
      ).toHaveCount(0)
      // Try again reads the list again, and the strip goes once it has.
      await strip.getByRole("button", { name: "Try again" }).click()
      await expect.poll(() => asked).toBe(2)
      answer(false)
      await expect(strip).toHaveCount(0)
      await expect(rows).toHaveCount(shown)
      await page.unroute(new RegExp(`/repos/northwind/api/${tab}\\?`))
    }
  })

  test("a held New stands at the Issues head's edge, where the live one stands", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const create = page.getByRole("button", { name: "New issue" })
    const edge = async () => {
      await risen(page)
      const box = (await create.boundingBox())!
      return box.x + box.width
    }
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=issues`)
    await expect(page.getByRole("combobox", { name: "Label" })).toBeVisible()
    await expect(create).toBeEnabled()
    const live = await edge()

    // The same repository archived: New is held with the reason, in the same place.
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockGitHubRepo(page, { patch: { "northwind/api": { archived: true } } })
    await page.goto(`${API}&tab=issues`)
    await expect(page.getByRole("combobox", { name: "Label" })).toBeVisible()
    await expect(create).toBeDisabled()
    await expect(page.locator("[data-slot=blocked]").filter({ has: create })).toHaveAttribute(
      "aria-label",
      "northwind/api is archived, so it is read-only until it is unarchived.",
    )
    expect(Math.abs((await edge()) - live)).toBeLessThan(1)
  })

  test("a new issue sends its title, body and labels, and opens it", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    let repoReads = 0
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      if (request.method() === "GET" && path.endsWith("/repos/northwind/api")) repoReads++
    })
    await page.goto(`${API}&tab=issues`)
    await expect(
      page.locator("[data-slot=github-issue]").getByText("for a GBP refund"),
    ).toBeVisible()
    const before = repoReads
    await page.getByRole("button", { name: "New issue" }).click()
    const dialog = page.getByRole("dialog", { name: "New issue" })
    await dialog.getByLabel("Title").fill("Totals round down")
    await dialog.getByLabel("Description").fill("By a cent.")
    await dialog.getByText("billing", { exact: true }).click()
    await dialog.getByRole("button", { name: "Create issue", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(mock.calls.find((c) => c.path === "/issues")?.body).toEqual({
      title: "Totals round down",
      body: "By a cent.",
      labels: ["billing"],
    })
    await expect(page).toHaveURL(/issue=60$/)
    // The repository is read again: its count of open issues, on the view strip, moved.
    await expect.poll(() => repoReads).toBeGreaterThan(before)
  })

  test("the list's width follows its handle and is kept", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(2)
    const before = (await list.boundingBox())!.width
    const handle = page.getByRole("separator", { name: "Pull requests width" })
    await handle.focus()
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight")
    await expect.poll(async () => (await list.boundingBox())!.width).toBeGreaterThan(before + 20)
    const wider = (await list.boundingBox())!.width
    await page.reload()
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(2)
    await expect
      .poll(async () => Math.round((await list.boundingBox())!.width))
      .toBe(Math.round(wider))
  })

  test("at its least width the Issues head fits its controls without cutting a word", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem("jd.panel.sizes", JSON.stringify({ "github.repo.issues.list": 200 })),
    )
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=issues`)
    const select = page.getByRole("combobox", { name: "Label" })
    await expect(select).toBeVisible()
    await risen(page)
    const fit = await select.evaluate((el) => {
      const head = el.closest("[data-slot=pane-header]")!
      return {
        select: el.scrollWidth <= el.clientWidth,
        head: head.scrollWidth <= head.clientWidth,
        newInside:
          head.querySelector("[aria-label='New issue']")!.getBoundingClientRect().right <=
          head.getBoundingClientRect().right,
      }
    })
    expect(fit).toEqual({ select: true, head: true, newInside: true })
  })

  test("a list kept wide gives way on a narrow desk, so the request read keeps its room", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem("jd.panel.sizes", JSON.stringify({ "github.repo.pulls.list": 560 })),
    )
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 820, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(pane.getByRole("heading", { name: "#42 Send invoices as PDF" })).toBeVisible()
    await risen(page)
    expect((await pane.boundingBox())!.width).toBeGreaterThanOrEqual(359)
    await expect(pane.getByRole("button", { name: "More for #42" })).toBeInViewport({ ratio: 1 })
    // At 1440px the list still has to give the detail its 360px.
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThanOrEqual(359)
    await page.setViewportSize({ width: 1680, height: 900 })
    await expect.poll(async () => Math.round((await list.boundingBox())!.width)).toBe(560)
  })

  test("a list widened to show labels sets every row's words at the same place", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem("jd.panel.sizes", JSON.stringify({ "github.repo.pulls.list": 560 })),
    )
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const rows = page.locator("[data-slot=github-pulls] [data-slot=github-list-row] > button")
    await expect(rows).toHaveCount(2)
    // #42 carries a label and #41 a draft tag: neither moves the row's words.
    await expect(rows.first().locator("[data-slot=github-label]")).toBeVisible()
    await risen(page)
    const offsets = await rows.evaluateAll((all) =>
      all.map((row) => {
        const title = row.querySelector(".truncate")!.getBoundingClientRect().top
        return Math.round((title - row.getBoundingClientRect().top) * 100) / 100
      }),
    )
    expect(new Set(offsets).size, `title offsets ${offsets.join(", ")}`).toBe(1)
  })

  test("a page more that fails says so under the rows, and Try again reads that page", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let fail = true
    await page.route(/\/repos\/northwind\/api\/pulls\?/, (route) => {
      const more = new URL(route.request().url()).searchParams.get("page") === "2"
      if (!more) return json(route, { pulls: pulls.slice(0, 2), hasMore: true })
      if (fail) return apiError(route, 502, "github_unavailable", "GitHub did not answer.")
      return json(route, {
        pulls: [{ ...pulls[1], number: 7, title: "Older one" }],
        hasMore: false,
      })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    const rows = list.locator("[data-slot=github-list-row]")
    await expect(rows).toHaveCount(2)
    await list.getByRole("button", { name: "Show more" }).click()
    const failed = list.locator("[data-slot=github-list-more-failed]")
    await expect(failed).toContainText("GitHub did not answer")
    await expect(rows).toHaveCount(2)
    fail = false
    await failed.getByRole("button", { name: "Try again" }).click()
    await expect(rows).toHaveCount(3)
    await expect(failed).toHaveCount(0)
    await expect(list.getByRole("button", { name: "Show more" })).toHaveCount(0)
  })

  test("on a desk the reading pane holds its head and rows while the list is read", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/repos\/northwind\/api\/pulls\?/, async (route) => {
      await held
      await route.fallback()
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const pane = page.locator("[data-slot=github-detail-pane]")
    const head = pane.locator("[data-slot=pane-header]")
    await expect(head).toBeVisible()
    await expect(pane.locator("[data-slot=loading-rows]")).toBeVisible()
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    const before = await head.boundingBox()
    const listHead = await page
      .getByRole("region", { name: "Pull requests", exact: true })
      .locator("[data-slot=pane-header]")
      .boundingBox()
    expect(before!.height).toBe(listHead!.height)
    release()
    await expect(pane.getByRole("heading", { name: "#42 Send invoices as PDF" })).toBeVisible()
    expect(await head.boundingBox()).toEqual(before)
  })

  test("on a phone one pane at a time: a row opens the request, its back arrow returns", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(list.locator("[data-slot=github-list-row]")).toHaveCount(2)
    await expect(pane).toBeHidden()
    // Nothing is read beside a list that has no side.
    await expect(list.locator("[aria-current=true]")).toHaveCount(0)

    await list.getByRole("button", { name: /^Pull request [a-z ]+ #42 / }).click()
    await expect(page).toHaveURL(/pull=42$/)
    await expect(list).toBeHidden()
    await expect(pane.getByText("Invoices go out as")).toBeVisible()
    // Merge stays a word on the head; Close moves to the ⋯.
    await expect(pane.getByRole("button", { name: "Merge", exact: true })).toBeVisible()
    await expect(pane.getByRole("button", { name: "Close", exact: true })).toHaveCount(0)
    await pane.getByRole("button", { name: "More for #42" }).click()
    await expect(page.getByRole("menuitem", { name: "Close" })).toBeVisible()
    await page.keyboard.press("Escape")
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(sideways).toBe(false)

    await pane.getByRole("button", { name: "Back to the pull requests" }).click()
    await expect(page).toHaveURL(/tab=pulls$/)
    await expect(list).toBeVisible()
    await expect(pane).toBeHidden()

    // An address to one opens it, and its back arrow lands on the list.
    await page.goto(`${API}&tab=issues&issue=51`)
    const issues = page.getByRole("region", { name: "Issues", exact: true })
    await expect(pane.getByText("for a GBP refund")).toBeVisible()
    await expect(issues).toBeHidden()
    await pane.getByRole("button", { name: "Back to the issues" }).click()
    await expect(page).toHaveURL(/tab=issues$/)
    await expect(issues).toBeVisible()

    // A selection made from the list is also one browser Back away.
    const issue = issues.getByRole("button", { name: /^Issue [a-z ]+ #51 / })
    await issue.click()
    await expect(pane.getByText("for a GBP refund")).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/tab=issues$/)
    await expect(pane).toBeHidden()
    await expect(issue).toBeFocused()
  })

  test("the back arrow lands on the list after rows were pressed one after another on a desk", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    await list.getByRole("button", { name: /^Pull request [a-z ]+ #41 / }).click()
    await expect(page).toHaveURL(/pull=41$/)
    await list.getByRole("button", { name: /^Pull request [a-z ]+ #42 / }).click()
    await expect(page).toHaveURL(/pull=42$/)
    // The window narrows to one pane: the arrow goes to the list, not back to
    // #41. A tool runs edge to edge below a desk, so an upright tablet's 720
    // still holds both.
    await page.setViewportSize({ width: 680, height: 1180 })
    const pane = page.locator("[data-slot=github-detail-pane]")
    await pane.getByRole("button", { name: "Back to the pull requests" }).click()
    await expect(page).toHaveURL(/tab=pulls$/)
    await expect(list).toBeVisible()
    await expect(pane).toBeHidden()
  })

  test("the keyboard walks the rows, and on a phone follows the pane that is shown", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${API}&tab=pulls`)
    const list = page.getByRole("region", { name: "Pull requests", exact: true })
    const row = (n: number) =>
      list.getByRole("button", { name: new RegExp(`^Pull request [a-z ]+ #${n} `) })
    await row(42).focus()
    await page.keyboard.press("ArrowDown")
    await expect(row(41)).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(row(41)).toBeFocused()
    await page.keyboard.press("Home")
    await expect(row(42)).toBeFocused()
    await page.keyboard.press("End")
    await expect(row(41)).toBeFocused()
    await page.keyboard.press("ArrowUp")
    await expect(row(42)).toBeFocused()

    // On a phone the row pressed goes with its list: the keyboard goes to
    // the back arrow of what opened, and back to the row from there.
    await page.setViewportSize({ width: 390, height: 844 })
    await row(42).focus()
    await page.keyboard.press("Enter")
    const pane = page.locator("[data-slot=github-detail-pane]")
    const back = pane.getByRole("button", { name: "Back to the pull requests" })
    await expect(back).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/tab=pulls$/)
    await expect(row(42)).toBeFocused()
  })

  test("issues switched off say so, with the way to Settings", async ({ page }) => {
    await mockGitHubRepo(page, { issuesOff: true })
    await page.goto(`${API}&tab=issues`)
    await expect(page.getByText("Issues are switched off")).toBeVisible()
    await expect(page.getByRole("region", { name: "Issues", exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(page).toHaveURL(/tab=settings$/)
  })

  test("issues switched off send only someone who may change the settings to them", async ({
    page,
  }) => {
    await mockGitHubRepo(page, { issuesOff: true })
    await page.goto("/github/acme-labs/design-system?account=1&tab=issues")
    await expect(page.getByText("Issues are switched off")).toBeVisible()
    await expect(page.getByText("acme-labs/design-system takes no issues.")).toBeVisible()
    await expect(page.getByText(/Switch them on/)).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0)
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
    await page.locator("[data-branch='feature/invoices']").hover()
    await page.getByRole("button", { name: "More for feature/invoices" }).click()
    const remove = page.getByRole("menuitem", { name: "Delete" })
    await expect(remove).toHaveAttribute("aria-disabled", "true")
    await expect(remove).toHaveAttribute(
      "aria-description",
      /Your role on acme-labs\/design-system/,
    )
    await page.keyboard.press("Escape")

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

  test("a read-only role sees Merge, Close and an issue's Close held with their reasons", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/github/acme-labs/design-system?account=1&tab=pulls&pull=42")
    const pane = page.locator("[data-slot=github-detail-pane]")
    await expect(pane.getByText("Invoices go out as")).toBeVisible()
    await expect(pane.locator("[data-slot=blocked]").filter({ hasText: "Merge" })).toHaveAttribute(
      "aria-label",
      /Your role on acme-labs\/design-system is read; this needs write/,
    )
    await expect(pane.getByRole("button", { name: "Merge", exact: true })).toBeDisabled()
    await expect(pane.locator("[data-slot=blocked]").filter({ hasText: "Close" })).toHaveAttribute(
      "aria-label",
      /this needs triage/,
    )

    await page.goto("/github/acme-labs/design-system?account=1&tab=issues&issue=51")
    await expect(pane.getByText("for a GBP refund")).toBeVisible()
    await expect(pane.locator("[data-slot=blocked]").filter({ hasText: "Close" })).toHaveAttribute(
      "aria-label",
      /this needs triage/,
    )
    await expect(pane.getByRole("button", { name: "Close", exact: true })).toBeDisabled()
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
    await expect(remove).toHaveAttribute("aria-description", /not granted Administration/)
    await remove.hover()
    await expect(page.getByRole("tooltip")).toContainText("not granted Administration")
    await remove.click({ force: true })
    await expect(page.getByRole("dialog")).toHaveCount(0)
  })
})

test.describe("settings and the danger zone", () => {
  test("a save sends only the changed field", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    const settings = page.getByRole("tab", { name: /^Settings/ })
    await form.getByLabel("Description").fill("Orders, billing and refunds")
    await form.getByRole("switch", { name: "Wiki" }).click()
    await expect(page.getByText("2 unsaved changes")).toBeVisible()
    await expect(settings).toContainText("Unsaved")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect
      .poll(() => mock.calls.find((c) => c.method === "PATCH")?.body)
      .toEqual({
        description: "Orders, billing and refunds",
        hasWiki: true,
      })
    // Saved, nothing waits: the view's mark goes with the bar.
    await expect(page.getByText("2 unsaved changes")).toHaveCount(0)
    await expect(settings).not.toContainText("Unsaved")
  })

  test("a refused save keeps the edit, says GitHub's words, and marks only its section", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.route("**/repos/northwind/api", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({
            status: 422,
            json: {
              error: {
                code: "github_validation",
                message: "name already exists on this account",
              },
            },
          })
        : route.fallback(),
    )
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    await form.getByLabel("Name").fill("storefront")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    // Told where the reader is, not only at the form's foot.
    const toast = page.locator("[data-sonner-toast]")
    await expect(toast).toContainText("GitHub did not save the settings")
    await expect(toast).toContainText(/name already exists on this account/i)
    await expect(form.getByLabel("Name")).toHaveValue("storefront")
    await expect(page.getByText("1 unsaved change")).toBeVisible()
    const heads = form.locator("[data-slot=panel-header]")
    await expect(heads.filter({ hasText: "General" })).toContainText("Not saved")
    await expect(heads.filter({ hasText: "Features" })).not.toContainText("Not saved")
    // An edit made after the refusal was never sent, so it waits rather than failed.
    await form.getByRole("switch", { name: "Wiki" }).click()
    await expect(heads.filter({ hasText: "Features" })).toContainText("Unsaved changes")
    await expect(heads.filter({ hasText: "Features" })).not.toContainText("Not saved")
    await expect(heads.filter({ hasText: "General" })).toContainText("Not saved")
  })

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`a refused save's words leave Save clear to press again at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await mockGitHubRepo(page)
      let refused = 0
      await page.route("**/repos/northwind/api", (route) => {
        if (route.request().method() !== "PATCH") return route.fallback()
        refused++
        return route.fulfill({
          status: 422,
          json: {
            error: { code: "github_validation", message: "name already exists on this account" },
          },
        })
      })
      await page.goto(`${API}&tab=settings`)
      await page
        .getByRole("form", { name: "Repository settings" })
        .getByLabel("Name")
        .fill("storefront")
      const save = page.getByRole("button", { name: "Save", exact: true })
      // A browser can centre the focused control before pressing it. A switch's
      // hidden checkbox used to give the shell itself room to scroll Save away.
      await expect(save).toBeVisible()
      await risen(page)
      await save.evaluate((button) => button.scrollIntoView({ block: "center" }))
      expect(await page.getByRole("main").evaluate((main) => main.scrollTop)).toBe(0)
      await save.click()
      const toast = page.locator("[data-sonner-toast]")
      await expect(toast).toContainText("GitHub did not save the settings")
      await expect(toast).toHaveAttribute("data-mounted", "true")
      // Read where both rest, after the toast's slide and the bar's rise.
      await risen(page)
      await toast.evaluate((el) =>
        Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      )
      const [words, button] = [await toast.boundingBox(), await save.boundingBox()]
      expect(words && button).toBeTruthy()
      // The toast stands above the bar, whole on the screen, and covers none of Save.
      expect(words!.y + words!.height).toBeLessThanOrEqual(button!.y)
      expect(words!.y).toBeGreaterThanOrEqual(0)
      expect(
        await save.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return el.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          )
        }),
      ).toBe(true)
      // And Save is pressed again without dismissing anything first.
      await save.click({ timeout: 10_000 })
      await expect.poll(() => refused).toBe(2)
    })
  }

  test("a toast standing on the save bar moves down with it when the bar goes, not at a jump", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockGitHubRepo(page)
    await page.route("**/repos/northwind/api", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({
            status: 422,
            json: {
              error: { code: "github_validation", message: "name already exists on this account" },
            },
          })
        : route.fallback(),
    )
    await page.goto(`${API}&tab=settings`)
    await page
      .getByRole("form", { name: "Repository settings" })
      .getByLabel("Name")
      .fill("storefront")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    // A failure stays up, so it is still there when the bar goes.
    const toast = page.locator("[data-sonner-toast]")
    await expect(toast).toContainText("GitHub did not save the settings")
    await expect(toast).toHaveAttribute("data-mounted", "true")
    await risen(page)
    const rested = () =>
      toast.evaluate((el) =>
        Promise.allSettled(
          el
            .closest("[data-sonner-toaster]")!
            .getAnimations({ subtree: true })
            .map((a) => a.finished),
        ),
      )
    await rested()
    const before = (await toast.boundingBox())!
    // Read the toast in the moment the stack's top drops: the first frame
    // drawn after it is still where it stood, sliding rather than jumped.
    const moment = page.evaluate(
      () =>
        new Promise<{ bottom: number; sliding: boolean }>((resolve) => {
          const root = document.documentElement
          const watch = new MutationObserver(() => {
            if (getComputedStyle(root).getPropertyValue("--bottom-stack").trim() !== "0px") return
            watch.disconnect()
            const toaster = document.querySelector("[data-sonner-toaster]")!
            // Asking for the animations settles the style the drop started.
            const sliding = toaster
              .getAnimations()
              .some((a) => a instanceof CSSTransition && a.transitionProperty === "bottom")
            const box = document.querySelector("[data-sonner-toast]")!.getBoundingClientRect()
            resolve({ bottom: box.bottom, sliding })
          })
          watch.observe(root, { attributes: true, attributeFilter: ["style"] })
        }),
    )
    await page.getByRole("button", { name: "Discard", exact: true }).click()
    const { bottom, sliding } = await moment
    expect(sliding).toBe(true)
    expect(Math.abs(bottom - (before.y + before.height))).toBeLessThan(1)
    // And it comes to rest at sonner's own corner, the bar gone.
    await rested()
    const after = (await toast.boundingBox())!
    expect(after.y + after.height).toBeCloseTo(900 - 24, 0)
  })

  test("on a phone with a home indicator a toast stands above the tab bar", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    await page.setViewportSize({ width: 390, height: 844 })
    // An iPhone's: the page runs under it (viewport-fit=cover), and the inset says how far.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } })
    await mockGitHubRepo(page)
    await page.route("**/repos/northwind/api", (route) =>
      route.request().method() === "PATCH"
        ? apiError(route, 422, "github_validation", "name already exists on this account")
        : route.fallback(),
    )
    await page.goto(`${API}&tab=settings`)
    await page
      .getByRole("form", { name: "Repository settings" })
      .getByLabel("Name")
      .fill("storefront")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    const toast = page.locator("[data-sonner-toast]")
    await expect(toast).toContainText("GitHub did not save the settings")
    // Over the product's tabs it keeps the gap everything in the stack does.
    await page.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(page.getByText("1 unsaved change")).toHaveCount(0)
    await toast.evaluate((el) =>
      Promise.allSettled(
        el
          .closest("[data-sonner-toaster]")!
          .getAnimations({ subtree: true })
          .map((a) => a.finished),
      ),
    )
    const box = (await toast.boundingBox())!
    const tabs = (await tabBar(page).boundingBox())!
    expect(844 - (tabs.y + tabs.height)).toBeCloseTo(34, 0)
    expect(tabs.y - (box.y + box.height)).toBeCloseTo(12, 0)
  })

  test("an edit left for another view is kept, and the Settings view says it waits", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    const settings = page.getByRole("tab", { name: /^Settings/ })
    await expect(settings).not.toContainText("Unsaved")
    await form.getByLabel("Description").fill("Orders, billing and refunds")
    await page.getByRole("tab", { name: "Access" }).click()
    await expect(page.getByRole("region", { name: "You" })).toBeVisible()
    await expect(settings).toContainText("Unsaved")
    await expect(page.getByText("1 unsaved change")).toBeVisible()
    await settings.click()
    await expect(form.getByLabel("Description")).toHaveValue("Orders, billing and refunds")
    await page.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(settings).not.toContainText("Unsaved")
  })

  test("on a phone the column fits and the save bar stands over the foot", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${API}&tab=settings`)
    const form = page.getByRole("form", { name: "Repository settings" })
    await form.getByLabel("Description").fill("Orders and refunds")
    const save = page.getByRole("button", { name: "Save", exact: true })
    await expect(save).toBeInViewport()
    // The bar rises into place: where it comes to rest is what counts.
    await expect
      .poll(async () => {
        const box = (await save.boundingBox())!
        return (await tabBar(page).boundingBox())!.y - (box.y + box.height)
      })
      .toBeGreaterThan(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0)
    // The danger zone is still reached past the bar.
    const remove = page.getByRole("button", { name: "Delete", exact: true })
    await remove.scrollIntoViewIfNeeded()
    await expect(remove).toBeInViewport()
  })

  test("a rename lands on the new address, its checkout here with it", async ({ page }) => {
    const mock = await mockGitHubRepo(page)
    await page.goto(`${API}&tab=settings`)
    // Local Git has listed the checkout before the save.
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toBeVisible()
    const form = page.getByRole("form", { name: "Repository settings" })
    await form.getByLabel("Name").fill("api-v2")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page).toHaveURL(/\/github\/northwind\/api-v2\?account=1&tab=settings$/)
    expect(mock.calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "api-v2" })
    await expect(page.locator("[data-slot=github-repo-identity]")).toContainText("api-v2")
    // Its remote keeps its form, only the name changing, so the page still finds it here;
    // the address it was read at goes too, so a remote set otherwise meanwhile is left alone.
    expect(mock.remotes).toEqual([
      {
        path: "/srv/northwind-api",
        body: {
          name: "origin",
          url: "git@github.com:northwind/api-v2.git",
          from: "git@github.com:northwind/api.git",
        },
      },
    ])
    await expect(page.getByText("1 checkout now fetches from northwind/api-v2.")).toBeVisible()
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
  })

  test("a rename changes each repository here once, and names the checkouts it could not", async ({
    page,
  }) => {
    const checkout = (path: string, remote: string, extra: object = {}) => ({
      ...localRepos[0],
      path,
      name: path.split("/").pop()!,
      remote,
      ...extra,
    })
    const mock = await mockGitHubRepo(page, {
      checkouts: [
        checkout("/srv/northwind-api", "https://github.com/Northwind/api.git"),
        // A worktree shares its main checkout's remote: one change moves both.
        checkout("/srv/.worktrees/api-fix", "https://github.com/Northwind/api.git", {
          worktree: true,
          main: "/srv/northwind-api",
        }),
        // Local Git hides this one's credentials, so it cannot be written back.
        checkout("/srv/api-token", "https://***@github.com/northwind/api.git"),
        checkout("/srv/api-locked", "git@github.com:northwind/api"),
        localRepos[2],
      ],
      remoteRefused: ["/srv/api-locked"],
    })
    await page.goto(`${API}&tab=settings`)
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toBeVisible()
    await page.getByRole("form", { name: "Repository settings" }).getByLabel("Name").fill("api-v2")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page).toHaveURL(/\/github\/northwind\/api-v2\?account=1&tab=settings$/)
    expect(mock.remotes.map((r) => [r.path, r.body.url, r.body.from]).sort()).toEqual([
      ["/srv/api-locked", "git@github.com:northwind/api-v2", "git@github.com:northwind/api"],
      [
        "/srv/northwind-api",
        "https://github.com/Northwind/api-v2.git",
        "https://github.com/Northwind/api.git",
      ],
    ])
    await expect(
      page.getByText(
        "2 checkouts now fetch from northwind/api-v2; /srv/api-locked and /srv/api-token still fetch from northwind/api, which GitHub sends on.",
      ),
    ).toBeVisible()
    // The two moved are this repository's checkouts again, the main one first.
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fnorthwind-api",
    )
  })

  test("a reader who leaves while a rename moves the checkouts here is not brought back", async ({
    page,
  }) => {
    let answer = () => {}
    const mock = await mockGitHubRepo(page, {
      remoteHeld: new Promise<void>((done) => (answer = done)),
    })
    // Where the page is taken, not what the list it lands on prefetches for its links.
    const asked: string[] = []
    page.on("request", (request) => {
      const headers = Object.keys(request.headers())
      if (!headers.some((name) => name.startsWith("next-router-") && name.includes("prefetch")))
        asked.push(new URL(request.url()).pathname)
    })
    await page.goto(`${API}&tab=settings`)
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toBeVisible()
    await page.getByRole("form", { name: "Repository settings" }).getByLabel("Name").fill("api-v2")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    // The rename has landed and the checkout's change waits; the reader goes back to the list.
    await expect.poll(() => mock.remotes.length).toBe(1)
    await expect(page.getByText("Saving 1 change…", { exact: true })).toBeVisible()
    await page.getByRole("main").getByRole("link", { name: "GitHub", exact: true }).click()
    await expect(page).toHaveURL(/\/github\?account=1$/)
    answer()
    await expect(page.getByText("1 checkout now fetches from northwind/api-v2.")).toBeVisible()
    // The save's end takes nobody to the renamed repository.
    await expect(page.waitForURL(/northwind\/api-v2/, { timeout: 1500 })).rejects.toThrow()
    expect(asked.filter((path) => path.startsWith("/github/northwind/api-v2"))).toEqual([])
  })

  test("a rename that waits on its checkouts lands on the view shown by then", async ({ page }) => {
    let answer = () => {}
    const mock = await mockGitHubRepo(page, {
      remoteHeld: new Promise<void>((done) => (answer = done)),
    })
    await page.goto(`${API}&tab=settings`)
    await expect(page.getByRole("link", { name: "Open in Local Git" })).toBeVisible()
    await page.getByRole("form", { name: "Repository settings" }).getByLabel("Name").fill("api-v2")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => mock.remotes.length).toBe(1)
    await page.getByRole("tab", { name: "Overview" }).click()
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    answer()
    // The Overview the reader went to, at the new address, not Settings again.
    await expect(page).toHaveURL(/\/github\/northwind\/api-v2\?account=1$/)
    await expect(page.locator("[data-slot=github-repo-identity]")).toContainText("api-v2")
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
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

  test("an archived repository's or a fork's visibility is held with the reason", async ({
    page,
  }) => {
    await mockGitHubRepo(page, { patch: { "northwind/api": { archived: true } } })
    await page.goto(`${API}&tab=settings`)
    // The form is held with the archive's one sentence, the one Access gives.
    await expect(page.getByRole("form", { name: "Repository settings" })).toContainText(
      "northwind/api is archived, so it is read-only until it is unarchived.",
    )
    const danger = page.locator("[data-slot=danger-row]").filter({ hasText: "Make public" })
    await expect(danger).toContainText("is archived, so it is read-only until it is unarchived")
    await expect(page.getByRole("button", { name: "Make public" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeVisible()

    await page.goto("/github/mira-dev/site?account=1&tab=settings")
    const fork = page.locator("[data-slot=danger-row]").filter({ hasText: "Make private" })
    await expect(fork).toContainText("fork's visibility")
    await expect(page.getByRole("button", { name: "Make private" })).toHaveCount(0)
    // The identity line's menu holds it with the same reason.
    await page.getByRole("button", { name: "More actions for mira-dev/site" }).click()
    await expect(page.getByRole("menuitem", { name: "Make private" })).toHaveAttribute(
      "aria-description",
      /fork's visibility/,
    )
  })

  test("a session Just Hub opened is not offered the delete it would be refused", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.route("**/api/v1/account/sessions", (route) =>
      route.fulfill({ json: [{ id: "s1", current: true, authMethod: "hub" }] }),
    )
    await page.goto(`${API}&tab=settings`)
    // Delete is the danger zone's last row.
    const row = page.locator("[data-slot=danger-row]").last()
    await expect(row).toContainText("Just Hub")
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0)
    // Access says the same rather than "You can do everything here."
    await page.getByRole("tab", { name: "Access" }).click()
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-access-allowed]")).not.toContainText("delete")
    await expect(you.locator("[data-slot=github-abilities] [data-ability=delete]")).toContainText(
      "Just Hub",
    )
  })

  test("in a session Just Hub opened, Access holds Delete from its first drawing", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.route("**/api/v1/account/sessions", (route) =>
      route.fulfill({ json: [{ id: "s1", current: true, authMethod: "hub" }] }),
    )
    // GitHub answers for the repository later than this server for its sessions.
    await page.route("**/repos/northwind/api", async (route) => {
      if (route.request().method() === "GET") await new Promise((done) => setTimeout(done, 800))
      await route.fallback()
    })
    // Every sentence Access draws, from the first.
    await page.addInitScript(() => {
      const drawn: string[] = []
      Object.assign(window, { drawn })
      new MutationObserver(() => {
        const line = document.querySelector("[data-slot=github-access-allowed]")?.textContent
        if (line && drawn.at(-1) !== line) drawn.push(line)
      }).observe(document, { subtree: true, childList: true, characterData: true })
    })
    await page.goto(`${API}&tab=access`)
    const you = page.getByRole("region", { name: "You" })
    await expect(you.locator("[data-slot=github-abilities] [data-ability=delete]")).toContainText(
      "Just Hub",
    )
    const drawn = await page.evaluate(() => (window as unknown as { drawn: string[] }).drawn)
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn).not.toContain("You can do everything here.")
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

for (const reducedMotion of ["reduce", "no-preference"] as const) {
  test(
    "owner, repository and list keep their positions through a delayed read · " + reducedMotion,
    async ({ page }) => {
      await mockGitHubRepo(page)
      await page.emulateMedia({ reducedMotion })
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(/\/repos\/northwind\/api(\?|$)/, async (route) => {
        await held
        return route.fallback()
      })
      await page.goto(API + "&tab=pulls&pull=42")
      const before = page.locator("[data-slot=github-repo-identity-waiting]")
      const name = before.locator('[title="northwind/api"]')
      await expect(name).toBeVisible()
      await risen(page)
      const box = (await name.boundingBox())!
      const identity = (await before.boundingBox())!
      const stable = await watchGitPane(page, "[data-slot=github-list-pane]")
      release()
      await stable()
      const after = page.locator("[data-slot=github-repo-identity]")
      await expect(after).toContainText("private")
      await risen(page)
      const next = (await after.locator('[title="northwind/api"]').boundingBox())!
      expect(Math.abs(box.x - next.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.y - next.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(identity.height - (await after.boundingBox())!.height)).toBeLessThanOrEqual(1)
    },
  )
}

test.describe("GitHub repository links on touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  for (const width of [320, 390]) {
    test(`run titles and controls keep separate targets at ${width} with 200% text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 844 })
      await mockGitHubRepo(page)
      await page.goto(`${API}&tab=actions`)
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      const runs = page.locator("[data-slot=github-runs]")
      const row = runs.getByRole("listitem").first()
      const link = row.getByRole("link", {
        name: "Bill annual plans on the renewal date",
        exact: true,
      })
      const cancel = row.getByRole("button", { name: "Cancel run 103" })
      await link.tap({ trial: true })
      await expectPressBox(link)
      await cancel.tap({ trial: true })
      await expectPressBox(cancel)
      await oneHeight(runs.getByRole("listitem"))
      expect(await runs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    })
  }

  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
  ]) {
    test(`repository switches keep the outer edge of their press box at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await mockGitHubRepo(page)
      await page.goto(API + "&tab=settings")

      const title = "Require sign-off on web commits"
      const toggle = page.getByRole("switch", { name: title })
      await toggle.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(toggle)
      const label = page.getByText(title, { exact: true })
      expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

      // The tab panel used to clip the part of the switch outside the text column.
      const before = await toggle.isChecked()
      const box = (await toggle.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2 + 21, box.y + box.height / 2)
      await expect(toggle).toBeChecked({ checked: !before })
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible()
      await expect(page.getByRole("dialog")).toHaveCount(0)
    })
  }

  test("the checkout, grant and run links keep their own touch targets", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(API)
    await expectPressBox(page.getByRole("link", { name: "All commits" }))
    const pulls = page.getByRole("link", { name: "All pulls" })
    await pulls.scrollIntoViewIfNeeded()
    await expectPressBox(pulls)
    const checkout = page.getByRole("link", { name: "/srv/northwind-api" })
    await checkout.tap({ trial: true })
    await expectPressBox(checkout)
    for (const [url, name] of [
      [`${API}&tab=access`, "Change what the App reaches on GitHub"],
      [`${API}&tab=actions`, "Bill annual plans on the renewal date"],
    ]) {
      await page.goto(url)
      const link = page.getByRole("link", { name }).first()
      await link.tap({ trial: true })
      await expectPressBox(link)
    }
  })
})

test.describe("GitHub issue and pull headings on touch", () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const [tab, kind, number, title, verb] of [
    ["pulls", "pull", 42, "Send invoices as PDF", "Merge"],
    ["issues", "issue", 51, "Refunds show the wrong currency", "Close"],
  ] as const) {
    test(
      "the " + kind + " keeps its number, title and author clear of the action",
      async ({ page }) => {
        await mockGitHubRepo(page)
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(API + "&tab=" + tab + "&state=open&" + kind + "=" + number)
        const pane = page.locator("[data-slot=github-detail-pane]")
        const heading = pane.getByRole("heading", { name: "#" + number + " " + title })
        const primary = pane.getByRole("button", { name: verb, exact: true })
        await expect(heading).toBeVisible()
        await expect(
          page
            .locator("[data-slot=github-repo-identity] [data-slot=identity-facts]")
            .getByText("northwind", { exact: true }),
        ).toBeVisible()
        const facts = pane.locator("[data-slot=github-" + kind + "-facts]")
        await expect(facts).toContainText("sam-k")
        await expect(facts).toContainText(kind === "issue" ? "bug" : "feature/invoices into main")
        for (const width of [390, 320]) {
          await page.setViewportSize({ width, height: 780 })
          await risen(page)
          const h = (await heading.boundingBox())!
          expect(h.y + h.height).toBeLessThanOrEqual((await primary.boundingBox())!.y + 1)
          expect(
            await heading.evaluate(
              (el) =>
                el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
            ),
          ).toBe(true)
          await expectPressBox(primary)
          await expectPressBox(pane.getByRole("button", { name: "More for #" + number }))
          await expectPressBox(pane.getByRole("button", { name: /^Back to the / }))
        }
        await primary.tap()
        if (kind === "issue") {
          await expect(page.getByRole("menu")).toContainText("Close #51")
          await page.keyboard.press("Escape")
        } else {
          await expect(page.getByRole("dialog", { name: "Merge #42" })).toContainText(
            "northwind/api",
          )
          await page.getByRole("button", { name: "Cancel", exact: true }).tap()
        }
        await pane.getByRole("button", { name: /^Back to the / }).tap()
        await expect(page.locator("[data-slot=github-list-pane]")).toBeVisible()
        await expect(page).toHaveURL(new RegExp("tab=" + tab + "&state=open$"))
      },
    )
  }
})

test("a settled pull retargeted at the same commit needs a new review after the server refuses it", async ({
  page,
}) => {
  await mockGitHubRepo(page)
  let base = "release"
  const submissions: unknown[] = []
  await page.route(/\/repos\/northwind\/api\/pulls\/42(\?|$)/, (route) => {
    const pull = pullDetail(42)!
    return json(route, { ...pull, base: { ...pull.base, ref: base }, mergeable: true })
  })
  await page.route("**/repos/northwind/api/pulls/42/merge", (route) => {
    submissions.push(route.request().postDataJSON())
    return apiError(route, 409, "pull_request_changed", "Review the new base.")
  })
  await page.goto(API + "&tab=pulls&pull=42")
  const pane = page.locator("[data-slot=github-detail-pane]")
  const open = pane.getByRole("button", { name: "Merge", exact: true })
  await open.click()
  const dialog = page.getByRole("dialog", { name: "Merge #42" })
  await expect(dialog).toContainText("into release")
  base = "main"
  const confirm = dialog.getByRole("button", { name: "Merge", exact: true })
  await confirm.click()
  await expect(dialog).toContainText("This request changed")
  await expect(confirm).toBeDisabled()
  await expect(dialog).toContainText("into release")
  await expect(dialog).toContainText(HEAD_SHA)
  expect(submissions).toEqual([
    { method: "squash", repository: "northwind/api", base: "release", sha: HEAD_SHA },
  ])
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(pane.locator("[data-slot=github-pull-facts]")).toContainText("into main")
  await open.click()
  await expect(dialog).toContainText("into main")
  await expect(confirm).toBeEnabled()
})

test("a late push cannot silently retarget a merge on the first row", async ({ page }) => {
  const mock = await mockGitHubRepo(page)
  let reads = 0
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/repos\/northwind\/api\/pulls\/42(\?|$)/, async (route) => {
    const pull = pullDetail(42)!
    if (++reads === 1) return json(route, { ...pull, mergeable: null })
    await wait
    return json(route, { ...pull, head: { ...pull.head, sha: "b".repeat(40) }, mergeable: true })
  })
  await page.goto(API + "&tab=pulls")
  const pane = page.locator("[data-slot=github-detail-pane]")
  await pane.getByRole("button", { name: "Merge", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #42" })
  await expect(dialog).toContainText(HEAD_SHA)
  await expect(page).toHaveURL(/tab=pulls&pull=42$/)
  release()
  await expect(dialog).toContainText("This request changed", { timeout: 20000 })
  await expect(dialog).toContainText(HEAD_SHA)
  await expect(dialog.getByRole("button", { name: "Merge", exact: true })).toBeDisabled()
  expect(mock.calls.some((c) => c.path.endsWith("/merge"))).toBe(false)
})

test("the phone header distinguishes repositories called api under two owners", async ({
  page,
}) => {
  await mockGitHubRepo(page, {
    patch: {
      "acme-labs/design-system": {
        name: "api",
        fullName: "acme-labs/api",
        htmlUrl: "https://github.com/acme-labs/api",
      },
    },
  })
  await page.setViewportSize({ width: 320, height: 740 })
  for (const owner of ["northwind", "acme-labs"]) {
    await page.goto("/github/" + owner + "/api?account=1")
    const identity = page.getByRole("region", { name: "About " + owner + "/api" })
    const visibleOwner = identity
      .locator("[data-slot=identity-facts]")
      .getByText(owner, { exact: true })
    await expect(visibleOwner).toBeVisible()
    await expect(visibleOwner).toBeInViewport()
    await expect(identity.getByText("api", { exact: true })).toBeVisible()
    await expect(
      identity.getByRole("button", { name: "More actions for " + owner + "/api" }),
    ).toBeVisible()
    expect(await identity.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  }
})
