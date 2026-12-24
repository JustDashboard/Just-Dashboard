import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { N8N, STANDALONE, mockContainerPage } from "./container-page-fixture"

/**
 * A container's Usage and Environment tabs after the 0.9.22 overhaul, against
 * n8n in its compose project and Uptime Kuma run on its own.
 */

const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test("the image's defaults fold under what the container was given", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=env`)

  const own = page.getByRole("table", { name: "Set for this container" })
  await expect(own.getByRole("row")).toHaveCount(15)
  await expect(own.getByRole("row").filter({ hasText: "N8N_HOST" })).toBeVisible()
  await expect(own.getByRole("row").filter({ hasText: "NODE_VERSION" })).toHaveCount(0)

  const fold = page.getByRole("button", { name: "6 from the image", exact: true })
  await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("table", { name: "The image's defaults" })).toHaveCount(0)
  await fold.press("Enter")
  await expect(fold).toHaveAttribute("aria-expanded", "true")
  const image = page.getByRole("table", { name: "The image's defaults" })
  await expect(image.getByRole("row")).toHaveCount(6)
  await expect(image.getByRole("row").filter({ hasText: "NODE_VERSION" })).toContainText("20.19.0")

  // Matches in the image are visible immediately. Clearing the filter
  // restores the disclosure as the operator left it.
  await fold.press("Space")
  const filter = page.getByRole("textbox", { name: "Filter the environment" })
  await filter.fill("version")
  await expect(
    page.getByRole("button", { name: "3 of 6 from the image", exact: true }),
  ).toHaveAttribute("aria-expanded", "true")
  await expect(image.getByRole("row")).toHaveCount(3)
  await filter.press("Escape")
  await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(image).toHaveCount(0)
  await fold.click()
  await filter.fill("redis")
  await expect(page.getByRole("button", { name: /from the image/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Clear the environment filter" }).click()
  await expect(image.getByRole("row")).toHaveCount(6)
})

for (const width of [1280, 390]) {
  test(`a reveal puts the value in the mask's place without moving a row at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${N8N}?tab=env`)

    const own = page.getByRole("table", { name: "Set for this container" })
    const row = (name: string) => own.locator("[data-slot=env-row]", { hasText: name })
    const secret = row("DB_POSTGRESDB_PASSWORD")
    const plain = row("DB_POSTGRESDB_USER")
    const next = row("N8N_ENCRYPTION_KEY")
    await expect(secret).toBeVisible()
    await expect(plain.locator("td").first()).toHaveCSS("padding-left", "16px")
    await expect(plain.locator("td").last()).toHaveCSS("padding-right", "16px")
    const before = {
      secret: await secret.boundingBox(),
      plain: await plain.boundingBox(),
      next: await next.boundingBox(),
    }
    expect(before.secret!.height).toBe(before.plain!.height)

    await page.getByRole("button", { name: "Reveal DB_POSTGRESDB_PASSWORD" }).click()
    await expect(secret).toContainText("correct-horse-battery")
    const after = { secret: await secret.boundingBox(), next: await next.boundingBox() }
    expect(after.secret!.height).toBe(before.secret!.height)
    expect(after.next!.y).toBe(before.next!.y)
    expect(await noSidewaysScroll(page)).toBe(true)
  })
}

test("a masked value never answers the filter, and the copy keeps its mask", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=env`)

  const filter = page.getByRole("textbox", { name: "Filter the environment" })
  await filter.fill("correct-horse")
  await expect(page.getByText("Nothing in the environment matches.")).toBeVisible()
  await filter.fill("")

  await page.getByRole("button", { name: "Copy as .env" }).click()
  const masked = await page.evaluate(() => navigator.clipboard.readText())
  expect(masked).toContain("N8N_HOST=automations.example.test\n")
  expect(masked).toMatch(/^DB_POSTGRESDB_PASSWORD=•+$/m)
  expect(masked).not.toContain("correct-horse")
  // The image's defaults are not what was given, and are not in the file.
  expect(masked).not.toContain("NODE_VERSION")

  // Revealed, it is on screen already: it is searched, and copied as it is.
  await page.getByRole("button", { name: "Reveal DB_POSTGRESDB_PASSWORD" }).click()
  await filter.fill("correct-horse")
  const own = page.getByRole("table", { name: "Set for this container" })
  await expect(own.getByRole("row")).toHaveCount(1)
  await filter.fill("")
  await page.getByRole("button", { name: "Copy as .env" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("DB_POSTGRESDB_PASSWORD=correct-horse-battery\n")
})

test("Edit goes where the variables are set: the compose file, or Configuration", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=env`)
  await expect(page.getByRole("link", { name: /Edit in automations/ })).toHaveAttribute(
    "href",
    "/docker/stacks/automations?tab=compose",
  )

  await page.goto(`/docker/containers/${STANDALONE}?tab=env`)
  await page.getByRole("button", { name: "Edit in Configuration" }).click()
  await expect(page.locator("[data-slot=page-view-picker]")).toContainText("Configuration")
})

