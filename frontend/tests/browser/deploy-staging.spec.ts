import { expect, test, type Page, type Route } from "@playwright/test"
import { holdRead, INTERNAL, leave, nextRound, open, slowly } from "./instant-fixture"
import { expectPhoneBack } from "./phone-screen"
import {
  deployment,
  healthyOperations,
  mockProject,
  now,
  pasteResponsePage,
  previewEnvironment,
  project,
  projectPullRequests,
  pullRequest,
  saveBar,
} from "./deploy-fixture"

/**
 * Staging and promotion over the mocked project: adding staging from the
 * header, the switch that every page then reads through, the Promote
 * confirmation with the image's own id and production's configuration
 * difference, a production that takes only promotions, and the release a
 * promotion made being marked as one.
 */

const imageId = `sha256:${"ab".repeat(32)}`
const production = {
  id: 12,
  name: "Production",
  slug: "production",
  kind: "production",
  desiredRevision: 3,
  liveReleaseId: 20,
  createdAt: now,
}
const staging = {
  id: 13,
  name: "Staging",
  slug: "staging",
  kind: "staging",
  desiredRevision: 1,
  liveReleaseId: 31,
  createdAt: now,
}
const stagingRun = {
  id: 96,
  runNumber: 6,
  projectId: 7,
  environmentId: 13,
  state: "succeeded",
  operation: "deploy",
  trigger: "git_push",
  actor: "git-monitor",
  requestedAt: now,
  endedAt: now,
  cancelRequested: false,
  planRevision: 1,
  priority: 500,
  slotClass: "heavy",
  releaseId: 31,
  sourceRevision: "f00dbabe1234567890abcdef1234567890abcdef",
  metadata: {
    commit: { sha: "f00dbabe1234567890abcdef1234567890abcdef", subject: "Faster checkout" },
  },
}
const stagingRelease = {
  id: 31,
  projectId: 7,
  environmentId: 13,
  number: 2,
  runId: 96,
  state: "live",
  planRevision: 1,
  sourceRevision: stagingRun.sourceRevision,
  imageDigest: imageId,
  configDigest: `sha256:${"c".repeat(64)}`,
  variablesDigest: `sha256:${"d".repeat(64)}`,
  strategy: "blue_green",
  expectedDowntime: false,
  createdAt: now,
  activatedAt: now,
  pinned: false,
}

const promotion = {
  environmentId: 13,
  environmentName: "Staging",
  releaseId: 31,
  releaseNumber: 2,
  runId: 96,
  imageId,
  imageDigest: imageId,
}
/** Staging's release #2 when it was a pull request preview's image, promoted. */
const previewPromotion = {
  environmentId: 52,
  environmentName: "Preview 42",
  releaseId: 520,
  releaseNumber: 1,
  runId: 520,
  imageId,
  imageDigest: imageId,
  sourceRevision: pullRequest.headSha,
  sourceKind: "preview",
  preview: { number: 42, url: pullRequest.url, repository: "acme/api", approvedBy: "mira" },
}

