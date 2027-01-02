import { choosePageView } from "./page-views"
import { replaceEditorDocument } from "./monaco-document"
import { expect, test, type Page } from "@playwright/test"
import { legacySpec, sitePreview, siteSpec } from "./fixtures/proxy/siteform"
import { json, mockProxy, user, vhosts } from "./proxy-fixtures"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { tabBar } from "./phone-frame"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * A site's own page: its views in the address, the line it opens on, the
 * Sites list beside it, and its Settings — the form that was a sheet over
 * the list — laid out as a deployment's settings are.
 */

const [app] = vhosts

const readOnly = (page: Page) =>
  page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )

/** The line the page opens on. */
const identity = (page: Page) => page.getByRole("region", { name: "About app.example.com" })

const parts = (page: Page) => page.getByRole("navigation", { name: "Parts of the settings" })

const bar = (page: Page) => page.getByRole("region", { name: "Save changes" })

/** app.example.com with its file on disk exactly as the form writes it. */
async function inStep(page: Page, read: Record<string, unknown> = {}) {
  const content = "# Site: app.example.com\nserver {\n    server_name app.example.com;\n}\n"
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: siteSpec(),
      managed: true,
      content,
      warnings: [],
      enabled: true,
      digest: "d1",
      lossless: true,
      dropped: [],
      ...read,
    }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) =>
    json(route, sitePreview(route.request().postDataJSON().spec, { digest: "d1", ...read })),
  )
}

async function hostedResponses(page: Page, accessLog?: string) {
  await mockProxy(page, { included: true })
  if (accessLog) {
    await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [{ ...app, accessLog }]))
  }
  await inStep(page, { spec: siteSpec({ errorPages: [404, 503], securityTxt: true }) })
  const contents: Record<string, string> = {
    404: "<p>Not found</p>",
    503: "<p>Under maintenance</p>",
    security: "Contact: mailto:security@example.com",
  }
  const writes: { path: string; content: string }[] = []
  await page.route("**/api/v1/proxy/sites/app.example.com/pages/*", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const code = path.split("/").pop()!
    if (request.method() === "PUT") {
      contents[code] = request.postDataJSON().content
      writes.push({ path, content: contents[code] })
    }
    return json(route, {
      site: "app.example.com",
      page: code,
      content: contents[code],
      custom: true,
    })
  })
  await page.goto("/proxy/sites")
  await page.locator('main a[href="/proxy/sites/app.example.com"]').first().click()
  await choosePageView(page, "Settings")
  await parts(page).getByRole("link", { name: "Headers & pages" }).click()
  const held = () =>
    page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
  const launcher = (name: string) => page.getByRole("button", { name: `Edit ${name}`, exact: true })
  const editor = page.getByRole("dialog", { name: /app\.example\.com/ })
  const lines = editor.locator(".monaco-editor .view-lines")
  const open = async (name: string, value: string) => {
    await launcher(name).click()
    await expect(editor).toHaveAccessibleName(`${name} · app.example.com`)
    await expect(lines).toContainText(value, { timeout: 20_000 })
  }
  const type = async (value: string) => {
    await lines.click()
    await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
    await replaceEditorDocument(lines, value)
    await expect(editor.getByText(/Unsaved draft/)).toBeVisible()
  }
  const missing = "404 Not found"
  const paused = "503 Unavailable"
  const preview = editor.locator("iframe")
  return { open, type, held, launcher, paused, missing, contents, editor, preview, writes, lines }
}

test("the reset question owns both save shortcuts over a ready site and response", async ({
  page,
}) => {
  const { open, type, paused, contents, editor, preview, writes } = await hostedResponses(page)
  const saved: unknown[] = []
  await page.route("**/api/v1/proxy/sites/", (route) => {
    saved.push(route.request().postDataJSON())
    return route.fallback()
  })
  await parts(page).getByRole("link", { name: "General" }).click()
  await page.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await expect(bar(page).getByRole("button", { name: "Save and reload" })).toBeEnabled()
  await parts(page).getByRole("link", { name: "Headers & pages" }).click()
  await open(paused, contents[503])
  const draft = "<p>Try tomorrow</p>"
  await type(draft)
  await editor.getByRole("button", { name: "Reset draft" }).click()
  const reset = page.getByRole("dialog", { name: "Discard changes?" })
  const keep = reset.getByRole("button", { name: "Keep editing" })
  await expect(keep).toBeFocused()
  for (const chord of ["Control+s", "Meta+s"]) {
    await page.keyboard.press(chord)
    await expect(keep).toBeFocused()
    expect(saved).toEqual([])
    expect(writes).toEqual([])
  }
  await keep.click()
  await expect(preview).toHaveAttribute("srcdoc", draft)
  await editor.getByRole("button", { name: "Cancel" }).click()
  await expect(bar(page)).toContainText("1 unsaved change")
  expect(saved).toEqual([])
  expect(writes).toEqual([])
})

