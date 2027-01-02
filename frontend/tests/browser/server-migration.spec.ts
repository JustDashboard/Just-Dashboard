import { expect, test, type Page } from "@playwright/test"
import { mockOnboarding } from "./onboarding-fixture"

const migration = "/dashboard/migration"

async function inventory(page: Page, needsOnboarding = false) {
  const { saved } = await mockOnboarding(page, { needsOnboarding })
  const state = {
    saved,
    connected: false,
    missing: false,
    portsFailed: false,
    truncatedFiles: false,
    writes: [] as string[],
  }
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith("/api/v1/") && request.method() !== "GET") state.writes.push(path)
  })
  await page.route("**/api/v1/docker/containers/", (route) =>
    route.fulfill({
      json: state.missing
        ? []
        : [
            {
              id: "7ca1",
              name: "edge",
              state: "running",
              image: "jc21/nginx-proxy-manager",
              composeStack: "front",
              command: "private-marker",
              ports: [{ publicPort: 443, privatePort: 443, type: "tcp" }],
            },
          ],
    }),
  )
  await page.route("**/api/v1/docker/stacks/", (route) =>
    route.fulfill({
      json: [
        { name: "front", state: "running", managed: true, services: [{ name: "edge" }] },
        { name: "old", state: "running", managed: false, services: [] },
      ],
    }),
  )
  await page.route("**/api/v1/proxy/status", (route) =>
    route.fulfill({ json: { nginx: true, caddy: false } }),
  )
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    route.fulfill({
      json: [
        {
          name: "app.conf",
          kind: "nginx",
          enabled: true,
          formEditable: true,
          serverNames: ["app.example.org"],
          listen: ["443 ssl"],
          upstreams: ["https://u:private-marker@upstream"],
          tls: true,
        },
      ],
    }),
  )
  await page.route("**/api/v1/ports", (route) =>
    state.portsFailed
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "private-marker" } },
        })
      : route.fulfill({ json: [{ port: 80, protocol: "tcp", process: "nginx" }] }),
  )
  await page.route("**/api/v1/databases/inventory", (route) =>
    route.fulfill({
      json: {
        instances: [
          {
            kind: "server",
            key: "docker:pg",
            name: "pg",
            driver: "postgres",
            label: "PostgreSQL",
            connectable: true,
            source: "docker",
            state: "running",
            credentials: "needed",
            endpoints: [{ kind: "tcp", port: 5432 }],
            user: "private-marker",
            connections: state.connected ? [19] : [],
          },
        ],
        scans: [
          { source: "docker", ok: true },
          { source: "files", ok: true, truncated: state.truncatedFiles },
        ],
        ignored: [],
        detail: "full",
      },
    }),
  )
  return state
}