const promotionRun = {
  ...stagingRun,
  id: 97,
  runNumber: 7,
  environmentId: 12,
  operation: "promote",
  trigger: "manual",
  actor: "operator",
  releaseId: 20,
  metadata: { promotion },
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

/** The staging half of the project, layered over the fixture's production. */
async function mockStaging(
  page: Page,
  options: {
    exists?: boolean
    promotionOnly?: boolean
    promoted?: boolean
    idle?: boolean
    refused?: boolean
    retained?: typeof stagingRelease
    /** Staging's live release is a pull request preview's image. */
    fromPreview?: boolean
  } = {},
) {
  let exists = options.exists ?? true
  const liveRun = options.fromPreview
    ? {
        ...stagingRun,
        operation: "promote",
        trigger: "manual",
        actor: "operator",
        sourceRevision: pullRequest.headSha,
        metadata: { promotion: previewPromotion },
      }
    : stagingRun
  const liveRelease = options.fromPreview
    ? { ...stagingRelease, sourceRevision: pullRequest.headSha, promotion: previewPromotion }
    : stagingRelease
  const requests: { method: string; path: string; body?: unknown }[] = []
  await page.route("**/api/v1/deploy/7**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = request.method()
    if (method !== "GET") requests.push({ method, path, body: request.postDataJSON() })
    if (path === "/deploy/7/environments" && method === "GET") {
      return json(route, [
        { ...production, promotionOnly: options.promotionOnly },
        ...(exists ? [staging] : []),
      ])
    }
    if (path === "/deploy/7/environments" && method === "POST") {
      exists = true
      return json(
        route,
        {
          environment: staging,
          copied: ["NODE_ENV"],
          skipped: [
            {
              name: "API_TOKEN",
              kind: "variable",
              reason: "A secret: production's value stays in production.",
            },
            {
              name: "database_connection 4",
              kind: "database",
              reason: "Production's database: staging's release tasks would migrate it.",
            },
          ],
          adjusted: ["/data mounts a new, empty volume jd-staging-e13-1a2b instead of api-data."],
        },
        201,
      )
    }
    if (path === "/deploy/7" && url.searchParams.get("environment") === "13") {
      expect(url.searchParams.get("log")).toBe("false")
      return json(route, {
        project,
        running: false,
        deployment: {
          ...deployment,
          environmentId: 13,
          environmentName: "Staging",
          environmentKind: "staging",
          desiredRevision: 1,
          liveReleaseId: 31,
          livePlanRevision: 1,
          pendingChanges: false,
          sourceRef: "staging",
          endpoint: "https://staging.api.example.test",
          activeRun: undefined,
          lastRun: liveRun,
        },
      })
    }
    if (path === "/deploy/7" && !url.searchParams.has("environment") && options.idle) {
      return json(route, {
        project,
        running: false,
        deployment: { ...deployment, activeRun: undefined, pendingChanges: false },
      })
    }
    if (path === "/deploy/7/runs" && !url.searchParams.has("environment") && options.promoted) {
      return json(route, { runs: [promotionRun], running: false })
    }
    if (path === "/deploy/7/runs" && url.searchParams.get("environment") === "13") {
      return json(route, { runs: [liveRun], running: false })
    }
    if (path === "/deploy/7/environments/13/releases")
      return json(route, options.retained ? [liveRelease, options.retained] : [liveRelease])
    if (path === "/deploy/7/environments/13/runs" && method === "POST")
      return json(route, { ...stagingRun, id: 101, state: "queued" }, 202)
    if (path === "/deploy/7/environments/12/releases" && options.promoted) {
      return json(route, [
        {
          ...stagingRelease,
          id: 20,
          environmentId: 12,
          number: 20,
          runId: 97,
          promotion,
        },
      ])
    }
    if (path === "/deploy/7/environments/12/promotion" && options.refused) {
      return json(
        route,
        {
          error: {
            code: "promotion_source",
            message: "only a successful, retained staging release can be promoted",
          },
        },
        409,
      )
    }
    if (path === "/deploy/7/environments/12/promotion") {
      return json(route, {
        source: {
          environmentId: 13,
          environmentName: "Staging",
          release:
            options.retained?.id === Number(url.searchParams.get("releaseId"))
              ? options.retained
              : stagingRelease,
          imageId,
          imageDigest: imageId,
          imageSizeBytes: 187_000_000,
          imagePresent: true,
        },
        target: {
          environmentId: 12,
          environmentName: "Production",
          liveRelease: { ...stagingRelease, id: 20, environmentId: 12, number: 20 },
          desiredRevision: 3,
          activeRuns: 0,
          promotionOnly: false,
          pendingChanges: [],
          releaseTasks: ["migrate"],
          rehearsal: true,
        },
        detail: {
          status: "available",
          fields: [
            { field: "image", from: "same", to: "same", changed: false },
            { field: "memory limit", from: "256 MiB", to: "1024 MiB", changed: true },
          ],
          variables: [
            { name: "API_TOKEN", change: "added", secret: true },
            { name: "DATABASE_URL", change: "changed", secret: true },
            { name: "NODE_ENV", change: "unchanged", secret: true },
          ],
          dependencies: [],
          checks: [],
          domains: [{ name: "api.example.test", change: "added" }],
        },
        blockers: [],
      })
    }
    if (path === "/deploy/7/environments/12/promote" && method === "POST") {
      return json(route, { ...stagingRun, id: 99, environmentId: 12, operation: "promote" }, 202)
    }
    return route.fallback()
  })
  return requests
}

for (const lookup of ["delayed", "failed"]) {
  test(`a staging link cannot act on remembered production while the lookup is ${lookup}`, async ({
    page,
  }) => {
    await mockProject(page)
    const requests = await mockStaging(page, { exists: false })
    await page.goto("/deploy/7")
    const header = page.locator("[data-slot=project-header]")
    const command = header.getByRole("button", { name: "Deploy changes" })
    await expect(command).toBeEnabled()
    // Both re-entering the project and a query-only navigation in the same
    // layout must ask again. Another client added staging in the meantime.
    if (lookup === "delayed") await leave(page)
    const held = Promise.withResolvers<void>()
    let failed = lookup === "failed"
    await page.route("**/api/v1/deploy/7/environments", async (route) => {
      await held.promise
      return failed ? json(route, INTERNAL, 500) : json(route, [production, staging])
    })
    const asked = page.waitForRequest("**/api/v1/deploy/7/environments")
    await open(page, "/deploy/7?env=staging")
    await asked
    await slowly(header).toHaveAttribute("aria-busy", "true")
    await expect(command).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Deployment actions" })).toHaveCount(0)
    held.resolve()
    if (failed) {
      await expect(page.getByText("Could not read deployment environments")).toBeVisible()
      await expect(command).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Deployment actions" })).toHaveCount(0)
      failed = false
      await page.getByRole("button", { name: "Try again", exact: true }).click()
    }
    await expect(page.getByRole("radio", { name: "Staging" })).toBeChecked()
    await header.getByRole("button", { name: "Redeploy", exact: true }).click()
    await expect(page).toHaveURL(/\/deploy\/7\/runs\/101$/)
    expect(requests.map(({ path }) => path)).toEqual(["/deploy/7/environments/13/runs"])
  })
}