test("hosted responses keep separate drafts until reset or save", async ({ page }) => {
  const { open, type, held, launcher, paused, missing, contents, editor, preview, writes, lines } =
    await hostedResponses(page)
  const draft = "<p>Try tomorrow</p>"
  await open(paused, contents[503])
  await expect(preview).toHaveAttribute("sandbox", "")
  expect((await preview.boundingBox())!.x).toBeGreaterThan((await lines.boundingBox())!.x)
  await type(draft)
  await expect(preview).toHaveAttribute("srcdoc", draft)
  await editor.getByRole("button", { name: "Cancel" }).click()
  await expect(launcher(paused)).toBeFocused()
  await page.setViewportSize({ width: 390, height: 844 })
  await open(missing, contents[404])
  expect((await preview.boundingBox())!.y).toBeGreaterThan((await lines.boundingBox())!.y)
  await type("<p>404 draft</p>")
  await page.keyboard.press("Escape")
  await expect(editor).toBeHidden()
  contents[503] = "<p>Newer maintenance response</p>"
  await open(paused, draft)
  await expect(editor.getByText("The saved page has changed")).toBeVisible()
  await editor.getByRole("button", { name: "Reset draft" }).click()
  const reset = page.getByRole("dialog", { name: "Discard changes?" })
  await expect(reset.getByRole("button", { name: "Keep editing" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(preview).toHaveAttribute("srcdoc", draft)
  await editor.getByRole("button", { name: "Reset draft" }).click()
  await reset.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(preview).toHaveAttribute("srcdoc", contents[503])
  await expect(editor.getByRole("button", { name: "Save page" })).toBeDisabled()
  await editor.getByRole("button", { name: "Cancel" }).click()
  expect(await held()).toBe(true)
  await open(missing, "404 draft")
  await editor.getByRole("button", { name: "Save page" }).click()
  await expect(editor).toBeHidden()
  await expect.poll(held).toBe(false)
  expect(writes).toEqual([
    { path: "/api/v1/proxy/sites/app.example.com/pages/404", content: "<p>404 draft</p>" },
  ])
  contents[404] = "<p>Updated elsewhere</p>"
  await open(missing, contents[404])
  await expect(editor.getByRole("button", { name: "Save page" })).toBeDisabled()
  await editor.getByRole("button", { name: "Cancel" }).click()
})

for (const [command, destination] of [
  ["TLS report", "/proxy/tls?domain=app.example.com"],
  ["Access log file", "/logs?source=%2Fvar%2Flog%2Fnginx%2Fapp.access.log"],
] as const) {
  test(`${command} asks before leaving a hosted response draft`, async ({ page }) => {
    const { open, type, held, paused, contents, editor, writes } = await hostedResponses(
      page,
      "/var/log/nginx/app.access.log",
    )
    await open(paused, contents[503])
    await type("<p>Try later</p>")
    await editor.getByRole("button", { name: "Cancel" }).click()
    await expect.poll(held).toBe(true)
    const leave = async () => {
      await identity(page).getByRole("button", { name: "More actions for app.example.com" }).click()
      await page.getByRole("menuitem", { name: command, exact: true }).click()
    }
    await leave()
    const question = page.getByRole("dialog", { name: "Discard changes?" })
    await expect(question).toContainText("unsaved response drafts for app.example.com")
    const keep = question.getByRole("button", { name: "Keep editing" })
    await expect(keep).toBeFocused()
    await keep.click()
    await expect(page).toHaveURL(/view=headers$/)
    await open(paused, "Try later")
    await editor.getByRole("button", { name: "Cancel" }).click()
    await leave()
    await question.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(page).toHaveURL(destination)
    await expect.poll(held).toBe(false)
    expect(writes).toEqual([])
  })
}

test("Keep editing cancels a rename before it can release a hosted response", async ({ page }) => {
  const { open, type, held, paused, contents, editor, writes } = await hostedResponses(page)
  const renames: unknown[] = []
  await page.route("**/api/v1/proxy/sites/app.example.com/rename", (route) => {
    renames.push(route.request().postDataJSON())
    return json(route, { name: "new.example.com", reloaded: true, warnings: [] })
  })
  await open(paused, contents[503])
  await type("<p>Try later</p>")
  await editor.getByRole("button", { name: "Cancel" }).click()
  await expect.poll(held).toBe(true)
  const rename = page.getByRole("dialog", { name: "Rename app.example.com" })
  const request = async () => {
    await identity(page).getByRole("button", { name: "More actions for app.example.com" }).click()
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    await rename.getByLabel("New name").fill("new.example.com")
    await rename.getByRole("button", { name: "Rename and reload" }).click()
  }
  await request()
  const question = page.getByRole("dialog", { name: "Discard changes?" })
  await expect(question).toContainText("unsaved response drafts for app.example.com")
  await question.getByRole("button", { name: "Keep editing" }).click()
  await expect(rename.getByLabel("New name")).toHaveValue("new.example.com")
  await rename.getByRole("button", { name: "Cancel" }).click()
  await expect(page).toHaveURL(/app\.example\.com\?tab=settings&view=headers$/)
  await open(paused, "Try later")
  await editor.getByRole("button", { name: "Cancel" }).click()
  expect(renames).toEqual([])
  expect(writes).toEqual([])
  await request()
  await question.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(page).toHaveURL("/proxy/sites/new.example.com?tab=settings")
  await expect.poll(held).toBe(false)
  expect(renames).toEqual([{ to: "new.example.com", reload: true }])
  expect(writes).toEqual([])
})

test("hosted responses wrap long security contacts on a phone", async ({ page }) => {
  const { open, type, editor, preview, writes } = await hostedResponses(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await open("security.txt", "Contact:")
  await expect(preview).toHaveCount(0)
  const wrap = editor.getByRole("button", { name: "Wrap lines" })
  await expect(wrap).toHaveAttribute("aria-pressed", "true")
  const long = "Contact: https://example.com/" + "a".repeat(100)
  await type(long)
  await wrap.click()
  await expect(wrap).toHaveAttribute("aria-pressed", "false")
  await editor.getByRole("button", { name: "Save page" }).click()
  await expect(editor).toBeHidden()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toEqual({
    path: "/api/v1/proxy/sites/app.example.com/pages/security",
    content: long,
  })
})

test("hosted responses ask before an unsaved draft leaves its site on a phone", async ({
  page,
}) => {
  const { open, type, held, paused, contents, editor, preview, writes, launcher } =
    await hostedResponses(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const reset = page.getByRole("dialog", { name: "Discard changes?" })
  await open(paused, contents[503])
  const before = await page.evaluate(() => window.history.length)
  await type("<p>Do not persist</p>")
  await expect(preview).toHaveAttribute("srcdoc", "<p>Do not persist</p>")
  await editor.getByRole("button", { name: "Cancel" }).click()
  await expect(launcher(paused)).toBeFocused()
  expect(await page.evaluate(() => window.history.length)).toBe(before)
  await expect(bar(page)).toHaveCount(0)
  await expect.poll(held).toBe(true)
  expect(
    await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }])),
  ).not.toContain("Do not persist")

  // The site file is clean. Only the unsaved response needs a decision.
  const keep = reset.getByRole("button", { name: "Keep editing" })
  if (await page.evaluate(() => "navigation" in window)) {
    await page.evaluate(() => window.history.back())
    await expect(keep).toBeFocused()
    await expect(reset).toContainText("unsaved response drafts for app.example.com")
    await keep.click()
    await expect(page).toHaveURL(/view=headers$/)
  }
  await choosePageView(page, "Overview")
  await expect(reset).toContainText("unsaved response drafts for app.example.com")
  await keep.click()
  await expect(page.locator('[data-slot="page-view-menu"]')).toHaveCount(0)
  await open(paused, "Do not persist")
  await expect(preview).toHaveAttribute("srcdoc", "<p>Do not persist</p>")
  await editor.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("link", { name: "Sites", exact: true }).first().click()
  await reset.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  await expect.poll(held).toBe(false)
  expect(writes).toHaveLength(0)
  await page.goBack()
  await expect(page).toHaveURL(/view=headers/)
  await open(paused, contents[503])
  await expect(editor.getByRole("button", { name: "Save page" })).toBeDisabled()
})

test("at 200% text the site route shows the full upstream including its port", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com")
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const route = page.getByRole("region", { name: "How a request reaches the site" })
  const upstream = route.getByText("http://127.0.0.1:3000", { exact: true })
  await upstream.scrollIntoViewIfNeeded()
  await expectTextFits(upstream)
})

for (const width of [390, 1024, 1440]) {
  test(`proxy features at ${width} keep transport protections visible and every label readable`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProxy(page, { included: true })
    await inStep(page)
    await page.goto("/proxy/sites/app.example.com")
    const route = page.getByRole("region", { name: "How a request reaches the site" })
    await expect(route.getByText("HTTPS only", { exact: true })).toBeVisible()
    await expect(route.getByText("HSTS", { exact: true })).toBeVisible()
    const more = route.getByRole("button", { name: "+4 more proxy features" })
    if (width < 1280) {
      await expect(route.getByText("exploit filter")).toHaveCount(0)
      await more.click()
    } else {
      await expect(more).toHaveCount(0)
    }
    const details = width < 1280 ? page.getByRole("dialog", { name: "More proxy features" }) : route
    for (const label of ["HTTP/2", "WebSockets", "gzip", "exploit filter"]) {
      await expect(details.getByText(label, { exact: true })).toBeVisible()
    }
    if (width < 1280) {
      await page.keyboard.press("Escape")
      await expect(more).toBeFocused()
    }
  })
}

