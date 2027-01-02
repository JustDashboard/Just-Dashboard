import { expect, test, type Page } from "@playwright/test"
import { availability, ingressOnly, json, mockProxy, user } from "./proxy-fixtures"
import { configFiles } from "./fixtures/proxy/engine"
import { mockConfigViews, revisionDetail, settingsReport } from "./fixtures/proxy/config-views"
import { replaceEditorDocument } from "./monaco-document"
import { risen } from "./risen"
import { choosePageView } from "./page-views"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"
import { navigationButton } from "./navigation-button"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The Configuration page (`/proxy/config`) as the overhaul left it: nginx's
 * directory as an identity line with Test config, a folder picker beside
 * the files, the administrator's views in the address, Settings as one
 * column with one save bar, a file's history as the editor's History view,
 * and the section's setup screen where there is no nginx.
 */

const app = "/etc/nginx/sites-available/app.example.com"

async function openPage(page: Page, path = "/proxy/config") {
  await mockProxy(page, { included: true })
  const writes = await mockConfigViews(page)
  await page.goto(path)
  return writes
}

test("the Unknown hosts link leaves the full phone screen available for reading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockConfigViews(page)
  await page.route("**/api/v1/proxy/default-site", (route) =>
    json(route, {
      installed: false,
      pageDir: "/var/www/html",
      covers: ["*:80", "*:443"],
      answering: [],
      others: [],
      uncovered: [],
    }),
  )
  const section = page.locator("#unknown-hosts")
  const pane = page.locator("[data-workspace-shell-scroll]")
  const check = async () => {
    await expect(section.getByRole("heading", { name: "Unknown hosts" })).toBeFocused()
    await expect(section.getByText(/acme-challenge/)).toBeVisible()
    await expect(section).toBeInViewport({ ratio: 1 })
    await expect(page.locator("main#content")).toHaveJSProperty("scrollTop", 0)
    await expect(pane).toBeInViewport({ ratio: 1 })
  }
  await page.goto("/proxy/config?tab=settings#unknown-hosts")
  await check()
  await page.reload()
  await check()
  await section.getByRole("button", { name: "Redirect", exact: true }).click()
  const destination = section.getByLabel("Send them to")
  await expect(destination).toHaveAttribute("required", "")
  await expect(page.getByText(/Enter a redirect destination to save/)).toBeVisible()
  await destination.fill("https://example.org")
  await expect(section.getByText(/A 301 to https:\/\/example.org/)).toBeVisible()
  await expect(page.getByText(/Enter a redirect destination to save/)).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`the page opens on nginx's directory and the way nginx walks it, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await openPage(page)
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toContainText("/etc/nginx")
    await expect(identity).toContainText("13 entries in 8 folders, including links")
    await expect(identity).toContainText("7 unique files read")
    await expect(page.locator("[data-slot='stat-grid'], [data-slot='stat-tile']")).toHaveCount(0)

    const search = page.getByLabel("Search files")
    const picker = page.getByRole("combobox", { name: "Filter by folder" })
    await expect(search).toBeInViewport()
    await expect(
      page.getByRole("button", { name: "Edit nginx.conf", exact: true }),
    ).toBeInViewport()
    await expect(page.getByRole("list", { name: "What nginx reads" })).toHaveCount(0)
    await risen(page)
    expect(
      Math.abs((await picker.boundingBox())!.y - (await search.boundingBox())!.y),
    ).toBeLessThan(2)
    await picker.click()
    const folders = page.getByRole("listbox")
    await expect(folders).toContainText("nginx.conf")
    await expect(folders).toContainText("from sites-enabled")
    await expect(folders).toContainText("snippets")
    await expect(folders).toContainText("2 of 3 files read")
    await expect(folders).toContainText("stream.d")
    await expect(folders).toContainText("not read")
  })

  test(`file rows are one height with and without a tag, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await openPage(page)
    const available = page.getByRole("list", { name: "Files in sites-available/" })
    const rows = available.locator("[data-slot='choice-row']")
    await expect(rows).toHaveCount(3)
    await risen(page)
    const managed = await rows.filter({ hasText: "app.example.com" }).boundingBox()
    const plain = await rows.filter({ hasText: "legacy.example.com" }).boundingBox()
    const unread = await rows.filter({ hasText: "old-site" }).boundingBox()
    expect(Math.round(managed!.height)).toBe(Math.round(plain!.height))
    expect(Math.round(unread!.height)).toBe(Math.round(plain!.height))
  })

  test(`the identity line holds its place while the directory is read, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/files", async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/proxy/config")
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toContainText("Reading the directory")
    await risen(page)
    const loading = (await identity.boundingBox())!
    release()
    await expect(identity).toContainText("13 entries")
    await risen(page)
    const loaded = (await identity.boundingBox())!
    expect(Math.round(loaded.y)).toBe(Math.round(loading.y))
    // On a phone the facts wrap once they are known; wide, the line is one height.
    if (width === 1280) expect(Math.abs(loaded.height - loading.height)).toBeLessThanOrEqual(1)
  })
}

test("large text keeps search, folder and the selected filter separate when a file closes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPage(page)
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const search = page.getByLabel("Search files")
  const folder = page.getByRole("combobox", { name: "Filter by folder" })
  const filter = page.getByRole("combobox", { name: "Filter entries" })
  const searchBox = (await search.boundingBox())!
  const folderBox = (await folder.boundingBox())!
  expect(folderBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height)
  await filter.click()
  await page.getByRole("option", { name: "Read by nginx · 9 entries" }).click()
  await folder.click()
  await page.getByRole("option", { name: /^snippets/ }).click()
  await search.fill("ssl")
  const row = page.getByRole("button", { name: "Edit snippets/ssl-params.conf" })
  await row.click()
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click()
  await expect(search).toHaveValue("ssl")
  await expect(folder).toContainText("snippets")
  await expect(filter).toContainText("Read by nginx")
  await expect(row).toBeInViewport()
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
})

test("a folder nginx reads narrows the list, and the main file opens", async ({ page }) => {
  await openPage(page)
  const picker = page.getByRole("combobox", { name: "Filter by folder" })
  await picker.click()
  await page.getByRole("option", { name: /^snippets/ }).click()
  await expect(page.getByLabel("Search files")).toHaveValue("")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(2)
  await page.getByLabel("Search files").fill("ssl")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(page.getByRole("list", { name: "Files in snippets/" })).toContainText(
    "included by sites-available/app.example.com:12",
  )
  await page.getByLabel("Search files").clear()
  await picker.click()
  await page.getByRole("option", { name: "All folders" }).click()
  await page.getByRole("button", { name: "Edit nginx.conf", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "nginx.conf" })).toBeVisible()
})

test("a broken link remains visible in the header, folder and inert file row", async ({ page }) => {
  await mockProxy(page, { included: true })
  const link = {
    ...configFiles.files.find((entry) => entry.path.endsWith("/sites-enabled/app.example.com")),
    target: "/etc/nginx/sites-available/gone",
    path: "/etc/nginx/sites-enabled/gone",
    missing: true,
    included: false,
  }
  await page.route("**/api/v1/proxy/files", (route) =>
    json(route, { ...configFiles, files: [...configFiles.files, link] }),
  )
  await page.goto("/proxy/config")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("1 broken link")
  await page.getByRole("combobox", { name: "Filter by folder" }).click()
  const enabled = page.getByRole("option", { name: /^sites-enabled/ })
  await expect(enabled).toContainText("1 pointing at nothing")
  await enabled.click()
  const row = page
    .getByRole("list", { name: "Files in sites-enabled/" })
    .locator("[data-slot=choice-row]")
    .filter({ hasText: "gone" })
  await expect(row).toContainText("points at nothing")
  await expect(row.getByRole("button")).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 844 })
  await page.addStyleTag({ content: "html{font-size:200% !important}" })
  const header = page.locator("[data-slot=host-identity]")
  await expectTextFits(header.getByText("1 broken link", { exact: true }))
  await expectTextFits(header.getByText(/unique files read, \d+ unread$/))
})

test("Test config is the line's command, and the menu reads again", async ({ page }) => {
  await openPage(page)
  const tested = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/proxy/test",
  )
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Test config" })
    .click()
  await tested
  const reread = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/v1/proxy/files")
  await page.getByRole("button", { name: "More configuration actions" }).click()
  await page.getByRole("menuitem", { name: "Read again" }).click()
  await reread
})

test("the views are in the address, and a reload opens on the one named", async ({ page }) => {
  await openPage(page)
  const views = page.getByRole("tablist", { name: "Configuration views" })
  await views.getByRole("tab", { name: "Settings" }).click()
  await expect(page).toHaveURL(/[?&]tab=settings/)
  await expect(page.getByRole("form", { name: "nginx settings" })).toBeVisible()
  await page.reload()
  await expect(views.getByRole("tab", { name: "Settings" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await views.getByRole("tab", { name: "Files" }).click()
  await expect(page).not.toHaveURL(/tab=/)
})

for (const width of [390, 1440]) {
  test(`a view change asks before leaving an unsaved nginx setting at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const writes = await openPage(page, "/proxy/config?tab=settings")
    const value = page.getByLabel("client_max_body_size")
    await value.fill("64m")
    await expect(page.getByRole("region", { name: "Save changes" })).toContainText(
      "1 unsaved change",
    )
    const before = await page.evaluate(() => history.length)
    await choosePageView(page, "Files", true)
    const question = page.getByRole("dialog", { name: "Unsaved changes" })
    await expect(question).toContainText("nginx settings")
    const keep = question.getByRole("button", { name: "Keep editing" })
    await expect(keep).toBeFocused()
    for (const chord of ["Control+s", "Meta+s"]) {
      await page.keyboard.press(chord)
      await expect(keep).toBeFocused()
      expect(writes).toEqual([])
    }
    await keep.click()
    await expect(page.locator('[data-slot="page-view-menu"]')).toHaveCount(0)
    await expect(value).toHaveValue("64m")
    await expect(page).toHaveURL(/tab=settings/)
    await choosePageView(page, "Files", true)
    await question.getByRole("button", { name: "Discard and go on" }).click()
    await expect(page).toHaveURL(/\/proxy\/config$/)
    expect(await page.evaluate(() => history.length)).toBe(before)
    expect(writes).toEqual([])
  })
}

