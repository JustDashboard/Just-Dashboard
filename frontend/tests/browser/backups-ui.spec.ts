import { expect, test, type Page } from "@playwright/test"
import { risen } from "./risen"
import { jobs, mockWorkbench, pickName, run, serveRuns } from "./workbench-fixture"

/**
 * The Backups page: an identity line of how the jobs stand, each job a card
 * drawn as what it covers with its last runs as a strip, and every thing on
 * the server a lit card under a meter of how much of it is covered. The
 * wiring picture that stood between the line and the jobs was taken out on
 * 11 Dec 2026, and making or editing a job is a page of its own
 * (`/backups/new`, `/backups/[job]/edit`; their own tests are in
 * backups-new.spec.ts). A job opens on its identity, recent runs
 * and the selected run’s output, with sources and storage below.
 */

test.beforeEach(async ({ page }) => {
  await mockWorkbench(page)
})

const jobCards = (page: Page) =>
  page.locator("[data-slot=choice-list]").first().locator("[data-slot=choice-row]")
const picture = (page: Page, name: string) => page.getByRole("group", { name })
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const moreActions = (page: Page) =>
  page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: /^More actions for/ })
    .click()
/** The step's foot, where Continue, Back and Create are. */
const foot = (page: Page) => page.locator("[data-slot=flow-actions]")
const next = (page: Page) => foot(page).getByRole("button", { name: "Continue", exact: true })
/** Continue, then the next question: a second press before it lands asks the same step again. */
async function onward(page: Page) {
  const asked = await page.getByRole("heading", { level: 1 }).textContent()
  await next(page).click()
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(asked ?? "")
}
/** A thing on the server, as a card of the new backup's first step. */
const pick = (page: Page, name: string) =>
  page.locator("[data-slot=flow-panel]").getByRole("button", { name: pickName(name) })

test("the page opens on its jobs, not on four figures", async ({ page }) => {
  await page.goto("/backups")
  await expect(page.getByRole("heading", { name: "Backups" })).toBeAttached()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(jobCards(page).first()).toContainText("Databases nightly")
  await expect(jobCards(page).first()).toContainText("failed")
  await expect(page.getByRole("region", { name: "Attention", exact: true })).toHaveCount(0)
  await expect(page.getByText(/things on this server have no backup/)).toHaveCount(0)
  // The totals the Stored tile carried are the identity line's now, and are
  // said there once.
  const identity = page.getByRole("region", { name: "About backups" })
  await expect(identity).toContainText("3 jobs")
  await expect(identity).toContainText("3.7 GB in 29 archives")
  await expect(identity).toContainText(/next backup \d+h/)
  await expect(page.getByText("3 jobs", { exact: false })).toHaveCount(1)
  await expect(page.getByText(/next backup/)).toHaveCount(1)
})

test("the identity line says how the jobs stand and carries the page's commands", async ({
  page,
}) => {
  await page.goto("/backups")
  const identity = page.getByRole("region", { name: "About backups" })
  await expect(identity).toHaveAttribute("data-layout", "project")
  // One job's last run failed and one is paused: the worst is said first.
  await expect(identity).toContainText("1 job failed")
  await expect(identity).toContainText("1 paused")
  // New backup is the one command, and a way to a page rather than a
  // dialog over this one; the Jobs title line keeps its count.
  const command = identity.getByRole("link", { name: "New backup", exact: true })
  await expect(command).toBeVisible()
  await expect(command).toHaveAttribute("href", "/backups/new")
  await expect(page.getByRole("link", { name: "New backup", exact: true })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "New backup", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0)
  // Import is the menu's.
  await identity.getByRole("button", { name: "Backup actions" }).click()
  await page.getByRole("menuitem", { name: "Import from a destination…" }).click()
  await expect(page).toHaveURL(/\/backups\/import$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Where are the backups?")
  await expect(page.locator("[data-slot=flow-header]")).toHaveCSS("width", "896px")
  await expect(page.locator("[data-slot=flow-panel]")).toHaveCSS("width", "896px")
  await page.goBack()
  await expect(page).toHaveURL(/\/backups$/)
  await command.click()
  await expect(page).toHaveURL(/\/backups\/new$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What do you want to back up?")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("the identity line stands where it will while the jobs are read", async ({ page }) => {
  let gate: Promise<void> = Promise.resolve()
  await page.route("**/api/v1/backups/", async (route) => {
    await gate
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(jobs) })
  })
  for (const width of [1280, 390]) {
    let release!: () => void
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/backups")
    const identity = page.getByRole("region", { name: "About backups" })
    await expect(identity).toBeVisible()
    await expect(identity).not.toContainText("3 jobs")
    await risen(page)
    const before = await identity.boundingBox()
    release()
    await expect(identity).toContainText("3 jobs")
    await expect(jobCards(page).first()).toBeVisible()
    await risen(page)
    expect(await identity.boundingBox(), `the line at ${width}`).toEqual(before)
  }
})

