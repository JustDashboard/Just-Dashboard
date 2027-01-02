import { expectSettingsColumn } from "./detail-frame"
import { expect, test, type Page } from "@playwright/test"
import { choosePageView } from "./page-views"
import { N8N, STANDALONE, mockContainerPage } from "./container-page-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"

/**
 * A container's Configuration tab, where Configuration and Inspect were two:
 * Settings read from the inspect document (and a compose container's service
 * block), Inspect whole, and a standalone container's specification edited,
 * previewed and replaced.
 */

const inspectSection = (page: Page) => page.locator("[data-slot=docker-inspect-section]")
const inspectPanel = (page: Page) => page.locator("[data-slot=docker-inspect]")

/** What the code editor holds; Monaco draws only the lines in view. */
function editorValue(page: Page) {
  return page.evaluate(() => {
    type Editor = { getValue(): string }
    const monaco = (window as unknown as { monaco?: { editor: { getEditors(): Editor[] } } }).monaco
    return monaco?.editor.getEditors()[0]?.getValue() ?? ""
  })
}

/** Puts a whole draft in the editor, as a paste would. */
function setEditorValue(page: Page, text: string) {
  return page.evaluate((next) => {
    type Editor = { setValue(value: string): void }
    const monaco = (window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }).monaco
    monaco.editor.getEditors()[0].setValue(next)
  }, text)
}