test("proxy shortcuts ask before leaving an unsaved nginx setting", async ({ page }) => {
  const writes = await openPage(page, "/proxy/config?tab=settings")
  const value = page.getByLabel("client_max_body_size")
  await value.fill("64m")
  await expect(page.getByRole("region", { name: "Save changes" })).toContainText("1 unsaved change")
  const question = page.getByRole("dialog", { name: "Unsaved changes" })
  const go = async (key: string) => {
    await page.getByRole("button", { name: "Read again" }).focus()
    await page.keyboard.press("g")
    await page.keyboard.press(key)
    await expect(question).toContainText("nginx settings")
  }
  for (const key of ["s", "c", "p"]) {
    await go(key)
    await question.getByRole("button", { name: "Keep editing" }).click()
    await expect(question).toBeHidden()
    await expect(page).toHaveURL("/proxy/config?tab=settings")
    await expect(value).toHaveValue("64m")
  }
  await go("s")
  await question.getByRole("button", { name: "Discard and go on" }).click()
  await expect(page).toHaveURL("/proxy/sites")
  expect(writes).toEqual([])
})

test("Read again preserves nginx edits through failure and reconciles a changed reading", async ({
  page,
}) => {
  const writes = await openPage(page, "/proxy/config?tab=settings")
  const form = page.getByRole("form", { name: "nginx settings" })
  const read = form.getByRole("button", { name: "Read again" })
  const limit = form.getByLabel("client_max_body_size")
  const timeout = form.getByLabel("keepalive_timeout")
  const reload = form.getByRole("switch", { name: "Reload nginx after saving" })
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = bar.getByRole("button", { name: /^Save/ })
  await limit.fill("64m")
  await reload.click()
  await expect(form).toContainText("Creates conf.d/jd-http.conf")
  await expect(bar).toContainText("1 unsaved change")

  let reading = 0
  const delayed = Promise.withResolvers<void>()
  await page.route("**/api/v1/proxy/settings/preview", (route) => {
    if (reading < 3) return route.fallback()
    const [change] = route.request().postDataJSON().changes
    return json(route, {
      edits: [
        {
          ...change,
          file: "/etc/nginx/nginx.conf",
          line: 15,
          before: `client_max_body_size ${reading === 3 ? "8m" : "16m"};`,
          after: `client_max_body_size ${change.value};`,
        },
      ],
    })
  })
  await page.route("**/api/v1/proxy/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    reading++
    if (reading === 1) {
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Could not read the nginx settings" } },
      })
    }
    if (reading === 3) await delayed.promise
    return json(route, {
      ...settingsReport,
      settings: settingsReport.settings.map((setting) => {
        if (setting.name === "keepalive_timeout") return { ...setting, value: "90", line: 42 }
        if (setting.name !== "client_max_body_size" || reading === 2) return setting
        return {
          ...setting,
          set: true,
          file: "/etc/nginx/nginx.conf",
          line: 15,
          value: reading === 3 ? "8m" : "16m",
        }
      }),
    })
  })

  await read.click()
  await expect(form).toContainText("Showing the last successful reading")
  await expect(form).not.toContainText("Creates conf.d/jd-http.conf")
  await expect(limit).toHaveValue("64m")
  await expect(timeout).toHaveValue("65")
  await expect(reload).not.toBeChecked()
  await expect(save).toBeDisabled()
  await page.keyboard.press("Control+s")
  await choosePageView(page, "Files", true)
  await page
    .getByRole("dialog", { name: "Unsaved changes" })
    .getByRole("button", { name: "Keep editing" })
    .click()
  await read.click()
  await expect(timeout).toHaveValue("90")
  await expect(form.getByRole("button", { name: "Open nginx.conf at line 42" })).toBeVisible()
  await expect(limit).toHaveValue("64m")
  await expect(reload).not.toBeChecked()
  await expect(save).toBeEnabled()
  await expect(bar).toContainText("1 unsaved change")

  try {
    await read.click()
    await expect(bar).toContainText("Reading nginx settings before saving")
    await expect(save).toBeDisabled()
    await page.keyboard.press("Control+s")
    expect(writes).toEqual([])
  } finally {
    delayed.resolve()
  }
  await expect(form).toContainText("client_max_body_size changed on the server")
  await expect(form).toContainText("The latest reading shows 8m")
  await expect(form).toContainText("Changes nginx.conf, line 15")
  await expect(form).not.toContainText("Creates conf.d/jd-http.conf")
  await expect(limit).toHaveValue("64m")
  await expect(save).toBeDisabled()
  await page.keyboard.press("Meta+s")
  await form.getByRole("button", { name: "Keep my draft" }).click()
  await expect(save).toBeEnabled()
  await expect(limit).toHaveValue("64m")
  await read.click()
  await expect(form).toContainText("The latest reading shows 16m")
  await form.getByRole("button", { name: "Use current value" }).click()
  await expect(limit).toHaveValue("16m")
  await expect(bar).toHaveCount(0)
  expect(writes).toEqual([])
})

