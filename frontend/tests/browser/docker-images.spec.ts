import { expect, test, type Page, type Route } from "@playwright/test"
import { IMAGES, UPDATES, mockImages } from "./docker-images-fixture"
import { risen } from "./risen"

/**
 * /docker/images after its overhaul: the engine's identity line, a band of
 * what Docker holds on disk beside what the registries say, and the images as
 * one framed table whose rows open the image's page (`docker-image-page.spec.ts`).
 * The fixture is a self-hosting server with fourteen images, two of them
 * behind their registry.
 */

const body = (page: Page) => page.locator("[data-slot=table-body] tr")
const row = (page: Page, name: RegExp) => page.getByRole("row", { name })

test("the page opens on the engine, what it holds and what the registries say", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  // The line a project opens on: the verdict beside the name, one command,
  // the rest behind the menu. No row of figures opens the page.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity.getByText("29.8.0")).toBeVisible()
  await expect(identity.getByText("14 images")).toBeVisible()
  await expect(identity.getByText("2 updates available")).toBeVisible()
  await expect(identity.getByRole("button", { name: "Pull image" })).toBeVisible()
  await expect(page.locator('[data-slot="stat-grid"]')).toHaveCount(0)

  const disk = page.getByRole("region", { name: "Docker on disk" })
  await expect(disk.getByRole("img", { name: /^On disk: Images/ })).toBeVisible()
  await disk.getByRole("button", { name: "Empty the build cache" }).hover()
  await expect(disk.locator("[data-slot=bar-reading-line]")).toContainText("48 entries · 0 in use")
  const registry = page.getByRole("region", { name: "What the registries say" })
  const answer = registry.locator("[data-slot=bar-reading-line]")
  await registry.getByRole("button", { name: /update available/ }).hover()
  await expect(answer).toContainText("Update available")
  await expect(answer).toContainText("2")
  await registry.getByRole("button", { name: /pinned by digest/ }).hover()
  await expect(answer).toContainText("Pinned by digest")
  await expect(answer).toContainText("1")
  // Each answer's mark in the strip is its dot, its count and, where the band
  // has the room, its word (PGH-20), in the band's order.
  const marks = registry.locator("[data-slot=reading-strip] button")
  await expect(marks).toHaveText([
    "2 update",
    "4 current",
    "1 pinned",
    "1 built here",
    "1 unchecked",
    "3 unused",
  ])
  for (const mark of await marks.all()) {
    await expect(mark.locator("span.rounded-full")).toHaveCount(1)
  }
  await expect(marks.first().locator("span.rounded-full")).toHaveCSS(
    "background-color",
    await page.evaluate(() => {
      const probe = document.createElement("span")
      probe.style.background = "var(--warning)"
      document.body.append(probe)
      const colour = getComputedStyle(probe).backgroundColor
      probe.remove()
      return colour
    }),
  )

  for (const name of ["Image", "Containers", "Registry", "Created", "Size"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  await expect(body(page)).toHaveCount(IMAGES.length)
  // Largest first: the 1.1 GB workflow engine leads.
  await expect(body(page).first()).toContainText("n8nio/n8n")

  const nginx = row(page, /nginx:1\.27-alpine/)
  await expect(nginx.getByRole("link", { name: "web" })).toHaveAttribute(
    "href",
    "/docker/containers/1111111111111111",
  )
  await expect(nginx.getByRole("link", { name: "docs" })).toBeVisible()
  await expect(nginx.getByText("update available")).toBeVisible()
  await expect(nginx.locator("img")).toHaveAttribute("src", "/logos/nginx.svg")
  // Size is a figure at the column's edge: no bar grows from row to row.
  await expect(nginx.getByRole("cell", { name: "48.0 MB", exact: true })).toBeVisible()
  await expect(page.locator("[data-slot=table-body] .bg-meter-track")).toHaveCount(0)
})

test("a registry answer, the verdict and the use chips each narrow the table", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await page.getByRole("button", { name: "Only images that are update available" }).click()
  await expect(body(page)).toHaveCount(2)
  await expect(body(page).nth(0)).toContainText("prom/prometheus")
  await expect(body(page).nth(1)).toContainText("nginx")
  await page.getByRole("button", { name: "Clear registry filter" }).click()
  await expect(body(page)).toHaveCount(IMAGES.length)

  await page.getByRole("button", { name: "Only the 2 images with an update" }).click()
  await expect(body(page)).toHaveCount(2)
  await page.getByRole("button", { name: "Clear registry filter" }).click()

  await page.getByRole("button", { name: /^Not in use/ }).click()
  await expect(body(page)).toHaveCount(3)
  await page.getByRole("button", { name: /^Untagged/ }).click()
  await expect(body(page)).toHaveCount(2)
  await expect(body(page).first()).toContainText("untagged")

  await page.getByRole("button", { name: /^All/ }).click()
  await page.getByRole("button", { name: "Order: Largest first" }).click()
  await expect(body(page).first()).toContainText("acme/api")
})