test("a missing staging link offers production only by deliberate choice", async ({ page }) => {
  await mockProject(page)
  const requests = await mockStaging(page, { exists: false })
  await page.goto("/deploy/7?env=staging")
  await expect(page.getByText("This project has no staging environment")).toBeVisible()
  await expect(page.getByRole("button", { name: "Deployment actions" })).toHaveCount(0)
  await page.getByRole("button", { name: "Open production" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\?env=production$/)
  await expect(page.getByRole("button", { name: "Deployment actions" })).toBeVisible()
  expect(requests).toEqual([])
})

test("recreated staging starts without the removed environment's command or domain password", async ({
  page,
}) => {
  const server = await mockProject(page)
  const requests = await mockStaging(page)
  let id = 13
  await page.route("**/api/v1/deploy/7/environments", (route) =>
    json(route, id ? [production, { ...staging, id }] : [production]),
  )
  await page.route("**/api/v1/deploy/7?environment=14&log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: {
        ...deployment,
        environmentId: 14,
        environmentName: "Staging",
        environmentKind: "staging",
        activeRun: undefined,
      },
    }),
  )
  await page.route(/\/deploy\/7\/environments\/(13|14)\/configuration$/, (route) => {
    const saved = server.configuration()
    return json(route, {
      ...saved,
      runtime: { ...saved.runtime, command: [id === 13 ? "original" : "replacement"] },
      domains: [{ hostname: "staging.api.example.test", https: true, ownership: "managed" }],
      revision: 1,
      variables: [],
      pending: { pending: false, desiredRevision: 1, changes: [] },
    })
  })
  const runtime = "/deploy/7/settings/runtime?env=staging"
  await page.goto(runtime)
  const command = page.locator("#runtime-command")
  await expect(command).toHaveValue("original")
  await command.fill("unsaved command")
  await expect(saveBar(page)).toBeVisible()
  await open(page, "/deploy/7/settings/domains?env=staging")
  const toggle = page.getByRole("button", { name: "Password on staging.api.example.test" })
  await toggle.click()
  await page.getByLabel("User name").fill("stage")
  const password = page.locator("#domain-password-0")
  await password.fill("only for the old staging")
  await page.keyboard.press("Escape")
  await expect(saveBar(page)).toBeVisible()

  // Another client removes it, then adds a different environment on the same hostname.
  id = 0
  await nextRound(page)
  await expect(page.getByText("This project has no staging environment")).toBeVisible()
  id = 14
  await nextRound(page)
  await slowly(toggle).toHaveAttribute("aria-pressed", "false")
  await expect(saveBar(page)).toHaveCount(0)
  await toggle.click()
  await expect(password).toHaveValue("")
  await page.keyboard.press("Escape")
  await open(page, runtime)
  await expect(command).toHaveValue("replacement")
  await expect(saveBar(page)).toHaveCount(0)
  expect(requests).toEqual([])
})

