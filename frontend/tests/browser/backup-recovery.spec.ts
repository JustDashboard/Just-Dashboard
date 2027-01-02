import { expect, test, type Page } from "@playwright/test"
import { heldResponse, recordProgress } from "./progress-recording"
import { pickName } from "./workbench-fixture"

const now = "2026-09-16T12:00:00Z"
const image = `sha256:${"a".repeat(64)}`
const plan = {
  image,
  command: ["/app/check-recovery", "/restore/source-0001"],
  schemaVersion: "schema-v1",
  expectedOutputDigest: `sha256:${"b".repeat(64)}`,
  timeoutSeconds: 60,
  maxBytes: 16 * 1024 ** 3,
  automatic: false,
}

const connections = [
  {
    id: 3,
    name: "shop-db",
    driver: "postgres",
    host: "127.0.0.1",
    port: "5432",
    user: "app",
    database: "shop",
    createdAt: now,
  },
  {
    id: 4,
    name: "cache",
    driver: "redis",
    host: "127.0.0.1",
    port: "6379",
    user: "",
    database: "0",
    createdAt: now,
  },
]

const resources = {
  resources: [
    {
      kind: "volume",
      id: "shop_data",
      name: "shop_data",
      detail: "Mounted by shop-db",
      paths: ["/var/lib/docker/volumes/shop_data/_data"],
      suggest: {
        name: "Volume shop_data",
        sources: ["/var/lib/docker/volumes/shop_data/_data"],
        pauseContainers: ["shop-db"],
      },
      coveredBy: [],
      protected: false,
    },
    {
      kind: "dashboard",
      id: "dashboard",
      name: "Just Dashboard",
      detail: "Settings, accounts, saved connections and deployment records",
      paths: ["/var/lib/just-dashboard"],
      suggest: {
        name: "Dashboard data",
        sources: ["/var/lib/just-dashboard"],
        excludes: ["/var/lib/just-dashboard/staging"],
        sqlitePaths: ["/var/lib/just-dashboard/vpsd.db"],
      },
      coveredBy: [
        {
          jobId: 5,
          jobName: "Application backup",
          enabled: true,
          state: "backed_up",
          lastBackupAt: now,
        },
      ],
      protected: true,
      lastBackupAt: now,
    },
  ],
  unavailable: {},
}