test("a read-only account is offered neither New backup nor Import", async ({ page }) => {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: { id: 2, username: "viewer", role: "viewer", totpEnabled: true },
      }),
    }),
  )
  await page.goto("/backups")
  const identity = page.getByRole("region", { name: "About backups" })
  await expect(identity).toContainText("3 jobs")
  await expect(page.getByRole("link", { name: "New backup", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New backup", exact: true })).toHaveCount(0)
  // A thing nothing covers is not a way to a backup a reader cannot make.
  await expect(page.getByText("Caddy configuration", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Back up Caddy configuration" })).toHaveCount(0)
  await expect(page.locator("[data-slot=coverage-verb]")).toHaveCount(0)
  await identity.getByRole("button", { name: "Backup actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Refresh" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Import/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  // A job's own verbs are the same question: nothing a reader cannot use.
  await expect(jobCards(page).first().getByRole("button", { name: "Run now" })).toHaveCount(0)
  await expect(jobCards(page).first().getByRole("button", { name: "Edit" })).toHaveCount(0)
})

/**
 * The wiring picture that opened the page until 11 Dec 2026 (what the server
 * has, wired through it to every destination) is gone: the operator had it
 * removed, because it took the top half of the page to say what the jobs and
 * the coverage under it say in words. Narrowing the coverage to a kind, which
 * its marks did, is the coverage list's own chips.
 */
test("the page draws no wiring picture, and the coverage narrows to a kind by its chips", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups")
  await expect(jobCards(page).first()).toContainText("Databases nightly")
  await expect(picture(page, "What this server has")).toHaveCount(0)
  await expect(picture(page, "Where the archives go")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Show .* in coverage$/ })).toHaveCount(0)
  await expect(page.locator("[data-slot^=wire-]")).toHaveCount(0)

  const coverage = page.locator("#coverage")
  await coverage.getByRole("button", { name: /^Everything\s*13$/ }).click()
  await coverage.getByRole("button", { name: /^Databases\s*3$/ }).click()
  await expect(coverage.getByRole("button", { name: /^Everything\s*13$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(coverage.getByRole("button", { name: /^Databases\s*3$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByRole("link", { name: "LOL: open Databases nightly" })).toHaveAttribute(
    "href",
    "/backups/2",
  )
  await expect(page.getByRole("link", { name: "Back up cache" })).toHaveAttribute(
    "href",
    "/backups/new?resource=database%3Acache",
  )
  await expect(page.getByText("trilium-data", { exact: true })).toHaveCount(0)
})

test("each job is its products, its outcome, its destination and its runs", async ({ page }) => {
  const history: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (/^\/api\/v1\/backups\/(runs\/recent|\d+\/runs)$/.test(path)) history.push(path)
  })
  await page.goto("/backups")
  const cards = jobCards(page)
  // Worst first: the failing job leads.
  await expect(cards.first()).toContainText("Databases nightly")
  await expect(cards.first()).toContainText("failed")
  await expect(cards.first().locator('img[src="/logos/backblaze.svg"]')).toBeVisible()
  await expect(cards.first().locator('img[src="/logos/postgresql.svg"]')).toBeAttached()
  await expect(cards.first().getByRole("img", { name: "Last 14 runs: 2 failed" })).toBeVisible()

  expect(history).toEqual(["/api/v1/backups/runs/recent"])
  const nginx = cards.filter({ hasText: "Nginx configuration" })
  await expect(nginx.locator('img[src="/logos/nginx.svg"]')).toBeVisible()
  await expect(nginx).toContainText("backed up")
  await expect(nginx).toContainText("/var/backups/just-dashboard")
  await expect(nginx).not.toContainText("in 7 archives")
  await expect(
    page.getByRole("link", { name: "Nginx configuration", exact: true }),
  ).toHaveAttribute("href", "/backups/1")
  await expect(
    cards.filter({ hasText: "n8n data" }).locator('img[src="/logos/aws.svg"]'),
  ).toBeVisible()
  await nginx.getByRole("link").click()
  await expect(page.locator("[data-slot=reading-line]")).toContainText("50.3 KB in 7 archives")
  await expect(page.getByText("Every day at 03:00")).toBeVisible()
})

for (const width of [390, 1024, 1280, 1440]) {
  test.describe(`job cards at ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390 })

    test("the destination and one timing fit beside the outcome", async ({ page }) => {
      await page.goto("/backups")
      const cards = jobCards(page)
      const nightly = cards.filter({ hasText: "Databases nightly" })
      const paused = cards.filter({ hasText: "n8n data" })
      await expect(nightly).toContainText("Backblaze B2 · operator-backups")
      await expect(nightly).toContainText(/failed \d+h/)
      await expect(nightly.getByRole("img", { name: "Last 14 runs: 2 failed" })).toBeVisible()
      await expect(paused).toContainText("every 6 hours at :00")
      await expect(paused).not.toContainText("next ")
      expect((await paused.innerText()).match(/\bpaused\b/gi)).toHaveLength(1)
      for (const job of [nightly, cards.filter({ hasText: "Nginx configuration" })]) {
        await expect(job).toContainText(/next \d+h( \d+m)? from now/)
        await expect(job).not.toContainText(/every day|in \d+ archives/i)
        expect((await job.innerText()).match(/\bnext\b/g)).toHaveLength(1)
      }
      await page.evaluate(() => document.fonts.ready)
      const clipped = await cards.evaluateAll((rows) =>
        rows.flatMap((row) =>
          [...row.querySelectorAll(".truncate, [data-slot=fact-line]")].flatMap((line) =>
            line.scrollWidth > line.clientWidth + 1 ? [line.textContent] : [],
          ),
        ),
      )
      expect(clipped).toEqual([])
      const more = paused.getByRole("button", { name: "More actions for n8n data" })
      if (width === 390) await more.tap()
      else await more.click()
      await expect(page.getByRole("menuitem", { name: "Resume schedule" })).toBeEnabled()
    })
  })
}

test("pausing a schedule still leaves its last failure visible", async ({ page }) => {
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({
      json: jobs.map((job) => (job.id === 2 ? { ...job, enabled: false } : job)),
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/backups")
  const nightly = jobCards(page).filter({ hasText: "Databases nightly" })
  await expect(nightly).toContainText(/failed \d+h/)
  await expect(nightly).toContainText("every day at 02:30")
  await expect(nightly).not.toContainText("next ")
  expect((await nightly.innerText()).match(/\bpaused\b/gi)).toHaveLength(1)
})

test("a job taking a backup is lit on its card and said on the identity line", async ({ page }) => {
  const running = jobs.map((job) =>
    job.id === 1 ? { ...job, lastRun: run(72, 1, 20_000, "running", 0) } : job,
  )
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(running) }),
  )
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups")
  await expect(page.getByRole("region", { name: "About backups" })).toContainText("Backing up now")
  const nginx = jobCards(page).filter({ hasText: "Nginx configuration" })
  await expect(nginx).toContainText("running now")
  await expect(nginx.getByRole("button", { name: "Run now" })).toBeDisabled()
})

test("the cover is read in words in the Coverage head, which holds still while it is read", async ({
  page,
}) => {
  // The default two dumps are both Postgres. Include Redis so the mark
  // changes from one fallback tile to two distinct products.
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({
      json: jobs.map((job) => (job.id === 2 ? { ...job, databaseDumps: [1, 2, 3] } : job)),
    }),
  )
  // The jobs and coverage head can be read before either enrichment lands.
  let gate: Promise<void> = Promise.resolve()
  await page.route(
    /\/api\/v1\/(backups\/resources|docker\/containers\/)(?:\?.*)?$/,
    async (route) => {
      await gate
      return route.fallback()
    },
  )
  for (const width of [1440, 390]) {
    let release!: () => void
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/backups")
    const head = page.locator("#coverage [data-slot=panel-header]")
    await expect(head).toBeAttached()
    await expect(jobCards(page).first()).toBeVisible({ timeout: 3000 })
    await expect(jobCards(page).first()).toContainText("Databases nightly")
    await expect(head).toBeVisible()
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    const before = await head.boundingBox()
    const card = jobCards(page).first()
    const title = card.getByRole("link", { name: "Databases nightly", exact: true })
    const titleBefore = (await title.boundingBox())!
    release()
    const count = head.locator("[data-slot=panel-count]")
    // No bar that grows (BarReading is retiring): the reading is the head's
    // count, with what only a paused job covers in the warning ink.
    await expect(count).toHaveText("1 of 13 current · 1 paused")
    await expect(count.locator(".text-warning")).toHaveText("· 1 paused")
    await expect(page.locator("#coverage [class*=meter-track]")).toHaveCount(0)
    await risen(page)
    expect(await head.boundingBox(), `the head at ${width}`).toEqual(before)
    await expect(card.locator('img[src="/logos/postgresql.svg"]')).toBeVisible()
    const redis = card.locator('img[src="/logos/redis.svg"]')
    await expect(redis).toBeVisible()
    const second = (await redis.boundingBox())!
    expect(second.x + second.width).toBeLessThan(titleBefore.x)
    expect((await title.boundingBox())!.x, `the job name at ${width}`).toBe(titleBefore.x)
  }
})

test("what the server has is drawn as its products, under a count of the cover", async ({
  page,
}) => {
  await page.goto("/backups")
  await expect(page.getByText("1 of 13 current", { exact: true })).toBeVisible()
  // Failed schedules need attention even with a previous dump.
  const coverage = page.locator("#coverage")
  await expect(coverage.getByRole("button", { name: /^Needs attention\s*12$/ })).toBeVisible()
  await expect(coverage.getByText("LOL", { exact: true })).toBeVisible()
  await expect(coverage.getByText("last run failed", { exact: true })).toHaveCount(2)
  await expect(coverage.getByText("Nginx configuration", { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: /^Everything\s*13$/ }).click()
  const row = (name: string) =>
    page.locator("li", { has: page.getByText(name, { exact: true }) }).last()
  await expect(row("LOL").locator('img[src="/logos/postgresql.svg"]')).toBeVisible()
  await expect(row("cache").locator('img[src="/logos/redis.svg"]')).toBeVisible()
  await expect(row("Caddy configuration").locator('img[src="/logos/caddy.svg"]')).toBeVisible()
  // A volume is the product of the container that keeps its data there, and
  // one mounted by a database container run from a bare id is its engine.
  await expect(row("trilium-data").locator('img[src="/logos/trilium.svg"]')).toBeVisible()
  await expect(row("LOL-data").locator('img[src="/logos/postgresql.svg"]')).toBeVisible()
  await expect(row("Just-Dashboard").locator('img[src="/logos/git.svg"]')).toBeVisible()
})

/** The arrow `ChoiceRow` draws at a card's end, by its glyph (Heroicons' 24px solid arrow). */
const ARROW = 'svg path[d^="M12.97 3.97"]'

test("no card on the page ends in an arrow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups")
  await expect(jobCards(page)).toHaveCount(3)
  await page
    .locator("#coverage")
    .getByRole("button", { name: /^Everything\s*13$/ })
    .click()
  const cards = page.locator("[data-slot=choice-row]")
  await expect(cards).toHaveCount(3 + 13)
  await expect(cards.locator(ARROW)).toHaveCount(0)
})

test("the sections come in the order a person asks about them", async ({ page }) => {
  const sealed = jobs.map((job) => ({ ...job, encrypt: job.targetKind !== "local" }))
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(sealed) }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/backups/key",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          exists: true,
          recipient: "age1qk7e2zt0v9g8mlxw4a6sdyhr5u3c8fj2np0wtq9ezlx3kv7m4ya6sl2hjd",
          createdAt: new Date().toISOString(),
          encryptingJobs: 2,
          encryptedArchives: 22,
        }),
      }),
  )
  await page.route("**/api/v1/backups/peers**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kept: [
          {
            sender: "5b1f9a20-0000-4000-8000-000000000001",
            user: "jdpeer-5b1f9a20",
            since: "2026-12-01T10:00:00Z",
            known: true,
            bytes: 4096,
            files: 2,
            name: "web-1",
            folder: "/var/lib/just-dashboard/peers/5b1f9a20/backups",
          },
        ],
      }),
    }),
  )
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups")
  const parts = [
    page.getByRole("region", { name: "About backups" }),
    page.getByRole("heading", { name: "Jobs", exact: true }),
    page.getByRole("heading", { name: "Coverage", exact: true }),
    page.getByRole("region", { name: "Backup key" }),
    page.getByRole("heading", { name: "Kept for other servers", exact: true }),
  ]
  for (const part of parts) await expect(part).toBeVisible()
  await risen(page)
  const tops: number[] = []
  for (const part of parts) tops.push((await part.boundingBox())!.y)
  expect(tops, "identity, Jobs, Coverage, Backup key, Kept peers").toEqual(
    [...tops].sort((a, b) => a - b),
  )
  expect(new Set(tops).size).toBe(parts.length)
})

test("the identity line says no copy leaves this server only when none does", async ({ page }) => {
  await page.goto("/backups")
  const identity = page.getByRole("region", { name: "About backups" })
  await expect(identity).toContainText("3 jobs")
  // Two of the three write to a bucket.
  await expect(identity).not.toContainText("no copy leaves this server")

  const local = jobs.map((job) => ({
    ...job,
    targetKind: "local",
    target: { path: "/var/backups/just-dashboard" },
  }))
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(local) }),
  )
  await page.reload()
  await expect(identity).toContainText("3 jobs")
  await expect(identity).toContainText("no copy leaves this server")

  // A job brought in from a destination is not one this server runs, and
  // where it sits says nothing about where this server's copies go.
  const imported = [
    ...local,
    { ...jobs[1], id: 8, imported: true, targetKind: "b2", name: "Brought in" },
  ]
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(imported) }),
  )
  await page.reload()
  await expect(jobCards(page).filter({ hasText: "Brought in" })).toBeVisible()
  await expect(identity).toContainText("no copy leaves this server")
})

test("coverage keeps a card's status, archive time and link on the same job", async ({ page }) => {
  const at = new Date(Date.now() - 3_600_000).toISOString()
  const active = { jobId: 1, jobName: "Nginx configuration", enabled: true }
  const paused = {
    jobId: 3,
    jobName: "n8n data",
    enabled: false,
    state: "paused",
    lastBackupAt: at,
  }
  const fresh = { ...active, state: "configured" }
  const landed = { ...active, state: "backed_up", lastBackupAt: at }
  const resource = (name: string, current: boolean, ...jobs: object[]) => ({
    kind: "volume",
    id: name,
    name,
    paths: [`/srv/${name}`],
    suggest: { name, sources: [`/srv/${name}`] },
    coveredBy: jobs,
    configured: true,
    protected: current,
  })
  await page.route("**/api/v1/backups/resources", (route) =>
    route.fulfill({
      json: {
        resources: [
          resource("fresh", false, fresh, paused),
          resource("manual", false, { ...active, manual: true, state: "manual" }),
          resource("late", false, { ...landed, state: "overdue" }),
          resource("landed", true, landed),
          resource("tested", true, { ...landed, state: "verified", restoreVerified: true }, paused),
        ],
        unavailable: {},
      },
    }),
  )
  await page.goto("/backups")
  const coverage = page.locator("#coverage")
  const card = (name: string) =>
    coverage.locator("[data-slot=choice-row]", { has: page.getByText(name, { exact: true }) })
  await expect(coverage.locator("[data-slot=panel-count]")).toHaveText("2 of 5 current")
  await expect(coverage.getByRole("button", { name: /^Needs attention\s*3$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(card("fresh")).toContainText("configured")
  await expect(card("fresh")).toContainText("no matching backup")
  await expect(card("fresh")).not.toContainText("ago")
  await expect(card("fresh").getByRole("link")).toHaveAttribute("href", "/backups/1")
  await expect(card("manual")).toContainText("manual only")
  await expect(card("late")).toContainText("backup overdue")
  await expect(card("late")).toContainText("backed up 1h")
  await expect(card("tested")).toHaveCount(0)
  await coverage.getByRole("button", { name: /^Everything\s*5$/ }).click()
  await expect(card("landed").locator("[data-slot=status]")).toHaveText("backed up")
  await expect(card("tested").locator("[data-slot=status]")).toHaveText("restore verified")
  await expect(card("tested").getByRole("link")).toHaveAttribute("href", "/backups/1")
})

test("a server with no jobs says nothing is backed up yet, and offers the way to one", async ({
  page,
}) => {
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: "[]" }),
  )
  await page.goto("/backups")
  const identity = page.getByRole("region", { name: "About backups" })
  const empty = page.locator("[data-slot=empty-state]")
  await expect(empty.getByText("Nothing is backed up yet", { exact: true })).toBeVisible()
  await expect(page.getByText("No backup jobs", { exact: true })).toHaveCount(0)
  // With no jobs, the empty state holds the page's one New backup command.
  await expect(identity.getByRole("link", { name: "New backup", exact: true })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "New backup", exact: true })).toHaveCount(1)
  const create = empty.getByRole("link", { name: "New backup", exact: true })
  await expect(create).toBeVisible()
  await expect(create).toHaveAttribute("href", "/backups/new")
  const importing = empty.getByRole("link", { name: "Import from a destination…" })
  await expect(importing).toHaveAttribute("href", "/backups/import")
  await importing.click()
  await expect(page.getByRole("button", { name: "Read destination", exact: true })).toBeDisabled()
})

test("a thing nothing covers opens a new backup with it picked and named", async ({ page }) => {
  await page.goto("/backups")
  const card = page.getByRole("link", { name: "Back up Caddy configuration" })
  await expect(card).toHaveAttribute("href", "/backups/new?resource=proxy%3Acaddy")
  // What pressing it does is said as a button's face, which is not a second
  // control inside the card.
  const verb = page
    .locator("[data-slot=choice-row]", { has: card })
    .locator("[data-slot=coverage-verb]")
  await expect(verb).toHaveText("Back up")
  await expect(verb).toHaveAttribute("aria-hidden", "true")
  await card.click()
  await expect(page).toHaveURL(/\/backups\/new\?resource=proxy%3Acaddy$/)
  await expect(pick(page, "Caddy configuration")).toHaveAttribute("aria-pressed", "true")
  await onward(page)
  await onward(page)
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Caddy configuration",
  )
})

/**
 * A volume is backed up from where its files are at every moment: a plain
 * one's mountpoint, a bind volume's bound folder (its mountpoint is an empty
 * folder until a container starts). A share's or a tmpfs's files are on this
 * server only while a container uses it, so the coverage lists it under
 * Everything with why, not pressable, and counts it in neither the protected
 * nor the not backed up: no job here could cover it.
 */
test("a bind volume is backed up from its folder, and a share is not counted as not backed up", async ({
  page,
}) => {
  const volume = (id: string, extra: Record<string, unknown>) => ({
    kind: "volume",
    id,
    name: id,
    detail: "Mounted by jellyfin",
    coveredBy: [],
    protected: false,
    ...extra,
  })
  const folder = (id: string, path: string) =>
    volume(id, { paths: [path], suggest: { name: `Volume ${id}`, sources: [path] } })
  await page.route("**/api/v1/backups/resources", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        resources: [
          folder("jellyfin-config", "/var/lib/docker/volumes/jellyfin-config/_data"),
          {
            ...folder("photos_library", "/srv/photos"),
            emptyBy: [{ jobId: 9, jobName: "Volume photos_library", enabled: true }],
          },
          volume("media_share", {
            suggest: { name: "media_share", sources: null },
            elsewhere: "share",
            emptyBy: [{ jobId: 9, jobName: "All volumes", enabled: true }],
          }),
          volume("render_cache", {
            suggest: { name: "render_cache", sources: null },
            elsewhere: "memory",
          }),
        ],
        unavailable: {},
      }),
    }),
  )
  await page.goto("/backups")

  const coverage = page.locator("#coverage")
  await expect(coverage.getByText("0 of 2 current", { exact: true })).toBeVisible()
  await expect(coverage.getByRole("button", { name: /^Needs attention\s*2$/ })).toBeVisible()
  await expect(coverage.getByText("media_share", { exact: true })).toHaveCount(0)

  await coverage.getByRole("button", { name: /^Everything\s*4$/ }).click()
  const card = (name: string) =>
    coverage.locator("[data-slot=choice-row]", { has: page.getByText(name, { exact: true }) })
  // The word is the card's status, and the reason is on it, for a pointer to find.
  const share = card("media_share").locator("[data-kept=share]")
  await expect(share).toHaveText("not backed up here")
  await expect(share).toHaveAttribute(
    "title",
    /network share.*The backup All volumes takes its mountpoint/,
  )
  const memory = card("render_cache").locator("[data-kept=memory]")
  await expect(memory).toHaveText("nothing to back up")
  await expect(memory).toHaveAttribute("title", /memory/)
  for (const name of ["media_share", "render_cache"]) {
    await expect(card(name).getByRole("button")).toHaveCount(0)
    await expect(card(name).getByRole("link")).toHaveCount(0)
  }

  // The bind volume's card names the folder, and the backup it opens takes it.
  // The job Back up… made of its mountpoint before is named on its status:
  // it is why the volume reads not backed up.
  await expect(card("photos_library")).toContainText("/srv/photos")
  await expect(
    card("photos_library").locator(
      "[title*='The backup Volume photos_library takes its mountpoint']",
    ),
  ).toHaveText("not backed up")
  await coverage.getByRole("link", { name: "Back up photos_library" }).click()
  await expect(page).toHaveURL(/\/backups\/new\?resource=volume%3Aphotos_library$/)
  await expect(pick(page, "photos_library")).toHaveAttribute("aria-pressed", "true")
  await expect(pick(page, "photos_library")).toContainText("/srv/photos")
  // What a job here can take is all the page offers to pick.
  await expect(pick(page, "jellyfin-config")).toHaveAttribute("aria-pressed", "false")
  await expect(pick(page, "media_share")).toHaveCount(0)
  await expect(pick(page, "render_cache")).toHaveCount(0)
  await onward(page)
  await onward(page)
  const created = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/") && request.method() === "POST",
  )
  await foot(page).getByRole("button", { name: "Create backup", exact: true }).click()
  expect((await created).postDataJSON()).toMatchObject({
    name: "Volume photos_library",
    sources: ["/srv/photos"],
  })
})

/**
 * A saved connection is backed up as its engine's native dump, which the
 * summary beside the steps says once one is picked. The dialog's paragraph
 * naming each engine's tool, and that a Redis dump is the dashboard's own
 * JSON Lines rather than an RDB file, did not come with it to the new page.
 */
test("a picked database is said to be dumped, and a Redis one is not called a snapshot", async ({
  page,
}) => {
  await page.goto("/backups/new?resource=database%3Acache")
  await expect(pick(page, "cache")).toHaveAttribute("aria-pressed", "true")
  const summary = page.getByRole("region", { name: "This backup" })
  await expect(summary).toContainText("cache")
  await expect(summary).toContainText("The database is dumped")
  await expect(summary).not.toContainText(/snapshot|RDB/)
  await pick(page, "LOL").click()
  await expect(summary).toContainText("2 databases are dumped")
})

test("the dump formats in the job form, for the record @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "JD_SHOTS names where the screenshots go")
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/backups/new?resource=database%3Acache")
  await pick(page, "LOL").click()
  await expect(page.getByRole("region", { name: "This backup" })).toContainText(
    "2 databases are dumped",
  )
  await risen(page)
  await page.screenshot({ path: `${process.env.JD_SHOTS}/backup-dump-formats-1440.png` })
})

test("a delayed database handoff opens a saveable native-dump-only job", async ({ page }) => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/backups/resources", async (route) => {
    await waiting
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        resources: [
          {
            kind: "database",
            id: "remote",
            name: "Remote database",
            connectionId: 3,
            suggest: { name: "Remote database", sources: [], databaseDumps: [3] },
            coveredBy: [],
            protected: false,
          },
        ],
        unavailable: {},
      }),
    })
  })
  await page.route("**/api/v1/databases/", (route) =>
    route.fulfill({ contentType: "application/json", body: "[]" }),
  )
  // The address other pages still link is sent on to the new backup.
  await page.goto("/backups?database=3")
  await expect(page).toHaveURL(/\/backups\/new\?database=3$/)
  // Nothing is offered until the report says what connection 3 is: a draft
  // started without it would be a backup of nothing.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What do you want to back up?")
  await expect(page.locator("[data-slot=flow-panel]")).toHaveCount(0)
  release()
  await expect(pick(page, "Remote database")).toHaveAttribute("aria-pressed", "true")
  await onward(page)
  await onward(page)
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Remote database",
  )
  const create = foot(page).getByRole("button", { name: "Create backup", exact: true })
  await expect(create).toBeEnabled()
  const request = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/") && request.method() === "POST",
  )
  await create.click()
  expect((await request).postDataJSON()).toMatchObject({ sources: [], databaseDumps: [3] })
  await expect(page).toHaveURL(/\/backups\/4$/)
})

test("resource unpicks preserve manual paths and the settings another pick shares", async ({
  page,
}) => {
  await page.route("**/api/v1/backups/resources", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        resources: ["App", "Shared"].map((name) => ({
          kind: "deployment",
          id: name,
          name,
          paths: ["/srv/app"],
          suggest: { name, sources: ["/srv/app"], excludes: ["*.log"], pauseContainers: ["app"] },
          coveredBy: [],
          protected: false,
        })),
        unavailable: {},
      }),
    }),
  )
  // A folder another page sent here is the backup's own line, not a pick's.
  await page.goto("/backups?source=%2Fsrv%2Fapp")
  await expect(page).toHaveURL(/\/backups\/new\?source=%2Fsrv%2Fapp$/)
  const folders = page.getByRole("list", { name: "Folders" })
  await expect(folders).toContainText("/srv/app")
  const app = pick(page, "App")
  const shared = pick(page, "Shared")
  await expect(app).toHaveAttribute("aria-pressed", "false")
  await app.click()
  await shared.click()
  await app.click()
  await expect(app).toHaveAttribute("aria-pressed", "false")
  await expect(folders).toContainText("/srv/app")
  await page.getByRole("button", { name: /^Options/ }).click()
  const excludes = page.getByRole("textbox", { name: "Leave out" })
  await expect(excludes).toHaveValue("*.log")
  await expect(page.getByRole("checkbox", { name: "Pause app", exact: true })).toBeChecked()
  await shared.click()
  await expect(folders).toContainText("/srv/app")
  await expect(excludes).toHaveValue("")
})

test("Edit opens the job's settings as a page, and Discard puts the saved job back", async ({
  page,
}) => {
  await page.goto("/backups/1")
  // Edit is behind the identity line's menu; Run now is its command.
  await moreActions(page)
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(page).toHaveURL(/\/backups\/1\/edit$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const name = page.getByRole("textbox", { name: "Name", exact: true })
  await expect(name).toHaveValue(jobs[0].name)
  await name.fill("Discard this edit")
  await expect(saveBar(page)).toBeVisible()
  await saveBar(page).getByRole("button", { name: "Discard", exact: true }).click()
  await expect(name).toHaveValue(jobs[0].name)
  await expect(saveBar(page)).toHaveCount(0)
})

test("two editors keep the stale draft and keys until an explicit review resolves the conflict", async ({
  page,
  context,
}) => {
  // Two tabs, each opened through the job's page: four page loads and two saves.
  test.slow()
  const other = await context.newPage()
  await mockWorkbench(other)
  let current = { ...jobs[1] }
  const saves: Record<string, unknown>[] = []
  for (const tab of [page, other]) {
    await tab.route("**/api/v1/backups/2", async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>
        saves.push(body)
        if (body.expectedRevision !== current.revision) {
          return route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "backup_job_conflict", message: "This job changed in another tab" },
            }),
          })
        }
        current = {
          ...current,
          name: String(body.name),
          retention: Number(body.retention),
          revision: current.revision + 1,
        }
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(current) })
    })
    await tab.goto("/backups/2")
    await moreActions(tab)
    await tab.getByRole("menuitem", { name: "Edit", exact: true }).click()
    await expect(tab).toHaveURL(/\/backups\/2\/edit$/)
  }
  const field = (tab: Page, name: string) => tab.getByRole("textbox", { name, exact: true })
  const secret = (tab: Page) => tab.getByLabel("Secret access key", { exact: true })
  // Each tab is brought to the front before it is worked, as a person does: a
  // tab behind another is not drawn, and its bar may still hold a state
  // from before the last keystroke.
  await page.bringToFront()
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("10")
  await other.bringToFront()
  await field(other, "Name").fill("Second editor draft")
  await field(other, "Access key ID").fill("fixture-new-key")
  await secret(other).fill("fixture-new-secret")
  await page.bringToFront()
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
  // A save that went through goes back to the job.
  await expect(page).toHaveURL(/\/backups\/2$/)
  await other.bringToFront()
  await saveBar(other).getByRole("button", { name: "Save", exact: true }).click()
  await expect(other.getByText("This job changed while you were editing")).toBeVisible()
  await expect(
    other.getByText("Saved when opened · Backblaze B2 · operator-backups/db"),
  ).toBeVisible()
  await expect(other).toHaveURL(/\/backups\/2\/edit$/)
  await expect(field(other, "Name")).toHaveValue("Second editor draft")
  await expect(secret(other)).toHaveValue("fixture-new-secret")
  expect(saves.map((body) => body.expectedRevision)).toEqual([1, 1])
  expect(current.retention).toBe(10)
  const storage = await other.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  )
  expect(storage).not.toContain("fixture-new-key")
  expect(storage).not.toContain("fixture-new-secret")
  await other.getByRole("button", { name: "Compare with the saved job", exact: true }).click()
  const differences = other.getByRole("table")
  await expect(differences.getByRole("row", { name: "Backups to keep 10 14" })).toBeVisible()
  // A second save after the review is still protected by the reviewed revision.
  current = { ...current, revision: current.revision + 1 }
  const over = other.getByRole("button", { name: "Save my draft over it", exact: true })
  await over.click()
  await expect(over).toHaveCount(0)
  expect(saves.at(-1)?.expectedRevision).toBe(2)
  await expect(secret(other)).toHaveValue("fixture-new-secret")
  await other.getByRole("button", { name: "Compare with the saved job", exact: true }).click()
  // The operator keeps the other editor's retention after reviewing it.
  await other.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("10")
  await over.click()
  await expect(other).toHaveURL(/\/backups\/2$/)
  expect(saves.at(-1)).toMatchObject({
    expectedRevision: 3,
    name: "Second editor draft",
    retention: 10,
    secrets: { accessKeyId: "fixture-new-key", secretAccessKey: "fixture-new-secret" },
  })
  // A saved draft is let go: the next edit starts from the job, with no keys.
  await moreActions(other)
  await other.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(secret(other)).toHaveValue("")
  await expect(field(other, "Name")).toHaveValue("Second editor draft")
  await other.close()
})

test("a held backup draft keeps its original revision after dashboard navigation", async ({
  page,
}) => {
  // The draft is carried through three pages and back before it is saved.
  test.slow()
  let current = { ...jobs[1] }
  const saves: Record<string, unknown>[] = []
  await page.route("**/api/v1/backups/2", async (route) => {
    if (route.request().method() === "PUT") {
      saves.push(route.request().postDataJSON() as Record<string, unknown>)
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "backup_job_conflict", message: "This job changed" },
        }),
      })
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(current) })
  })
  await page.goto("/backups/2")
  await moreActions(page)
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(page).toHaveURL(/\/backups\/2\/edit$/)
  const name = page.getByRole("textbox", { name: "Name", exact: true })
  const secret = page.getByLabel("Secret access key", { exact: true })
  await name.fill("Held draft")
  // A key and its secret go together: a secret alone is not a saveable draft.
  await page.getByRole("textbox", { name: "Access key ID", exact: true }).fill("fixture-held-key")
  await secret.fill("fixture-held-secret")
  // Invoke the actual SPA link while an edit is held, as a page-owned
  // navigation command can do; a reload would discard RAM by design.
  await page
    .locator('a[href="/files"]')
    .first()
    .evaluate((link) => (link as HTMLElement).click())
  await expect(page).toHaveURL(/\/files$/)
  current = { ...current, revision: 2, retention: 10 }
  await page.locator('a[href="/backups"]').first().click()
  await page.getByRole("link", { name: "Databases nightly", exact: true }).click()
  await expect(page).toHaveURL(/\/backups\/2$/)
  await expect(page.getByRole("heading", { name: "Databases nightly", exact: true })).toBeVisible()
  await moreActions(page)
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(name).toHaveValue("Held draft")
  await expect(secret).toHaveValue("fixture-held-secret")
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByText("This job changed while you were editing")).toBeVisible()
  expect(saves[0].expectedRevision).toBe(1)
  // While the notice is up the bar's Save would only be refused again: its
  // two choices are the way on, so Save is held.
  await expect(saveBar(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  await expect(saveBar(page)).toContainText("changed while you were editing; choose above")
  await expect(saveBar(page)).not.toContainText("Fix “")
  // Another account taking over the tab lets the draft and its keys go
  // (forgetWorkingState), and the page starts again from the job as it is now.
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "system.admin"],
        user: { id: 7, username: "another", role: "admin", totpEnabled: true },
      }),
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event("jd:authentication-lost")))
  await expect(name).toHaveValue(current.name)
  await expect(secret).toHaveValue("")
  await expect(page.getByRole("spinbutton", { name: "Keep the last", exact: true })).toHaveValue(
    "10",
  )
})

test("failed run history shows its read error and retries without claiming there are no runs", async ({
  page,
}) => {
  let failed = true
  await page.route("**/api/v1/backups/1/runs*", (route) =>
    failed
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "unavailable", message: "Run history unavailable" },
          }),
        })
      : route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ runs: [run(400, 1, 20_000, "success", 1000)], running: false }),
        }),
  )
  await page.goto("/backups/1")
  await expect(
    page.getByRole("alert").filter({ hasText: "Run history unavailable" }),
  ).toContainText("Run history unavailable")
  await expect(page.getByText("No runs yet. Run now takes the first one.")).toHaveCount(0)
  failed = false
  await page.getByRole("button", { name: "Retry run history" }).click()
  await expect(page.getByRole("region", { name: "Run 400" })).toBeVisible()
  await expect(page.getByRole("alert").filter({ hasText: "Run history unavailable" })).toHaveCount(
    0,
  )
  failed = true
  await expect(page.getByText("Run history could not refresh")).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole("region", { name: "Run 400" })).toBeVisible()
  await expect(
    page.getByText("Showing the last successful reading.", { exact: false }),
  ).toBeVisible()
})

test("a job's page opens on its identity, what it takes and the run it last took", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups/2")
  await expect(page.getByRole("heading", { name: "Databases nightly" })).toBeAttached()
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("2 database dumps")
  await expect(identity).toContainText("Backblaze B2 · operator-backups")
  await expect(identity).toContainText("failed")
  // When it runs is a fact of the line, beside where it writes.
  await expect(identity).toContainText("Every day at")

  // What it takes is a list of lines; no picture wires it to where it writes.
  const takes = page.getByRole("list", { name: "What Databases nightly takes" })
  await expect(takes.getByRole("listitem")).toHaveCount(2)
  await expect(takes).toContainText("LOL")
  await expect(takes).toContainText("Main")
  await expect(takes).toContainText("native dump")
  await expect(takes.locator('img[src="/logos/postgresql.svg"]')).toHaveCount(2)
  await expect(picture(page, "What Databases nightly takes")).toHaveCount(0)
  await expect(picture(page, "Where its archives go")).toHaveCount(0)

  // The storage figure gives the total and the retention policy. How the
  // last run went is the identity line's end, and when it runs next is a
  // fact of the line: each is said once.
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  const holding = page.locator("[data-slot=reading-line]")
  await expect(holding).toHaveCount(1)
  await expect(holding).toContainText("Holding")
  await expect(holding).toContainText("1.7 GB in 12 archives")
  await expect(holding).toContainText("Keeps last 14 archives and 30 days")
  await expect(page.getByText("Last archive", { exact: true })).toBeVisible()
  await expect(holding.locator("svg[role=img]")).toHaveCount(0)
  await expect(page.getByText(/^next \d+h/)).toHaveCount(1)
  await expect(page.getByText("14 runs · 2 failed")).toBeVisible()

  await expect(page.getByRole("navigation", { name: "Backup jobs" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) backup job$/ })).toHaveCount(0)
  const jobUrl = page.url()
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(jobUrl)
  // The picker occupies one row regardless of how many runs the job keeps.
  const history = page.getByRole("list", { name: "Runs" })
  await expect(history.locator("[data-slot=run-size]")).toHaveCount(5)
  await expect(history.locator("[data-slot=run-size]").nth(1)).toHaveText(
    /^\d+(\.\d)? (B|KB|MB|GB)$/,
  )
  const boxes = await history.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const { top, height } = button.getBoundingClientRect()
      return [top, height].join(",")
    }),
  )
  expect(new Set(boxes).size, `run positions and heights ${boxes}`).toBe(1)

  // With none picked the newest run is shown, its failing line washed.
  const inspector = page.getByRole("region", { name: "Run 100" })
  await expect(inspector).toContainText("FAILED: pg_dump: connection refused")
  await page.getByRole("button", { name: /^Run 101,/ }).click()
  await expect(page).toHaveURL(/run=101/)
  await expect(page.getByRole("region", { name: "Run 101" })).toContainText("archived 1,204 files")
  await expect(page.getByRole("button", { name: /^Run 101,/ })).toHaveAttribute(
    "aria-current",
    "true",
  )
})

test("a job that pauses containers names them on its line and still says when it runs next", async ({
  page,
}) => {
  await page.route("**/api/v1/backups/1", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ...jobs[0], pauseContainers: ["web", "worker"] }),
    }),
  )
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto("/backups/1")
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("pauses web, worker while it archives")
  await expect(identity).not.toContainText("pauses 2 containers")
  // The line still says when it runs and when next, whatever the job pauses.
  await expect(page.getByText(/^next \d+h/)).toBeVisible()
  await expect(page.getByText("Every day at 03:00")).toBeVisible()
})

test("a read-only account reads a job and is offered none of its verbs", async ({ page }) => {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: { id: 2, username: "viewer", role: "viewer", totpEnabled: true },
      }),
    }),
  )
  await page.goto("/backups/1")
  await expect(page.locator("[data-slot=reading-line]")).toContainText("50.3 KB in 7 archives")
  await expect(page.getByRole("button", { name: /^Run 100,/ })).toBeVisible()
  for (const name of ["Run now", "Edit", "More actions for Nginx configuration"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  // The run it shows can be read and browsed, not restored or downloaded.
  await expect(page.getByRole("button", { name: "Browse files" })).toBeVisible()
  const run = page.getByRole("region", { name: "Run 100" })
  await expect(run.getByRole("button", { name: "Copy backup log" })).toBeVisible()
  await expect(run.getByRole("button")).toHaveCount(2)
})

for (const width of [1280, 390]) {
  test(`a job's opening stands where it will while its runs are read, at ${width}`, async ({
    page,
  }) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route("**/api/v1/backups/1/runs*", async (route) => {
      await gate
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/backups/1")
    const identity = page.getByRole("region", { name: "About Nginx configuration" })
    const heading = page.getByRole("heading", { name: "Runs" })
    await expect(identity).toBeVisible()
    await expect(heading).toBeVisible()
    await risen(page)
    const before = await identity.boundingBox()
    const runs = await heading.boundingBox()
    release()
    await expect(page.getByRole("button", { name: /^Run 100,/ })).toBeVisible()
    await expect(page.getByText("Last archive", { exact: true })).toBeVisible()
    await risen(page)
    expect(await identity.boundingBox()).toEqual(before)
    expect(await heading.boundingBox()).toEqual(runs)
  })
}

for (const width of [1280, 1720]) {
  test(`looks right at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1600 })
    await page.goto("/backups")
    await expect(page.locator("[data-slot=choice-row]").first()).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
    await page.screenshot({ path: `test-results/backups-${width}.png`, fullPage: true })
  })
}

test("on a phone the keyboard goes with a run: onto it when it opens, back to it on Back", async ({
  page,
}) => {
  // A run is a page of its own on a phone, so opening one hid the list’s
  // button that had the keyboard, and Back hid itself: focus fell to the page.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/backups/2")
  const storage = page.locator("[data-slot=detail-list]").filter({ hasText: "Destination" })
  await expect(storage).toContainText("Backblaze B2 · operator-backups/db")
  await expect(storage).toContainText("Every day at 02:30")
  await expect(storage).toContainText(/next \d+h/)
  const run = page.getByRole("button", { name: /^Run 101,/ })
  await run.focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/run=101/)
  const heading = page.getByRole("heading", { name: /^Run 101/ })
  await expect(heading).toBeFocused()
  await expect(run).toBeHidden()

  // Back is one Shift+Tab away, and pressing it puts the keyboard on the run.
  await page.keyboard.press("Shift+Tab")
  const back = page.getByRole("button", { name: "Back to runs", exact: true })
  await expect(back).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page).not.toHaveURL(/run=/)
  await expect(run).toBeFocused()
  await expect(run).toBeInViewport()
  await expect(back).toBeHidden()
})

test("a phone draws no picture and scrolls nowhere sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/backups")
  await expect(jobCards(page).first()).toBeVisible()
  await expect(picture(page, "What this server has")).toHaveCount(0)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    ),
  ).toBe(false)
})

test("a partner job says where it is kept, and what this server keeps for others is listed", async ({
  page,
}) => {
  const partner = {
    ...jobs[0],
    id: 9,
    name: "Nginx configuration on keeper-box",
    targetKind: "sftp",
    target: { host: "100.101.1.2", port: 22, username: "jdpeer-7a0d3c1e", path: "/backups" },
    encrypt: true,
    peer: "7a0d3c1e-0000-4000-8000-000000000003",
    sourceJobId: 1,
    peerName: "keeper-box",
  }
  const kept = {
    sender: "5b1f9a20-0000-4000-8000-000000000001",
    user: "jdpeer-5b1f9a20",
    since: "2026-12-01T10:00:00Z",
    known: true,
    bytes: 4096,
    files: 2,
    lastWriteAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    name: "web-1",
    folder: "/var/lib/just-dashboard/peers/5b1f9a20-0000-4000-8000-000000000001/backups",
  }
  const removals: string[] = []
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify([...jobs, partner]) }),
  )
  await page.route("**/api/v1/backups/peers**", (route) => {
    if (route.request().method() === "DELETE") {
      removals.push(new URL(route.request().url()).search)
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ kept: removals.length ? [] : [kept] }),
    })
  })
  await page.goto("/backups")
  await expect(jobCards(page).filter({ hasText: "keeper-box" })).toContainText(
    "Backup partner · keeper-box · encrypted",
  )
  const keptHere = page.locator("[data-slot=panel]").filter({ hasText: "Kept for other servers" })
  await expect(keptHere).toContainText("web-1")
  await expect(keptHere).toContainText("jdpeer-5b1f9a20")
  await expect(keptHere).toContainText("4.0 KB in 2 files · last written")
  await expect(keptHere.getByText("Partners cannot write here now")).toHaveCount(0)
  await keptHere.getByRole("button", { name: "Actions for jdpeer-5b1f9a20" }).click()
  await page.getByRole("menuitem", { name: "Remove partner and its backups" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click()
  await expect.poll(() => removals).toEqual(["?purge=true"])
  // With nothing kept for anyone, the section is not drawn at all.
  await expect(page.getByText("Kept for other servers")).toHaveCount(0)
})

test("a keeper too full for partners says so, and a folder too big to count says at least", async ({
  page,
}) => {
  const note =
    "Writes are paused: this server has 1.5 GB free for them, under its floor of 2.0 GB. They resume at 3.0 GB free."
  await page.route("**/api/v1/backups/peers**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kept: [
          {
            sender: "5b1f9a20-0000-4000-8000-000000000001",
            user: "jdpeer-5b1f9a20",
            since: "2026-12-01T10:00:00Z",
            known: true,
            bytes: 4096,
            files: 100000,
            partial: true,
            paused: note,
            name: "web-1",
            folder: "/var/lib/just-dashboard/peers/5b1f9a20-0000-4000-8000-000000000001/backups",
          },
        ],
      }),
    }),
  )
  await page.goto("/backups")
  const keptHere = page.locator("[data-slot=panel]").filter({ hasText: "Kept for other servers" })
  await expect(keptHere.getByText("Partners cannot write here now")).toBeVisible()
  await expect(keptHere).toContainText(note)
  await expect(keptHere).toContainText("at least 4.0 KB in 100,000 files")
})

for (const width of [390, 1024, 1440]) {
  test(`run history and long output share the page scroll at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    const history = Array.from({ length: 30 }, (_, i) =>
      run(10000 + i, 2, i * 60_000, "success", 1024),
    )
    history[0].status = "failed"
    history[0].log = [
      "/" + "a".repeat(500),
      ...Array(70).fill("archiving"),
      "FAILED: unfinished",
    ].join("\n")
    await serveRuns(page, 2, () => ({ runs: history, running: false }))
    await page.goto("/backups/2")
    const first = page.getByRole("button", { name: /^Run 10000,/ })
    await expect(first).toBeInViewport()
    const scrollbars = () =>
      page.locator("[data-workspace-shell-scroll]").evaluate((root) =>
        [root, ...root.querySelectorAll("*")].flatMap((el) => {
          const { overflowX, overflowY } = getComputedStyle(el)
          const sideways =
            (el === root || /auto|scroll/.test(overflowX)) && el.scrollWidth > el.clientWidth
          const nested =
            el !== root && /auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight
          return sideways || nested ? [el.className] : []
        }),
      )
    expect(await scrollbars()).toEqual([])
    if (width < 1024) {
      await first.click()
    } else {
      const history = page.getByRole("list", { name: "Runs" })
      await expect(history.getByRole("button")).toHaveCount(width < 1280 ? 3 : 5)
      const number = history.getByText("Run 10001", { exact: true })
      expect(await number.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const retention = page.getByText("Keeps last 14 archives and 30 days", { exact: true })
      expect(await retention.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    const inspector = page.getByRole("region", { name: "Run 10000" })
    await expect(inspector.getByText("FAILED: unfinished")).toBeVisible()
    expect(await scrollbars()).toEqual([])
    expect(await inspector.locator("ol").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    )
    await inspector.getByText("FAILED: unfinished").scrollIntoViewIfNeeded()
    await expect(inspector.getByText("FAILED: unfinished")).toBeInViewport()
    expect(
      await page.locator("[data-workspace-shell-scroll]").evaluate((el) => el.scrollTop),
    ).toBeGreaterThan(0)
    await expect(page.locator("[data-slot=host-identity]")).not.toBeInViewport()
    const filter = inspector.getByRole("textbox", { name: "Filter backup log" })
    const errors = inspector.getByRole("button", { name: "1 error" })
    await errors.click()
    await expect(inspector.getByRole("listitem")).toHaveCount(1)
    await expect(inspector.getByText("FAILED: unfinished")).toBeInViewport()
    await errors.click()
    await filter.fill("UNFINISHED")
    await expect(inspector.getByRole("listitem")).toHaveCount(1)
    await expect(inspector.locator("[data-slot=code-gutter]")).toHaveText("72")
    await filter.press("Escape")
    await expect(inspector.getByRole("listitem")).toHaveCount(72)
  })
}

test("the runs are listed without their logs, and the open run's is read on its own", async ({
  page,
}) => {
  const failed = { ...run(181, 2, 60_000, "failed", 0), log: "FAILED: no room left" }
  const older = { ...run(180, 2, 120_000, "success", 1024), log: "archived 12 files" }
  const unread = run(179, 2, 180_000, "success", 1024)
  await serveRuns(page, 2, () => ({ runs: [failed, older, unread], running: false }))
  await page.route("**/api/v1/backups/runs/179/log", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "unavailable", message: "The log could not be read" } },
    }),
  )
  const asked: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (/^\/api\/v1\/backups\/(2\/runs|runs\/\d+\/log)$/.test(url.pathname))
      asked.push(url.pathname.replace("/api/v1/backups/", "") + url.search)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/backups/2")
  await expect(page.getByRole("region", { name: "Run 181" })).toContainText("FAILED: no room left")
  expect(new Set(asked)).toEqual(new Set(["2/runs?log=false", "runs/181/log"]))

  await page.getByRole("button", { name: /^Run 180,/ }).click()
  await expect(page.getByRole("region", { name: "Run 180" })).toContainText("archived 12 files")
  expect(new Set(asked)).toEqual(new Set(["2/runs?log=false", "runs/181/log", "runs/180/log"]))

  await page.getByRole("button", { name: /^Run 179,/ }).click()
  const opened = page.getByRole("region", { name: "Run 179" })
  await expect(opened).toContainText("The log could not be read")
  await expect(opened).not.toContainText("No output recorded.")
  await expect(opened.getByRole("button", { name: "Try again" })).toBeVisible()
})

test("a failed backup log refresh marks the retained output until retry succeeds", async ({
  page,
}) => {
  const record = run(182, 2, 60_000, "success", 1024)
  await serveRuns(page, 2, () => ({ runs: [record], running: false }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/backups/2")
  const opened = page.getByRole("region", { name: "Run 182" })
  await expect(opened).toContainText(record.log)

  await page.route(
    "**/api/v1/backups/runs/182/log",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "The log could not be read" } },
      }),
    { times: 1 },
  )
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  const warning = opened.getByRole("alert").filter({ hasText: "Showing the last known backup log" })
  await expect(warning).toContainText("The log could not be read")
  await expect(warning).toContainText("Last successful read")
  await expect(opened).toContainText(record.log)

  record.log += "\nRecovery check passed"
  await warning.getByRole("button", { name: "Retry backup log" }).click()
  await expect(opened).toContainText("Recovery check passed")
  await expect(warning).toHaveCount(0)
})