for (const motion of ["reduce", "no-preference"] as const) {
  test(`the header waits for its environment switch and keeps keyboard focus with ${motion} motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await page.setViewportSize({ width: motion === "reduce" ? 1440 : 390, height: 900 })
    await mockProject(page)
    await mockStaging(page)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/deploy/7/environments", async (route) => {
      await held
      return route.fallback()
    })
    const projectRead = page.waitForResponse((response) =>
      response.url().endsWith("/api/v1/deploy/7?log=false"),
    )
    await page.goto("/deploy/7", { waitUntil: "domcontentloaded" })
    await projectRead
    const identity = page.locator("[data-slot=project-header]")
    await expect(identity).toHaveAttribute("aria-busy", "true")
    const height = (await identity.boundingBox())!.height
    release()
    const group = page.getByRole("radiogroup", { name: "Environment" })
    const prod = group.getByRole("radio", { name: "Production" })
    const stage = group.getByRole("radio", { name: "Staging" })
    await expect(prod).toBeChecked()
    expect((await identity.boundingBox())!.height).toBeCloseTo(height, 0)
    await prod.press("ArrowRight")
    await expect(page.getByText("staging.api.example.test").first()).toBeVisible()
    await expect(stage).toBeChecked()
    await expect(stage).toBeFocused()
    await stage.press("ArrowLeft")
    await expect(prod).toBeChecked()
    await expect(prod).toBeFocused()
  })
}

test("environment arrows keep separate drafts for the same hosted response", async ({ page }) => {
  const mock = await mockProject(page, { runtimePlan: { errorPages: [502] } })
  const writes = await mockStaging(page)
  await page.route("**/api/v1/deploy/7/environments/13/**", (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const url = new URL(route.request().url())
    if (url.pathname.endsWith("/configuration"))
      return json(route, {
        ...mock.configuration(),
        revision: 1,
        domains: [{ hostname: "staging.api.example.test", https: true, ownership: "managed" }],
        variables: [],
        pending: { pending: false, changes: [] },
      })
    if (url.pathname.endsWith("/maintenance")) return json(route, mock.maintenance())
    if (url.pathname.endsWith("/pages/502"))
      return json(route, { page: "502", content: "<h1>Staging saved</h1>", custom: true })
    return route.fallback()
  })
  await page.goto("/deploy/7/settings/domains")
  const production = page.getByRole("radio", { name: "Production" })
  const staging = page.getByRole("radio", { name: "Staging" })
  const gateway = page.getByRole("button", { name: "Edit 502 Bad gateway" })
  const editor = page.getByRole("dialog", { name: /^502 Bad gateway/ })
  const preview = editor.getByTitle("Preview of 502 Bad gateway")
  const cancel = editor.getByRole("button", { name: "Cancel" })
  const edit = async (before: string, value: string) => {
    await gateway.click()
    const lines = editor.locator(".monaco-editor .view-lines")
    await expect(lines).toContainText(before, { timeout: 20_000 })
    await lines.click()
    await pasteResponsePage(page, value)
    await expect(preview).toHaveAttribute("srcdoc", value)
    await cancel.click()
  }
  const liveDraft = "<h1>Production draft</h1>"
  const stageDraft = "<h1>Staging draft</h1>"
  await edit("Shipped", liveDraft)
  await production.press("ArrowRight")
  await expect(staging).toBeChecked()
  await expect(staging).toBeFocused()
  await edit("Staging saved", stageDraft)
  expect(
    await page.evaluate(() =>
      /Production draft|Staging draft/.test(
        JSON.stringify([location.href, history.state, localStorage, sessionStorage]),
      ),
    ),
  ).toBe(false)
  // Production changed elsewhere while the operator was looking at staging.
  mock.routePages()["502"] = "<h1>Updated production</h1>"
  await staging.press("ArrowLeft")
  await expect(production).toBeChecked()
  await expect(production).toBeFocused()
  await gateway.click()
  await expect(preview).toHaveAttribute("srcdoc", liveDraft)
  await expect(editor.getByText("The saved page has changed")).toBeVisible()
  await editor.getByRole("button", { name: "Reset draft" }).click()
  await page
    .getByRole("dialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard", exact: true })
    .click()
  await expect(preview).toHaveAttribute("srcdoc", mock.routePages()["502"])
  await cancel.click()
  await staging.click()
  await expect(staging).toBeChecked()
  await gateway.click()
  await expect(preview).toHaveAttribute("srcdoc", stageDraft)
  expect(writes).toEqual([])
})

for (const width of [390, 1440]) {
  const stagingLink = "/deploy/7?env=staging&range=1h#project-environment"
  const productionLink = "/deploy/7?env=production&range=1h#project-environment"

  async function openStagingProject(page: Page) {
    await page.setViewportSize({ width, height: 900 })
    await mockProject(page)
    await mockStaging(page)
    await page.goto(stagingLink)
    const group = page.getByRole("radiogroup", { name: "Environment" })
    const stage = group.getByRole("radio", { name: "Staging" })
    const prod = group.getByRole("radio", { name: "Production" })
    const domain = page.getByText("staging.api.example.test").first()
    await expect(stage).toBeChecked()
    await expect(domain).toBeVisible()
    return { stage, prod, domain }
  }

  test(`project links, Back and a deliberate environment switch agree at ${width}px`, async ({
    page,
  }) => {
    const { stage, prod, domain } = await openStagingProject(page)
    await page.evaluate((url) => window.history.pushState(null, "", url), productionLink)
    await expect(prod).toBeChecked()
    await expect(domain).not.toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(stagingLink)
    await expect(stage).toBeChecked()
    await expect(domain).toBeVisible()
    await prod.click()
    await expect(prod).toBeChecked()
    await expect(page).toHaveURL(productionLink)
    await page.reload()
    await expect(prod).toBeChecked()
    await expect(domain).not.toBeVisible()
  })

  test(`a bare project link honours a switch from staging to production at ${width}px`, async ({
    page,
  }) => {
    const { prod, domain } = await openStagingProject(page)
    await prod.click()
    await expect(page).toHaveURL(productionLink)
    // Load a fresh document so the preceding page's checked radio cannot satisfy the assertion.
    await page.goto("/deploy/7")
    await expect(prod).toBeChecked()
    await expect(prod).toBeEnabled()
    await expect(domain).not.toBeVisible()
  })

  test(`a bare project link inherits staging and remembers a switch at ${width}px`, async ({
    page,
  }) => {
    const { stage, prod, domain } = await openStagingProject(page)
    // Starting on staging distinguishes the remembered choice from the production default.
    await page.evaluate(() => window.history.pushState(null, "", "/deploy/7"))
    await page.reload()
    await expect(stage).toBeChecked()
    await expect(domain).toBeVisible()
    await prod.click()
    await expect(prod).toBeChecked()
    await expect(domain).not.toBeVisible()
    await expect(page).toHaveURL("/deploy/7")
    await stage.click()
    await expect(stage).toBeChecked()
    await expect(page).toHaveURL("/deploy/7")
    await page.reload()
    await expect(stage).toBeChecked()
    await expect(domain).toBeVisible()
  })
}

test("a missing staging link and Back never open production without a choice", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page, { exists: false })
  const reads: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (/^\/api\/v1\/deploy\/7(\/runs|\/operations)?$/.test(url.pathname))
      reads.push(url.pathname + url.search)
  })
  const stagingLink = "/deploy/7?env=staging&range=1h#project-environment"
  const productionLink = "/deploy/7?env=production&range=1h#project-environment"
  await page.goto(stagingLink)
  const absent = page.getByText("This project has no staging environment")
  const actions = page.getByRole("button", { name: "Deployment actions" })
  await expect(absent).toBeVisible()
  await expect(actions).toHaveCount(0)
  expect(reads).toEqual([])

  await page.evaluate((url) => window.history.pushState(null, "", url), productionLink)
  await expect(actions).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(stagingLink)
  await expect(absent).toBeVisible()
  await expect(actions).toHaveCount(0)
  await page.getByRole("button", { name: "Open production" }).click()
  await expect(page).toHaveURL(productionLink)
  await expect(actions).toBeVisible()
})

test("removing staging on a poll withdraws its commands until staging returns", async ({
  page,
}) => {
  await page.clock.install()
  await mockProject(page)
  await mockStaging(page)
  const link = "/deploy/7?env=staging"
  await page.goto(link)
  const promote = page.getByRole("button", { name: "Promote", exact: true })
  await expect(promote).toBeVisible()
  await page.route("**/api/v1/deploy/7/environments", (route) => json(route, [production]), {
    times: 1,
  })
  await page.clock.fastForward(31_000)
  await expect(page.getByText("This project has no staging environment")).toBeVisible()
  await expect(page).toHaveURL(link)
  await expect(promote).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Deployment actions" })).toHaveCount(0)
  await page.getByRole("button", { name: "Check again" }).click()
  await expect(promote).toBeVisible()
  await expect(page.getByRole("radio", { name: "Staging" })).toBeChecked()
})

for (const when of ["on entry", "on a later poll"]) {
  test(`a production summary cannot supply commands for a staging link ${when}`, async ({
    page,
  }) => {
    await mockProject(page)
    const writes = await mockStaging(page)
    const link = "/deploy/7?env=staging"
    const promote = page.getByRole("button", { name: "Promote", exact: true })
    if (when === "on a later poll") {
      await page.goto(link)
      await expect(promote).toBeVisible()
    }
    await page.route(
      ({ pathname, searchParams }) =>
        pathname === "/api/v1/deploy/7" && searchParams.get("environment") === "13",
      (route) => json(route, { project, running: false, deployment }),
      { times: 1 },
    )
    if (when === "on entry") await page.goto(link)
    else await nextRound(page)
    await expect(
      page.getByText("The project did not return the requested staging environment."),
    ).toBeVisible()
    await expect(promote).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Deployment actions" })).toHaveCount(0)
    await page.getByRole("button", { name: "Try again", exact: true }).click()
    await expect(promote).toBeVisible()
    await expect(page.getByRole("radio", { name: "Staging" })).toBeChecked()
    expect(writes).toEqual([])
  })
}

test("a retained staging run waits for its own domains before naming any in rollback", async ({
  page,
}) => {
  await mockProject(page)
  const retained = { ...stagingRelease, id: 30, number: 1, runId: 95, state: "retained" }
  const writes = await mockStaging(page, { retained })
  const snapshot = {
    run: { ...stagingRun, id: 95, runNumber: 5, releaseId: retained.id },
    steps: [],
  }
  await page.route("**/api/v1/deploy/7/runs/95", (route) => json(route, snapshot))
  await page.routeWebSocket(/\/api\/v1\/deploy\/7\/runs\/95\/stream/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", data: snapshot, ts: Date.now() }))
  })
  const lookedUp = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/7/environments", async (route) => {
    await lookedUp.promise
    return route.fallback()
  })
  const operations: (string | null)[] = []
  const observed = Promise.withResolvers<void>()
  const changed = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/7/operations*", async (route) => {
    const id = new URL(route.request().url()).searchParams.get("environment")
    operations.push(id)
    if (id !== "13") return route.fallback()
    if (operations.length > 1) {
      await changed.promise
      return json(route, {
        ...healthyOperations,
        releaseId: 32,
        domains: { status: "available", domains: [] },
      })
    }
    await observed.promise
    const siteName = "just-dashboard-env-13.conf"
    return json(route, {
      ...healthyOperations,
      releaseId: 31,
      domains: {
        status: "available",
        siteName,
        domains: [
          {
            hostname: "stage.example.test",
            https: true,
            ownership: "managed",
            route: "served",
            servedBy: siteName,
            certificate: "valid",
          },
        ],
      },
    })
  })

  const releases = page.waitForResponse("**/api/v1/deploy/7/environments/13/releases*")
  await page.goto("/deploy/7/runs/95")
  await releases
  await page.getByRole("button", { name: "More actions for Deployment #5" }).click()
  await page.getByRole("menuitem", { name: "Roll back to this release" }).click()
  const dialog = page.getByRole("dialog", { name: "Roll back to release #1" })
  await expect(dialog).toContainText(`${project.name} · Environment #13`)
  const domains = dialog.getByRole("region", { name: "Domains" })
  await expect(domains).toHaveText("Domains not confirmed")
  expect(operations).toEqual([])
  lookedUp.resolve()
  await expect(dialog).toContainText(`${project.name} · Staging`)
  await expect.poll(() => operations).toEqual(["13"])
  await expect(domains).toHaveText("Domains not confirmed")
  observed.resolve()
  await expect(domains).toContainText("stage.example.test")

  // The same environment now has a different live release. Neither the old
  // observation nor the still-saved endpoint can confirm its public domains.
  const summary = Promise.withResolvers<void>()
  await page.route(
    ({ pathname, searchParams }) =>
      pathname === "/api/v1/deploy/7" && searchParams.get("environment") === "13",
    async (route) => {
      await summary.promise
      return json(route, {
        project,
        running: false,
        deployment: {
          ...deployment,
          environmentId: 13,
          environmentName: "Staging",
          environmentKind: "staging",
          liveReleaseId: 32,
          endpoint: "https://saved.example.test",
          activeRun: undefined,
        },
      })
    },
  )
  await page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")))
  await expect(domains).toHaveText("Domains not confirmed")
  expect(operations).toEqual(["13"])
  summary.resolve()
  await expect.poll(() => operations).toEqual(["13", "13"])
  await expect(domains).toHaveText("Domains not confirmed")
  changed.resolve()
  await expect(domains).toHaveText("The live release has no public domains")
  expect(writes).toEqual([])
})