test("a compose container reads its settings beside its service's block, with the way to edit it", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=configure`)
  await expect(page.getByRole("radiogroup", { name: "Configuration view" })).toHaveCount(0)

  const block = page.getByLabel("The n8n service in compose.yaml")
  await expect(block).toContainText("image: docker.n8n.io/n8nio/n8n:1.98.2")
  await expect(block).toContainText("N8N_HOST: automations.example.test")
  // Only its own service, at the file's own line numbers.
  await expect(block).not.toContainText("postgres:16-alpine")
  await expect(page.getByText("compose.yaml:3–12")).toBeVisible()
  // A credential in the file is masked until asked for.
  await expect(block).not.toContainText("correct-horse-battery")
  await page.getByRole("button", { name: "Reveal 1" }).click()
  await expect(block).toContainText("correct-horse-battery")

  // Docker inspect sits at the foot with its own independent credential reveal.
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toHaveCount(0)
  await inspectPanel(page).getByRole("button", { name: "Reveal 4" }).click()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toBeVisible()
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await expect(inspectPanel(page)).toHaveCount(0)
  // Closing inspect resets its reveal when opened again.
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toHaveCount(0)
  await inspectSection(page).getByRole("button", { name: "Close" }).click()

  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  await expect(page.getByText("tini -- /docker-entrypoint.sh")).toBeVisible()
  await expect(page.getByRole("heading", { name: "Limits" })).toBeVisible()
  // Docker's own answers stay unsaid: no health check of its own, no logging to speak of.
  await expect(page.getByRole("heading", { name: "Logging" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Security" })).toHaveCount(0)

  const edit = page.getByRole("link", { name: "Edit automations's compose file" })
  await expect(edit).toHaveAttribute("href", "/docker/stacks/automations?tab=compose")
  // No paragraph under any of it.
  await expect(page.locator("[data-slot=container-configuration] p")).toHaveCount(0)
})

test("a standalone container's settings say what was chosen, and fold its labels", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await expect(page.getByRole("heading", { name: "Health check" })).toBeVisible()
  await expect(page.getByText("every 1m · 30s timeout · 5 tries")).toBeVisible()
  await expect(page.getByText("NET_RAW")).toBeVisible()
  await expect(page.getByText("json-file · max-size 10m · max-file 3")).toBeVisible()
  await expect(page.getByRole("heading", { name: "Compose" })).toHaveCount(0)
  await expect(page.getByText("org.opencontainers.image.title")).toHaveCount(0)
  await page.getByRole("button", { name: /^Show \d+ labels?$/ }).click()
  await expect(page.getByRole("list", { name: "Labels" })).toContainText("Uptime Kuma")
})

test("a standalone container is edited, refused while wrong, previewed and replaced", async ({
  page,
}) => {
  const replaced: unknown[] = []
  await mockContainerPage(page, { replaced })
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  const editor = page.locator(".monaco-editor")
  await expect(editor).toBeVisible({ timeout: 20_000 })
  await expect(editor).toContainText("uptime-kuma:1")
  const preview = page.getByRole("button", { name: "Preview", exact: true })
  // The draft's own refusal, not Monaco's or the toaster's live regions.
  const refusal = page.locator("[data-slot=container-configuration] p[role=alert]")
  await expect(preview).toBeDisabled()

  await editor.click()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Delete")
  await page.keyboard.insertText('{"name": "uptime-kuma", "image": ')
  await expect(refusal).toContainText("Not valid JSON")
  await expect(preview).toBeDisabled()

  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Delete")
  // One line: Monaco indents a typed newline and would close braces of its own.
  await page.keyboard.insertText(
    JSON.stringify({
      name: "uptime-kuma",
      image: "louislam/uptime-kuma:2",
      limits: {},
      start: true,
    }),
  )
  await expect(refusal).toHaveCount(0)
  await expect(page.getByText("image", { exact: true })).toBeVisible()
  await preview.click()
  await expect(page.getByText("image: louislam/uptime-kuma:2")).toBeVisible()

  // Nothing the replacement drops, so nothing is said about it.
  await expect(page.getByText(/Not carried/)).toHaveCount(0)

  await page.getByRole("button", { name: "Replace", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Replace uptime-kuma" })
  await expect(dialog).toContainText("Replace uptime-kuma")
  await expect(dialog).not.toContainText("Not carried")
  await dialog.getByRole("button", { name: "Replace", exact: true }).click()
  await expect.poll(() => replaced.length).toBe(1)
  expect(replaced[0]).toMatchObject({ name: "uptime-kuma", image: "louislam/uptime-kuma:2" })
})

test("a stopped container is replaced and left stopped, and the confirm says so", async ({
  page,
}) => {
  const replaced: unknown[] = []
  await mockContainerPage(page, { killed: true, replaced })
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => editorValue(page)).toContain('"start": false')
  await setEditorValue(page, (await editorValue(page)).replace("uptime-kuma:1", "uptime-kuma:2"))
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await page.getByRole("button", { name: "Replace", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Replace uptime-kuma" })
  await expect(dialog).toContainText("A new container takes its place, stopped as this one is")
  await expect(dialog).not.toContainText("The service stops")
  await dialog.getByRole("button", { name: "Replace", exact: true }).click()
  await expect(page.getByText("Replaced, and left stopped")).toBeVisible()
  expect(replaced[0]).toMatchObject({ image: "louislam/uptime-kuma:2", start: false })
})

test("a stopped container replaced with a caveat is still said to be left stopped", async ({
  page,
}) => {
  await mockContainerPage(page, { killed: true })
  // As the server answers a container with no memory limit: with its caveat.
  await page.route(`**/api/v1/docker/containers/${STANDALONE}/recreate`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: STANDALONE,
        name: "uptime-kuma",
        ports: [],
        warnings: ["no memory limit is set"],
        started: false,
      }),
    }),
  )
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => editorValue(page)).toContain('"start": false')
  await setEditorValue(page, (await editorValue(page)).replace("uptime-kuma:1", "uptime-kuma:2"))
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await page.getByRole("button", { name: "Replace", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Replace uptime-kuma" })
    .getByRole("button", { name: "Replace", exact: true })
    .click()
  await expect(page.getByText("Replaced and left stopped, with caveats")).toBeVisible()
  await expect(page.getByText("no memory limit is set")).toBeVisible()
})

test("a refused preview says why, and a container gone before Replace stays where it was", async ({
  page,
}) => {
  await mockContainerPage(page)
  let refuse = true
  const recreated: string[] = []
  // Each preview is made as this container's replacement (`?replacing=`).
  const replacing: (string | null)[] = []
  await page.route(
    (url) => url.pathname === "/api/v1/docker/containers/preview",
    (route) => {
      replacing.push(new URL(route.request().url()).searchParams.get("replacing"))
      return refuse
        ? route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "invalid", message: "image louislam/uptime-kuma:9 was not found" },
            }),
          })
        : route.fallback()
    },
  )
  await page.route(`**/api/v1/docker/containers/${STANDALONE}/recreate`, (route) => {
    recreated.push(route.request().url())
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_found", message: "no such container" } }),
    })
  })
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => editorValue(page)).toContain("uptime-kuma:1")
  await setEditorValue(page, (await editorValue(page)).replace("uptime-kuma:1", "uptime-kuma:9"))
  const preview = page.getByRole("button", { name: "Preview", exact: true })
  await preview.click()
  const refusal = page.locator("[data-slot=container-configuration] p[role=alert]")
  await expect(refusal).toContainText("image louislam/uptime-kuma:9 was not found")
  await expect(page.getByRole("button", { name: "Replace", exact: true })).toHaveCount(0)
  await expect(preview).toBeEnabled()

  refuse = false
  await preview.click()
  await expect(refusal).toHaveCount(0)
  await page.getByRole("button", { name: "Replace", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Replace uptime-kuma" })
    .getByRole("button", { name: "Replace", exact: true })
    .click()
  await expect(page.getByText("Replace uptime-kuma failed")).toBeVisible()
  expect(recreated).toHaveLength(1)
  expect(replacing).toEqual([STANDALONE, STANDALONE])
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${STANDALONE}\\?tab=configure$`))
})