async function mockBackups(page: Page, existing = false, started?: Record<string, unknown>) {
  let saved: Record<string, unknown> | null = null
  let checks = 0
  // started is a check the run already has when the page opens.
  let verification: Record<string, unknown> | undefined = started
  const restores: { body: Record<string, unknown>; confirm: string | undefined }[] = []
  const enabled: boolean[] = []
  let job = {
    id: 5,
    revision: 1,
    name: "Application backup",
    sources: ["/srv/app"],
    excludes: [],
    targetKind: "local",
    target: { path: "/var/backups/app" },
    schedule: "0 3 * * *",
    retention: 3,
    retentionDays: 0,
    enabled: true,
    createdAt: now,
    hasCredentials: false,
    recovery: plan,
    databaseDumps: existing ? [3] : [],
    overdue: false,
    stored: { runs: 1, bytes: 1234 },
    lastSuccessAt: now,
  }
  const manifest = {
    version: 1,
    artifactDigest: image,
    complete: true,
    sources: [{ path: "/srv/app", archivePath: "source-0001" }],
    databaseDumps: [
      {
        connectionId: 3,
        name: "shop-db",
        driver: "postgres",
        database: "shop",
        method: "pg_dump",
        file: "shop-postgres.dump",
        archivePath: "database-0001/shop-postgres.dump",
        digest: image,
        bytes: 4096,
      },
    ],
  }
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    let result: unknown = []
    let status = 200
    if (path === "/auth/session") {
      result = {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "system.admin", "service.control", "destructive"],
        user: {
          id: 1,
          username: "operator",
          role: "admin",
          totpEnabled: false,
          disabled: false,
          mustChangePassword: false,
          createdAt: now,
        },
      }
    } else if (path === "/updates/self") {
      result = { current: "0.6.7", latest: "0.6.7" }
    } else if (path === "/databases/") {
      result = connections
    } else if (path === "/backups/resources") {
      result = resources
    } else if (path === "/backups/5/enabled") {
      const body = route.request().postDataJSON() as { enabled: boolean }
      enabled.push(body.enabled)
      job = { ...job, enabled: body.enabled, revision: job.revision + 1 }
      result = job
    } else if (path === "/backups/runs/8/contents") {
      result = [
        { name: "source-0001", size: 0, mode: "0755", isDir: true },
        { name: "source-0001/config.yml", size: 120, mode: "0644", isDir: false },
        { name: "source-0001/uploads", size: 0, mode: "0755", isDir: true },
        { name: "source-0001/uploads/logo.png", size: 2048, mode: "0644", isDir: false },
      ]
    } else if (path === "/backups/runs/8/restore") {
      restores.push({
        body: route.request().postDataJSON(),
        confirm: route.request().headers()["x-confirm"],
      })
      result = { runId: 8, destination: "", entries: 2, bytes: 120, targets: ["/srv/app"] }
    } else if (path === "/backups/runs/8/restore-database") {
      restores.push({
        body: route.request().postDataJSON(),
        confirm: route.request().headers()["x-confirm"],
      })
      result = { connection: "shop-db", database: "shop_drill", output: "restored 1 table" }
    } else if (path === "/backups/") {
      if (route.request().method() === "POST") {
        saved = route.request().postDataJSON()
        const definition = { ...saved }
        delete definition.expectedRevision
        delete definition.expectedRecoveryOutput
        delete definition.secrets
        job = { ...job, ...definition, revision: 1 }
        result = job
        status = 201
      } else {
        result = existing ? [job] : []
      }
    } else if (path === "/backups/5") {
      // The job's own page reads the job itself rather than finding it in the
      // list it used to be opened from.
      if (route.request().method() === "PUT") {
        saved = route.request().postDataJSON()
        if (saved?.expectedRevision !== job.revision) {
          status = 409
          result = {
            error: { code: "backup_job_conflict", message: "The backup job changed" },
          }
        } else {
          const definition = { ...saved }
          delete definition.expectedRevision
          delete definition.expectedRecoveryOutput
          delete definition.secrets
          job = { ...job, ...definition, revision: job.revision + 1 }
          result = job
        }
      } else result = job
    } else if (path === "/backups/5/runs") {
      result = {
        running: false,
        runs: [
          {
            id: 8,
            jobId: 5,
            startedAt: now,
            endedAt: now,
            status: "success",
            artifact: "/var/backups/app/run-8.tgz",
            sizeBytes: 1234,
            trigger: "manual",
            duration: "1s",
            manifest: existing ? manifest : undefined,
            restoreVerification: verification,
          },
        ],
      }
    } else if (path === "/backups/runs/8/log") {
      result = { log: "archive saved" }
    } else if (path === "/backups/runs/8/verify-restore") {
      checks++
      verification = {
        id: checks,
        runId: 8,
        state: checks === 1 ? "failed" : "passed",
        startedAt: now,
        endedAt: now,
        artifactDigest: image,
        manifestDigest: image,
        planDigest: image,
        applicationImage: image,
        schemaVersion: "schema-v1",
        entries: 2,
        bytes: 100,
        cleanupComplete: true,
        trigger: "manual",
        detail:
          checks === 1
            ? "The restored canary was missing."
            : "The application verified the restored canary.",
      }
      status = checks === 1 ? 502 : 200
      result =
        checks === 1
          ? { error: { code: "restore_verification_failed", message: verification.detail } }
          : verification
    }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(result) })
  })
  return {
    saved: () => saved,
    checks: () => checks,
    restores: () => restores,
    enabled: () => enabled,
    job: () => job,
  }
}

