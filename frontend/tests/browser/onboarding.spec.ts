import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockOnboarding } from "./onboarding-fixture"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"

/**
 * The first-run question and what its answer does.
 *
 * A new account is asked what the server is for straight after signing in,
 * and the answer keeps the sections it does not use out of the sidebar, the
 * Overview and the palette's empty list. What it never does is take a page
 * away: a link from a deployment's domain into a hidden proxy still opens the
 * proxy, the rail says where you are and that the section is hidden, and
 * search finds every page.
 */

const rail = (page: Page) => page.getByRole("navigation", { name: "Sidebar", exact: true })

async function signIn(page: Page) {
  await page.goto("/login")
  await page.getByLabel("Username").fill("ion")
  await page.getByLabel("Password", { exact: true }).fill("Correct-Horse-Battery-9")
  await page.getByRole("button", { name: "Continue" }).click()
}

test("a fresh Essentials account can accept without selecting anything", async ({ page }) => {
  const { saved } = await mockOnboarding(page, { signedIn: false })
  await signIn(page)
  await expect(page).toHaveURL(/\/welcome$/)
  await expect(page.locator("[data-slot=page]")).toHaveAttribute("data-register", "flow")
  await expect(page.getByText("Welcome, Ion", { exact: true })).toBeVisible()
  await expect(page.getByText("Essentials is ready")).toBeVisible()
  const extras = page.getByRole("group", { name: "Optional features" })
  await expect(extras.getByRole("button", { pressed: true })).toHaveCount(0)
  await expect(extras.getByText("1 project here")).toBeVisible()
  await expect(extras.getByText("4 saved connections")).toBeVisible()
  const requests: string[] = []
  page.on("request", (req) => requests.push(new URL(req.url()).pathname))
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(saved[0]).toEqual(
    expect.arrayContaining([
      "map",
      "assistant",
      "excalidraw",
      "remote-desktop",
      "extra-views",
      "deploy",
      "proxy",
    ]),
  )
  for (const name of [
    "Overview",
    "Terminal",
    "Files",
    "Server security",
    "Docker",
    "Dashboard settings",
    "Add features",
  ]) {
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()
  }
  for (const name of [
    "GitHub",
    "Deployments",
    "Databases",
    "Server map",
    "Assistant",
    "Excalidraw",
    "Remote Desktop",
  ]) {
    await expect(rail(page).getByRole("link", { name, exact: true })).toHaveCount(0)
  }
  await expect(page.getByRole("heading", { name: "Databases", exact: true })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Services" })).toBeVisible()
  expect(requests).not.toContain("/api/v1/deploy/traffic")
  expect(requests).not.toContain("/api/v1/boards/")
  await page.reload()
  await expect(rail(page).getByRole("link", { name: "Add features" })).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
})

test("inspect existing services after saving the chosen workspace, leaving the proxy alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const { saved } = await mockOnboarding(page)
  const writes: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith("/api/v1/") && request.method() !== "GET") writes.push(path)
  })
  await page.route("**/api/v1/docker/containers/", (route) =>
    route.fulfill({
      json: [
        {
          name: "edge",
          image: "jc21/nginx-proxy-manager:latest",
          composeStack: "front",
          state: "running",
          ports: [
            { type: "tcp", publicPort: 80 },
            { type: "tcp", publicPort: 443 },
          ],
        },
        { name: "store", image: "postgres:17", composeStack: "shop", state: "running" },
        { name: "panel", image: "caddy:2", composeStack: "just-dashboard", state: "running" },
      ],
    }),
  )
  await page.route("**/api/v1/docker/stacks/", (route) =>
    route.fulfill({
      json: [{ name: "front" }, { name: "shop" }, { name: "just-dashboard", own: true }],
    }),
  )
  await page.route("**/api/v1/databases/", (route) => route.fulfill({ json: [] }))
  await page.route("**/api/v1/databases/inventory", (route) =>
    route.fulfill({
      json: {
        instances: [
          { label: "PostgreSQL", kind: "server", connections: [], user: "private-login" },
        ],
        scans: [],
        ignored: [],
        detail: "full",
      },
    }),
  )
  await page.route("**/api/v1/ports", (route) =>
    saved.length
      ? route.fallback()
      : route.fulfill({ json: [{ self: true, process: "caddy", protocol: "tcp", port: 8444 }] }),
  )
  await page.route("**/api/v1/proxy/status", (route) =>
    route.fulfill({ json: { nginx: false, caddy: false } }),
  )
  await page.goto("/welcome")
  const deploy = page.getByRole("button", { name: /Deployments/ })
  await deploy.click()
  const review = page.getByRole("button", { name: "Found on this server · 2 containers" })
  await review.click()
  await expect(page.locator('[aria-current="step"]')).toHaveText("Existing services")
  await expect(page.getByRole("heading", { name: "Found on this server" })).toBeVisible()
  await expect(page.getByText(/TCP 80 and 443 \(Nginx Proxy Manager\) are in use/)).toBeVisible()
  await expect(page.getByText("8444", { exact: true })).toBeVisible()
  await expect(page.getByRole("radio", { name: /Compose projects · 2.*front, shop/ })).toBeVisible()
  await expect(page.getByRole("radio", { name: /Databases · 1.*PostgreSQL/ })).toBeVisible()
  await expect(page.getByText("private-login")).toHaveCount(0)
  expect(
    await page.locator("main").evaluate((main) => main.scrollHeight <= main.clientHeight),
  ).toBe(true)
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(deploy).toHaveAttribute("aria-pressed", "true")
  await review.click()
  const ports = page.getByRole("radio", { name: /Occupied ports/ })
  await ports.click()
  expect(writes).toEqual([])
  await page.route(
    "**/api/v1/account/workspace",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Try later" } },
      }),
    { times: 1 },
  )
  const open = page.getByRole("button", { name: "Open Occupied ports" })
  await open.click()
  await expect(page.getByText("Could not save your workspace")).toBeVisible()
  await page.getByRole("button", { name: "Close toast", exact: true }).click()
  await expect(ports).toBeChecked()
  expect(saved).toEqual([])
  await open.click()
  await expect(page).toHaveURL(/\/proxy\/ports$/)
  expect(saved).toHaveLength(1)
  expect(saved[0]).not.toContain("deploy")
  expect(saved[0]).toContain("proxy")
  expect(writes).toEqual(["/api/v1/account/workspace", "/api/v1/account/workspace"])
})