test("the header reads nginx settings again and an unchanged answer releases Save", async ({
  page,
}) => {
  const writes = await openPage(page, "/proxy/config?tab=settings")
  const timeout = page.getByLabel("keepalive_timeout")
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = bar.getByRole("button", { name: /^Save/ })
  await timeout.fill("90")
  await expect(save).toBeEnabled()
  const delayed = Promise.withResolvers<void>()
  await page.route("**/api/v1/proxy/settings", async (route) => {
    if (route.request().method() === "GET") await delayed.promise
    return route.fallback()
  })
  try {
    await page.getByRole("button", { name: "More configuration actions" }).click()
    await page.getByRole("menuitem", { name: "Read again" }).click()
    await expect(bar).toContainText("Reading nginx settings before saving")
    await expect(save).toBeDisabled()
    await page.keyboard.press("Control+s")
  } finally {
    delayed.resolve()
  }
  await expect(save).toBeEnabled()
  await expect(timeout).toHaveValue("90")
  await expect(bar).toContainText("1 unsaved change")
  expect(writes).toEqual([])
})

test("saving and restoring a raw file reconcile edits to its nginx settings", async ({ page }) => {
  await mockProxy(page, { included: true })
  const writes = await mockConfigViews(page)
  const path = "/etc/nginx/nginx.conf"
  const file = (value: string) => `http { keepalive_timeout ${value}; }`
  let current = "65"
  const delayed = Promise.withResolvers<void>()
  await page.route("**/api/v1/proxy/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    if (current === "75") await delayed.promise
    return json(route, {
      ...settingsReport,
      settings: settingsReport.settings.map((setting) =>
        setting.name === "keepalive_timeout" ? { ...setting, value: current, line: 1 } : setting,
      ),
    })
  })
  await page.route("**/api/v1/proxy/config?**", (route) =>
    json(route, { content: file(current), revision: current }),
  )
  const saves: unknown[] = []
  await page.route("**/api/v1/proxy/config", (route) => {
    saves.push(route.request().postDataJSON())
    current = "75"
    return json(route, { revision: current })
  })
  const detail = revisionDetail(1)
  const revision = { ...detail.revision, path }
  await page.route("**/api/v1/proxy/history?**", (route) =>
    json(route, { path, revisions: [revision], current: detail.current }),
  )
  await page.route("**/api/v1/proxy/history/1", (route) =>
    json(route, { ...detail, revision, content: file("65"), currentContent: file(current) }),
  )
  await page.route("**/api/v1/proxy/history/1/restore", (route) => {
    current = "65"
    return route.fallback()
  })

  await page.goto("/proxy/config?tab=settings")
  const form = page.getByRole("form", { name: "nginx settings" })
  const timeout = form.getByLabel("keepalive_timeout")
  const source = form.getByRole("button", { name: "Open nginx.conf at line 1" })
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = bar.getByRole("button", { name: /^Save/ })
  const editor = page.getByRole("dialog", { name: /^nginx\.conf/ })
  const close = editor.getByRole("button", { name: "Close", exact: true })
  await timeout.fill("90")
  await expect(save).toBeEnabled()
  await source.click()
  const lines = editor.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText(file("65"), { timeout: 20_000 })
  await replaceEditorDocument(lines, file("75"))
  const saveOnly = editor.getByRole("button", { name: "Save only" })
  try {
    await saveOnly.click()
    await expect(editor.getByRole("button", { name: "Back to editing" })).toBeVisible()
    await saveOnly.click()
    await expect(editor.getByText("unsaved", { exact: true })).toHaveCount(0)
    await close.click()
    await expect(bar).toContainText("Reading nginx settings before saving")
    await expect(save).toBeDisabled()
    await page.keyboard.press("Control+s")
    expect(saves).toEqual([
      { kind: "nginx", path, content: file("75"), expectedRevision: "65", reload: false },
    ])
  } finally {
    delayed.resolve()
  }
  await expect(form).toContainText("The latest reading shows 75")
  await expect(timeout).toHaveValue("90")
  await expect(save).toBeDisabled()
  await page.keyboard.press("Meta+s")
  await form.getByRole("button", { name: "Keep my draft" }).click()
  await expect(save).toBeEnabled()

  await source.click()
  await editor.getByRole("tab", { name: "History" }).click()
  await editor.getByRole("button", { name: "Restore" }).click()
  const confirm = page.getByRole("dialog", { name: "Restore nginx.conf?" })
  await confirm.getByRole("button", { name: "Restore only" }).click()
  await expect(confirm).toHaveCount(0)
  await close.click()
  await expect(form).toContainText("The latest reading shows 65")
  await expect(timeout).toHaveValue("90")
  await expect(save).toBeDisabled()
  await form.getByRole("button", { name: "Use current value" }).click()
  await expect(timeout).toHaveValue("65")
  await expect(bar).toHaveCount(0)
  expect(writes).toEqual([{ path: "/proxy/history/1/restore", body: { reload: false } }])
})