test("a site opens on its Overview, and each view has an address", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com")
  const views = page.getByRole("tablist", { name: "Views of app.example.com" })
  await expect(views.getByRole("tab")).toHaveText(["Overview", "Logs", "Settings"])
  await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  // How a request reaches it leads, as reading lines; no row of figures does.
  await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)
  await expect(page.getByText("Visitors", { exact: true })).toBeVisible()

  await views.getByRole("tab", { name: "Logs" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=logs$/)
  await expect(page.locator('[data-slot="site-logs"]')).toBeVisible()

  await views.getByRole("tab", { name: "Settings" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=settings$/)
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveValue("app.example.com")

  // An address that names a view opens on it, and one that names none on the Overview.
  await page.goto("/proxy/sites/app.example.com?tab=logs")
  await expect(views.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true")
  await page.goto("/proxy/sites/app.example.com?tab=requests")
  await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("under forced colours the chosen tab and log view are the system's selection, apart from the ring", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" })
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com?tab=logs")
  const paint = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((node) => {
      const style = getComputedStyle(node)
      return {
        fill: style.backgroundColor,
        ink: style.color,
        ring: style.outlineColor,
        offset: style.outlineOffset,
        gap: style.borderTopWidth,
      }
    })
  const ground = await page
    .locator("body")
    .evaluate((node) => getComputedStyle(node).backgroundColor)
  const views = page.getByRole("tablist", { name: "Views of app.example.com" })
  const logView = page.getByRole("navigation", { name: "Log view" })
  await expect(logView.getByRole("button", { pressed: true })).toBeVisible()
  for (const [chosen, other] of [
    [views.getByRole("tab", { name: "Logs" }), views.getByRole("tab", { name: "Overview" })],
    [
      logView.getByRole("button", { pressed: true }),
      logView.getByRole("button", { pressed: false }).first(),
    ],
  ]) {
    const on = await paint(chosen)
    const off = await paint(other)
    // Forced colours had painted both the same: the page's fill, the text's ink.
    expect(on.fill).not.toBe(off.fill)
    expect(on.fill).not.toBe(ground)
    expect(on.ink).not.toBe(off.ink)
    // The selection is a face, not a line: no ring until the keyboard comes.
    expect(on.ring).toBe("rgba(0, 0, 0, 0)")
  }

  // The list draws keyboard focus inside its rows so the scroller cannot clip the ring.
  const logs = views.getByRole("tab", { name: "Logs" })
  await logs.focus()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  await expect(logs).toBeFocused()
  const focused = await paint(logs)
  expect(focused.ring).not.toBe("rgba(0, 0, 0, 0)")
  expect(focused.offset).toBe("-2px")
  expect(focused.gap).toBe("0px")
})

test("the line a site opens on carries its state, one command and the rest in a menu", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com")
  const line = identity(page)
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByText("nginx enabled", { exact: true })).toBeVisible()
  await expect(line.getByText("reverse proxy")).toBeVisible()
  // One command with a face; everything else is a word in the menu.
  await expect(line.getByRole("button")).toHaveCount(2)
  await line.getByRole("button", { name: "More actions for app.example.com" }).click()
  // What changes the site is here as it is in the list: the switch, a
  // rename and a delete, behind the menu since none of them is the command.
  await expect(page.getByRole("menuitem")).toHaveText([
    "Raw config",
    "Open site",
    "TLS report",
    "Disable",
    "Rename",
    "Download",
    "Delete",
  ])
  await page.keyboard.press("Escape")

  // Edit is the Settings view.
  await line.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page).toHaveURL(/\?tab=settings$/)
  await expect(parts(page)).toBeVisible()
  // On Settings the form is what is on screen, so the line does not offer to
  // open it: not as its command, and not in the menu, where the rest still is.
  await expect(line.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0)
  await line.getByRole("button", { name: "More actions for app.example.com" }).click()
  const offered = await page.getByRole("menuitem").allTextContents()
  expect(offered).not.toContain("Edit")
  expect(offered).toContain("Download")
  await page.keyboard.press("Escape")
  // Back on the Overview it is the command again.
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(line.getByRole("button", { name: "Edit", exact: true })).toBeVisible()
})

test("a read-only account gets a site's Overview and Logs, and nothing that changes it", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await readOnly(page)
  // Even from the address that asks for the form.
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const views = page.getByRole("tablist", { name: "Views of app.example.com" })
  await expect(views.getByRole("tab")).toHaveText(["Overview", "Logs"])
  await expect(views.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(parts(page)).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveCount(0)
  const line = identity(page)
  await expect(line.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0)
  // The file is theirs to read.
  await expect(line.getByRole("button", { name: "View config" })).toBeVisible()
  await line.getByRole("button", { name: "More actions for app.example.com" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Open site"])
})

test("the address that opened the site's form in a sheet lands on its Settings", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites?site=app.example.com")
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=settings$/)
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveValue("app.example.com")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a site keeps the full page and returns to the filtered list", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites")
  await page.getByLabel("Search sites").fill("app.example.com")
  await page.locator('main a[href="/proxy/sites/app.example.com"]').first().click()
  await choosePageView(page, "Logs", true)
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=logs$/)
  await expect(page.getByRole("navigation", { name: "Sites", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) site$/ })).toHaveCount(0)
  const before = page.url()
  for (const key of ["Alt+ArrowDown", "Alt+ArrowUp"]) {
    await page.locator("body").press(key)
    await risen(page)
    expect(page.url()).toBe(before)
  }
  await page.getByRole("main").getByRole("link", { name: "Sites", exact: true }).click()
  await expect(page.getByLabel("Search sites")).toHaveValue("app.example.com")
})