test("a credential on the command line or in a label is masked on Settings and Inspect until revealed", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.route(`**/api/v1/docker/containers/${STANDALONE}/raw`, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        Id: STANDALONE,
        Name: "/uptime-kuma",
        Path: "redis-server",
        Args: ["--requirepass", "flag-pass"],
        Config: {
          Env: ["CACHE_URL=redis://:url-pass@cache:6379/0"],
          Cmd: ["redis-server", "--requirepass", "flag-pass"],
          Labels: { "traefik.http.middlewares.auth.basicauth.users": "admin:label-hash" },
        },
        State: { Status: "running" },
        HostConfig: { NetworkMode: "bridge" },
      }),
    }),
  )
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  const runs = page.locator("section").filter({ has: page.getByRole("heading", { name: "Runs" }) })
  await expect(runs).toContainText("redis-server --requirepass")
  await expect(runs).not.toContainText("flag-pass")
  await page.getByRole("button", { name: /^Show \d+ labels?$/ }).click()
  await expect(page.getByRole("list", { name: "Labels" })).not.toContainText("label-hash")
  await page.keyboard.press("Escape")
  // The command and the label: what Settings draws, not the environment it does not.
  await page.getByRole("button", { name: "Reveal 2" }).click()
  await expect(runs).toContainText("redis-server --requirepass flag-pass")
  await page.getByRole("button", { name: "Hide", exact: true }).click()
  await expect(runs).not.toContainText("flag-pass")

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("button", { name: /^Everything/ })
    .click()
  await expect(
    inspectPanel(page)
      .getByText(/redis-server/)
      .first(),
  ).toBeVisible()
  for (const secret of ["flag-pass", "url-pass", "label-hash"])
    await expect(inspectPanel(page).getByText(new RegExp(secret))).toHaveCount(0)
  // Args, the environment, the command and the label.
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await inspectPanel(page).getByLabel("Filter the inspect document").fill("url-pass")
  await expect(inspectPanel(page).getByText(/Nothing in .* matches/)).toBeVisible()
})

test("a read-only reader sees the settings and the document, with nothing to edit", async ({
  page,
}) => {
  await mockContainerPage(page, { readonly: true })
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0)
})

test("inspect is integrated at the foot, masked until revealed, and its old address opens it", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  await expect(page.getByRole("tab", { name: "Configuration" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByRole("tab", { name: "Inspect" })).toHaveCount(0)
  await expect(inspectPanel(page)).toBeVisible()
  await expect(inspectPanel(page).getByText(/N8N_HOST=automations\.example\.test/)).toBeVisible()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toHaveCount(0)
  await inspectPanel(page).getByRole("button", { name: "Reveal 4" }).click()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toBeVisible()
  await inspectPanel(page).getByRole("button", { name: "Hide", exact: true }).click()
  await expect(inspectPanel(page).getByText(/correct-horse-battery/)).toHaveCount(0)

  await inspectPanel(page)
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^State/ })
    .click()
  await expect(inspectPanel(page).getByText('"running"').first()).toBeVisible()
  // The filter reads what is drawn, so a masked value is not found by searching for it.
  await inspectPanel(page).getByLabel("Filter the inspect document").fill("correct-horse")
  await expect(inspectPanel(page).getByText(/Nothing in .* matches/)).toBeVisible()
  await expect(inspectPanel(page).getByRole("button", { name: "Copy", exact: true })).toBeDisabled()
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await expect(inspectPanel(page)).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
})

test("leaving inspect through history masks the container on return", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  await inspectPanel(page).getByRole("button", { name: "Reveal 4" }).click()
  await expect(inspectPanel(page)).toContainText("correct-horse-battery")
  await page.evaluate(() => history.pushState(null, "", "?tab=configure"))
  await expect(inspectPanel(page)).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  await page.goBack()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await expect(inspectPanel(page)).not.toContainText("correct-horse-battery")
})

