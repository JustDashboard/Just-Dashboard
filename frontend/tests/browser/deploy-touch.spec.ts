import { expect, test } from "@playwright/test"
import { json, mockNewProject, mockProject } from "./deploy-fixture"
import { mockGame } from "./deploy-game-fixture"
import { mockSections } from "./deploy-section-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectTextFits } from "./text-fit"

const PHONE = { width: 390, height: 844 }
const SETTINGS_SIZES = [{ width: 360, height: 780 }, PHONE, { width: 844, height: 390 }]

test.use({ viewport: PHONE, hasTouch: true })

test.describe("at double text size on a narrow phone", () => {
  test.use({ viewport: { width: 320, height: 770 } })
  test.beforeEach(async ({ page }) => {
    await mockProject(page, { showcase: true })
  })

  test("the website address and both preview widths fit", async ({ page }) => {
    await page.goto("/deploy/7")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const tile = page.getByRole("region", { name: "Website preview" })
    await tile.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectTextFits(tile.getByText("api.example.test", { exact: true }))
    await expectPressBoxes(tile.getByRole("radio"))
    await tile.getByRole("radio", { name: "Phone" }).tap()
    await expect(tile.getByRole("radio", { name: "Phone" })).toHaveAttribute("aria-checked", "true")
  })

  test("the service shows its full image and Compose name", async ({ page }) => {
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
    await page.goto("/deploy/7/runtime")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const services = page.getByRole("list", { name: "Runtime services" })
    // The page is the stack's own, so the row says its service and its title both.
    const service = services.getByTitle("api-production/postgres", { exact: true })
    await expect(service).toHaveText("postgres")
    await service.scrollIntoViewIfNeeded()
    await expectTextFits(service)
    await expectTextFits(services.getByText("postgres:16-alpine", { exact: true }))
  })

  test("both response header fields and the added pair fit", async ({ page }) => {
    await page.goto("/deploy/7/settings/domains")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const access = page.getByRole("form", { name: "Access and headers" })
    const headerName = access.getByRole("textbox", { name: "Response headers: name" })
    const headerValue = access.getByRole("textbox", { name: "Response headers: value" })
    await headerName.scrollIntoViewIfNeeded()
    // The whole width of the group they stand in, inside its own edges.
    const group = access.locator("[data-slot=setting]")
    const room = await group.evaluate((el) => {
      const { paddingLeft, paddingRight } = getComputedStyle(el)
      return el.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
    })
    for (const input of [headerName, headerValue]) {
      expect((await input.boundingBox())!.width).toBeCloseTo(room, 0)
    }
    await headerName.fill("X-Robots-Tag")
    await headerValue.fill("noindex, nofollow")
    await access.getByRole("button", { name: "Add to response headers" }).tap()
    const header = access.getByText("X-Robots-Tag: noindex, nofollow", { exact: true })
    await header.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expect(header).toBeInViewport({ ratio: 1 })
    await access.getByRole("button", { name: "Remove X-Robots-Tag" }).tap()
    await expect(header).toHaveCount(0)
  })
})

test("the mount field and its Read only toggle have the full group height", async ({ page }) => {
  await mockProject(page, { normalized: true, showcase: true })
  await page.goto("/deploy/7/settings/storage")
  const toggle = page.getByRole("button", { name: "Read only", exact: true })
  const group = page.locator("[data-slot=input-group]", { has: toggle }).first()
  await toggle.first().evaluate((button) => button.scrollIntoView({ block: "center" }))
  await expectPressBox(group.getByRole("textbox"))
  await expectPressBox(toggle.first())
})