test("a URL's password is a credential whatever the variable is called, and stays out of the copy", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockContainerPage(page, {
    standaloneEnv: [
      "CACHE_URL=redis://:url-pass@cache:6379/0",
      "GREETING=hello world",
      "PRICE=costs $5",
    ],
  })
  await page.goto(`/docker/containers/${STANDALONE}?tab=env`)
  const own = page.getByRole("table", { name: "Set for this container" })
  await expect(own.getByRole("row")).toHaveCount(3)
  await expect(own).not.toContainText("url-pass")
  await expect(page.getByRole("button", { name: "Reveal CACHE_URL" })).toBeVisible()
  await page.getByRole("button", { name: "Copy as .env" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("CACHE_URL=••••••••••\nGREETING='hello world'\nPRICE='costs $5'\n")
  await page.getByRole("button", { name: "Reveal CACHE_URL" }).click()
  await expect(own).toContainText("redis://:url-pass@cache:6379/0")
})

test("an empty environment keeps its head and its way to change it", async ({ page }) => {
  await mockContainerPage(page, { standaloneEnv: [] })
  await page.goto(`/docker/containers/${STANDALONE}?tab=env`)
  await expect(page.getByRole("heading", { name: /Environment/ })).toBeVisible()
  await expect(page.getByText("No environment variables.")).toBeVisible()
  await expect(page.getByRole("button", { name: "What is Environment variables?" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit in Configuration" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Copy as .env" })).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: "Filter the environment" })).toHaveCount(0)
})

test("below an administrator the environment offers no Edit, and a withheld value nothing to reveal", async ({
  page,
}) => {
  await mockContainerPage(page, {
    readonly: true,
    standaloneEnv: ["API_TOKEN=••• hidden", "CACHE_URL=••• hidden", "HOME=/data"],
  })
  await page.goto(`/docker/containers/${STANDALONE}?tab=env`)
  const own = page.getByRole("table", { name: "Set for this container" })
  await expect(own.getByRole("row")).toHaveCount(3)
  await expect(own.getByRole("row").filter({ hasText: "CACHE_URL" })).toContainText("hidden")
  await expect(page.getByRole("button", { name: /^Reveal / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Copy (API_TOKEN|CACHE_URL)/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Edit in Configuration" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: /^Edit in/ })).toHaveCount(0)
})

test("usage says each limit beside the reading it limits, and Limits changes them", async ({
  page,
}) => {
  await mockContainerPage(page)
  const sent: unknown[] = []
  await page.route(`**/api/v1/docker/containers/${N8N}/resources`, async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ warnings: [] }),
    })
  })
  await page.goto(`/docker/containers/${N8N}?tab=usage`)

  const readings = page.getByTestId("usage-readings")
  const line = (name: string) => readings.locator("[data-slot=reading-line]", { hasText: name })
  await expect(line("Memory")).toContainText(/of 2\.0 GB allowed/)
  await expect(line("Processor")).toContainText(/of 2 cores allowed/)
  await expect(line("Processes")).toContainText("23 of 512 allowed")
  await expect(page.getByTestId("container-usage").locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByTestId("no-memory-limit")).toHaveCount(0)

  // Two interfaces, so each has its row.
  await expect(page.getByRole("table", { name: "Interfaces" }).getByRole("row")).toHaveCount(3)

  await page.getByRole("button", { name: "Change limits" }).click()
  const dialog = page.getByRole("dialog", { name: "Limits" })
  await expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled()
  await dialog.getByRole("textbox", { name: /Memory in MiB/ }).fill("1024")
  await expect(dialog.getByRole("link", { name: "Set it in compose" })).toHaveAttribute(
    "href",
    "/docker/stacks/automations?tab=compose&remedy=nomemorylimit",
  )
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(dialog).toHaveCount(0)
  expect(sent).toEqual([{ memoryMb: 1024 }])
})