test("Configuration centres settings cleanly without a top switcher bar", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  const tab = page.locator("[data-slot=container-configuration]")
  await expect(tab).toBeVisible()
  const frame = await tab.evaluate((el) => {
    const style = getComputedStyle(el)
    return [style.borderTopWidth, style.borderLeftWidth, style.borderRadius]
  })
  expect(frame).toEqual(["0px", "0px", "0px"])

  const sheet = await page
    .locator("[data-slot=sidebar-inset]")
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  await expect(page.getByRole("tabpanel", { name: "Configuration" })).toHaveCSS(
    "background-color",
    sheet,
  )
  await expect(tab.locator("[data-slot=pane-header]")).toHaveCount(0)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
    await expectSettingsColumn(tab.locator("[data-slot=settings-column]"), tab)
  }

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page)).toBeVisible()
})

test("on a phone each view is one pane, and nothing scrolls sideways", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const sideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  expect(await sideways()).toBe(true)

  const show = page.getByRole("button", { name: /^Show \d+ labels?$/ })
  await show.click()
  const labels = page.getByRole("dialog", { name: "Labels", exact: true })
  await expectPhoneScreen(labels, "task", 390, 844)
  await expect(labels.getByRole("list", { name: "Labels" })).toContainText("Uptime Kuma")
  const back = await expectPhoneBack(labels, "Close")
  await back.click()
  await expect(show).toBeFocused()

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  // The sections are a picker in the inspector's head, not a rail beside it.
  await expect(
    inspectPanel(page).getByRole("navigation", { name: "Sections of the inspect document" }),
  ).toBeHidden()
  await inspectPanel(page).getByRole("combobox", { name: "Section" }).click()
  const screen = page.getByRole("dialog", { name: "Inspect section" })
  await expectPhoneScreen(screen, "destinations", 390, 844)
  await expect(screen.getByRole("listbox")).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(screen.getByRole("button", { name: "Back", exact: true })).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(screen.locator('[role="option"][data-state="checked"]')).toBeFocused()
  await page.getByRole("option", { name: "State" }).click()
  await expect(inspectPanel(page).getByText('"running"').first()).toBeVisible()
  expect(await sideways()).toBe(true)

  await page.getByRole("button", { name: "Edit", exact: true }).click()
  const bar = page.getByRole("navigation", { name: "Edit" })
  await expect(bar).toBeVisible()
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await bar.getByRole("button", { name: "Review" }).click()
  await expect(page.locator(".monaco-editor")).toBeHidden()
  await expect(page.getByText("Change a field to preview.")).toBeVisible()
  expect(await sideways()).toBe(true)
  await page.getByRole("button", { name: "Back to configuration" }).click()
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
})

for (const width of [390, 1440]) {
  test(`the specification survives a tab switch and only a confirmed discard clears it at ${width}px`, async ({
    page,
  }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    await button("Edit").click()
    await expect(page.locator(".monaco-editor")).toContainText("uptime-kuma:1", { timeout: 20000 })
    const original = await editorValue(page)
    const draft = original.replace("uptime-kuma:1", "uptime-kuma:2")
    await setEditorValue(page, draft)
    await expect(button("Preview")).toBeEnabled()
    await choosePageView(page, "Usage")
    await expect(page.getByTestId("container-usage")).toBeVisible()
    await choosePageView(page, "Configuration")
    await button("Resume edit").click()
    await expect.poll(() => editorValue(page)).toBe(draft)
    await expect(page.getByText("Unsaved", { exact: true })).toBeVisible()
    await setEditorValue(page, "{")
    await expect(button("Preview")).toBeDisabled()
    await button("Discard").click()
    const dialog = page.getByRole("dialog", { name: "Discard changes?" })
    await dialog.getByRole("button", { name: "Cancel" }).click()
    expect(await editorValue(page)).toBe("{")
    await button("Discard").click()
    await dialog.getByRole("button", { name: "Discard", exact: true }).click()
    await expect.poll(async () => (await editorValue(page)).replaceAll("\r\n", "\n")).toBe(original)
    await expect(button("Discard")).toHaveCount(0)
  })
}

test("a failed Compose read can recover beside the other settings", async ({ page }) => {
  await mockContainerPage(page)
  await page.route(
    "**/api/v1/docker/stacks/automations/config",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "File unavailable" } },
      }),
    { times: 1 },
  )
  await page.goto(`/docker/containers/${N8N}?tab=configure`)
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByLabel("The n8n service in compose.yaml")).toContainText(
    "image: docker.n8n.io/n8nio/n8n:1.98.2",
  )
})