test("a row's name is the way to the image's page, and the way back finds the table", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  const key = "a1".repeat(32)
  const name = row(page, /nginx:1\.27-alpine/).getByRole("link", {
    name: "nginx:1.27-alpine",
    exact: true,
  })
  await expect(name).toHaveAttribute("href", `/docker/images/${key}`)
  await name.click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${key}$`))
  await expect(
    page.locator("[data-slot=image-identity]").getByText("nginx:1.27-alpine"),
  ).toBeVisible()
  // Nothing opens over the table any more.
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.goBack()
  await expect(body(page)).toHaveCount(IMAGES.length)

  // Enter on a row opens it too; an untagged layer is reached by its id.
  await row(page, /untagged cdcdcdcdcdcd/).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/docker/images/${"cd".repeat(32)}$`))
})

test("Build is behind the menu beside the one command", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await page.getByRole("button", { name: "More image actions" }).click()
  await page.getByRole("menuitem", { name: "Build image…" }).click()
  await expect(page.getByRole("dialog", { name: "Build an image" })).toBeVisible()
})

for (const width of [1280, 390]) {
  test(`every row is one height at ${width}px, whatever the image has`, async ({ page }) => {
    await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/images")
    await expect(body(page)).toHaveCount(IMAGES.length)
    await risen(page)
    // In use and not, checked and not, built here, untagged, with a second tag.
    const boxes = await body(page).evaluateAll((rows) =>
      rows.map((r) => {
        const box = r.getBoundingClientRect()
        return { top: box.top, height: box.height }
      }),
    )
    // The last row draws no rule under it, so it is the one a hairline shorter.
    const ruled = boxes.slice(0, -1)
    expect(new Set(ruled.map((b) => b.height.toFixed(2))).size).toBe(1)
    boxes.slice(1).forEach((box, i) => {
      expect(Math.abs(box.top - (boxes[i].top + boxes[i].height))).toBeLessThan(0.1)
    })
  })
}