test("a slow or failed inventory leaves other results and an exit on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { saved } = await mockOnboarding(page)
  await page.route("**/api/v1/docker/stacks/", (route) => route.fulfill({ json: [] }))
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  let attempt = 0
  await page.route("**/api/v1/databases/inventory", async (route) => {
    await wait
    return ++attempt === 1
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "private-error" } },
        })
      : route.fulfill({
          json: {
            instances: [{ kind: "server", label: "MariaDB" }],
            scans: [{ ok: false, source: "files" }],
          },
        })
  })
  await page.goto("/welcome?step=found")
  await expect(page.getByRole("radio", { name: /Containers/ })).toBeVisible()
  await expect(page.getByText(/Checking .*databases/)).toBeVisible()
  finish()
  await expect(page.getByText(/Incomplete results for databases/)).toBeVisible()
  await expect(page.getByText(/private-error/)).toHaveCount(0)
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("radio", { name: /MariaDB/ })).toBeVisible()
  await expect(page.getByText(/Incomplete results for databases/)).toBeVisible()
  expect(await page.locator("main").evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(
    true,
  )
  await page.getByRole("button", { name: "Open Overview" }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(saved).toHaveLength(1)
})

test("a new server can skip the review even when it finds nothing", async ({ page }) => {
  await mockOnboarding(page)
  for (const path of ["docker/containers/", "docker/stacks/", "ports"]) {
    await page.route("**/api/v1/" + path, (route) => route.fulfill({ json: [] }))
  }
  await page.route("**/api/v1/proxy/status", (route) =>
    route.fulfill({ json: { nginx: false, caddy: false, ingressState: "provisionable" } }),
  )
  await page.route("**/api/v1/databases/inventory", (route) =>
    route.fulfill({ json: { instances: [], scans: [] } }),
  )
  await page.goto("/welcome")
  await page.getByRole("button", { name: "Check existing services" }).click()
  await expect(page.getByText("No other services found")).toBeVisible()
  await expect(page.getByText(/default port is 8443/)).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible()
})