/** The job's page, entered from its name in the list. */
async function openJob(page: Page) {
  // The job is a card that opens its page, so its name is a link.
  await page.getByRole("link", { name: "Application backup", exact: true }).click()
  await expect(page).toHaveURL(/\/backups\/5$/)
  await expect(page.getByRole("heading", { name: "Application backup" })).toBeVisible()
}

async function runMenu(page: Page, item: RegExp) {
  // A menu still playing its exit animation would take the trigger press as
  // a click outside and dismiss the menu it was opening.
  await expect(page.getByRole("menu")).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for run 8" }).click()
  await page.getByRole("menuitem", { name: item }).click()
}

/** The new backup's steps: the panel, and its foot of Continue and Create. */
const flow = (page: Page) => page.locator("[data-slot=flow-panel]")
const foot = (page: Page) => page.locator("[data-slot=flow-actions]")
const next = (page: Page) => foot(page).getByRole("button", { name: "Continue", exact: true })
/** Continue, then the next question: a second press before it lands asks the same step again. */
async function onward(page: Page) {
  const asked = await page.getByRole("heading", { level: 1 }).textContent()
  await next(page).click()
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(asked ?? "")
}

test("backup setup records native SQLite sources and an application recovery check", async ({
  page,
}) => {
  const api = await mockBackups(page)
  await page.goto("/backups/new")
  await flow(page).getByRole("textbox", { name: "Or a folder", exact: true }).fill("/srv/app")
  await flow(page).getByRole("button", { name: "Add", exact: true }).click()
  await flow(page)
    .getByRole("button", { name: /^Options/ })
    .click()
  await flow(page)
    .getByRole("textbox", { name: "SQLite files", exact: true })
    .fill("/srv/app/state.sqlite")
  await onward(page)
  await onward(page)
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Application backup")
  // The check is folded away: a first backup has no image digest to give it.
  const check = page.getByRole("button", { name: /^Recovery check/ })
  await expect(check).toContainText("off")
  await expect(page.getByRole("switch", { name: "Application recovery check" })).toBeHidden()
  await check.click()
  await page.getByRole("switch", { name: "Application recovery check" }).click()
  const create = foot(page).getByRole("button", { name: "Create backup", exact: true })
  // Each of its four answers is asked for before the job can be made.
  await expect(create).toBeDisabled()
  await expect(foot(page)).toContainText("The recovery check needs its image.")
  await page.getByRole("textbox", { name: "Application image digest" }).fill(image)
  await expect(foot(page)).toContainText("The recovery check needs its command.")
  await page
    .getByRole("textbox", { name: "Checker executable and arguments (one per line)" })
    .fill("/app/check-recovery\n/restore/source-0001")
  await expect(foot(page)).toContainText("The recovery check needs the schema version.")
  await page.getByRole("textbox", { name: "Expected schema version" }).fill("schema-v1")
  await expect(foot(page)).toContainText(
    "The recovery check needs the output it prints when the data is good.",
  )
  await page.getByRole("textbox", { name: "Expected canary output" }).fill("schema-v1:known-record")
  await page.getByRole("switch", { name: "Verify after every successful backup" }).click()
  await expect(check).toContainText("restores every backup into a container and checks it")
  await create.click()
  await expect(
    page.getByText("Application backup made, and taking its first backup", { exact: true }),
  ).toBeVisible()
  await expect(page).toHaveURL(/\/backups\/5$/)
  expect(api.saved()).toMatchObject({
    sources: ["/srv/app"],
    sqlitePaths: ["/srv/app/state.sqlite"],
    schedule: "0 3 * * *",
    retention: 7,
    retentionDays: 0,
    expectedRecoveryOutput: "schema-v1:known-record",
    recovery: {
      image,
      command: ["/app/check-recovery", "/restore/source-0001"],
      schemaVersion: "schema-v1",
      automatic: true,
    },
  })
})