test("settings are one column: an edit shows its line, and the one save bar writes it", async ({
  page,
}) => {
  const writes = await openPage(page, "/proxy/config?tab=settings")
  const form = page.getByRole("form", { name: "nginx settings" })
  await expect(form.getByRole("heading", { name: "Requests" })).toBeVisible()
  await expect(form).toContainText("1,024 open files per worker")
  // No Change button per setting, no Save per section.
  await expect(form.getByRole("button", { name: "Change" })).toHaveCount(0)

  await page.getByLabel("client_max_body_size").fill("64m")
  await expect(form).toContainText("Creates conf.d/jd-http.conf")
  await expect(form).toContainText("client_max_body_size 64m;")
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar).toContainText("1 unsaved change")
  await expect(bar).toContainText("Applies immediately")

  await page.getByRole("radio", { name: "off" }).first().click()
  await expect(bar).toContainText("2 unsaved changes")
  await page.getByRole("switch", { name: "Reload nginx after saving" }).click()
  await expect(bar).toContainText("Applies when nginx next reloads")
  await bar.getByRole("button", { name: /^Save/ }).click()
  await expect
    .poll(() => writes.map((w) => w.body))
    .toEqual([
      {
        changes: [
          { name: "server_tokens", value: "off" },
          { name: "client_max_body_size", value: "64m" },
        ],
        reload: false,
      },
    ])

  // The file and line a setting comes from opens there.
  await form.getByRole("button", { name: "Open conf.d/gzip.conf at line 1" }).click()
  await expect(page.getByRole("dialog", { name: "gzip.conf" })).toBeVisible()
})