for (const viewer of [true, false]) {
  test(`${viewer ? "viewer" : "returning account"} keeps the single question even at the review address`, async ({
    page,
  }) => {
    await mockOnboarding(page, { viewer, needsOnboarding: viewer, canManage: !viewer })
    const reads: string[] = []
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      if (/\/(docker\/|ports$|databases\/inventory)/.test(path)) reads.push(path)
    })
    await page.goto("/welcome?step=found")
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible()
    await expect(page.getByText(/Found on this server|Check existing services/)).toHaveCount(0)
    expect(reads).toEqual([])
  })
}

test("Full and Select all expose all permitted sections", async ({ page }) => {
  const { saved } = await mockOnboarding(page, { profile: "full" })
  await page.goto("/welcome")
  await expect(page.getByText("Full is ready")).toBeVisible()
  await page.getByRole("button", { name: "Use Essentials" }).click()
  await expect(page.getByText("Essentials is ready")).toBeVisible()
  await expect(
    page.getByRole("group", { name: "Optional features" }).getByRole("button", { pressed: true }),
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Select all" }).click()
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(saved).toEqual([[]])
  for (const name of ["Network", "Proxy & TLS", "Server map", "Assistant", "Terminal"]) {
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()
  }
})

test.describe("First launch from a home screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Welcome clears the top cutout and home indicator", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "the insets use Chromium's emulation protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34 } })
    await mockOnboarding(page)
    await page.goto("/welcome")
    const leave = page.getByRole("button", { name: "Sign out" })
    const proceed = page.getByRole("button", { name: "Continue" })
    await expectPressBox(leave)
    await expect.poll(async () => (await leave.boundingBox())!.y).toBeGreaterThanOrEqual(59)
    await expect(proceed).toBeVisible()
    await page.getByRole("main").evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expectPressBox(proceed)
    await expect
      .poll(() =>
        page
          .getByText(/Only your workspace changes/)
          .evaluate((el) => innerHeight - el.getBoundingClientRect().bottom),
      )
      .toBeGreaterThanOrEqual(34)
  })

  test("Welcome keeps both steps' choices and commands in reach at 200% text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockOnboarding(page, { profile: "custom:deploy,github" })
    await page.goto("/welcome")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const fits = async (control: Locator) => {
      await control.scrollIntoViewIfNeeded()
      await expect(control).toBeInViewport({ ratio: 1 })
      await expectPressBox(control)
      expect(
        await control.evaluate((el) =>
          [el, ...el.querySelectorAll("span")].every(
            (node) =>
              node.scrollWidth <= node.clientWidth + 1 &&
              node.scrollHeight <= node.clientHeight + 1,
          ),
        ),
      ).toBe(true)
    }
    const deploy = page.getByRole("button", { name: /Deployments/ })
    await expect(deploy).toHaveAttribute("aria-pressed", "true")
    await fits(deploy)
    await expect(deploy.locator(":scope > svg:last-child")).toBeInViewport({ ratio: 1 })
    await fits(page.getByRole("button", { name: "Show more · 1 more selected" }))
    await fits(page.getByRole("button", { name: "Continue" }))
    const review = page.getByRole("button", { name: /Found on this server/ })
    await fits(review)
    await review.tap()
    const destination = page.getByRole("radio", { name: /Server migration/ })
    await destination.tap()
    await expect(destination).toBeChecked()
    await fits(destination)
    await fits(page.getByRole("button", { name: "Open Server migration" }))
    await page.getByRole("button", { name: "Back", exact: true }).tap()
    await expect(deploy).toHaveAttribute("aria-pressed", "true")
  })
})