test("an active backup waits for output without showing a missing duration", async ({ page }) => {
  const active = {
    ...run(171, 2, 2000, "running", 0),
    duration: undefined,
    endedAt: undefined,
    log: "",
  }
  // The shared fixture timestamps are relative to when the worker loaded them.
  const started = Date.parse(active.startedAt)
  await page.clock.setFixedTime(new Date(started + 59_000))
  await serveRuns(page, 2, () => ({ runs: [active], running: true }))
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto("/backups/2")
  const inspector = page.getByRole("region", { name: "Run 171" })
  await expect(inspector.getByText("Waiting for backup output…")).toBeInViewport()
  await expect(inspector.getByText("59s", { exact: true })).toBeVisible()
  await page.clock.setFixedTime(new Date(started + 61_000))
  await expect(inspector.getByText("1m 1s", { exact: true })).toBeVisible()
  await expect(inspector.locator("[data-slot=sweep]")).toBeVisible()
  await expect(page.getByRole("list", { name: "Runs" })).toHaveCount(0)
  await expect(inspector).not.toContainText("Took")
  await expect(page.getByRole("heading", { name: "Backup sources" })).toBeInViewport()
})

test("paging an older backup updates the run link and Back restores that selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto("/backups/2?run=107")
  const selected = page.getByRole("button", { name: /^Run 107,/ })
  await expect(selected).toHaveAttribute("aria-current", "true")
  await expect(page.getByRole("region", { name: "Run 107" })).toBeInViewport()
  await page.getByRole("button", { name: "Older runs" }).click()
  await expect(page).toHaveURL(/run=110/)
  await expect(page.getByRole("button", { name: "Older runs" })).toBeDisabled()
  await expect(page.getByRole("list", { name: "Runs" }).getByRole("button")).toHaveCount(4)
  await page.goBack()
  await expect(selected).toHaveAttribute("aria-current", "true")
  await page.getByRole("button", { name: "Newer runs" }).click()
  await expect(page).toHaveURL(/run=100/)
  await expect(page.getByRole("region", { name: "Run 100" })).toContainText("FAILED")
})