for (const width of [1280, 390]) {
  test(`an incomplete empty scan names its sources and has one retry at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const state = await inventory(page)
    state.portsFailed = true
    let empty = true
    state.missing = true
    await page.route("**/api/v1/docker/stacks/", (route) => route.fulfill({ json: [] }))
    await page.route("**/api/v1/proxy/vhosts", (route) => route.fulfill({ json: [] }))
    await page.route("**/api/v1/databases/inventory", (route) =>
      state.portsFailed
        ? route.fulfill({
            json: { instances: [], scans: [{ source: "docker", ok: false }], ignored: [] },
          })
        : empty
          ? route.fulfill({
              json: { instances: [], scans: [{ source: "docker", ok: true }], ignored: [] },
            })
          : route.fallback(),
    )
    await page.goto(migration + "?step=review")
    const panel = page.locator("[data-slot=flow-panel]")
    const notice = panel.locator("[data-slot=notice]")
    await expect(notice).toContainText("Scan incomplete")
    await expect(panel.getByText(/No .*services/)).toHaveCount(0)
    await expect(notice).toContainText("Incomplete results for databases, ports.")
    await expect(panel.locator("[data-slot=empty-state]")).toHaveCount(0)
    await expect(page.locator('[aria-current="step"]')).toHaveText("Select")
    const retry = panel.getByRole("button", { name: "Try again", exact: true })
    await expect(retry).toHaveCount(1)
    state.portsFailed = false
    await retry.click()
    await expect(panel.getByText("No existing services found")).toBeVisible()
    await expect(notice).toHaveCount(0)
    await expect(retry).toHaveCount(0)
    empty = false
    await panel.getByRole("button", { name: "Refresh", exact: true }).click()
    const database = panel.getByRole("button", { name: "pg, Databases" })
    await expect(database).toBeVisible()
    await expect(notice).toHaveCount(0)
    await expect(page.locator('[aria-current="step"]')).toHaveText("Select")
    await database.click()
    await expect(page.locator('[aria-current="step"]')).toHaveText("Review")
    expect(state.writes).toEqual([])
  })
}

async function prepare(page: Page) {
  const next = page.getByRole("button", { name: "Continue", exact: true })
  await expect(next).toBeDisabled()
  await page.getByRole("checkbox", { name: /recovery plan/ }).check()
  await next.click()
  await expect(page.locator('[aria-current="step"]')).toHaveText("Manage")
}

test("first sign-in can open the guide and return through Settings to verify a particular database", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const state = await inventory(page, true)
  await page.goto("/welcome?step=found")
  await page.getByRole("radio", { name: /Server migration/ }).click()
  await page.getByRole("button", { name: "Open Server migration" }).click()
  await expect(page).toHaveURL(/\/dashboard\/migration$/)
  await expect(page.locator("[data-slot=page]")).toHaveAttribute("data-register", "flow")
  await expect(page.locator("h1")).toHaveText("Which service do you want to manage?")
  await expect(page.locator("[data-slot=flow-header]")).toHaveCSS("width", "896px")
  await expect(page.locator("[data-slot=flow-panel]")).toHaveCSS("width", "896px")
  const database = page.getByRole("button", { name: "pg, Databases" })
  await database.press("Enter")
  await expect(page.locator('[aria-current="step"]')).toHaveText("Review")
  await expect(page.getByText(/5432 \(tcp\)/)).toBeVisible()
  await expect(
    page.getByText(/TCP 80 \(nginx\) and 443 \(Nginx Proxy Manager\) in use/),
  ).toBeVisible()
  await page.goBack()
  await expect(database).toBeVisible()
  await database.click()
  await prepare(page)
  await expect(page.getByRole("link", { name: "Review connection" })).toHaveAttribute(
    "href",
    "/databases/new?mode=found&key=docker%3Apg",
  )
  await page.goto("/dashboard/features")
  const rail = page.getByRole("navigation", { name: "Sidebar", exact: true })
  await rail.getByRole("link", { name: "Server migration" }).click()
  await page.getByRole("button", { name: "Recheck" }).click()
  const finish = page.getByRole("button", { name: "Finish", exact: true })
  await expect(page.getByText(/No saved connection matches/)).toBeVisible()
  await expect(finish).toBeDisabled()
  state.connected = true
  state.truncatedFiles = true
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(page.getByRole("link", { name: "Open connection" })).toHaveAttribute(
    "href",
    "/databases/19",
  )
  await expect(finish).toBeDisabled()
  await expect(page.getByText(/Incomplete results for databases/)).toBeVisible()
  await page.getByRole("checkbox", { name: /read the expected data/ }).check()
  expect(
    await page.locator("main").evaluate((main) => main.scrollHeight <= main.clientHeight),
  ).toBe(true)
  await finish.click()
  await expect(page.getByText(/Review finished/)).toBeVisible()
  await expect(page.getByText(/private-marker/)).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    "private-marker",
  )
  expect(state.saved).toHaveLength(1)
  expect(state.writes).toEqual(["/api/v1/account/workspace"])
})

test("a file database stays out of links and persisted selections", async ({ page }) => {
  await inventory(page)
  await page.route("**/api/v1/databases/inventory", (route) =>
    route.fulfill({
      json: {
        instances: [
          {
            key: "file:/srv/private-marker/notes.db",
            name: "notes.db",
            kind: "file",
            engine: "sqlite",
            driver: "sqlite",
            source: "file",
            state: "file",
            connectable: true,
            label: "SQLite",
            endpoints: [],
            connections: [],
          },
        ],
        scans: [{ source: "files", ok: true }],
      },
    }),
  )
  await page.goto(migration)
  await page.getByRole("button", { name: "notes.db, Databases" }).click()
  await prepare(page)
  await expect(page.getByRole("link", { name: "Review connection" })).toHaveAttribute(
    "href",
    "/databases/new?mode=found",
  )
  expect(
    await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage])),
  ).not.toContain("private-marker")
})

test("a stale result or missing service cannot complete a review", async ({ page }) => {
  const state = await inventory(page)
  await page.goto(migration)
  await page.getByRole("button", { name: "edge, Containers" }).click()
  await prepare(page)
  await expect(page.getByRole("link", { name: "Inspect container" })).toHaveAttribute(
    "href",
    "/docker/containers/7ca1",
  )
  await page.getByRole("button", { name: "Recheck" }).click()
  await page.getByRole("checkbox", { name: /mounts, logs/ }).check()
  const finish = page.getByRole("button", { name: "Finish", exact: true })
  await expect(finish).toBeEnabled()
  state.portsFailed = true
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(page.getByText(/Cannot verify without current readings for ports/)).toBeVisible()
  await expect(page.getByText(/private-marker/)).toHaveCount(0)
  await expect(finish).toBeDisabled()
  state.portsFailed = false
  state.missing = true
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(page.getByText("Service unavailable", { exact: true })).toBeVisible()
  await expect(finish).toBeDisabled()
  await page.getByRole("button", { name: "Choose again" }).click()
  await expect(page.getByRole("button", { name: "front, Compose projects" })).toBeVisible()
  expect(state.writes).toEqual([])
})

test("on a phone an inaccessible project offers inspection and proxy settings stay in Sites", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await inventory(page)
  await page.goto(migration)
  await page.getByRole("button", { name: "old, Compose projects" }).click()
  await expect(page.getByText(/Compose file is unavailable/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Inspect project" })).toHaveAttribute(
    "href",
    "/docker/stacks/old",
  )
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled()
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await page.getByRole("textbox", { name: "Find a service" }).fill("app.example.org")
  await page.getByRole("button", { name: "app.conf, Proxy sites" }).click()
  await prepare(page)
  await expect(page.getByRole("link", { name: "Inspect site" })).toHaveAttribute(
    "href",
    "/proxy/sites/app.conf",
  )
  await expect(page.getByText(/private-marker/)).toHaveCount(0)
  expect(await page.locator("main").evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(
    true,
  )
  expect(state.writes).toEqual([])
})

test("a viewer cannot start discovery through a direct link", async ({ page }) => {
  await mockOnboarding(page, { needsOnboarding: false, viewer: true })
  const requests: string[] = []
  page.on("request", (request) => requests.push(new URL(request.url()).pathname))
  await page.goto(migration + "?step=verify")
  await expect(page.getByText("Server migration is unavailable")).toBeVisible()
  await expect(page.getByRole("link", { name: "Server migration" })).toHaveCount(0)
  expect(requests).not.toContain("/api/v1/databases/inventory")
  expect(requests).not.toContain("/api/v1/proxy/vhosts")
})