test("Custom on a phone keeps each feature independent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { saved } = await mockOnboarding(page, { profile: "custom:deploy,github" })
  await page.goto("/welcome")
  const extras = page.getByRole("group", { name: "Optional features" })
  await expect(extras.getByRole("button", { name: /Deployments/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(extras.getByRole("button", { name: /Proxy/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  )
  await expect(extras.getByRole("button")).toHaveCount(3)
  await expect(page.getByRole("button", { name: "Continue" })).toBeInViewport({ ratio: 1 })
  await page.getByRole("button", { name: "Show more · 1 more selected" }).click()
  await extras.getByRole("button", { name: /Backups/ }).click()
  await expect(page.getByText("Custom · 3 optional features selected")).toBeVisible()
  await expect(extras.getByRole("button", { name: /GitHub/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/$/)
  for (const key of ["deploy", "github", "backups"]) expect(saved[0]).not.toContain(key)
  expect(saved[0]).toEqual(expect.arrayContaining(["databases", "git", "proxy"]))
})

for (const width of [1280, 390]) {
  test(`Show more reveals choices and only Select all checks them at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const { saved } = await mockOnboarding(page, { profile: "essentials" })
    await page.goto("/welcome")
    const choices = page.getByRole("group", { name: "Optional features" })
    const more = page.getByRole("button", { name: "Show more", exact: true })
    await expect(more).toHaveAttribute("aria-expanded", "false")
    const before = await choices.getByRole("button").count()
    await more.click()
    const total = await choices.getByRole("button").count()
    expect(total).toBeGreaterThan(before)
    await expect(choices.getByRole("button", { pressed: true })).toHaveCount(0)
    await page.getByRole("button", { name: "Select all" }).click()
    await expect(choices.getByRole("button", { pressed: true })).toHaveCount(total)
    await expect(page.getByText(/No software is installed\./)).toBeVisible()
    expect(saved).toEqual([])
  })
}

test.describe("Feature switches on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 770 } })

  test("the sidebar title and purpose names fit at 200% text", async ({ page }) => {
    await mockOnboarding(page, { needsOnboarding: false })
    await page.goto("/account/workspace")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const choices = page.getByRole("group", { name: "Purposes" })
    await expect(choices.getByRole("button")).toHaveCount(6)
    await page.evaluate(() => document.fonts.ready)
    await expectTextFits(page.getByText("Your sidebar", { exact: true }))
    await expectPressBox(page.getByRole("link", { name: "Ask me again" }))
    for (const name of ["Run databases", "Manage containers", "Remote Desktop", "Experimental"]) {
      const words = choices.getByText(name, { exact: true })
      await words.scrollIntoViewIfNeeded()
      await expectTextFits(words)
    }
    const databases = choices.getByRole("button", { name: /Run databases/ })
    await databases.tap()
    await expect(databases).toHaveAttribute("aria-pressed", "false")
    await expect(page.getByRole("switch", { name: "Databases", exact: true })).not.toBeChecked()
  })

  test("enlarged settings keep each scope and switch name clear of its neighbours", async ({
    page,
  }) => {
    await mockOnboarding(page, { needsOnboarding: false })
    await page.goto("/dashboard/features")
    await page.addStyleTag({ content: "html{font-size:200% !important}" })
    const personal = page.getByRole("radio", { name: "My workspace" })
    const server = page.getByRole("radio", { name: "Server defaults" })
    await expect(personal).toBeChecked()
    await page.evaluate(() => document.fonts.ready)
    const row = page.locator("[data-slot=switch-row]", { hasText: "Deployments" })
    for (const control of [
      personal,
      server,
      page.getByRole("radio", { name: "Essentials" }),
      page.getByRole("radio", { name: "Full" }),
      row.getByText("Deployments", { exact: true }),
    ]) {
      await expect(control).toBeVisible()
      expect(await control.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
    const help = row.getByRole("button", { name: "What this setting does" })
    await help.scrollIntoViewIfNeeded()
    await expectPressBox(help)
    await expectPressBox(row.getByRole("switch"))
    await server.click()
    await expect(server).toBeChecked()
    await expect(page.getByRole("switch", { name: "Index file names" })).toBeVisible()
  })
})

for (const width of [1280, 390, 320]) {
  test(`the active feature scope is named once and locked while editing at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockOnboarding(page, { needsOnboarding: false })
    await page.goto("/dashboard/features")
    const personal = page.getByRole("radio", { name: "My workspace" })
    const server = page.getByRole("radio", { name: "Server defaults" })
    await expect(personal).toBeChecked()
    const line = page.getByRole("region", { name: "About features" })
    await expect(line).toContainText("Your account")
    await expect(line).toContainText("Full")
    await expect(page.getByRole("heading", { name: "My workspace" })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Optional features" })).toHaveCount(0)
    const firstPage = page.getByRole("switch", { name: "Deployments", exact: true })
    await expect(firstPage).toBeInViewport({ ratio: 1 })
    const scope = (await personal.boundingBox())!
    const preset = (await page
      .getByRole("radio", { name: "Essentials", exact: true })
      .boundingBox())!
    if (width >= 640) expect(Math.abs(scope.y - preset.y)).toBeLessThan(3)
    else expect(preset.y).toBeGreaterThan(scope.y + scope.height)
    expect((await firstPage.boundingBox())!.y - preset.y).toBeLessThan(160)
    await page.getByRole("button", { name: "Compare starting points" }).click()
    await expect(page.getByRole("dialog", { name: "Compare starting points" })).toContainText(
      "Full adds every optional page and tab",
    )
    await page.keyboard.press("Escape")
    await page.getByRole("switch", { name: "Show all tabs" }).press("Space")
    await expect(server).toBeDisabled()
    await expect(line).toContainText("Custom selection")
    await expect(line).toContainText("Edited")
    await page.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(line).not.toContainText("Edited")
    await server.press("Space")
    await expect(server).toBeChecked()
    await expect(line).toContainText("New accounts")
    await expect(line).toContainText("Essentials")
    await expect(
      page.getByText(/Existing workspaces and running services stay as they are/),
    ).toBeVisible()
    await page.getByRole("switch", { name: "Index file names" }).click()
    await expect(personal).toBeDisabled()
  })
}

test("a delayed Features read cannot open an editor after the server defaults changed", async ({
  page,
}) => {
  const { defaults } = await mockOnboarding(page, { needsOnboarding: false })
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    "**/api/v1/dashboard/features",
    async (route) => {
      const old = { ...defaults }
      started.resolve()
      await release.promise
      await route.fulfill({ json: old })
    },
    { times: 1 },
  )
  await page.goto("/dashboard/features")
  await started.promise
  defaults.profile = "full"
  await page.evaluate(async () => {
    const sender = new BroadcastChannel("jd.answers")
    const listener = new BroadcastChannel("jd.answers")
    await new Promise<void>((done) => {
      listener.onmessage = () => done()
      sender.postMessage({ changed: "/dashboard/features" })
    })
    listener.close()
    sender.close()
  })
  release.resolve()
  await page.getByRole("radio", { name: "Server defaults" }).click()
  await expect(page.getByRole("radio", { name: "Full", exact: true })).toBeChecked()
})

test("saving server defaults keeps another operator's changes for review", async ({ page }) => {
  const { defaults } = await mockOnboarding(page, { needsOnboarding: false })
  await page.goto("/dashboard/features")
  await page.getByRole("radio", { name: "Server defaults" }).click()
  await page.getByRole("switch", { name: "Backups", exact: true }).click()
  const save = page
    .getByRole("region", { name: "Save changes" })
    .getByRole("button", { name: /^Save/ })
  defaults.profile = "custom:deploy"
  defaults.index = true
  await save.click()
  await expect(page.getByText("Server defaults changed", { exact: true })).toBeVisible()
  expect(defaults.profile).toBe("custom:deploy")
  await expect(page.getByRole("switch", { name: "Deployments", exact: true })).toBeChecked()
  await expect(page.getByRole("switch", { name: "Backups", exact: true })).toBeChecked()
  await expect(page.getByRole("switch", { name: "Index file names" })).toBeChecked()
  await save.click()
  await expect.poll(() => defaults.profile).toBe("custom:deploy,backups")
  expect(defaults.index).toBe(true)
})

test("personal changes and server defaults are independent and reversible", async ({ page }) => {
  const { defaults, saved } = await mockOnboarding(page, {
    needsOnboarding: false,
    hiddenSections: ["github", "extra-views"],
  })
  await page.goto("/")
  await rail(page).getByRole("link", { name: "Add features" }).click()
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = () => bar.getByRole("button", { name: /^Save/ }).click()
  await page.getByRole("switch", { name: "GitHub", exact: true }).click()
  await save()
  await expect.poll(() => saved).toEqual([["extra-views"]])
  expect(defaults.profile).toBe("essentials")
  await page.getByRole("radio", { name: "Server defaults" }).click()
  await page.getByRole("switch", { name: "Backups", exact: true }).click()
  await page.getByRole("switch", { name: "Index file names" }).click()
  await save()
  await expect.poll(() => defaults.profile).toBe("custom:backups")
  expect(defaults.index).toBe(true)
  await page.reload()
  await expect(page.getByRole("switch", { name: "GitHub", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await page.getByRole("radio", { name: "Essentials", exact: true }).click()
  await save()
  await expect.poll(() => saved.length).toBe(2)
  expect(saved[1]).toContain("map")
  expect(defaults.profile).toBe("custom:backups")
})

test("no server choices are offered without a local admin session", async ({ page }) => {
  await mockOnboarding(page, { needsOnboarding: false, canManage: false })
  await page.goto("/dashboard/features")
  await expect(page.getByRole("switch", { name: "Show all tabs" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "My workspace" })).toBeVisible()
  await expect(page.getByRole("radio", { name: "Server defaults" })).toHaveCount(0)
})

test("an account that has answered is never sent to the question", async ({ page }) => {
  await mockOnboarding(page, { needsOnboarding: false })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "atlas" })).toBeAttached()
  await expect(page).toHaveURL(/\/$/)
})

test("a link into a hidden section opens it, and the rail says it is hidden", async ({ page }) => {
  const { saved } = await mockOnboarding(page, {
    needsOnboarding: false,
    hiddenSections: ["network", "proxy"],
  })
  await page.goto("/deploy/7/settings/domains")
  const site = page.getByRole("link", { name: "just-dashboard-env-12.conf" })
  await expect(site).toBeVisible()
  await site.click()

  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-env-12\.conf$/)
  // The rail went into the section anyway, so it can say where you are.
  await expect(rail(page).getByText("Proxy & TLS", { exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Sites" })).toHaveAttribute(
    "data-active",
    "true",
  )
  const note = page.locator("[data-slot=hidden-section-note]")
  await expect(note).toContainText("Proxy & TLS is hidden from your sidebar.")

  await note.getByRole("button", { name: "Show it" }).click()
  await expect(note).toHaveCount(0)
  expect(saved).toEqual([["network"]])
  await rail(page).getByRole("button", { name: "Back to All pages" }).click()
  await expect(rail(page).getByRole("link", { name: "Proxy & TLS" })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Network", exact: true })).toHaveCount(0)
})

test("hidden pages stay out of the palette's list and one word away", async ({ page }) => {
  await mockOnboarding(page, { needsOnboarding: false, hiddenSections: ["network"] })
  await page.goto("/")
  await expect(rail(page).getByRole("link", { name: "Docker" })).toBeVisible()
  await page.keyboard.press("Control+k")
  const dialog = page.getByRole("dialog", { name: "Command palette" })
  const input = dialog.getByRole("combobox", { name: "Search dashboard" })
  await expect(input).toBeFocused()
  await expect(dialog.getByRole("option", { name: /^Docker/ }).first()).toBeVisible()
  await expect(dialog.getByRole("option", { name: /^Firewall/ })).toHaveCount(0)
  await input.fill("firewall")
  await expect(dialog.getByRole("option", { name: /^Firewall/ }).first()).toBeVisible()
})

test("Workspace asks the question again as cards and switches, and saves them", async ({
  page,
}) => {
  const { saved } = await mockOnboarding(page, {
    needsOnboarding: false,
    hiddenSections: ["network"],
  })
  await page.goto("/account/workspace")
  const purpose = (name: string) =>
    page.getByRole("group", { name: "Purposes" }).getByRole("button", { name })
  const toggle = (name: string) =>
    page.getByRole("group", { name: "Sidebar sections" }).getByRole("switch", { name, exact: true })
  const bar = page.getByRole("region", { name: "Save changes" })

  await expect(page.getByRole("group", { name: "Purposes" }).getByRole("button")).toHaveCount(6)
  await expect(toggle("Network")).toHaveAttribute("aria-checked", "false")
  // Network is out of the rail, so routing the network is not chosen.
  const route = purpose("Route the network")
  await expect(route).toHaveAttribute("aria-pressed", "false")
  await expect(route).toContainText("Experimental")
  await expect(purpose("Ship apps")).toHaveAttribute("aria-pressed", "true")
  // Nothing to save, so nothing asks to be saved.
  await expect(bar).toHaveCount(0)

  // A purpose throws its switches, and a switch can leave a purpose partly shown.
  await route.click()
  await expect(route).toHaveAttribute("aria-pressed", "true")
  await expect(toggle("Network")).toHaveAttribute("aria-checked", "true")
  await toggle("Excalidraw").click()
  await expect(purpose("Work on the server")).toHaveAttribute("aria-pressed", "false")
  await expect(bar).toContainText("2 unsaved changes")

  await bar.getByRole("button", { name: /^Save/ }).click()
  await expect.poll(() => saved).toEqual([["excalidraw"]])
  await expect(bar).toContainText("Saved")
  await expect(toggle("Excalidraw")).toHaveAttribute("aria-checked", "false")
  await expect(page.getByRole("link", { name: "Ask me again" })).toHaveAttribute("href", "/welcome")
})

test("the sidebar floats until the reader runs it along the window's edge, and stays where they put it", async ({
  page,
}) => {
  await mockOnboarding(page, { needsOnboarding: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/account/workspace")
  const floating = page.getByRole("switch", { name: "Floating sidebar", exact: true })
  const panel = page.locator("[data-slot=sidebar-inner]")
  const drawn = () =>
    panel.evaluate((node) => {
      const box = node.getBoundingClientRect()
      return {
        left: box.left,
        top: box.top,
        below: window.innerHeight - box.bottom,
        corner: getComputedStyle(node).borderTopRightRadius,
      }
    })
  await expect(floating).toBeChecked()
  expect(await drawn()).toEqual({ left: 10, top: 10, below: 10, corner: "22px" })
  const words = await page.getByRole("link", { name: "Profile", exact: true }).boundingBox()

  // At once, with nothing to save, and the three light edges are past the window.
  await floating.click()
  await expect(floating).not.toBeChecked()
  await expect.poll(drawn).toEqual({ left: -1, top: -1, below: -1, corner: "0px" })
  await expect(page.getByRole("region", { name: "Save changes" })).toHaveCount(0)
  // The page does not move: the sidebar's column is as wide either way.
  const main = () =>
    page.locator("[data-slot=sidebar-inset]").evaluate((n) => n.getBoundingClientRect().left)
  const beside = await main()

  await page.reload()
  await expect(floating).not.toBeChecked()
  expect(await drawn()).toEqual({ left: -1, top: -1, below: -1, corner: "0px" })
  await floating.click()
  await expect.poll(drawn).toEqual({ left: 10, top: 10, below: 10, corner: "22px" })
  expect(await main()).toBe(beside)
  expect((await page.getByRole("link", { name: "Profile", exact: true }).boundingBox())?.y).toBe(
    words?.y,
  )

  // A phone has tabs along its foot, so there is nothing to float.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("switch", { name: "Reduce transparency" })).toBeVisible()
  await expect(floating).toHaveCount(0)
})

test("Workspace is one line that says where the answer stands, over one column of settings", async ({
  page,
}) => {
  await mockOnboarding(page, { needsOnboarding: false, hiddenSections: ["network"] })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/account/workspace")
    const line = page.locator("[data-slot=host-identity]")
    await expect(line).toHaveAttribute("data-layout", "project")
    const editor = page.getByRole("group", { name: "Sidebar sections" })
    const shown = await editor.getByRole("switch", { checked: true }).count()
    const total = await editor.getByRole("switch").count()
    expect(total - shown).toBe(1)
    await expect(line).toContainText(`${shown} of ${total} shown`)
    await expect(line).toContainText("5 of 6 purposes")
    await expect(line.getByRole("link", { name: "Ask me again" })).toBeVisible()
    await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)

    // Every section on the column's edges, the look over the purposes over the sidebar.
    const column = page.locator("[data-slot=settings-column]")
    const sections = await column.locator("[data-slot=setting]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { x: Math.round(box.x), y: box.y, bottom: box.bottom, width: Math.round(box.width) }
      }),
    )
    expect(sections).toHaveLength(3)
    for (const [index, section] of sections.slice(1).entries()) {
      expect(section.x).toBe(sections[0].x)
      expect(section.width).toBe(sections[0].width)
      // Allow a float's rounding: CI read 792.388916 against 792.388946.
      expect(section.y).toBeGreaterThanOrEqual(sections[index].bottom - 0.01)
    }
    expect(sections[0].width).toBeLessThanOrEqual(768)

    // The purposes are a grid of cards of one height, and the rail's entries are full-width
    // rows of one height on hairlines, in no frame: one that is off is as tall as one that is on.
    const network = page
      .getByRole("group", { name: "Purposes" })
      .getByRole("button", { name: /Route the network/ })
    await expect(network.locator("img:visible")).toHaveCount(width === 390 ? 1 : 3)
    await expect(network.getByText("Experimental", { exact: true })).toBeVisible()
    await expect(network.getByText("Network", { exact: true })).toBeVisible()
    const cards = await page
      .getByRole("group", { name: "Purposes" })
      .getByRole("button")
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)))
    expect(new Set(cards).size).toBe(1)
    await expect(editor).not.toHaveClass(/border/)
    const rows = await editor.locator("[data-slot=switch-row]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { height: Math.round(box.height), right: Math.round(box.right) }
      }),
    )
    expect(new Set(rows.map((row) => row.height)).size).toBe(1)
    expect(new Set(rows.map((row) => row.right)).size).toBe(1)
    // They end where the group's own content does, as the purposes over them.
    const purposes = (await page.getByRole("group", { name: "Purposes" }).boundingBox())!
    expect(rows[0].right).toBe(Math.round(purposes.x + purposes.width))

    // Throwing a switch moves nothing under it, and the line counts it at once.
    // Measured against the list's own top: the press may scroll the page.
    const lastRow = () =>
      editor.evaluate((list) => {
        const rows = list.querySelectorAll("[data-slot=switch-row]")
        return Math.round(
          rows[rows.length - 1].getBoundingClientRect().top - list.getBoundingClientRect().top,
        )
      })
    const placed = await lastRow()
    await editor.getByRole("switch", { name: "Docker", exact: true }).click()
    await expect(line).toContainText(`${shown - 1} of ${total} shown`)
    await expect(column.getByText("Edited", { exact: true })).toBeVisible()
    expect(await lastRow()).toBe(placed)
    await page
      .getByRole("region", { name: "Save changes" })
      .getByRole("button", { name: "Discard" })
      .click()
    await expect(line).toContainText(`${shown} of ${total} shown`)

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
    await page.screenshot({ path: `test-results/account-workspace-${width}.png`, fullPage: true })
  }
})