test("restore verification failure remains visible and a successful retry shows its evidence", async ({
  page,
}) => {
  const api = await mockBackups(page, true)
  await page.goto("/backups")
  await openJob(page)
  await runMenu(page, /Verify restore/)
  await expect(page.getByText("Restore check: failed", { exact: true })).toBeVisible()
  // The newest run is the inspector's without picking it, so the check's
  // reason is beside its verdict as well as in the toast.
  const inspector = page.getByRole("region", { name: "Run 8" })
  await expect(
    inspector.getByText("The restored canary was missing.", { exact: true }),
  ).toBeVisible()
  await runMenu(page, /Verify restore/)
  await expect(page.getByText("Restore check: passed", { exact: true })).toBeVisible()
  // With one run there is no picker. Its check updates in place.
  await expect(page.getByRole("list", { name: "Runs" })).toHaveCount(0)
  await expect(
    inspector.getByText("The application verified the restored canary.", { exact: true }),
  ).toBeVisible()
  await expect(inspector.getByText("Removed", { exact: true })).toBeVisible()
  await expect(inspector.getByText("a person", { exact: true })).toBeVisible()
  expect(api.checks()).toBe(2)
})

test("a restore check Just Hub started says so beside its verdict", async ({ page }) => {
  await mockBackups(page, true, {
    id: 4,
    runId: 8,
    state: "failed",
    startedAt: now,
    endedAt: now,
    artifactDigest: image,
    manifestDigest: image,
    planDigest: image,
    applicationImage: image,
    schemaVersion: "schema-v1",
    entries: 2,
    bytes: 100,
    cleanupComplete: true,
    trigger: "hub_link",
    detail: "the restored application did not return the expected canary",
  })
  await page.goto("/backups")
  await openJob(page)
  const inspector = page.getByRole("region", { name: "Run 8" })
  await expect(inspector.getByText("Restore check: failed", { exact: true })).toBeVisible()
  await expect(inspector.getByText("Started by", { exact: true })).toBeVisible()
  await expect(inspector.getByText("Just Hub", { exact: true })).toBeVisible()
})

test("a restore check that could not run is not drawn as a failed backup", async ({ page }) => {
  await mockBackups(page, true, {
    id: 5,
    runId: 8,
    state: "cleanup_failed",
    startedAt: now,
    endedAt: now,
    artifactDigest: image,
    manifestDigest: image,
    planDigest: image,
    schemaVersion: "schema-v1",
    entries: 2,
    bytes: 100,
    cleanupComplete: false,
    trigger: "hub_link",
    unreachable: true,
    detail: "the restore test stopped: Docker stopped answering",
  })
  await page.goto("/backups")
  await openJob(page)
  const inspector = page.getByRole("region", { name: "Run 8" })
  await expect(inspector.getByText("Restore check: could not run", { exact: true })).toBeVisible()
  await expect(
    inspector.getByText("the restore test stopped: Docker stopped answering", { exact: true }),
  ).toBeVisible()
  await expect(inspector.getByText("Cleanup pending", { exact: true })).toBeVisible()
})