test("a settings shortcut keeps the requested project environment and section", async ({
  page,
}) => {
  await mockProject(page)
  await mockStaging(page)
  await page.goto("/deploy/7/settings?env=staging#automatic-deployment")
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/general\?env=staging#automatic-deployment$/)
  await expect(page.getByRole("radio", { name: "Staging", exact: true })).toBeChecked()
})

test("staging is added from the header, read through the switch and promoted with its image id", async ({
  page,
}) => {
  await mockProject(page)
  const requests = await mockStaging(page, { exists: false })
  await page.goto("/deploy/7")

  await page.getByRole("button", { name: "Deployment actions" }).click()
  await page.getByRole("menuitem", { name: "Add staging environment…" }).click()
  const add = page.getByRole("dialog", { name: "Add a staging environment" })
  await expect(add.getByText("Database links: link a database of staging's own")).toBeVisible()
  await add.getByLabel("Domain").fill("staging.api.example.test")
  await add.getByRole("button", { name: "Add staging" }).click()
  await expect(page.getByRole("dialog", { name: "Staging is ready" })).toBeVisible()
  expect(requests.find((entry) => entry.path === "/deploy/7/environments")?.body).toEqual({
    kind: "staging",
    domain: "staging.api.example.test",
    copySecrets: false,
  })
  await expect(page.getByText("API_TOKEN")).toBeVisible()
  await page.getByRole("button", { name: "Open staging" }).click()

  const environment = page.getByRole("radiogroup", { name: "Environment" })
  await expect(environment.getByRole("radio", { name: "Staging" })).toBeChecked()
  await expect(page.getByText("staging.api.example.test").first()).toBeVisible()

  await page.getByRole("button", { name: "Promote", exact: true }).click()
  const confirm = page.getByRole("dialog", { name: "Promote staging release #2" })
  await expect(confirm.getByText(imageId)).toBeVisible()
  await expect(confirm).toContainText(`${project.name} · Production`)
  await expect(confirm.getByRole("listitem").filter({ hasText: "API_TOKEN" })).toContainText(
    "only in production",
  )
  await expect(confirm.getByText("a different value")).toBeVisible()
  await expect(confirm.getByText("Production's release tasks run first")).toBeVisible()
  await expect(
    confirm.getByText(/rehearsed first in this image against a copy of production's database/),
  ).toBeVisible()
  await expect(confirm.getByText("NODE_ENV")).toHaveCount(0)
  await confirm.getByRole("button", { name: "Promote to production" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/99$/)
  expect(requests.find((entry) => entry.path.endsWith("/promote"))?.body).toEqual({ releaseId: 31 })
})

for (const [volumes, sentence] of [
  [false, "Staging's containers and its route are removed."],
  [true, "Staging's containers, its route and its volumes are removed."],
] as const)
  test(`removing staging ${volumes ? "with" : "without"} volumes says what goes`, async ({
    page,
  }) => {
    await mockProject(page)
    await mockStaging(page)
    await page.route("**/api/v1/deploy/7/environments/13/configuration", async (route) => {
      const configuration = await page.evaluate(
        (url) => fetch(url).then((answer) => answer.json()),
        "/api/v1/deploy/7/environments/12/configuration",
      )
      if (volumes)
        configuration.runtime.mounts = [
          { type: "volume", source: "jd-staging-e13-1a2b", target: "/data" },
        ]
      await json(route, configuration)
    })
    await page.goto("/deploy/7/settings/danger?env=staging")
    await page.getByRole("button", { name: "Remove staging", exact: true }).click()
    await expect(page.getByRole("dialog")).toContainText(sentence)
  })

test("a production that takes only promotions offers Promote where it offered Deploy", async ({
  page,
}) => {
  await mockProject(page)
  await mockStaging(page, { promotionOnly: true, idle: true })
  await page.goto("/deploy/7")
  const header = page.locator('[data-slot="project-header"]')
  await expect(header.getByRole("button", { name: "Promote from staging…" })).toBeVisible()
  await expect(header.getByRole("button", { name: /^Deploy( changes)?$/ })).toHaveCount(0)
})

test("a newer live staging release cannot replace the default chosen for review", async ({
  page,
}) => {
  await mockProject(page)
  const writes = await mockStaging(page, { promotionOnly: true, idle: true })
  await page.goto("/deploy/7")
  const start = page.getByRole("button", { name: "Promote from staging…" })
  const dialog = page.getByRole("dialog", { name: /^Promote/ })
  const choice = dialog.getByRole("button", { name: "Staging release #2", exact: true })
  await start.click()
  await expect(choice).toHaveAttribute("aria-pressed", "true")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)

  // On reopening, #2 is still selected while the new list is on its way.
  const answer = await holdRead(page, "/deploy/7/environments/13/releases", [
    { ...stagingRelease, id: 32, number: 3, runId: 98 },
    { ...stagingRelease, state: "retained" },
  ])
  await start.click()
  await expect(choice).toHaveAttribute("aria-pressed", "true")
  const proceed = dialog.getByRole("button", { name: "Continue" })
  await proceed.click()
  await expect(dialog).toHaveAccessibleName("Promote staging release #2")
  const promote = dialog.getByRole("button", { name: "Promote to production" })
  await expect(promote).toBeEnabled()
  answer()
  await dialog.getByRole("button", { name: "Back", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Staging release #3" })).toBeVisible()
  await expect(choice).toHaveAttribute("aria-pressed", "true")
  await proceed.click()
  await promote.click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/99$/)
  expect(writes.find(({ path }) => path.endsWith("/promote"))?.body).toEqual({ releaseId: 31 })
})

test.describe("Phone promotion", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("Back keeps the chosen staging release without promoting it", async ({ page }) => {
    await mockProject(page)
    const requests = await mockStaging(page, {
      promotionOnly: true,
      idle: true,
      retained: { ...stagingRelease, id: 30, number: 1, runId: 95, state: "retained" },
    })
    await page.goto("/deploy/7")
    await page.getByRole("button", { name: "Promote from staging…" }).tap()
    const dialog = page.getByRole("dialog", { name: /^Promote/ })
    const choice = dialog.getByRole("button", { name: "Staging release #1", exact: true })
    await expect(choice).toHaveAttribute("aria-pressed", "false")
    await choice.tap()
    await dialog.getByRole("button", { name: "Continue" }).tap()
    await expect(dialog).toHaveAccessibleName("Promote staging release #1")
    await expect(dialog.getByRole("button", { name: "Promote to production" })).toBeEnabled()
    const back = await expectPhoneBack(dialog)
    await back.tap()
    await expect(choice).toHaveAttribute("aria-pressed", "true")
    await expect(dialog.getByRole("button", { name: "Continue" })).toBeEnabled()
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap()
    await expect(dialog).toHaveCount(0)
    expect(requests).toEqual([])
  })
})

test("a release production took from staging is marked as promoted", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page, { promoted: true, idle: true })
  await page.goto("/deploy/7/deployments")
  await expect(page.getByText("#7 Promote")).toBeVisible()
  await expect(page.getByText("From staging #2").first()).toBeVisible()
})