test("a setting emptied cannot be saved, and discard puts it back", async ({ page }) => {
  const writes = await openPage(page, "/proxy/config?tab=settings")
  const field = page.getByLabel("keepalive_timeout")
  await field.fill("")
  await expect(page.getByText("Give it a value; nginx's default is 75s.")).toBeVisible()
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar.getByRole("button", { name: /^Save/ })).toBeDisabled()
  await field.press("Enter")
  await bar.getByRole("button", { name: "Discard" }).click()
  await expect(field).toHaveValue("65")
  expect(writes).toEqual([])

  await field.fill("90")
  await expect(bar.getByRole("button", { name: /^Save/ })).toBeEnabled()
  await field.press("Enter")
  await expect
    .poll(() => writes.map((write) => write.body))
    .toEqual([{ changes: [{ name: "keepalive_timeout", value: "90" }], reload: true }])
})

test("lint findings open the editor at their line", async ({ page }) => {
  await openPage(page, "/proxy/config?tab=lint")
  const title = page.getByRole("button", { name: "A location drops the server's headers" })
  await expect(title).toHaveAccessibleDescription(/^Warning add_header/)
  await expect(page.getByText("Warning", { exact: true })).toBeVisible()
  await title.click()
  const evidence = page.getByRole("dialog", { name: "A location drops the server's headers" })
  await expect(evidence).toBeVisible()
  await expect(evidence).not.toHaveAttribute("data-phone-screen")
  await page.keyboard.press("Escape")
  await expect(title).toBeFocused()
  await page.getByRole("button", { name: "Open at line" }).click()
  await expect(page.getByRole("dialog", { name: "app.example.com" })).toBeVisible()
})