test("a backup job dumps saved databases natively and a run restores one into a drill database", async ({
  page,
}) => {
  const api = await mockBackups(page, true)
  // The two saved connections, as the coverage report offers them: a pick
  // brings the connection's native dump.
  const database = (id: number, name: string) => ({
    kind: "database",
    id: name,
    name,
    detail: connections.find((c) => c.id === id)?.driver,
    connectionId: id,
    suggest: { name, sources: [], databaseDumps: [id] },
    coveredBy: id === 3 ? [{ jobId: 5, jobName: "Application backup", enabled: true }] : [],
    protected: id === 3,
    lastBackupAt: id === 3 ? now : undefined,
  })
  await page.route("**/api/v1/backups/resources", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        resources: [...resources.resources, database(3, "shop-db"), database(4, "cache")],
        unavailable: {},
      }),
    }),
  )
  await page.goto("/backups")
  await expect(page.getByText("1 database dump").first()).toBeVisible()
  // Edit is the job's settings page now, not a dialog over the list.
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page).toHaveURL(/\/backups\/5\/edit$/)
  const shop = page.getByRole("button", { name: pickName("shop-db") })
  const cache = page.getByRole("button", { name: pickName("cache") })
  await expect(shop).toHaveAttribute("aria-pressed", "true")
  await expect(cache).toHaveAttribute("aria-pressed", "false")
  await cache.click()
  await page
    .getByRole("region", { name: "Save changes" })
    .getByRole("button", { name: "Save", exact: true })
    .click()
  await expect(page.getByText("Application backup saved", { exact: true })).toBeVisible()
  expect(api.saved()).toMatchObject({
    expectedRevision: 1,
    sources: ["/srv/app"],
    databaseDumps: [3, 4],
  })
  expect(api.job()).toMatchObject({ revision: 2, databaseDumps: [3, 4] })

  // Saving goes back to the job.
  await expect(page).toHaveURL(/\/backups\/5$/)
  await expect(page.getByRole("heading", { name: "Application backup" })).toBeVisible()
  await runMenu(page, /Restore database/)
  await expect(page.getByRole("combobox", { name: "Database dump" })).toContainText("shop-db")
  await page.getByRole("textbox", { name: "Target database" }).fill("shop_drill")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByText(/replaces the contents of/)).toBeVisible()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await page.getByRole("button", { name: "Restore database", exact: true }).last().click()
  await expect(page.getByText("Restored shop-db into shop_drill", { exact: true })).toBeVisible()
  expect(api.restores()).toEqual([
    { body: { connectionId: 3, database: "shop_drill" }, confirm: undefined },
  ])
})

for (const files of [true, false]) {
  test(`${files ? "file" : "database"} restore keeps the target after cancelling final review`, async ({
    page,
  }) => {
    const api = await mockBackups(page, true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/backups/5?run=8")
    await runMenu(page, files ? /Restore files/ : /Restore database/)
    const form = page.getByRole("dialog", {
      name: files ? "Restore files from run 8" : "Restore a database from run 8",
    })
    const field = form.getByRole("textbox", {
      name: files ? "Destination directory" : "Target database",
    })
    const value = files ? "/srv/" + "long-directory-".repeat(7) : "shop_drill"
    await field.fill(value)
    const next = form.getByRole("button", { name: "Continue" })
    await expect(next).toHaveAttribute("data-variant", "default")
    await next.click()
    const review = page.getByRole("dialog", {
      name: files ? "Restore into a directory" : "Restore shop-db into shop_drill",
    })
    await expect(review).toContainText(value)
    await expect(
      review.getByRole("button", { name: files ? "Restore" : "Restore database", exact: true }),
    ).toHaveAttribute("data-variant", "destructive")
    await review.getByRole("button", { name: "Cancel" }).click()
    await expect(field).toHaveValue(value)
    await expect(next).toBeFocused()
    await form.getByRole("button", { name: "Cancel" }).click()
    await expect(page.getByRole("button", { name: "More actions for run 8" })).toBeFocused()
    expect(api.restores()).toEqual([])
  })
}

// A deployment's data-aware rollback hands the reader here with the dump a
// release's data point names (`?run=&restore=`): that run's database restore
// opens with the dump chosen, behind its own confirmation as ever.
test("a release's data point opens the run's database restore with its dump", async ({ page }) => {
  const api = await mockBackups(page, true)
  await page.goto("/backups/5?run=8&restore=3")
  const restore = page.getByRole("dialog", { name: "Restore a database from run 8" })
  await expect(restore.getByRole("combobox", { name: "Database dump" })).toContainText("shop-db")
  await restore.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByText(/replaces the contents of/)).toBeVisible()
  await page.getByRole("button", { name: "Restore database", exact: true }).last().click()
  await expect(page.getByText("Restored shop-db into shop", { exact: true })).toBeVisible()
  expect(api.restores()).toEqual([{ body: { connectionId: 3 }, confirm: undefined }])
})