test("a failed read of staging's releases does not say it has none", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page, { promotionOnly: true, idle: true })
  let failing = true
  await page.route("**/api/v1/deploy/7/environments/13/releases*", async (route) => {
    if (!failing) return route.fallback()
    return json(route, { error: { code: "internal", message: "The read was refused" } }, 500)
  })
  await page.goto("/deploy/7")
  await page
    .locator('[data-slot="project-header"]')
    .getByRole("button", { name: "Promote from staging…" })
    .click()
  const dialog = page.getByRole("dialog", { name: "Promote to production" })
  await expect(dialog.getByRole("alert")).toContainText("The read was refused")
  await expect(dialog.getByText(/no release to promote/)).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled()

  failing = false
  await dialog.getByRole("button", { name: "Try again" }).click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(dialog.getByRole("group", { name: "Staging releases" })).toContainText("Release #2")
})

test("a staging release production cannot take says why instead of waiting", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page, { refused: true })
  await page.goto("/deploy/7?env=staging")
  await page.getByRole("button", { name: "Promote", exact: true }).click()
  const confirm = page.getByRole("dialog", { name: /^Promote/ })
  await expect(confirm.getByText("only a successful, retained staging release")).toBeVisible()
  await expect(confirm.getByRole("button", { name: "Promote to production" })).toBeDisabled()
})