test("a container killed for memory with no limit says so once, with the fix", async ({ page }) => {
  await mockContainerPage(page, { killed: true })
  await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)

  const readings = page.getByTestId("usage-readings")
  await expect(readings.locator("[data-slot=reading-line]", { hasText: "Exits" })).toContainText(
    "Killed for memory once",
  )
  await expect(readings).toContainText("3 at last sample")
  await expect(readings).not.toContainText("3 running")
  const notice = page.getByTestId("no-memory-limit")
  await expect(notice).toContainText("No memory limit")
  // Standalone: the fix is this container's own limits.
  await notice.getByRole("button", { name: "Set one" }).click()
  await expect(page.getByRole("dialog", { name: "Limits" })).toBeVisible()
})

test("the missing limit's fix is offered only to a reader who may set one", async ({ page }) => {
  const notice = page.getByTestId("no-memory-limit")
  // A compose service: the limit lives in its file.
  await mockContainerPage(page, { killed: true, killedIn: "monitoring" })
  await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)
  await expect(notice.getByRole("link", { name: "Set one in compose" })).toHaveAttribute(
    "href",
    "/docker/stacks/monitoring?tab=compose&remedy=nomemorylimit",
  )

  // Below an administrator the compose file is not theirs to edit: the fix
  // is the limit set in place, whose dialog says the next deploy resets it.
  await mockContainerPage(page, { killed: true, killedIn: "monitoring", limited: true })
  await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)
  await expect(notice.getByRole("link")).toHaveCount(0)
  await notice.getByRole("button", { name: "Set one" }).click()
  const dialog = page.getByRole("dialog", { name: "Limits" })
  await expect(dialog).toContainText("The next deploy of monitoring resets it.")
  await expect(dialog.getByRole("link", { name: "Set it in compose" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()

  // A read-only reader is told, with nothing to press, compose or not.
  for (const killedIn of ["monitoring", undefined]) {
    await mockContainerPage(page, { killed: true, killedIn, readonly: true })
    await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)
    await expect(notice).toContainText("No memory limit")
    await expect(notice.getByRole("link")).toHaveCount(0)
    await expect(notice.getByRole("button")).toHaveCount(0)
  }
})

test("a stopped container's usage holds the running shape and says it once", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=usage`)
  const lines = page.getByTestId("usage-readings").locator("[data-slot=reading-line]")
  await expect(lines).toHaveCount(4)
  const running = await lines.first().boundingBox()

  await mockContainerPage(page, { killed: true })
  await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)
  await expect(lines).toHaveCount(4)
  await expect(page.getByRole("heading", { name: "Utilisation", exact: true })).toBeVisible()
  const stopped = await lines.first().boundingBox()
  expect(stopped!.height).toBe(running!.height)
  await expect(
    page.getByTestId("container-usage").getByText("Not running", { exact: true }),
  ).toHaveCount(1)
})

for (const tab of ["usage", "env"]) {
  test(`the ${tab} tab does not scroll sideways at 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${N8N}?tab=${tab}`)
    await expect(
      page.getByTestId(tab === "usage" ? "usage-readings" : "container-env"),
    ).toBeVisible()
    expect(await noSidewaysScroll(page)).toBe(true)
  })
}

test("both tabs pass axe with nothing serious", async ({ page }) => {
  await mockContainerPage(page)
  for (const [tab, scope] of [
    ["usage", "usage-readings"],
    ["env", "container-env"],
  ]) {
    await page.goto(`/docker/containers/${N8N}?tab=${tab}`)
    await expect(page.getByTestId(scope)).toBeVisible()
    if (tab === "env") await page.getByRole("button", { name: /from the image/ }).click()
    const root = tab === "usage" ? "container-usage" : "container-env"
    const result = await new AxeBuilder({ page }).include(`[data-testid=${root}]`).analyze()
    const serious = result.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map(
        (violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(" | ")}`,
      )
    expect(serious, tab).toEqual([])
  }
})