for (const query of ["run=&restore=3", "restore=3"]) {
  test(`a remembered run cannot complete a restore link with ?${query}`, async ({ page }) => {
    const api = await mockBackups(page, true)
    const run = page.getByRole("region", { name: "Run 8" })
    await page.goto("/backups/5?run=8")
    await expect(run).toBeVisible()
    await page.goto(`/backups/5?${query}`)
    await expect(page).toHaveURL(/\/backups\/5\?run=8$/)
    await expect(run).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await page.reload()
    await expect(run).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(api.restores()).toEqual([])
  })
}

test("a missing run offers no other run’s actions or restore request", async ({ page }) => {
  const api = await mockBackups(page, true)
  await page.goto("/backups/5?run=7&restore=3")
  await expect(page.getByText("Run unavailable")).toBeVisible()
  await expect(page.getByRole("region", { name: "Run 8" })).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.getByRole("button", { name: /^Run 8,/ }).click()
  await expect(page).toHaveURL(/\/backups\/5\?run=8$/)
  await expect(page.getByRole("region", { name: "Run 8" })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(api.restores()).toEqual([])
})

test("coverage lists what the server has and writes a job for an unprotected volume", async ({
  page,
}) => {
  const api = await mockBackups(page, true)
  await page.goto("/backups")
  // The Coverage head counts the current backup of the dashboard.
  await expect(page.getByText("1 of 2 current", { exact: true })).toBeVisible()
  await expect(page.getByText("shop_data", { exact: true })).toBeVisible()
  await expect(page.getByText("shop_data has no backup", { exact: true })).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  // Every thing on the server is a card: one nothing covers opens a new
  // backup with it picked, which brings its folder and the container to pause.
  await page.getByRole("link", { name: "Back up shop_data" }).click()
  await expect(page).toHaveURL(/\/backups\/new\?resource=volume%3Ashop_data$/)
  const volume = flow(page).getByRole("button", { name: pickName("shop_data") })
  await expect(volume).toHaveAttribute("aria-pressed", "true")
  await flow(page)
    .getByRole("button", { name: /^Options/ })
    .click()
  await expect(page.getByRole("checkbox", { name: "Pause shop-db" })).toBeChecked()
  // Picking the dashboard adds its folder, its exclusion and its SQLite snapshot too.
  const dashboard = flow(page).getByRole("button", { name: pickName("Just Dashboard") })
  await expect(dashboard).toContainText("in Application backup")
  await dashboard.click()
  await expect(page.getByRole("textbox", { name: "SQLite files", exact: true })).toHaveValue(
    "/var/lib/just-dashboard/vpsd.db",
  )
  await expect(page.getByRole("textbox", { name: "Leave out", exact: true })).toHaveValue(
    "/var/lib/just-dashboard/staging",
  )
  const summary = page.getByRole("region", { name: "This backup" })
  await expect(summary).toContainText("shop_data")
  await expect(summary).toContainText("Just Dashboard")
  await expect(summary).toContainText("shop-db is paused while the archive is written.")
  await onward(page)
  await onward(page)
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Volume shop_data and 1 more",
  )
  await foot(page).getByRole("button", { name: "Create backup", exact: true }).click()
  await expect(
    page.getByText("Volume shop_data and 1 more made, and taking its first backup", {
      exact: true,
    }),
  ).toBeVisible()
  expect(api.saved()).toMatchObject({
    name: "Volume shop_data and 1 more",
    sources: ["/var/lib/docker/volumes/shop_data/_data", "/var/lib/just-dashboard"],
    excludes: ["/var/lib/just-dashboard/staging"],
    sqlitePaths: ["/var/lib/just-dashboard/vpsd.db"],
    pauseContainers: ["shop-db"],
  })
})