/** What the confirmation reads for #42's preview into staging. */
const previewReading = {
  source: {
    kind: "preview",
    environmentId: 52,
    environmentName: "Preview 42",
    release: {
      ...stagingRelease,
      id: 520,
      environmentId: 52,
      number: 1,
      runId: 520,
      sourceRevision: pullRequest.headSha,
    },
    imageId,
    imageDigest: imageId,
    imageSizeBytes: 187_000_000,
    imagePresent: true,
    preview: {
      number: 42,
      title: pullRequest.title,
      url: pullRequest.url,
      author: "mira",
      headRepository: "acme/api",
      fork: false,
      approvedBy: "operator",
      approvalState: "approved",
    },
  },
  target: {
    environmentId: 13,
    environmentName: "Staging",
    liveRelease: stagingRelease,
    desiredRevision: 1,
    activeRuns: 0,
    promotionOnly: false,
    pendingChanges: [],
    releaseTasks: ["migrate"],
    rehearsal: false,
  },
  detail: {
    status: "available",
    fields: [{ field: "memory limit", from: "256 MiB", to: "512 MiB", changed: true }],
    variables: [
      { name: "STAGING_API_TOKEN", change: "added", secret: true },
      { name: "PREVIEW_FLAG", change: "removed", secret: false },
    ],
    dependencies: [],
    checks: [],
    domains: [{ name: "staging.api.example.test", change: "added" }],
  },
  blockers: [],
}

test("a pull request's preview is promoted into staging from its row, with staging's configuration", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  const requests = await mockStaging(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(false)),
  )
  await page.route("**/api/v1/deploy/7/environments/13/promotion?**", (route) => {
    const url = new URL(route.request().url())
    expect(url.searchParams.get("source")).toBe("preview")
    expect(url.searchParams.get("preview")).toBe("42")
    return json(route, previewReading)
  })
  await page.route("**/api/v1/deploy/7/environments/13/promote", (route) => {
    requests.push({
      method: "POST",
      path: "/deploy/7/environments/13/promote",
      body: route.request().postDataJSON(),
    })
    return json(route, { ...stagingRun, id: 101, operation: "promote" }, 202)
  })
  await page.goto("/deploy/7")

  const list = page.getByRole("list", { name: "Pull requests" })
  await list.getByRole("button", { name: "More actions for #42" }).click()
  await page.getByRole("menuitem", { name: "Promote to staging" }).click()
  const confirm = page.getByRole("dialog", { name: "Promote PR #42 to staging" })
  await expect(confirm.getByText(imageId)).toBeVisible()
  await expect(confirm.getByText("PR #42 · preview release #1")).toBeVisible()
  await expect(confirm.locator('[data-slot="promotion-approval"]')).toContainText(
    "approved by operator",
  )
  // What the release will run with, said before anything is queued: staging's
  // plan and variables, never the preview's.
  await expect(confirm.locator('[data-slot="promotion-runs-with"]')).toContainText(
    "The release runs with staging's plan and variables",
  )
  await expect(
    confirm.getByRole("listitem").filter({ hasText: "STAGING_API_TOKEN" }),
  ).toContainText("only in staging")
  await expect(confirm.getByRole("listitem").filter({ hasText: "PREVIEW_FLAG" })).toContainText(
    "only in preview",
  )
  await expect(confirm.getByText("Staging's release tasks run first")).toBeVisible()
  await expect(confirm.getByText("This pull request comes from a fork")).toHaveCount(0)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `horizontal viewport overflow at ${width}px`,
    ).toBe(true)
    await testInfo.attach(`promote-preview-${width}`, {
      body: await page.screenshot({ path: testInfo.outputPath(`promote-preview-${width}.png`) }),
      contentType: "image/png",
    })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await confirm.getByRole("button", { name: "Promote to staging" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/101$/)
  expect(
    requests.find((entry) => entry.path === "/deploy/7/environments/13/promote")?.body,
  ).toEqual({
    source: "preview",
    preview: 42,
    releaseId: previewReading.source.release.id,
  })
  // Production was never asked to take it.
  expect(requests.some((entry) => entry.path === "/deploy/7/environments/12/promote")).toBe(false)
})

