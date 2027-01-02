import { expect, test, type Locator, type Page } from "@playwright/test"
import { CONTAINER_ID, json, mockCommandSearch, searchSites, user } from "./command-search-fixture"
import { mockDatabases } from "./database-fixture"

const palette = (page: Page) => page.getByRole("dialog", { name: "Command palette" })
const input = (page: Page) => palette(page).getByRole("combobox", { name: "Search dashboard" })
const selected = (page: Page) =>
  palette(page).getByRole("listbox").getByRole("option", { selected: true })
const preview = (page: Page) =>
  palette(page).getByRole("complementary", { name: "Selected result" })
const scopes = (page: Page) => palette(page).getByRole("group", { name: "Search scope" })
const scope = (page: Page, name: string) =>
  scopes(page).getByRole("button", { name: new RegExp(`^${name}`) })

async function open(page: Page, key = "Control+k") {
  const trigger =
    page.viewportSize()!.width < 1280
      ? page.getByRole("button", { name: "Toggle the sidebar", exact: true })
      : page.locator('[data-slot="sidebar-header"]').getByRole("button", { name: /Search/ })
  await trigger.focus()
  await page.keyboard.press(key)
  await expect(input(page)).toBeFocused()
}

test("find a domain, inspect its container and return to the previous site entirely by keyboard", async ({
  page,
}) => {
  const traffic = await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  await input(page).fill("domain: shop.example.com")
  await expect(selected(page)).toContainText("shop-ingress")
  await input(page).press("Enter")
  await expect(page).toHaveURL(/\/proxy\/sites\/shop-ingress$/)
  // A site's page is called by its domain; its file name stays on the page.
  await expect(page.getByRole("heading", { name: "shop.example.com", exact: true })).toBeAttached()
  await expect(page.getByText("shop-ingress", { exact: true }).first()).toBeVisible()
  await open(page, "Meta+k")
  await input(page).fill("container: shop-web")
  await expect(selected(page)).toContainText("shop-web")
  await input(page).press("Enter")
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${CONTAINER_ID}$`))
  await expect(page.getByRole("heading", { name: "shop-web", exact: true })).toBeAttached()
  await expect(page.locator('[data-slot="page-view-picker"]')).toContainText("Overview")
  await open(page)
  await expect(selected(page)).toContainText("Back to shop-ingress")
  await input(page).press("Enter")
  await expect(page).toHaveURL(/\/proxy\/sites\/shop-ingress$/)
  await expect(page.getByRole("heading", { name: "shop.example.com", exact: true })).toBeAttached()
  await open(page)
  await expect(selected(page)).toContainText("Back to shop-web")
  expect(traffic.mutations).toEqual([])
})

test("the shortcut keeps focus and input while search code is arriving", async ({ page }) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  const trigger = page
    .locator('[data-slot="sidebar-header"]')
    .getByRole("button", { name: /Search/ })
  await trigger.focus()
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/_next\/static\/chunks\/.*\.js(?:\?.*)?$/, async (route) => {
    await held
    await route.continue()
  })
  const field = palette(page).getByRole("textbox", { name: "Search dashboard" })
  try {
    await page.keyboard.press("Control+k")
    await expect(field).toBeFocused()
    await page.keyboard.press("Control+k")
    await expect(trigger).toBeFocused()
    await page.keyboard.press("Control+k")
    await field.fill("page: docker")
  } finally {
    release()
  }
  await expect(input(page)).toBeFocused()
  await expect(input(page)).toHaveValue("page: docker")
  await expect(selected(page)).toContainText("Docker")
})

test("arrows, Home/End, Escape and shortcut toggle retain focus ownership", async ({ page }) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  const trigger = page.getByRole("button", { name: /Search/ }).first()
  await trigger.focus()
  await trigger.press("Enter")
  await input(page).fill("page: docker")
  await expect(selected(page)).toContainText("Docker")
  await input(page).press("ArrowDown")
  await expect(selected(page)).toContainText("Containers")
  await input(page).press("End")
  await expect(selected(page)).toContainText("Events")
  await input(page).press("Home")
  await expect(selected(page)).toContainText("Docker")
  await expect(input(page)).toBeFocused()
  await input(page).press("Escape")
  await expect(input(page)).toHaveValue("")
  await expect(palette(page)).toBeVisible()
  await input(page).press("Escape")
  await expect(palette(page)).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await open(page)
  await scopes(page).getByRole("button", { pressed: true }).focus()
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toHaveCount(0)
  await page.keyboard.down("Control")
  await page.keyboard.down("k")
  await page.keyboard.down("k")
  await expect(input(page)).toBeFocused()
  await page.keyboard.up("k")
  await page.keyboard.up("Control")
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toHaveCount(0)
})

test("all live inventories are scoped and duplicate PM2 names keep their daemon identity", async ({
  page,
}) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  for (const [query, label] of [
    ["project: shop", "shop"],
    ["domain: shop.example.com", "shop-ingress"],
    ["db: production", "shop-main"],
    ["container: cafebabe", "shop-web"],
    ["stack: shop", "shop-stack"],
    ["vm: proxmox", "build-node"],
    ["repo: /srv/shop", "shop"],
    ["service: caddy", "caddy.service"],
    ["backup: shop", "shop-nightly"],
    ["board: shop", "Shop architecture"],
  ]) {
    await input(page).fill(query)
    await expect(selected(page)).toContainText(label)
    await expect(palette(page).getByRole("listbox").getByRole("option")).toHaveCount(1)
  }
  await input(page).fill("pm2: shop-worker")
  await expect(palette(page).getByRole("listbox").getByRole("option")).toHaveCount(2)
  await expect(selected(page)).toContainText("deploy")
  await input(page).press("ArrowDown")
  await expect(selected(page)).toContainText("ubuntu")
  await expect(selected(page)).toHaveAttribute("data-value", "app:ubuntu/shop-worker")
  await scope(page, "Databases").click()
  await expect(input(page)).toBeFocused()
  await expect(input(page)).toHaveValue("database: shop-worker")
  await expect(
    palette(page).getByText("No matches. Try a name, domain or another scope."),
  ).toBeVisible()
  await palette(page).getByRole("button", { name: "Search everything for “shop-worker”" }).click()
  await expect(input(page)).toHaveValue("shop-worker")
  await expect(palette(page).getByRole("listbox").getByRole("option")).toHaveCount(2)
})

test("scope chips count each kind's matches and the dialog holds still while results change", async ({
  page,
}) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  await input(page).fill("shop-web")
  await expect(scope(page, "Containers")).toContainText("1")
  await expect(scope(page, "Excalidraw drawings")).not.toContainText(/\d/)
  await expect(scope(page, "Everything")).toHaveAttribute("aria-pressed", "true")
  const before = (await input(page).boundingBox())!
  await input(page).fill("nothing-matches-this")
  await expect(
    palette(page).getByText("No matches. Try a name, domain or another scope."),
  ).toBeVisible()
  expect((await input(page).boundingBox())!.y).toBe(before.y)
})

test("a section's landing page is found by the name the rail gives it inside the section", async ({
  page,
}) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  for (const [query, page_] of [
    ["page: databases", "Databases"],
    ["page: projects", "Deployments"],
    ["page: vms", "Virtual machines"],
    ["page: live", "Processes"],
  ]) {
    await input(page).fill(query)
    await expect(selected(page)).toContainText(page_)
  }
})

test("a workbench's tool is found by its own name and opens on that tool", async ({ page }) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  // Not a page of the rail, so it is not in the list before anything is typed.
  await expect(palette(page).getByRole("option", { name: /Connection path/ })).toHaveCount(0)
  await input(page).fill("connection path")
  await expect(selected(page)).toContainText("Connection path")
  await expect(selected(page)).toContainText("Tools")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/network\/tools\?tool=path$/)
})

test("a failed source reports incomplete search and can recover without reopening", async ({
  page,
}) => {
  await mockCommandSearch(page)
  let unavailable = true
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    unavailable
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "unavailable", message: "Unavailable" } }),
        })
      : json(route, searchSites),
  )
  await page.goto("/account")
  await open(page)
  await input(page).fill("domain: shop")
  await expect(palette(page).getByRole("status")).toContainText("Results are incomplete")
  await expect(palette(page).getByText("No matches in the available results.")).toBeVisible()
  unavailable = false
  await palette(page).getByRole("button", { name: "Retry unavailable sources" }).click()
  await expect(palette(page).getByRole("listbox").getByRole("option")).toContainText("shop-ingress")
  await expect(palette(page).getByRole("status")).not.toContainText("incomplete")
})

test("late results do not take the selected option from the keyboard", async ({ page }) => {
  await mockCommandSearch(page)
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/proxy/vhosts", async (route) => {
    await held
    await json(route, searchSites)
  })
  await page.goto("/account")
  await open(page)
  await input(page).fill("shop")
  await expect(
    palette(page).getByRole("listbox").getByRole("option").filter({ hasText: "shop-web" }),
  ).toBeVisible()
  await expect(palette(page).getByRole("status")).toHaveText("Loading Domains & sites…")
  await input(page).press("End")
  const identity = await selected(page).getAttribute("data-value")
  release()
  await expect(
    palette(page).getByRole("listbox").getByRole("option").filter({ hasText: "shop-ingress" }),
  ).toBeVisible()
  await expect(selected(page)).toHaveAttribute("data-value", identity!)
})

test("reopening reads additions and removes deleted resources without polling while closed", async ({
  page,
}) => {
  const traffic = await mockCommandSearch(page)
  let sites = searchSites
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, sites))
  await page.goto("/account")
  await expect(page.getByRole("heading", { name: "operator", exact: true })).toBeAttached()
  expect(traffic.reads).not.toContain("/docker/stacks/")
  expect(traffic.reads).not.toContain("/vms")
  await open(page)
  await input(page).fill("domain: shop")
  await expect(palette(page).getByRole("listbox").getByRole("option")).toContainText("shop-ingress")
  await page.keyboard.press("Control+k")
  sites = [{ ...searchSites[2], name: "new-shop", serverNames: ["new-shop.example.test"] }]
  await open(page)
  await input(page).fill("domain: shop")
  await expect(palette(page).getByRole("listbox").getByRole("option")).toHaveCount(1)
  await expect(palette(page).getByRole("listbox").getByRole("option")).toContainText("new-shop")
})

test("page and action permissions stay hidden for a read-only account", async ({ page }) => {
  const traffic = await mockCommandSearch(page, {
    ...user,
    capabilities: ["read"],
    user: { ...user.user, role: "readonly" },
  })
  await page.goto("/account")
  await open(page)
  for (const query of [
    "terminal",
    "system users",
    "audit log",
    "reload nginx",
    "new project",
    "credentials",
  ]) {
    await input(page).fill(query)
    await expect(palette(page).getByRole("listbox").getByRole("option")).toHaveCount(0)
  }
  await input(page).fill("domain: shop")
  await expect(palette(page).getByRole("listbox").getByRole("option")).toContainText("shop-ingress")
  await input(page).fill("vm: 10.31.0.8")
  await expect(scope(page, "Virtual machines")).toHaveAttribute("aria-pressed", "true")
  await expect(selected(page)).toContainText("build-node")
  await input(page).press("Enter")
  await expect(page).toHaveURL(/\/vms\/proxmox\/104$/)
  await expect(page.getByRole("heading", { name: "build-node", exact: true })).toBeAttached()
  expect(traffic.reads).not.toContain("/proxy/status")
  expect(traffic.mutations).toEqual([])
})

test("current database engine pages remain searchable", async ({ page }) => {
  await mockDatabases(page)
  await page.goto("/databases/1")
  await open(page)
  await input(page).fill("page: shop query")
  await expect(selected(page)).toContainText("Query")
  await input(page).press("Enter")
  await expect(page).toHaveURL(/\/databases\/1\/query/)
})

test("the page-owned Find command retains keyboard focus after the dialog closes", async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Linux" }))
  await mockCommandSearch(page)
  await page.goto("/git")
  await expect(page.locator("[data-slot=sidebar-header] kbd")).toHaveText(["Ctrl", "K"])
  await open(page)
  await input(page).fill("command: Find in Repositories")
  await expect(selected(page)).toContainText("Find in Repositories")
  await expect(selected(page).locator("[data-slot=keycaps] kbd")).toHaveText(["Ctrl", "F"])
  await expect(preview(page).locator("[data-slot=keycaps] kbd")).toHaveText(["Ctrl", "F"])
  await input(page).press("Enter")
  await expect(palette(page)).toHaveCount(0)
  const find = page.getByPlaceholder("Filter by name, path, branch or pull request")
  await expect(find).toBeFocused()
  await page.keyboard.type("shop")
  await expect(find).toHaveValue("shop")
})

test("the global shortcut opens from the SQL editor and restores the editor's focus", async ({
  page,
}) => {
  await mockDatabases(page)
  await page.goto("/databases/1/query")
  await expect(page.locator("[data-slot=sql-editor] .monaco-editor").first()).toBeVisible({
    timeout: 15_000,
  })
  const editor = page.getByRole("textbox", {
    name: "Query 1: SQL statement. Escape, then Tab, leaves the editor.",
    exact: true,
  })
  // Monaco's native EditContext receives keyboard focus in a zero-size element.
  await expect(editor).toBeAttached()
  await editor.focus()
  await expect(editor).toBeFocused()
  await page.keyboard.press("Control+k")
  await expect(input(page)).toBeFocused()
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
})

test.describe("search on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  const drawer = (page: Page) => page.getByRole("dialog", { name: "Sidebar", exact: true })
  const toggle = (page: Page) =>
    page.getByRole("button", { name: "Toggle the sidebar", exact: true })
  const search = { name: "Search", exact: true }

  // A tap on a button does not focus it in every browser.
  async function tapWithoutFocus(button: Locator) {
    await button.evaluate((element) => {
      element.addEventListener("mousedown", (event) => event.preventDefault(), { once: true })
    })
    await button.tap()
  }

  test("a tablet shows the same shortcut in the result and preview and a phone saves the space", async ({
    page,
  }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "iPad" }))
    await page.setViewportSize({ width: 1100, height: 844 })
    await mockCommandSearch(page)
    await page.goto("/git")
    await open(page, "Meta+k")
    await input(page).fill("command: Find in Repositories")
    const hint = selected(page).locator("[data-slot=keycaps]")
    for (const keys of [hint, preview(page).locator("[data-slot=keycaps]")]) {
      await expect(keys).toBeVisible()
      await expect(keys.locator("kbd")).toHaveText(["⌘", "F"])
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(selected(page)).toContainText("Find in Repositories")
    await expect(hint).toBeHidden()
    await expect(preview(page)).toBeHidden()
    await input(page).press("Enter")
    await expect(
      page.getByPlaceholder("Filter by name, path, branch or pull request"),
    ).toBeFocused()
  })

  test("Search keeps room to type beside Cancel at double text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 860 })
    await mockCommandSearch(page)
    await page.goto("/network/tools")
    await page.getByRole("button", search).tap()
    await expect(input(page)).toBeFocused()
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    await input(page).fill("connection path")
    expect(await input(page).evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(96)
    await palette(page).getByRole("button", { name: "Cancel" }).tap()
    await expect(palette(page)).toBeHidden()
  })

  test("Cancel returns to either launcher and choosing a tool on the same page closes the drawer", async ({
    page,
  }) => {
    await mockCommandSearch(page)
    await page.goto("/network/tools")
    const strip = page.getByRole("button", search)
    const inside = drawer(page).getByRole("button", search)
    const cancel = palette(page).getByRole("button", { name: "Cancel", exact: true })
    await tapWithoutFocus(strip)
    await expect(input(page)).toBeFocused()
    await cancel.tap()
    await expect(strip).toBeFocused()

    await toggle(page).tap()
    await tapWithoutFocus(inside)
    await expect(input(page)).toBeFocused()
    await cancel.tap()
    await expect(inside).toBeFocused()

    await inside.tap()
    await input(page).fill("connection path")
    await expect(selected(page)).toContainText("Connection path")
    await selected(page).tap()
    await expect(page).toHaveURL(/\/network\/tools\?tool=path$/)
    await expect(palette(page)).toHaveCount(0)
    await expect(drawer(page)).toHaveCount(0)
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false")
    await expect(page.locator('[data-tool="path"]')).toBeVisible()
  })

  test("Back returns to the drawer's Search button before closing the drawer", async ({ page }) => {
    test.skip(!(await page.evaluate(() => "navigation" in window)), "requires the Navigation API")
    await mockCommandSearch(page)
    await page.goto("/network/tools")
    await toggle(page).tap()
    await expect(drawer(page)).toBeVisible()
    await page.keyboard.press("Control+k")
    await input(page).fill("connection path")
    await expect(selected(page)).toContainText("Connection path")
    await input(page).press("Enter")
    await expect(page).toHaveURL(/\/network\/tools\?tool=path$/)
    await expect(palette(page)).toHaveCount(0)
    await expect(drawer(page)).toHaveCount(0)
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false")

    await toggle(page).tap()
    const inside = drawer(page).getByRole("button", search)
    await tapWithoutFocus(inside)
    await expect(input(page)).toBeFocused()
    await page.evaluate(() => history.back())
    await expect(palette(page)).toHaveCount(0)
    await expect(inside).toBeFocused()
    await expect(page).toHaveURL(/\/network\/tools\?tool=path$/)
    await page.evaluate(() => history.back())
    await expect(drawer(page)).toHaveCount(0)
    await expect(toggle(page)).toBeFocused()
    await expect(page).toHaveURL(/\/network\/tools\?tool=path$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/network\/tools$/)
  })
})

test("mobile results and controls fit inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockCommandSearch(page)
  await page.goto("/account")
  // A phone has no shortcut, so the strip across the top carries the way in.
  await page.getByRole("button", { name: "Search", exact: true }).click()
  await expect(input(page)).toBeFocused()
  await input(page).fill("shop")
  await expect(
    palette(page).getByRole("listbox").getByRole("option").filter({ hasText: "shop-web" }),
  ).toBeVisible()
  // The dialog zooms in as it opens; measured mid-zoom, a 44px row reads 43.99.
  await palette(page).evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished))
  })
  const box = (await palette(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(box.y + box.height).toBeLessThanOrEqual(844)
  for (const option of await palette(page).getByRole("listbox").getByRole("option").all()) {
    // A settled transformed DOMRect can differ by floating-point noise;
    // keep the 44px target at subpixel precision.
    const height = (await option.boundingBox())!.height
    expect(Number(height.toFixed(3))).toBeGreaterThanOrEqual(44)
  }
  // The preview needs the width a desk has; a phone keeps the whole width for the list.
  await expect(preview(page)).toBeHidden()
})

test("the preview follows the selection and opens what the result is wired to", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const traffic = await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  await input(page).fill("container: shop-web")
  await expect(preview(page)).toContainText("Container")
  await expect(preview(page)).toContainText("nginx:alpine")
  await expect(preview(page)).toContainText("Up 2 hours")
  await expect(preview(page)).toContainText("running")
  // A folder is a link only where two resources name the same one exactly.
  await input(page).fill("repo: shop")
  await expect(selected(page)).toContainText("shop")
  await expect(preview(page)).toContainText("/srv/shop")
  const connected = preview(page).getByRole("button", { name: /shop-stack/ })
  await expect(connected).toBeVisible()
  await expect(preview(page).getByRole("button", { name: /shop-nightly/ })).toBeVisible()
  await expect(connected).toHaveAttribute("tabindex", "-1")
  await connected.click()
  await expect(page).toHaveURL(/\/docker\/stacks\/shop-stack$/)
  await expect(palette(page)).toHaveCount(0)
  await open(page)
  await expect(selected(page)).toContainText("Back to Profile")
  await input(page).fill("proc")
  await expect(preview(page)).toContainText("In Monitoring")
  expect(traffic.mutations).toEqual([])
})

test("Tab reaches the scope chips, arrows walk them and Escape still clears before closing", async ({
  page,
}) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  await open(page)
  await input(page).fill("domain: shop")
  await input(page).press("Tab")
  await expect(scope(page, "Domains & sites")).toBeFocused()
  await expect(scope(page, "Domains & sites")).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("ArrowRight")
  await expect(scope(page, "Databases")).toBeFocused()
  await expect(input(page)).toHaveValue("domain: shop")
  await page.keyboard.press("Enter")
  await expect(input(page)).toBeFocused()
  await expect(input(page)).toHaveValue("database: shop")
  await expect(selected(page)).toContainText("shop-main")
  await scope(page, "Databases").focus()
  await page.keyboard.press("Escape")
  await expect(input(page)).toHaveValue("")
  await expect(palette(page)).toBeVisible()
})