test("a job is paused from its menu and files are put back in place or restored as a subset", async ({
  page,
}) => {
  const api = await mockBackups(page, true)
  await page.goto("/backups")
  await page.getByRole("button", { name: "More actions for Application backup" }).click()
  await page.getByRole("menuitem", { name: /Pause schedule/ }).click()
  await expect(page.getByText("Application backup paused", { exact: true })).toBeVisible()
  expect(api.enabled()).toEqual([false])
  expect(api.job()).toMatchObject({ enabled: false, revision: 2 })

  await openJob(page)
  await runMenu(page, /Restore files/)
  await page.getByRole("combobox", { name: "Where" }).click()
  await page.getByRole("option", { name: "Back where the files came from" }).click()
  await expect(page.getByText("source-0001 → /srv/app", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText("Restored 2 entries (120 B)", { exact: true })).toBeVisible()
  expect(api.restores()).toEqual([{ body: { inPlace: true, paths: [] }, confirm: undefined }])

  // One file out of the archive, into a directory of the operator's choosing.
  await page.getByRole("button", { name: "Browse files" }).click()
  await expect(page.getByText("4 entries", { exact: true })).toBeVisible()
  await page.getByRole("checkbox", { name: "Select source-0001/config.yml" }).click()
  await page.getByRole("button", { name: "Restore 1 selected…" }).click()
  await page.getByRole("textbox", { name: "Destination directory" }).fill("/srv/restore")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText("Restored 2 entries (120 B)", { exact: true }).last()).toBeVisible()
  expect(api.restores().at(-1)).toEqual({
    body: { destination: "/srv/restore", inPlace: false, paths: ["source-0001/config.yml"] },
    confirm: undefined,
  })
})

test("workspace: archive ranges and the selected run survive Back and reload", async ({ page }) => {
  await mockBackups(page)
  await page.goto("/backups/5")
  await page.getByRole("button", { name: "Browse files" }).click()
  await expect(page).toHaveURL(/run=8/)
  const boxes = page.getByRole("checkbox", { name: /^Select source-/ })
  await boxes.nth(1).click()
  await boxes.nth(3).click({ modifiers: ["Shift"] })
  await expect(page.getByRole("button", { name: "Restore 3 selected…" })).toBeVisible()
  await boxes.nth(1).focus()
  await page.keyboard.press("Shift+ArrowDown")
  await expect(boxes.nth(2)).toBeFocused()
  await page.reload()
  await expect(page).toHaveURL(/run=8/)
  await expect(page.getByRole("button", { name: "Restore 3 selected…" })).toBeVisible()
  await boxes.first().focus()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: /Restore \d+ selected/ })).toHaveCount(0)
  await expect(page).toHaveURL(/run=8/)
  await page.keyboard.press("Escape")
  await expect(page).not.toHaveURL(/run=/)
})

for (const action of ["files", "database"]) {
  test(`progress: backup ${action} restore stays in its confirmation until it finishes`, async ({
    page,
  }) => {
    await mockBackups(page, true)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/backups")
    await openJob(page)
    const path = action === "files" ? "/backups/runs/8/restore" : "/backups/runs/8/restore-database"
    const held = await heldResponse(
      page,
      path,
      action === "files"
        ? { entries: 2, bytes: 120, destination: "/srv/restore" }
        : { output: "Restored" },
    )
    await runMenu(page, action === "files" ? /Restore files/ : /Restore database/)
    if (action === "files")
      await page
        .getByRole("textbox", { name: "Destination directory", exact: true })
        .fill("/srv/restore")
    else await page.getByRole("textbox", { name: "Target database" }).fill("shop_drill")
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    const start = () =>
      page
        .getByRole("dialog")
        .getByRole("button", {
          name: action === "files" ? "Restore" : "Restore database",
          exact: true,
        })
        .click()
    const progress = page.locator("[data-slot=operation-progress]")
    await recordProgress(page, `backup-${action}`, start, progress, async () => {
      held.release()
      await expect(progress).toHaveCount(0)
    })
  })
}