test("a fork's preview the server refuses says why and cannot be promoted", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(false)),
  )
  await page.route("**/api/v1/deploy/7/environments/13/promotion?**", (route) =>
    json(route, {
      ...previewReading,
      source: {
        ...previewReading.source,
        preview: {
          ...previewReading.source.preview,
          fork: true,
          headRepository: "octocat/api",
          approvedBy: "",
          approvalState: "rejected",
        },
      },
      blockers: [
        {
          code: "preview_promotion_unapproved",
          message:
            "PR #42 comes from a fork (octocat/api), and a fork's code is promoted only at a commit an administrator approved: an administrator rejected commit c0ffee4 of PR #42",
        },
      ],
    }),
  )
  await page.goto("/deploy/7")
  await page
    .getByRole("list", { name: "Pull requests" })
    .getByRole("button", { name: "More actions for #42" })
    .click()
  await page.getByRole("menuitem", { name: "Promote to staging" }).click()
  const confirm = page.getByRole("dialog", { name: "Promote PR #42 to staging" })
  await expect(confirm.getByText("comes from a fork (octocat/api)")).toBeVisible()
  await expect(confirm.getByText("This pull request comes from a fork")).toBeVisible()
  await expect(confirm.getByRole("button", { name: "Promote to staging" })).toBeDisabled()
})

test("a preview refused twice for the same code shows both sentences", async ({ page }) => {
  await mockProject(page)
  await mockStaging(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(false)),
  )
  // The same code twice: staging deploys another repository, and the image
  // does not fit staging's plan either.
  await page.route("**/api/v1/deploy/7/environments/13/promotion?**", (route) =>
    json(route, {
      ...previewReading,
      blockers: [
        {
          code: "preview_promotion_incompatible",
          message:
            "PR #42's preview cannot be promoted into staging: staging deploys another repository",
        },
        {
          code: "preview_promotion_incompatible",
          message:
            "PR #42's preview cannot be promoted into staging: PR #42's preview image runs Next.js's standalone server, which has none of the application's tools or files",
        },
      ],
    }),
  )
  await page.goto("/deploy/7")
  await page
    .getByRole("list", { name: "Pull requests" })
    .getByRole("button", { name: "More actions for #42" })
    .click()
  await page.getByRole("menuitem", { name: "Promote to staging" }).click()
  const confirm = page.getByRole("dialog", { name: "Promote PR #42 to staging" })
  await expect(confirm.getByText("staging deploys another repository")).toBeVisible()
  await expect(confirm.getByText("runs Next.js's standalone server")).toBeVisible()
  await expect(confirm.getByRole("button", { name: "Promote to staging" })).toBeDisabled()
})

test("staging's overview names the pull request its live release was promoted from", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  await mockStaging(page, { fromPreview: true })
  await page.goto("/deploy/7?env=staging")
  const line = page.locator('[data-slot="project-header"] [data-slot="release-line"]')
  await expect(line).toContainText("promoted from PR #42")
  await expect(line).toContainText("(c0ffee4)")
  // The overview's live release reads the same, where it says how the
  // release got there.
  await expect(page.locator('[data-slot="live-release-origin"]')).toContainText(
    "promoted from PR #42 (c0ffee4)",
  )
  await testInfo.attach("staging-promoted-from-preview", {
    body: await page.screenshot({
      path: testInfo.outputPath("staging-promoted-from-preview.png"),
    }),
    contentType: "image/png",
  })
  await page.goto("/deploy/7/deployments?env=staging")
  const row = page.getByRole("listitem").filter({ hasText: "Promoted from PR #42" }).first()
  await expect(row).toBeVisible()
  await testInfo.attach("staging-releases-from-preview", {
    body: await row.screenshot({
      path: testInfo.outputPath("staging-releases-from-preview.png"),
    }),
    contentType: "image/png",
  })
})

test("a preview whose image went to staging says so on its row", async ({ page }, testInfo) => {
  await mockProject(page)
  await mockStaging(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => {
    const listing = projectPullRequests(false)
    const promoted = {
      ...previewEnvironment,
      promotion: {
        runId: 101,
        runNumber: 9,
        state: "succeeded",
        environmentId: 13,
        releaseNumber: 1,
        sourceRevision: pullRequest.headSha,
        requestedAt: now,
        endedAt: now,
      },
    }
    return json(route, {
      ...listing,
      pulls: [{ ...pullRequest, preview: promoted }],
      previews: [promoted],
    })
  })
  await page.goto("/deploy/7")
  const list = page.getByRole("list", { name: "Pull requests" })
  const row = list.getByRole("listitem").first()
  await expect(row.locator('[data-slot="preview-promotion"]')).toHaveText("Promoted to staging")
  await list.scrollIntoViewIfNeeded()
  await testInfo.attach("preview-row-promoted", {
    body: await page.screenshot({ path: testInfo.outputPath("preview-row-promoted.png") }),
    contentType: "image/png",
  })
})