for (const width of [1280, 390]) {
  test(`a site's line is in one place while its page loads and once it has at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/vhosts", async (route) => {
      await held
      await json(route, vhosts)
    })
    await page.goto("/proxy/sites/app.example.com")
    const line = page.locator('[data-slot="host-identity"]')
    await expect(line).toContainText("Reading app.example.com")
    await risen(page)
    const loading = await line.boundingBox()
    release()
    await expect(line).toContainText("reverse proxy")
    await risen(page)
    const loaded = await line.boundingBox()
    expect(loaded!.y).toBe(loading!.y)
    expect(loaded!.x).toBe(loading!.x)
    // The loading line keeps a place for the state and the verbs the loaded
    // one has, so nothing under it moves when the site lands, on a phone too.
    expect(loaded!.height).toBeCloseTo(loading!.height, 0)
    await expect(page.getByRole("navigation", { name: "Sites", exact: true })).toHaveCount(0)
  })
}

test("a site's Settings are one column of sections, split across parts", async ({ page }) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  await expect(parts(page).getByRole("link")).toHaveText([
    "General",
    "HTTPS",
    "Access",
    "Hardening",
    "Headers & pages",
    "Paths",
    "File",
  ])
  const sections = page.locator('[data-slot="site-settings"] [data-slot="setting"] h2')
  await expect(sections).toHaveText(["Names", "What it serves", "Behaviour"])
  // What a field is for is behind its ⓘ, not a sentence under it.
  await expect(page.getByText("nginx refuses a larger request body with a 413.")).toHaveCount(0)
  await page.getByRole("button", { name: "What this setting does" }).first().hover()
  await expect(page.getByRole("tooltip")).toBeVisible()
  // In step with its file, a site has nothing to save: no bar, and no strip.
  await expect(bar(page)).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0)

  const expected: [string, RegExp, string[]][] = [
    ["HTTPS", /view=https$/, ["Encryption"]],
    ["Access", /view=access$/, ["Who may reach it", "Crawlers & hotlinking", "Visitor address"]],
    ["Hardening", /view=hardening$/, ["Hardening", "Limits", "Caching"]],
    ["Headers & pages", /view=headers$/, ["Headers", "Pages & files"]],
    ["Paths", /view=paths$/, ["Paths that go somewhere else", "Anything else"]],
    ["File", /view=file$/, ["The file"]],
  ]
  for (const [name, address, titles] of expected) {
    await parts(page).getByRole("link", { name }).click()
    await expect(page).toHaveURL(address)
    await expect(sections).toHaveText(titles)
    await expect(parts(page).getByRole("link", { name })).toHaveAttribute("aria-current", "page")
  }
  // The file a save would write, rendered by the server, with what nginx -t cannot check.
  await expect(page.getByRole("tab", { name: "nginx config" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Checks" })).toBeVisible()
  await expect(page.getByText("/etc/nginx/sites-available/app.example.com")).toBeVisible()
})

test("a pooled site keeps a single protocol and disables the upstream Host choice", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const servers = page.getByRole("radiogroup", { name: "How many servers" })
  await servers.getByRole("radio", { name: "Several servers" }).click()
  const protocol = page.getByRole("radiogroup", { name: "Spoken to over" })
  const https = protocol.getByRole("radio", { name: "https", exact: true })
  await https.click()
  await https.click()
  await expect(https).toBeChecked()
  await page.getByRole("button", { name: /Advanced upstream/ }).click()
  const host = page.getByRole("radiogroup", { name: "Host header" })
  await expect(host.getByRole("radio", { name: "The visitor's" })).toBeChecked()
  await expect(host.getByRole("radio", { name: "The upstream's" })).toBeDisabled()
})

test.describe("touch site settings", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 780 } })

  test("wrapped server choices leave the retry help and each checkbox a full tap", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockProxy(page, { included: true })
    await inStep(page)
    await page.goto("/proxy/sites/app.example.com?tab=settings")
    const servers = page.getByRole("radiogroup", { name: "How many servers" })
    await servers.getByRole("radio", { name: "Several servers" }).tap()
    const backup = page.getByRole("checkbox", { name: /^Backup:/ }).first()
    await backup.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBox(backup)
    await expectPressBox(page.getByRole("checkbox", { name: /^Down:/ }).first())
    const retry = page.getByRole("group", { name: "Retry on the next server after" })
    await retry.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBox(retry.getByRole("button", { name: "What this setting does" }))
    await expectPressBoxes(retry.getByRole("checkbox"))
  })

  test("access choices keep their own targets and retain the certificate warning", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await inStep(page, {
      spec: siteSpec({
        clientCert: { caPath: "/etc/nginx/ca.pem" },
        realIp: { source: "proxies", trusted: ["10.0.0.2"], header: "X-Real-IP" },
      }),
    })
    await page.goto("/proxy/sites/app.example.com?tab=settings&view=access")
    for (const name of ["Which proxy", "Without a certificate"]) {
      const group = page.getByRole("radiogroup", { name })
      await group.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBox(group.getByRole("radio").first())
      await expectPressBox(group.getByRole("radio").last())
    }
    await page.getByRole("radio", { name: "Let the application decide" }).tap()
    await expect(
      page.getByText(/A request without a valid certificate still reaches/),
    ).toBeVisible()
    await expect(page.getByRole("switch", { name: "Tell the application" })).toBeDisabled()
    // Reselecting the current proxy must not reset its trusted header.
    await page.getByRole("radio", { name: "My own proxies" }).tap()
    await expect(page.getByRole("combobox", { name: "Address header" })).toContainText("X-Real-IP")
  })
})

test("an edit is named where it is, counted on the bar, and saved from any part", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  const saved: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/sites/", (route) => {
    const body = route.request().postDataJSON()
    saved.push(body)
    return json(route, {
      name: "app.example.com",
      path: "/etc/nginx/sites-available/app.example.com",
      content: "",
      warnings: [],
      enabled: true,
      reloaded: body.reload,
    })
  })
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  await page.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  const strip = page.getByRole("region", { name: "Unsaved changes" })
  await expect(strip).toContainText("1 unsaved change")
  await expect(bar(page)).toContainText("1 unsaved change")
  await expect(parts(page).getByRole("link", { name: "General, unsaved changes" })).toBeVisible()

  // The save is on the bar whichever part is open.
  await parts(page).getByRole("link", { name: "Access" }).click()
  await expect(strip.getByRole("link", { name: "General" })).toBeVisible()
  await bar(page).getByRole("button", { name: "Save only" }).click()
  await expect(page.getByText("app.example.com saved", { exact: true })).toBeVisible()
  expect(saved[0]).toMatchObject({
    reload: false,
    overwrite: true,
    baseDigest: "d1",
    spec: { upstream: "http://127.0.0.1:4000" },
  })
  // Saved, the page stays on the part it was on.
  await expect(page).toHaveURL(/tab=settings&view=access$/)
})

test("the header's raw editor cancels a queued site save and owns the next shortcut", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  const checks = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  await page.route("**/api/v1/proxy/sites/preflight", async (route) => {
    if (route.request().postDataJSON().spec.upstream.endsWith(":4000")) {
      started.resolve()
      await checks.promise
    }
    return json(route, { checks: [] })
  })
  const saved: unknown[] = []
  await page.route("**/api/v1/proxy/sites/", (route) => {
    saved.push(route.request().postDataJSON())
    return route.fallback()
  })
  const raw: unknown[] = []
  await page.route("**/api/v1/proxy/config?**", (route) =>
    json(route, { content: "server {}", revision: "v1" }),
  )
  await page.route("**/api/v1/proxy/config", (route) => {
    raw.push(route.request().postDataJSON())
    return json(route, { revision: "v2" })
  })
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const save = bar(page).getByRole("button", { name: "Save and reload" })
  const editor = page.getByRole("dialog", { name: /app\.example\.com/ })
  const lines = editor.locator(".monaco-editor .view-lines")
  try {
    await page.getByLabel("Send it to").fill("http://127.0.0.1:4000")
    await started.promise
    await expect(save).toBeDisabled()
    await page.keyboard.press("Control+s")
    await identity(page).getByRole("button", { name: "More actions for app.example.com" }).click()
    await page.getByRole("menuitem", { name: "Raw config" }).click()
    await expect(lines).toContainText("server", { timeout: 20_000 })
  } finally {
    checks.resolve()
  }
  await lines.click()
  await expect(editor.locator(".monaco-editor.focused")).toBeVisible()
  await replaceEditorDocument(lines, "server { listen 80; }")
  await page.keyboard.press("Control+s")
  await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
  expect(saved).toEqual([])
  expect(raw).toEqual([])
  await page.keyboard.press("Control+s")
  await expect.poll(() => raw.length).toBe(1)
  await expect(editor.getByText("unsaved", { exact: true })).toHaveCount(0)
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await expect(editor).toBeHidden()
  await expect(save).toBeEnabled()
  await page.evaluate(() => {
    const handled = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true })
    handled.preventDefault()
    window.dispatchEvent(handled)
  })
  await expect(bar(page)).toContainText("1 unsaved change")
  expect(saved).toEqual([])
  await page.keyboard.press("Meta+s")
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ reload: true, spec: { upstream: "http://127.0.0.1:4000" } })
})

test("leaving a site's Settings through the command palette asks before discarding unsaved changes", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const upstream = page.getByLabel("Send it to")
  await upstream.fill("http://127.0.0.1:4000")
  await expect(bar(page)).toContainText("1 unsaved change")

  const openDestination = async (query: string, label: string) => {
    await page.keyboard.press("Control+k")
    const palette = page.getByRole("dialog", { name: "Command palette" })
    const search = palette.getByRole("combobox", { name: "Search dashboard" })
    await expect(search).toBeFocused()
    await search.fill(query)
    await expect(
      palette.getByRole("listbox").getByRole("option", { selected: true }),
    ).toContainText(label)
    await search.press("Enter")
    await expect(palette).toHaveCount(0)
  }

  const ask = page.getByRole("dialog", { name: "Discard changes?" })
  await openDestination("page: certificates", "Certificates")
  await expect(ask).toContainText("What you changed in app.example.com is not saved.")
  await expect(ask.getByRole("button", { name: "Keep editing" })).toBeFocused()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=settings$/)

  await ask.getByRole("button", { name: "Keep editing" }).click()
  await expect(ask).toBeHidden()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=settings$/)
  await expect(upstream).toHaveValue("http://127.0.0.1:4000")
  await expect(bar(page)).toContainText("1 unsaved change")

  await openDestination("page: certificates", "Certificates")
  await expect(ask).toBeVisible()
  await ask.getByRole("button", { name: "Discard" }).click()
  await expect(page).toHaveURL(/\/proxy\/certificates$/)
})

test("a failed check holds the save, and the bar leads to where it is allowed", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.route("**/api/v1/proxy/sites/preflight", (route) =>
    json(route, {
      checks: [
        {
          id: "upstream:127.0.0.1:4000",
          level: "fail",
          blocking: true,
          title: "Nothing answers on 127.0.0.1:4000",
          detail: "The connection was refused.",
        },
      ],
    }),
  )
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  await page.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await expect(bar(page)).toContainText("1 check failed.")
  await expect(bar(page).getByRole("button", { name: "Save and reload" })).toBeDisabled()
  await expect(parts(page).getByRole("link", { name: /^File/ })).toContainText("1")
  await bar(page).getByRole("link", { name: "allow it under Checks" }).click()
  await expect(page).toHaveURL(/view=file$/)
  await expect(page.getByText("Nothing answers on 127.0.0.1:4000")).toBeVisible()
  await page.getByRole("button", { name: "Allow saving anyway" }).click()
  await expect(bar(page).getByRole("button", { name: "Save and reload" })).toBeEnabled()
})

test("a disabled site with nothing to save can still be enabled from its Settings", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const content = "# Site: legacy.example.com\nserver {\n    server_name legacy.example.com;\n}\n"
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    json(
      route,
      vhosts.map((v) => (v.name === "legacy.example.com" ? { ...v, enabled: false } : v)),
    ),
  )
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) =>
    json(route, {
      spec: legacySpec,
      managed: true,
      content,
      warnings: [],
      enabled: false,
      digest: "l1",
      lossless: true,
      dropped: [],
    }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) =>
    json(route, sitePreview(route.request().postDataJSON().spec, { enabled: false, digest: "l1" })),
  )
  const saved: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/sites/", (route) => {
    saved.push(route.request().postDataJSON())
    return json(route, {
      name: "legacy.example.com",
      path: "/etc/nginx/sites-available/legacy.example.com",
      content: "",
      warnings: [],
      enabled: true,
      reloaded: true,
    })
  })
  await page.goto("/proxy/sites/legacy.example.com?tab=settings")
  await expect(bar(page)).toContainText("Disabled")
  // Nothing to save as it is, so that is not offered.
  await expect(bar(page).getByRole("button")).toHaveCount(1)
  await bar(page).getByRole("button", { name: "Save and enable" }).click()
  await expect(page.getByText("legacy.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({ enable: "enable", reload: true })
})

test("a deployment's route says who writes it before its Settings open", async ({ page }) => {
  await mockProxy(page, { included: true })
  const owned = {
    ...app,
    owner: { projectId: 3, environmentId: 7, project: "shop", environment: "production" },
  }
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [owned]))
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  await expect(page.getByText("shop writes this route")).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Open deployment" })).toHaveAttribute(
    "href",
    "/deploy/3",
  )
  await page.getByRole("button", { name: "Edit anyway" }).click()
  await expect(page.getByRole("textbox", { name: "Domains" })).toHaveValue("app.example.com")
  // Kept for the tab, so another part of the form does not ask again.
  await parts(page).getByRole("link", { name: "HTTPS" }).click()
  await expect(page.getByRole("switch", { name: "Serve over HTTPS" })).toBeVisible()
})

test("a site that keeps no log of its own says so in one line, with the way to turn it on", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: siteSpec({ accessLog: false }),
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      digest: "d1",
    }),
  )
  await page.goto("/proxy/sites/app.example.com?tab=logs")
  const note = page.locator('[data-slot="site-unrecorded"]')
  await expect(note).toContainText("This site keeps no access log")
  const box = await note.boundingBox()
  expect(box!.height).toBeLessThan(48)
  await expect(note).toContainText("Requests and Insights need one")
  await note.getByRole("link", { name: "Turn on logging" }).click()
  await expect(page).toHaveURL(/tab=settings&view=hardening$/)
  await expect(page.getByRole("switch", { name: "Access log" })).toBeVisible()
})

test("from xl a field reached by Tab stops short of the save bar over the page's own scroller", async ({
  page,
}) => {
  // A Tab and a read for each stop of the form: on a busy machine that is a minute.
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 760 })
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const first = page.getByLabel("Send it to")
  await first.fill("http://127.0.0.1:4000")
  await expect(bar(page)).toContainText("1 unsaved change")
  // From xl the head holds still and the detail page's body is what scrolls,
  // with the bar portalled over it: the shell's own inset never reaches it.
  const body = page.locator("[data-detail-scroll]")
  expect(await body.evaluate((node) => node.scrollHeight > node.clientHeight + 100)).toBe(true)
  const barTop = (await bar(page).boundingBox())!.y

  await first.focus()
  let reached = 0
  for (let step = 0; step < 80; step++) {
    await page.keyboard.press("Tab")
    const at = await page.evaluate(() => {
      const node = document.activeElement
      // The bar comes after the form: the whole form has been walked.
      if (node?.closest('[role="region"][aria-label="Save changes"]')) return "bar"
      if (!node?.closest('[data-slot="site-settings"]')) return null
      const box = node.getBoundingClientRect()
      if (box.height === 0) return null
      const name = node.getAttribute("aria-label") ?? node.id ?? ""
      return { name: `${node.tagName} ${name} ${node.textContent?.slice(0, 30) ?? ""}`, box }
    })
    if (at === "bar") break
    if (!at) continue
    reached += 1
    expect(at.box.bottom, `${at.name} is under the bar`).toBeLessThanOrEqual(barTop)
  }
  // Far enough down the form that the body had to scroll.
  expect(reached).toBeGreaterThan(5)
  expect(await body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
})

test.describe("compact site settings", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the File section's tabs stay under the thumb when a late preview lands", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await inStep(page)
    // The preview names another file, so the page shows which of the two it is drawing.
    const written = "/etc/nginx/conf.d/app.example.com.conf"
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/sites/preview", async (route) => {
      await held
      await json(
        route,
        sitePreview(route.request().postDataJSON().spec, { digest: "d1", path: written }),
      )
    })
    const checked = page.waitForResponse("**/api/v1/proxy/sites/preflight")
    await page.goto("/proxy/sites/app.example.com?tab=settings&view=file")
    await checked
    const file = page.locator("[data-slot=setting]").filter({
      has: page.getByRole("heading", { name: "The file", exact: true }),
    })
    const waiting = file.getByText("Enter a domain and the config appears here")
    await expect(waiting).toBeVisible()
    await expect(file.getByText(app.path, { exact: true })).toBeVisible()
    const changes = file.getByRole("tab", { name: /^Changes/ })
    const before = (await changes.boundingBox())!

    release()
    await expect(waiting).toBeHidden()
    await expect(file.getByText(written, { exact: true })).toBeVisible()
    await expect(file.getByText(app.path, { exact: true })).toHaveCount(0)
    expect((await changes.boundingBox())!.y).toBeCloseTo(before.y, 0)
    // Where the thumb was aimed before the answer, not where the tab is now.
    await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2)
    await expect(changes).toHaveAttribute("aria-selected", "true")
    await expect(file.getByText("Saving writes the file exactly as it is on disk.")).toBeVisible()
  })

  test("a section stays open across rotation and Back keeps the draft", async ({ page }) => {
    await mockProxy(page, { included: true })
    await inStep(page)
    await page.goto("/proxy/sites/app.example.com?tab=settings")
    const target = page.getByLabel("Send it to")
    const draft = "http://127.0.0.1:4000"
    await target.fill(draft)
    const trigger = parts(page).getByRole("combobox", { name: "Settings section" })
    await trigger.tap()
    const screen = page.getByRole("dialog", { name: "Settings section" })
    await expectPhoneScreen(screen, "destinations", 390, 844)
    await page.keyboard.press("ArrowDown")
    const candidate = screen.getByRole("option", { name: /^HTTPS/ })
    await expect(candidate).toBeFocused()
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(screen, "destinations", 844, 390)
    await expect(candidate).toBeFocused()
    await screen.getByRole("button", { name: "Back", exact: true }).tap()
    await expect(trigger).toBeFocused()
    await expect(target).toHaveValue(draft)
    await expect(page).toHaveURL(/\?tab=settings$/)
    await trigger.tap()
    await expectPhoneScreen(screen, "destinations", 844, 390)
    await page.setViewportSize({ width: 390, height: 844 })
    await expectPhoneScreen(screen, "destinations", 390, 844)
    await screen.getByRole("option", { name: /^Paths/ }).tap()
    await expect(screen).toHaveCount(0)
    await expect(page).toHaveURL(/\?tab=settings&view=paths$/)
    await expect(page.getByRole("region", { name: "Unsaved changes" })).toBeVisible()
    await trigger.tap()
    await screen.getByRole("option", { name: /^General.*unsaved/ }).tap()
    await expect(target).toHaveValue(draft)
  })

  for (const view of ["general", "https", "headers"] as const) {
    test(`${view} controls clear the phone save bar on scroll and keyboard focus`, async ({
      page,
    }) => {
      await mockProxy(page, { included: true })
      const writes: string[] = []
      const checks = ["/api/v1/proxy/sites/preview", "/api/v1/proxy/sites/preflight"]
      await page.route("**/api/v1/proxy/**", (route) => {
        const method = route.request().method()
        const path = new URL(route.request().url()).pathname
        if (method === "GET" || (method === "POST" && checks.includes(path)))
          return route.fallback()
        writes.push(`${method} ${path}`)
        return route.abort()
      })
      // The fixture's file already differs from the preview. Both saves are up before any edit.
      await page.goto(`/proxy/sites/app.example.com?tab=settings&view=${view}`)
      const save = bar(page)
      await expect(save).toContainText("Saving rewrites")
      await expect(save.getByRole("button", { name: "Save and reload" })).toBeEnabled()
      const shell = page.locator("[data-workspace-shell-scroll]")
      const form = page.locator("[data-slot=site-settings]")
      const help = (id: string) => form.locator(`label[for="${id}"] + [data-slot=explain]`)
      const [start, ...targets] = {
        general: [
          form.getByRole("radio", { name: "An app", exact: true }),
          form.getByRole("radio", { name: "A redirect", exact: true }),
        ],
        https: [
          form.getByRole("switch", { name: "Send HTTP visitors to HTTPS" }),
          form.getByRole("switch", { name: "HSTS", exact: true }),
          help("site-hsts-max-age"),
        ],
        headers: [
          help("site-frame-options"),
          form.getByRole("combobox", { name: "X-Frame-Options" }),
          help("site-response-headers"),
        ],
      }[view]

      // Expose the row under the floating bar without a locator action scrolling it for us.
      await shell.evaluate((el) => {
        el.scrollTop = el.clientHeight / 2
      })
      expect(await shell.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      for (const target of targets) await expectPressBox(target)
      for (const name of ["Save only", "Save and reload"]) {
        await expectPressBox(save.getByRole("button", { name }))
      }

      // Approach the same row from above. Within the site type group, focus follows the pick.
      await shell.evaluate((el) => {
        el.scrollTop = 0
      })
      await start.focus()
      for (const target of targets) {
        await page.keyboard.press(view === "general" ? "End" : "Tab")
        await expect(target).toBeFocused()
        if (view === "general") await expect(target).toBeChecked()
        await expectPressBox(target)
        const box = (await target.boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual((await save.boundingBox())!.y)
      }
      expect(await shell.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      expect(writes).toEqual([])
    })
  }

  test("File names both warnings and returns from a repair to the chosen document and draft", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await inStep(page, { warnings: ["A note from the preview"] })
    await page.route("**/api/v1/proxy/sites/preflight", (route) => {
      const { upstream } = route.request().postDataJSON().spec
      return json(route, {
        checks: [{ id: "upstream:" + upstream, level: "warning", title: "Check the backend" }],
      })
    })
    await page.goto("/proxy/sites/app.example.com?tab=settings&view=file")
    const selector = parts(page).getByRole("combobox", { name: "Settings section" })
    await expect(selector).toContainText("File")
    const warnings = parts(page).getByRole("link", { name: "File · 2 warnings" })
    await expect(warnings).toBeVisible()
    await warnings.click()
    const checks = page.getByRole("tab", { name: /Checks/ })
    await expect(checks).toHaveAttribute("aria-selected", "true")
    const repair = page.getByRole("button", { name: "Edit field for Check the backend" })
    await repair.click()
    const upstream = page.getByLabel("Send it to")
    await expect(upstream).toBeFocused()
    await expect(selector).toContainText("General")
    await upstream.fill("http://127.0.0.1:8080")
    await page.goBack()
    await expect(selector).toContainText("File")
    await expect(checks).toHaveAttribute("aria-selected", "true")
    await repair.click()
    await expect(upstream).toHaveValue("http://127.0.0.1:8080")
  })

  test("an added header or path receives focus above the pending actions", async ({ page }) => {
    await mockProxy(page, { included: true })
    await inStep(page)
    await page.route("**/api/v1/proxy/sites/preview", (route) =>
      json(
        route,
        sitePreview(route.request().postDataJSON().spec, { content: "# updated server block\n" }),
      ),
    )
    await page.goto("/proxy/sites/app.example.com?tab=settings&view=headers")
    const name = page.getByLabel("Response headers: name")
    await name.fill("X-Test")
    await page.getByLabel("Response headers: value for X-Test").fill("one")
    await page.getByRole("button", { name: "Add to response headers" }).click()
    await expect(name).toBeFocused()
    await expect(
      page.getByRole("button", { name: "Remove X-Test from response headers, row 1" }),
    ).toBeVisible()
    const pending = page.getByRole("region", { name: "Unsaved changes" })
    const file = pending.getByRole("link", { name: /lines of the file/ })
    await file.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(file)
    await expectPressBox(pending.locator("summary").filter({ hasText: "Where they are" }))
    const section = parts(page).getByRole("combobox", { name: "Settings section" })
    await section.click()
    await page.getByRole("option", { name: /^Paths/ }).click()
    const add = page.getByRole("button", { name: "Add a path" })
    for (const [width, height, root] of [
      [320, 568, 16],
      [844, 390, 16],
      [390, 844, 32],
    ]) {
      await page.setViewportSize({ width, height })
      await page.addStyleTag({ content: `html{font-size:${root}px !important}` })
      await add.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(add)
      await add.click()
      const path = page.getByRole("textbox", { name: "Path", exact: true }).last()
      await expect(path).toBeFocused()
      await expect(path).toBeInViewport({ ratio: 1 })
      expect(
        await path.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return document.elementFromPoint(box.left + box.width / 2, box.bottom - 2) === el
        }),
      ).toBe(true)
      await path.fill(`/example-${width}`)
    }
  })
})

test("a site's Settings and its save bar fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await inStep(page)
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const frame = page.locator("[data-slot=page]")
  const column = frame.locator("[data-slot=site-settings]")
  // The page clears the product's tabs, and the form adds what is left of its own foot.
  const foot = 844 - (await tabBar(page).boundingBox())!.y + 8
  const formFoot = 96 - (foot - 24)
  await expect(frame).toHaveCSS("padding-bottom", `${foot}px`)
  await expect(column).toHaveCSS("padding-bottom", `${formFoot}px`)
  await page.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await expect(bar(page).getByRole("button", { name: "Save and reload" })).toBeInViewport({
    ratio: 1,
  })
  await expect(bar(page).getByRole("button", { name: "Discard" })).toBeInViewport({ ratio: 1 })
  await expect(bar(page).getByRole("button", { name: "Save and reload" })).toBeEnabled()
  await risen(page)
  const top = (await bar(page).boundingBox())!.y
  expect(844 - top).toBeGreaterThan(96)
  // On a phone the page and the form scroll together. Keep the page inset
  // and reserve the wrapped bar once across both layers.
  await expect
    .poll(() =>
      column.evaluate((el) => {
        const bottom = (node: Element) => Number.parseFloat(getComputedStyle(node).paddingBottom)
        return bottom(el) + bottom(el.closest("[data-slot=page]")!)
      }),
    )
    .toBeCloseTo(24 + 844 - top + 8, 0)
  await page.locator("[data-workspace-shell-scroll]").evaluate((shell) => {
    shell.scrollTop = shell.scrollHeight
  })
  const last = await column
    .locator(":scope > fieldset")
    .evaluate((el) => el.getBoundingClientRect().bottom)
  expect(last).toBeLessThanOrEqual(top - 8)
  for (const name of ["HTTPS", "Access", "Hardening", "Headers & pages", "Paths", "File"]) {
    const section = parts(page).getByRole("combobox", { name: "Settings section" })
    await section.click()
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click()
    await expect(section).toContainText(name)
    await expect(page).toHaveURL(/view=/)
    expect(
      await page.evaluate(() => {
        const main = document.querySelector('[data-slot="sidebar-inset"]')!
        return main.scrollWidth <= main.clientWidth + 1
      }),
    ).toBe(true)
  }
  await bar(page).getByRole("button", { name: "Discard" }).click()
  await expect(bar(page)).toBeHidden()
  await expect(frame).toHaveCSS("padding-bottom", `${foot}px`)
  await expect(column).toHaveCSS("padding-bottom", `${formFoot}px`)
})

/** A route on the Docker Caddy ingress, which has no file on the host. */
const ingressRoute = {
  kind: "caddy",
  path: "",
  enabled: true,
  formEditable: false,
  listen: ["80", "443"],
  tls: true,
  modified: "",
  size: 0,
}
/** Its project was deleted, so no environment names it. */
const leftover = {
  ...ingressRoute,
  name: "just-dashboard-env-450.conf",
  serverNames: ["jellyfin.example.com"],
  upstreams: ["http://10.0.0.10:8096"],
}
const deployed = {
  ...ingressRoute,
  name: "just-dashboard-env-175.conf",
  serverNames: ["shop.example.com"],
  upstreams: ["http://10.0.0.3:3000"],
  owner: { projectId: 3, environmentId: 175, project: "shop", environment: "production" },
}

test("a leftover route's page is titled by its domain, says what it is, and removes it", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sites: unknown[] = [app, leftover, deployed]
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, sites))
  const calls: string[] = []
  await page.route("**/api/v1/proxy/vhosts/*/deployment-route", (route) => {
    calls.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    sites.splice(1, 1)
    return json(route, { name: leftover.name, certificates: ["jellyfin.example.com"] })
  })
  await page.goto(`/proxy/sites/${leftover.name}`)

  // The domain is the title; the file is a fact on the line.
  await expect(page.getByRole("heading", { name: "jellyfin.example.com" })).toBeVisible()
  const line = page.getByRole("region", { name: "About jellyfin.example.com" })
  await expect(line.getByText("leftover", { exact: true })).toBeVisible()
  await expect(line.getByText("serving", { exact: true })).toHaveCount(0)
  await expect(line.getByText(leftover.name, { exact: true })).toBeVisible()
  await expect(line).toContainText("Leftover · its deployment was deleted")
  await expect(page.getByText("Docker Caddy ingress")).toHaveCount(0)

  // No destructive verb is the line's command; the page's one line says what
  // the route is beside the button that removes it.
  const origin = page.locator("[data-slot='site-origin']")
  await expect(origin).toContainText("Left by a deleted deployment")
  await expect(line.getByRole("button", { name: /Remove/ })).toHaveCount(0)
  await origin.getByRole("button", { name: "Remove", exact: true }).click()
  const confirm = page.getByRole("dialog", { name: "Remove jellyfin.example.com" })
  await expect(confirm).toContainText("jellyfin.example.com stops answering")
  await confirm.getByRole("button", { name: "Remove route" }).click()
  await expect
    .poll(() => calls)
    .toEqual([`DELETE /api/v1/proxy/vhosts/${leftover.name}/deployment-route`])
  await expect(page.getByText("jellyfin.example.com removed")).toBeVisible()
  // Gone, so the list is where to be.
  await expect(page).toHaveURL(/\/proxy\/sites$/)
})

test("a live deployment's route says where its domain is removed", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, [app, leftover, deployed]))
  await page.goto(`/proxy/sites/${deployed.name}`)

  await expect(page.getByRole("heading", { name: "shop.example.com" })).toBeVisible()
  const line = page.getByRole("region", { name: "About shop.example.com" })
  await expect(line).toContainText("shop · production")
  await expect(line.getByText("serving", { exact: true })).toBeVisible()
  const origin = page.locator("[data-slot='site-origin']")
  await expect(origin).toContainText("Written by shop on every deploy.")
  await expect(
    origin.getByRole("link", { name: "Remove the domain in shop · Domains" }),
  ).toHaveAttribute("href", "/deploy/3/settings/domains")
  // Nothing here removes it: not on the line, and not as a button in the body.
  await expect(origin.getByRole("button")).toHaveCount(0)
  await line.getByRole("button", { name: "More actions for shop.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: /Remove|Delete/ })).toHaveCount(0)
})

test("a site deleted from its own page leaves for the list", async ({ page }) => {
  await mockProxy(page, { included: true })
  const sites: unknown[] = [...vhosts]
  await page.route("**/api/v1/proxy/vhosts", (route) => json(route, sites))
  let deleted: string | undefined
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    deleted = new URL(route.request().url()).pathname
    sites.splice(1, 1)
    return json(route, {
      name: "legacy.example.com",
      reload: { validation: { valid: true, output: "" }, reloaded: true, output: "" },
    })
  })
  await page.goto("/proxy/sites/legacy.example.com")
  await page.getByRole("button", { name: "More actions for legacy.example.com" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const confirm = page.getByRole("dialog", { name: "Delete legacy.example.com" })
  await confirm.getByRole("button", { name: "Delete and reload" }).click()
  await expect.poll(() => deleted).toBe("/api/v1/proxy/sites/legacy.example.com")
  await expect(page).toHaveURL(/\/proxy\/sites$/)
})

for (const phone of [false, true]) {
  test.describe(phone ? "Site detail on a phone" : "Site detail on a desktop", () => {
    test.use({
      hasTouch: phone,
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    })

    const press = (control: ReturnType<Page["getByRole"]>) =>
      phone ? control.tap() : control.click()

    test("File keeps its section while Notes, Changes and Checks show their own evidence", async ({
      page,
    }) => {
      await mockProxy(page, { included: true })
      const warnings = ["A custom header is present", "The upstream uses a nonstandard port"]
      await inStep(page, { warnings })
      await page.route("**/api/v1/proxy/sites/preflight", (route) =>
        json(route, {
          checks: [
            {
              id: "upstream:" + route.request().postDataJSON().spec.upstream,
              level: "warning",
              title: "Check the backend",
            },
          ],
        }),
      )
      await page.goto("/proxy/sites/app.example.com")
      await choosePageView(page, "Settings", true)
      const selector = parts(page).getByRole("combobox", { name: "Settings section" })
      const file = parts(page).getByRole("link", { name: phone ? "File · 3 warnings" : "File, 3" })
      await expect(file).toBeVisible()
      if (phone) {
        await selector.tap()
        await page.getByRole("option", { name: /^File/ }).tap()
      } else await file.click()

      const address = "/proxy/sites/app.example.com?tab=settings&view=file"
      const openDocument = async (name: RegExp) => {
        const tab = page.getByRole("tab", { name })
        await press(tab)
        await expect(tab).toHaveAttribute("aria-selected", "true")
        await expect(page).toHaveURL(address)
        if (phone) await expect(selector).toContainText("File")
        else await expect(file).toHaveAttribute("aria-current", "page")
        await expect(file).toBeVisible()
      }
      await openDocument(/^Checks/)
      const repair = page.getByRole("button", { name: "Edit field for Check the backend" })
      await expect(repair).toBeVisible()
      await openDocument(/^Notes/)
      await expect(page.getByRole("tab", { name: /^Notes/ })).toContainText("2")
      const notes = page.getByRole("tabpanel", { name: /^Notes/ })
      await expect(notes.getByRole("listitem")).toHaveText(warnings)
      await expect(repair).toBeHidden()
      await openDocument(/^Changes/)
      await expect(page.getByText("Saving writes the file exactly as it is on disk.")).toBeVisible()
      await expect(notes).toBeHidden()
      await openDocument(/^Checks/)
      await expect(repair).toBeVisible()
      await expect(bar(page)).toHaveCount(0)
    })

    test("Notes explains a clean preview without showing a warning count", async ({ page }) => {
      await mockProxy(page, { included: true })
      await inStep(page)
      await page.goto("/proxy/sites/app.example.com?tab=settings&view=file")
      // Wait for the preview before reading its empty state.
      await press(page.getByRole("tab", { name: /^Changes/ }))
      await expect(page.getByText("Saving writes the file exactly as it is on disk.")).toBeVisible()
      const notes = page.getByRole("tab", { name: "Notes", exact: true })
      await press(notes)
      await expect(notes).toHaveAttribute("aria-selected", "true")
      const panel = page.getByRole("tabpanel", { name: "Notes" })
      await expect(panel).toContainText(
        "Every setting here is one this dashboard would have chosen.",
      )
      await expect(panel.getByRole("listitem")).toHaveCount(0)
      await expect(page).toHaveURL("/proxy/sites/app.example.com?tab=settings&view=file")
    })

    test("Disable keeps the failed reload output with this site and returns focus to its menu", async ({
      page,
    }) => {
      await mockProxy(page, { included: true })
      const problem = 'unknown directive "foo" in /etc/nginx/nginx.conf:60'
      const raw =
        "nginx: [emerg] " +
        problem +
        "\nnginx: configuration file /etc/nginx/nginx.conf test failed"
      const requests: unknown[] = []
      await page.route("**/api/v1/proxy/vhosts", (route) =>
        json(route, [{ ...app, enabled: requests.length === 0 }]),
      )
      await page.route("**/api/v1/proxy/vhosts/app.example.com/enabled", (route) => {
        requests.push(route.request().postDataJSON())
        return json(route, {
          name: app.name,
          enabled: false,
          reloaded: false,
          reloadError: "nginx -t failed: " + problem,
          reload: {
            validation: {
              valid: false,
              command: "nginx -t",
              output: raw,
              diagnostics: [],
              warnings: 0,
            },
            reloaded: false,
            output: "",
          },
        })
      })
      await page.goto("/proxy/sites/app.example.com")
      const menu = identity(page).getByRole("button", { name: "More actions for app.example.com" })
      await press(menu)
      await press(page.getByRole("menuitem", { name: "Disable" }))
      const confirm = page.getByRole("dialog", { name: "Disable app.example.com" })
      await expect(confirm).toBeVisible()
      expect(requests).toEqual([])
      await press(confirm.getByRole("button", { name: "Disable and reload" }))
      await expect(confirm).toBeHidden()

      const toast = page
        .locator("[data-sonner-toast]")
        .filter({ hasText: "app.example.com disabled, not reloaded" })
      await expect(toast).toContainText(
        "If nginx is running, it still serves it until a reload succeeds.",
      )
      await expect(toast).toContainText(problem)
      const show = toast.getByRole("button", { name: "Show nginx output" })
      if (phone) await show.tap()
      else await show.press("Enter")
      const output = page.getByRole("dialog", { name: "nginx output — app.example.com" })
      await expect(output).toContainText(raw)
      await expect(toast).toHaveCount(0)
      await expect(output.locator(":focus")).toHaveCount(1)
      await expect(output.getByRole("button", { name: "Copy output" })).toBeInViewport()
      await expect(output.getByRole("button", { name: "Test again" })).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(output).toBeHidden()
      await expect(menu).toBeFocused()
      await expect(page).toHaveURL("/proxy/sites/app.example.com")
      await press(menu)
      await expect(page.getByRole("menuitem", { name: "Enable" })).toBeVisible()
      expect(requests).toEqual([{ enabled: false, reload: true }])
    })
  })
}