test("project links keep their edges on a narrow phone", async ({ page }) => {
  await mockProject(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto("/deploy/7")
  const wiring = page.getByRole("list", { name: "How the project is wired" })
  for (const name of ["Manage automatic deployment", /Last .*run.*failed/, "api.example.test"]) {
    const link = wiring.getByRole("link", { name })
    await link.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(link)
  }
  await page.goto("/deploy/7/settings/general")
  const repository = page.getByRole("form", { name: "Source" }).getByRole("link", {
    name: "acme/api",
  })
  await repository.evaluate((el) => el.scrollIntoView({ block: "center" }))
  await expectPressBox(repository)
})

test("the game address keeps its copy target when the edition wraps", async ({ page }) => {
  await mockGame(page)
  await page.goto("/deploy/7/players")
  const copy = page.getByRole("button", { name: "Copy the join address" })
  for (const viewport of [PHONE, { width: 320, height: 640 }]) {
    await page.setViewportSize(viewport)
    await expectPressBox(copy)
  }
})

test("the edge of a resource reading explains it and keeps the service in view", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.goto("/deploy/7/runtime")
  const services = page.getByRole("list", { name: "Runtime services" })
  for (const [reading, label] of [
    [/^CPU /i, "What this CPU figure means"],
    [/^Mem /i, "What this memory figure means"],
  ] as const) {
    const control = services.getByRole("button", { name: reading }).first()
    await expectPressBox(control)
    const box = (await control.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 20)
    const explanation = page.getByRole("dialog", { name: label })
    await expect(explanation).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(explanation).toBeHidden()
    await expect(page).toHaveURL(/\/deploy\/7\/runtime$/)
  }
})

test("assistant setup stays clear of the source tabs after rotating", async ({ page }) => {
  await mockNewProject(page)
  await page.route("**/api/v1/assistant", (route) =>
    json(route, { configured: false, keySet: false, models: [] }),
  )
  await page.goto("/deploy/new")
  const setup = page.getByRole("link", { name: "Set up the assistant" })
  const source = page.getByRole("button", { name: "Git repository", exact: true })
  await expect(setup).toHaveAttribute("href", "/assistant")
  for (const viewport of [PHONE, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport)
    await expectPressBox(source)
    await expectPressBox(setup)
  }
})

test("a deployment card's name and external address have separate touch targets", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy")
  const fleet = page.getByRole("list", { name: "Deployment projects" })
  const project = fleet.getByRole("link", { name: "docs-site", exact: true })
  const site = fleet.getByRole("link", { name: "docs.example.test", exact: true })
  await expect(project).toHaveAttribute("href", "/deploy/12")
  await expect(site).toHaveAttribute("target", "_blank")
  for (const viewport of [PHONE, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport)
    await site.scrollIntoViewIfNeeded()
    await expectPressBox(project)
    await expectPressBox(site)
  }
})

test("enlarged text keeps the pending deployment, domain and last switch in reach", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 320, height: 770 })
  await page.goto("/deploy/7/settings/domains")
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const pending = page.getByRole("link", { name: /Going live in deployment/ })
  const host = page.getByRole("link", { name: "Open www.example.test", exact: true })
  const tunnel = page.getByRole("button", { name: "Cloudflare Tunnel on www.example.test" })
  for (const control of [pending, host, tunnel]) {
    await control.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }))
    await expect(control).toBeInViewport({ ratio: 0.99 })
    await expectPressBox(control)
  }
  const days = page.getByText("9 days left", { exact: true })
  await days.scrollIntoViewIfNeeded()
  await expect(days).toBeInViewport({ ratio: 0.99 })
})

test("the preview address keeps its full press above Deploy preview", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/settings/automation/previews/51")
  const about = page.getByRole("region", { name: "About pr-42" })
  const address = about.getByRole("link", { name: "jd-host.tail1234.ts.net:21000" })
  const deploy = about.getByRole("button", { name: "Deploy preview" })
  for (const width of [390, 820]) {
    await page.setViewportSize({ width, height: 844 })
    await expectPressBox(address)
    await expectPressBox(deploy)
  }
})

test("the enlarged preview address and actions fit on a small phone", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 320, height: 770 })
  await page.goto("/deploy/7/settings/automation/previews/51")
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const about = page.getByRole("region", { name: "About pr-42" })
  await expect(about.getByRole("link", { name: "jd-host.tail1234.ts.net:21000" })).toBeVisible()
  expect(await about.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await about.getByRole("button", { name: "Actions for pr-42" }).tap()
  await expect(page.getByRole("menu")).toBeVisible()
})