test("a pull draws its layers and does not start again once it ends", async ({ page }) => {
  const mocks = await mockImages(page, { pull: "finish" })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await page.getByRole("button", { name: "Pull image" }).first().click()
  const dialog = page.getByRole("dialog", { name: "Pull an image" })
  await dialog.getByRole("textbox", { name: "Image reference" }).fill("valkey/valkey:8")
  await dialog.getByRole("button", { name: "Pull", exact: true }).click()

  const progress = dialog.getByRole("region", { name: "Pull progress" })
  await expect(progress.getByText("already here")).toBeVisible()
  await expect(progress.getByText("6.29MB / 31.4MB")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible()

  // The server closed the socket when the pull ended. A socket left enabled
  // reconnected a second later, and every reconnection was another pull.
  await page.waitForTimeout(2500)
  expect(mocks.pulls).toBe(1)
  await dialog.getByRole("button", { name: "Done" }).click()
  // The pulled image has arrived in the table.
  await expect(row(page, /valkey\/valkey:8/)).toBeVisible()
  await page.waitForTimeout(1500)
  expect(mocks.pulls).toBe(1)
})

test("each disk line reclaims only its own kind", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  const disk = page.getByRole("region", { name: "Docker on disk" })

  // Images lead the line at rest, and its Reclaim is the only one drawn.
  await disk.getByRole("button", { name: "Reclaim", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Remove unused images" })
    .getByRole("button", { name: "Remove" })
    .click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/images/prune?all=true")

  await disk.getByRole("button", { name: "Empty the build cache" }).hover()
  await disk.getByRole("button", { name: "Reclaim", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Empty the build cache" })
    .getByRole("button", { name: "Empty it" })
    .click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/build-cache/prune")

  // Neither line ran the sweep, which also removes stopped containers.
  expect(mocks.calls.some((c) => c.startsWith("POST /docker/prune"))).toBe(false)
})

test("a kind's mark reaches its reclaim from the keyboard", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  const disk = page.getByRole("region", { name: "Docker on disk" })

  const mark = disk.getByRole("button", { name: "Empty the build cache" })
  await mark.focus()
  await expect(disk.locator("[data-slot=bar-reading-line]")).toContainText("Build cache")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog", { name: "Empty the build cache" })).toBeVisible()
})

test("the band is there before the images land, and does not move when they do", async ({
  page,
}) => {
  await mockImages(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const hold = async (route: Route) => {
    await held
    return route.fallback()
  }
  await page.route("**/api/v1/docker/images/", hold)
  await page.route("**/api/v1/docker/disk-usage", hold)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  const band = page.locator("[data-slot=image-band]")
  const blocks = band.locator("[data-slot=bar-reading]")
  await expect(blocks).toHaveCount(2)
  await expect(band.getByRole("region", { name: "Docker on disk" })).toContainText(
    "Reading what Docker holds…",
  )
  await expect(band.getByRole("region", { name: "What the registries say" })).toContainText(
    "Reading the images…",
  )
  const heights = await blocks.evaluateAll((all) =>
    all.map((block) => block.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)
  await risen(page)
  const before = await band.boundingBox()

  release()
  await expect(body(page)).toHaveCount(IMAGES.length)
  await expect(band.getByRole("img", { name: /^On disk: Images/ })).toBeVisible()
  await risen(page)
  expect(await band.boundingBox()).toEqual(before)
})

test("an image nobody runs can be removed, and any image can be tagged", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await expect(row(page, /postgres:16/).getByRole("button", { name: "Remove" })).toBeDisabled()
  await row(page, /mongo:7/)
    .getByRole("button", { name: "Remove" })
    .click()
  await page
    .getByRole("dialog", { name: "Delete image" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect.poll(() => mocks.calls.join("\n")).toContain("DELETE /docker/images/sha256%3Afafa")
  await expect(row(page, /mongo:7/)).toHaveCount(0)

  await row(page, /nginx:1\.27-alpine/)
    .getByRole("button", { name: "More actions for nginx:1.27-alpine" })
    .click()
  await page.getByRole("menuitem", { name: "Tag…" }).click()
  const dialog = page.getByRole("dialog", { name: "Tag nginx:1.27-alpine" })
  await expect(dialog.getByRole("textbox", { name: "New tag" })).toHaveValue(
    "nginx:1.27-alpine-previous",
  )
  await dialog.getByRole("button", { name: "Tag", exact: true }).click()
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain('/tag {"tag":"nginx:1.27-alpine-previous"}')
})

test("a press inside a row's menu, or the dialog it opened, does not open the row", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  // Both are portalled out of the row, but React hands their presses up through it.
  await row(page, /nginx:1\.27-alpine/)
    .getByRole("button", { name: "More actions for nginx:1.27-alpine" })
    .click()
  const menu = page.getByRole("menu")
  await menu.click({ position: { x: 2, y: 2 } })
  await expect(page).toHaveURL(/\/docker\/images$/)
  await page.getByRole("menuitem", { name: "Tag…" }).click()
  const dialog = page.getByRole("dialog", { name: "Tag nginx:1.27-alpine" })
  await dialog.getByRole("heading", { name: "Tag nginx:1.27-alpine" }).click()
  await expect(page).toHaveURL(/\/docker\/images$/)
  await expect(dialog).toBeVisible()
})

test("a reader without control sees the readings and no verbs", async ({ page }) => {
  await mockImages(page, { capabilities: ["read"] })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await expect(body(page)).toHaveCount(IMAGES.length)
  await expect(page.getByRole("button", { name: "Pull image" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "More image actions" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Reclaim/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Prune untagged" })).toHaveCount(0)
})

test("on a phone the table keeps the name, its answers, the size and the menu", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/images")

  await expect(page.getByRole("columnheader")).toHaveCount(3)
  const nginx = row(page, /nginx:1\.27-alpine/)
  await expect(nginx.getByTitle("web, docs")).toHaveText("2")
  await expect(nginx.getByText("update available")).toBeVisible()
  await expect(
    nginx.getByRole("button", { name: "More actions for nginx:1.27-alpine" }),
  ).toBeVisible()
})

for (const width of [390, 768, 1024, 1280, 1720]) {
  test(`the images page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/images")
    await expect(body(page)).toHaveCount(IMAGES.length)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    // The table fits its frame: no row's verbs sit past an edge.
    const clipped = await page
      .locator("[data-slot=table-container]")
      .evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(clipped).toBeLessThanOrEqual(1)
  })
}

test("unknown registry checks never claim that every image is current", async ({ page }) => {
  await mockImages(page)
  await page.route("**/api/v1/docker/images/updates", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        Object.fromEntries(
          Object.keys(UPDATES).map((ref) => [
            ref,
            { ref, state: "unknown", checkedAt: new Date().toISOString() },
          ]),
        ),
      ),
    }),
  )
  await page.goto("/docker/images")
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("unverified")
  await expect(identity).not.toContainText("Tags in use are current")
})