for (const width of [390, 1280]) {
  test(`Escape clears an archive filter without leaving the selected run at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 840 })
    await page.route("**/api/v1/backups/runs/101/contents**", (route) =>
      route.fulfill({
        json: [
          { name: "config.yml", size: 120, isDir: false },
          { name: "logo.png", size: 2048, isDir: false },
        ],
      }),
    )
    await page.goto("/backups/2?run=101")
    const inspector = page.getByRole("region", { name: "Run 101" })
    await inspector.getByRole("button", { name: "Browse files" }).click()
    const selected = inspector.getByRole("checkbox", { name: "Select config.yml" })
    await selected.click()
    const filter = inspector.getByRole("textbox", { name: "Filter archive entries" })
    await filter.fill("logo")
    await expect(selected).toHaveCount(0)
    await filter.press("Escape")
    await expect(filter).toHaveValue("")
    await expect(filter).toBeFocused()
    await expect(selected).toBeChecked()
    await expect(page).toHaveURL(/run=101/)
    await filter.press("Escape")
    await expect(selected).not.toBeChecked()
    await expect(filter).toBeFocused()
    await expect(page).toHaveURL(/run=101/)
    await filter.press("Escape")
    await expect(page).not.toHaveURL(/run=/)
  })
}

test("a job stays busy after the archive succeeds until the runner releases it", async ({
  page,
}) => {
  let running = true
  const archive = run(173, 3, 60_000, "success", 1234)
  await serveRuns(page, 3, () => ({ runs: [archive], running }))
  await page.setViewportSize({ width: 1280, height: 840 })
  // A manual run can still be busy on a paused schedule.
  await page.goto("/backups/3")
  const identity = page.getByRole("region", { name: "About n8n data" })
  const start = identity.getByRole("button", { name: "Run now" })
  const inspector = page.getByRole("region", { name: "Run 173" })
  await expect(inspector.getByRole("button", { name: "Browse files" })).toBeVisible()
  await expect(start).toBeDisabled()
  await expect(identity).toContainText("running now")
  running = false
  await page.keyboard.press("F5")
  await expect(start).toBeEnabled()
  await expect(identity).not.toContainText("running now")
  await expect(inspector).toContainText("success")
})