test("the running deployment, pending variable and field help keep separate touch targets", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 844, height: 390 })
  for (const view of ["general", "build"]) {
    await page.goto(`/deploy/7/settings/${view}`)
    const strip = page.getByRole("region", { name: "Changes not live yet" })
    await expectPressBox(strip.getByRole("link", { name: /Going live in deployment/ }))
    await expectPressBox(strip.getByRole("link", { name: /API_TOKEN/ }))
    if (view === "general") {
      const help = page
        .getByRole("form", { name: "Project name" })
        .getByRole("button", { name: "What this setting does" })
      await help.scrollIntoViewIfNeeded()
      await expectPressBox(help)
    }
  }
})

test("the proxy site link stays clear of Add domain when the heading wraps", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/settings/domains")
  const site = page.getByRole("link", { name: "just-dashboard-env-12.conf" })
  const add = page.getByRole("button", { name: "Add domain", exact: true })
  await expect(site).toHaveAttribute("href", "/proxy/sites/just-dashboard-env-12.conf")
  for (const viewport of SETTINGS_SIZES) {
    await page.setViewportSize(viewport)
    await site.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(site)
    await expectPressBox(add)
  }
  await add.tap()
  await expect(page.getByRole("dialog", { name: "Add domain" })).toBeVisible()
})

test("a variable's database link stays clear of Edit on touch screens", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/settings/variables")
  const edit = page.getByRole("button", { name: "Edit DATABASE_URL", exact: true })
  const database = page.getByRole("link", { name: "jd-postgres", exact: true })
  await expect(database).toHaveAttribute("href", "/deploy/7/settings/databases")
  for (const viewport of SETTINGS_SIZES) {
    await page.setViewportSize(viewport)
    await edit.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(edit)
    await expectPressBox(database)
  }
  await edit.tap()
  await expect(page.getByRole("dialog", { name: "Edit variable" })).toBeVisible()
})

test("a linked database's variable stays clear of Test connection after scrolling", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/settings/databases")
  const row = page.locator('[data-slot="choice-row"]').filter({ hasText: "jd-redis" })
  const variable = row.getByRole("link", { name: "REDIS_URL", exact: true })
  const ping = row.getByRole("button", { name: "Test connection", exact: true })
  await expect(variable).toHaveAttribute("href", "/deploy/7/settings/variables")
  for (const viewport of [PHONE, { width: 320, height: 640 }]) {
    await page.setViewportSize(viewport)
    await variable.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(ping)
    await expectPressBox(variable)
  }
  // At 320px a tap here used to test the connection instead of opening Variables.
  const box = (await variable.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 - 21)
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/variables$/)
})

test("wrapped database key presets keep custom text and can be pressed independently", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto("/deploy/7/settings/databases")
  await page.getByRole("button", { name: "Add database", exact: true }).tap()
  const panel = page.getByRole("dialog")
  const key = panel.getByRole("textbox", { name: "Environment variable" })
  const presets = panel.getByRole("radiogroup", { name: "Common keys" })
  await expect(presets.getByRole("radio")).toHaveCount(3)
  await key.fill("ANALYTICS_URL")
  await key.blur()
  await expect(presets.getByRole("radio", { checked: true })).toHaveCount(0)
  await presets.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await expectPressBoxes(presets.getByRole("radio"))
  await expect(key).toHaveValue("ANALYTICS_URL")
  const redis = presets.getByRole("radio", { name: "REDIS_URL" })
  await redis.tap()
  await redis.tap()
  await expect(redis).toBeChecked()
  await expect(key).toHaveValue("REDIS_URL")
})