test("a phone opens the evidence on its own screen from a direct link", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await openPage(page, "/proxy/config?tab=lint")
  const title = page.getByRole("button", { name: "A location drops the server's headers" })
  await title.click()
  const evidence = page.getByRole("dialog", { name: "Finding details" })
  await expectPhoneScreen(evidence, "task", 320, 568)
  const close = evidence.getByRole("button", { name: "Close", exact: true })
  await expectPressBox(close)
  await expect(evidence).toContainText("including HSTS")
  await close.click()
  await expect(evidence).toHaveCount(0)
  await expect(title).toBeFocused()
  await expect(page).toHaveURL(/[?&]tab=lint/)
})

test("device Back returns to the same finding before leaving Configuration", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPage(page, "/proxy")
  await navigationButton(page).click()
  await page
    .getByRole("dialog", { name: "Sidebar" })
    .getByRole("link", { name: "Configuration" })
    .click()
  await choosePageView(page, "Lint", true)
  const title = page.getByRole("button", { name: "A location drops the server's headers" })
  await title.click()
  const evidence = page.getByRole("dialog", { name: "Finding details" })
  await expectPhoneScreen(evidence, "task", 390, 844)
  // The screen consumes this traversal, so there is no page load to await.
  await page.evaluate(() => history.back())
  await expect(evidence).toHaveCount(0)
  await expect(title).toBeFocused()
  await expect(page).toHaveURL(/[?&]tab=lint/)
  await page.goBack()
  await expect(page).toHaveURL(/\/proxy$/)
})

test("a file's history is the editor's History view, and restore writes the revision", async ({
  page,
}) => {
  const writes = await openPage(page, "/proxy/config?tab=history")
  await page.getByRole("button", { name: "History of sites-available/app.example.com" }).click()
  const editor = page.getByRole("dialog", { name: "app.example.com" })
  await expect(editor.getByRole("tab", { name: "History" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page).toHaveURL(/[?&]view=history/)
  // No second sheet beside the editor.
  await expect(page.getByRole("dialog")).toHaveCount(1)
  const revisions = editor.getByRole("list", { name: "Revisions" })
  await expect(revisions.locator("[data-slot='row']")).toHaveCount(3)
  await expect(editor.getByText(/^From Revision 2/)).toBeVisible()
  await expect(editor.getByText(/^To Revision 3/)).toBeVisible()
  const comparison = editor.getByRole("radiogroup", { name: "Compare revision" })
  await expect(comparison.getByRole("radio", { name: "Against the one before" })).toBeChecked()
  await comparison.getByRole("radio", { name: "Against the file now" }).click()
  await expect(editor.getByText("From File on disk now")).toBeVisible()
  await revisions.getByText("Before the first recorded change").click()
  await expect(editor.getByText(/^To Revision 1/)).toBeVisible()
  await editor.getByRole("button", { name: "Restore" }).click()
  const confirm = page.getByRole("dialog", { name: /^Restore sites-available\/app\.example\.com/ })
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused()
  await confirm.getByRole("button", { name: "Restore and reload" }).click()
  await expect.poll(() => writes.map((w) => w.path)).toEqual(["/proxy/history/1/restore"])
  expect(writes[0].body).toEqual({ reload: true })

  // The file view is beside it, with the editor's own commands.
  await editor.getByRole("tab", { name: "File" }).click()
  await expect(editor.getByRole("button", { name: "Save and reload" })).toBeVisible()
  await expect(page).not.toHaveURL(/view=history/)
})

test("the old history address lands on the file's History view", async ({ page }) => {
  await openPage(page, `/proxy/config?history=${encodeURIComponent(app)}`)
  const editor = page.getByRole("dialog", { name: "app.example.com" })
  await expect(editor.getByRole("tab", { name: "History" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page).toHaveURL(/[?&]tab=history/)
  await expect(page).not.toHaveURL(/[?&]history=/)
  // Under the sheet, the page is on its History view.
  await editor.getByRole("button", { name: "Close" }).click()
  await expect(
    page
      .getByRole("tablist", { name: "Configuration views" })
      .getByRole("tab", { name: "History" }),
  ).toHaveAttribute("aria-selected", "true")
})

test("a reader following a history link reads the file, with no history or restore", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockConfigViews(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.goto(`/proxy/config?history=${encodeURIComponent(app)}`)
  const editor = page.getByRole("dialog", { name: "app.example.com" })
  await expect(editor.locator(".monaco-editor .view-lines")).toContainText("server_name", {
    timeout: 20_000,
  })
  await expect(editor.getByRole("tab", { name: "History" })).toHaveCount(0)
  await expect(editor.getByRole("button", { name: "Restore" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Test config" })).toHaveCount(0)
})

test("a server without nginx is offered the section's install screen", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, nginx: false, nginxVersion: "", certbot: false }),
  )
  await page.route("**/api/v1/packages/updates", (route) =>
    json(route, { available: true, manager: "apt", packages: [] }),
  )
  await page.goto("/proxy/config")
  await expect(
    page.getByRole("heading", { name: "Put nginx in front of this server" }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /^Install nginx/ })).toBeVisible()
})

test("a Caddy server is sent to Sites, where its Caddyfile opens", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, nginx: false, nginxVersion: "", caddy: true }),
  )
  await page.goto("/proxy/config")
  await expect(page.getByText("This server's proxy is Caddy")).toBeVisible()
  await expect(page.getByRole("link", { name: "Open Sites" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
})

test("behind the Caddy ingress the page names who writes its routes, not a Caddyfile", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/status", (route) => json(route, ingressOnly))
  await page.goto("/proxy/config")
  const missing = page.locator("[data-slot='missing-thing']")
  await expect(missing).toContainText("Deployments write the Caddy ingress's routes")
  await expect(missing.getByRole("link", { name: "Sites" })).toHaveAttribute("href", "/proxy/sites")
  await expect(missing.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/deploy")
  // The ingress has no Caddyfile on the server, though the status says caddy.
  await expect(page.getByText("Its one Caddyfile opens from Sites")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Install nginx/ })).toHaveCount(0)
})