test("database cards wrap full variable names in a single link", async ({ page }) => {
  const examples = [
    {
      name: "analytics",
      variables: ["A", "B", "C", "READ_URL", "WRITE_URL", "MIGRATIONS_DATABASE_URL"],
    },
    { name: "history", variables: ["HISTORY_".padEnd(128, "X")] },
  ]
  await mockProject(page, { showcase: true })
  await page.route("**/api/v1/deploy/7/environments/12/database-addresses", (route) =>
    json(
      route,
      examples.map((item, index) => ({
        ...item,
        connectionId: 31 + index,
        driver: "postgres",
        database: "app",
      })),
    ),
  )
  await page.goto("/deploy/7/settings/databases")
  const rows = page
    .getByRole("list", { name: "Linked databases" })
    .locator('[data-slot="choice-row"]')
  await expect(rows).toHaveCount(4)
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 844, height: 390 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport)
    for (const { name, variables } of examples) {
      const row = rows.filter({ has: page.getByRole("link", { name, exact: true }) })
      const source = row.locator('a[href="/deploy/7/settings/variables"]')
      await expect(source).toHaveCount(1)
      await expect(source).toHaveAccessibleName(variables.join(", "))
      await expect(source).toHaveText(variables.join(", "))
      await source.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(source)
      // WebKit rounds the intersection of a wrapped link to a device pixel.
      await expect(source).toBeInViewport({ ratio: 0.999 })
      await expect.poll(() => row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await expect.poll(() => source.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    }
  }
})

test("testing a secret store and opening its menu have separate targets", async ({ page }) => {
  await mockSections(page)
  await page.goto("/deploy/secret-stores")
  const actions = page.getByRole("button", { name: "Actions for vault-prod" })
  const store = page.locator('[data-slot="choice-row"]').filter({ has: actions })
  await expectPressBox(actions)
  await actions.tap()
  await expect(page.getByRole("menuitem", { name: "Test", exact: true })).toBeVisible()
  await expect(page.getByRole("menu")).not.toHaveAttribute("data-phone-screen", "destinations")
  await page.keyboard.press("Escape")
  for (const viewport of [
    { width: 844, height: 390 },
    { width: 1024, height: 768 },
  ]) {
    await page.setViewportSize(viewport)
    await actions.scrollIntoViewIfNeeded()
    await expectPressBox(store.getByRole("button", { name: "Test", exact: true }))
    await expectPressBox(actions)
  }
})

test("fleet commands and filters keep separate touch targets on a narrow phone", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto("/deploy")
  const toolbar = page.locator('[data-slot="list-toolbar"]')
  // The page's commands stand beside its name, not in the list's toolbar.
  const main = page.getByRole("main")
  const create = main.getByRole("link", { name: "New project" })
  const more = main.getByRole("button", { name: "More deployment pages" })
  const deploying = toolbar.getByRole("button", { name: /^Deploying/ })
  const failed = toolbar.getByRole("button", { name: /^Failed/ })
  for (const control of [create, more, deploying, failed]) await expectPressBox(control)
  const name = (await main
    .locator("[data-slot=fleet-identity]")
    .getByText("Projects", { exact: true })
    .boundingBox())!
  const command = (await create.boundingBox())!
  expect(Math.abs(name.y + name.height / 2 - command.y - command.height / 2)).toBeLessThan(1)

  // The whole 44px of the menu's press is its own, down to the last pixels.
  const box = (await more.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 21)
  const menu = page.getByRole("menu")
  await expectPhoneScreen(menu, "destinations", 360, 780)
  await expect(menu.getByRole("menuitem", { name: /^Archived/ })).toBeVisible()
  await page.setViewportSize({ width: 844, height: 390 })
  await expectPhoneScreen(menu, "destinations", 844, 390)
  for (const name of ["Back", "Notifications", "Credentials", /^Archived/]) {
    await expectPressBox(menu.getByRole("menuitem", { name }))
  }
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await page.setViewportSize({ width: 360, height: 780 })
  await expect(failed).toHaveAttribute("aria-pressed", "false")
  await failed.tap()
  await expect(failed).toHaveAttribute("aria-pressed", "true")
  await expectPressBox(create)
  await expectPressBox(more)
})
