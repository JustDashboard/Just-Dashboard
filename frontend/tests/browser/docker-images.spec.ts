import { expect, test, type Page, type Route } from "@playwright/test"
import { CLEANUP, CONTAINERS, IMAGES, UPDATES, mockImages } from "./docker-images-fixture"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { changedElsewhere, changeRead, holdRead, nextRound, slowly } from "./instant-fixture"
import { risen } from "./risen"
import { expectInventoryFacts, expectInventoryFilters } from "./docker-inventory"
import { fadedText } from "./faded"

/**
 * /docker/images drawn as /docker/containers is: the engine's identity line,
 * then the list as the page, with no band over it and no frame round it, its
 * heading held to the top of the sheet, the registry's answer a column and a
 * menu, Reclaim on the list's own toolbar, and images chosen and pulled or
 * removed together. The fixture is a self-hosting server with fourteen
 * images, two of them behind their registry; an image's own page is
 * `docker-image-page.spec.ts`'s.
 */

const rows = (page: Page) => page.locator("[data-slot=image-list] [data-workspace-item]")
const row = (page: Page, name: string) =>
  page.locator(`[data-slot=image-list] [data-workspace-name="${name}"]`)
const bar = (page: Page) => page.getByRole("region", { name: "Chosen images" })
const reclaim = (page: Page) => page.locator("[data-slot=image-reclaim]")

/** A write in another tab withdraws both shared lists from an open removal. */
async function changeDocker(page: Page) {
  const images = page.waitForRequest("**/api/v1/docker/images/")
  const containers = page.waitForRequest("**/api/v1/docker/containers/")
  await changedElsewhere(page, "/docker/containers/worker/stop")
  await Promise.all([images, containers])
}

// Measured layout waits for the motion and for the fonts it is measured in.
const settled = async (page: Page) => {
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
}

test.describe("narrow image inventory", () => {
  test.use({ viewport: { width: 320, height: 760 }, hasTouch: true })
  test("the facts use the whole row and both filters are within reach", async ({ page }) => {
    await mockImages(page)
    await page.goto("/docker/images")
    const items = page.locator("[data-slot=image-list] [data-workspace-item]")
    await expect(items).toHaveCount(IMAGES.length)
    await expectInventoryFacts(items)
    await expectInventoryFilters(items, "All images", "Registry: every answer", "Untagged", 2)
  })

  test("the build switches have separate press targets when they wrap", async ({ page }) => {
    const mocks = await mockImages(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/docker/images")
    await page.getByRole("button", { name: "More image actions" }).tap()
    await page.getByRole("menuitem", { name: "Build image…" }).tap()
    const dialog = page.getByRole("dialog", { name: "Build an image" })
    const pull = dialog.getByRole("switch", { name: "Pull base images" })
    const cache = dialog.getByRole("switch", { name: "Ignore the cache" })
    await expectPressBoxes(dialog.getByRole("switch"))
    await expect(pull).toBeChecked()
    await expect(cache).not.toBeChecked()
    await cache.tap()
    await expect(cache).toBeChecked()
    await expect(pull).toBeChecked()
    await pull.press("Space")
    await expect(pull).not.toBeChecked()
    await expect(cache).toBeChecked()
    expect(mocks.calls).toEqual([])
  })

  test("asking about reclaim costs keeps the selected category intact", async ({ page }) => {
    await mockImages(page)
    await page.goto("/docker/images")
    await reclaim(page).tap()
    const dialog = page.getByRole("dialog", { name: "Reclaim space" })
    const cache = dialog.getByRole("checkbox", { name: /Build cache/ })
    const help = dialog.getByRole("button", { name: "What removing Build cache costs" })
    await cache.evaluate((node) => node.scrollIntoView({ block: "center" }))
    await expectPressBox(cache)
    await expectPressBox(help)
    await help.tap()
    await expect(page.locator('[data-slot="explain-content"]')).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(cache).toBeChecked()
    await page.addStyleTag({ content: "html {font-size:200% !important}" })
    const choices = dialog.getByRole("list", { name: "What can be reclaimed" })
    expect(await choices.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true)
  })
})

test("the page opens on the engine, and the list is the page", async ({ page }) => {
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

  // No band over the list, and no frame round it: the sheet is its frame.
  await expect(rows(page)).toHaveCount(IMAGES.length)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=image-band]")).toHaveCount(0)
  await expect(page.locator("[data-slot=panel][data-framed]")).toHaveCount(0)
  await expect(page.getByRole("table", { name: "Images" })).toBeVisible()
  for (const name of ["Image", "Containers", "Registry", "Created", "Size"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  // Largest first: the 1.1 GB workflow engine leads.
  await expect(rows(page).first()).toHaveAttribute("data-workspace-name", "n8nio/n8n:1.64.3")
  await expect(
    page.getByRole("columnheader", { name: "Size", exact: true }).locator("[data-sort-glyph]"),
  ).toBeVisible()

  const nginx = row(page, "nginx:1.27-alpine")
  await expect(nginx.getByRole("link", { name: "web" })).toHaveAttribute(
    "href",
    "/docker/containers/1111111111111111",
  )
  await expect(nginx.getByRole("link", { name: "docs" })).toBeVisible()
  await expect(nginx).toContainText("2 running")
  await expect(nginx).toContainText("Update available")
  await expect(nginx).toContainText("Docker Hub")
  await expect(nginx.locator("img")).toHaveAttribute("src", "/logos/nginx.svg")
  // Size is a figure at the column's edge: no bar grows from row to row.
  await expect(nginx.locator("[data-image-size]")).toHaveText(/^48\.0 MB/)
  await expect(page.locator("[data-slot=image-list] .bg-meter-track")).toHaveCount(0)

  // Built here says so where a registry's name would be, and why it was not asked on hover.
  const acme = row(page, "acme/api:dev")
  await expect(acme.locator("[data-image-registry]")).toContainText("Built here")
  await expect(acme.locator("[data-image-registry]")).toContainText("no registry")
  await expect(acme).toContainText("+1 tag")
})

test("the heading holds to the top of the sheet as the list scrolls", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 640 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(IMAGES.length)

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  const heading = page.getByRole("columnheader", { name: "Image", exact: true })
  const top = await sheet.evaluate((el) => el.getBoundingClientRect().top)
  const offset = async () => Math.round((await heading.boundingBox())!.y - top)
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(12)
  const under = await heading.evaluate((el) => {
    const head = el.closest("[role=row]")!.getBoundingClientRect()
    const y = head.bottom - 2
    const behind = [...document.querySelectorAll("[role=row][data-workspace-item]")].some((r) => {
      const box = r.getBoundingClientRect()
      return box.top < y && box.bottom > y
    })
    const drawn = document.elementFromPoint(head.left + head.width / 2, y)
    return { behind, onTop: el.closest("[role=rowgroup]")!.contains(drawn) }
  })
  expect(under).toEqual({ behind: true, onTop: true })
})

test("the use chips narrow the list, and a second press lets go", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(IMAGES.length)

  const filters = page.getByRole("group", { name: "Filters" })
  await filters.getByRole("button", { name: /^Not in use/ }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(page.getByText("3 of 14 shown")).toBeVisible()
  // A chip is a toggle: pressed again, it lets go.
  await filters.getByRole("button", { name: /^Not in use/ }).click()
  await expect(rows(page)).toHaveCount(IMAGES.length)
  await filters.getByRole("button", { name: /^Untagged/ }).click()
  await expect(rows(page)).toHaveCount(2)
  await expect(rows(page).first()).toContainText("untagged")
  await filters.getByRole("button", { name: "Clear every filter" }).click()
  await expect(rows(page)).toHaveCount(IMAGES.length)
})

test("the registry menu and the verdict narrow the list to an answer", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(IMAGES.length)
  const filters = page.getByRole("group", { name: "Filters" })

  // The registry's answers as a menu, each with its count.
  await filters.getByRole("button", { name: "Registry: every answer" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitemradio", { name: /Update available/ })).toContainText("2")
  await expect(menu.getByRole("menuitemradio", { name: /Pinned by digest/ })).toContainText("1")
  await menu.getByRole("menuitemradio", { name: /Update available/ }).click()
  await expect(rows(page)).toHaveCount(2)
  await expect(filters.getByRole("button", { name: "Registry: Update available" })).toBeVisible()
  await expect(rows(page).nth(0)).toHaveAttribute("data-workspace-name", "prom/prometheus:latest")
  await expect(rows(page).nth(1)).toHaveAttribute("data-workspace-name", "nginx:1.27-alpine")
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(IMAGES.length)

  // The verdict narrows to the same answer, whatever chip was on.
  await filters.getByRole("button", { name: /^Not in use/ }).click()
  await page.getByRole("button", { name: "2 updates available, only those images" }).click()
  await expect(rows(page)).toHaveCount(2)
  await expect(filters.getByRole("button", { name: /^Not in use/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  )
})

test("with no image in use there is no registry answer, and no menu of them", async ({ page }) => {
  // Nothing runs them, and no registry was asked about them from an image's page.
  const idle = IMAGES.filter(
    (image) =>
      image.containers === 0 &&
      !CONTAINERS.some((c) => c.imageId === image.id) &&
      !image.repoTags.some((tag) => tag in UPDATES),
  )
  await mockImages(page, { images: idle })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(idle.length)
  const chips = page.getByRole("group", { name: "Filters" })
  await expect(chips.getByRole("button", { name: /^Not in use/ })).toBeVisible()
  await expect(chips.getByRole("button", { name: /^Registry/ })).toHaveCount(0)
})

test("the Registry menu stands while the registries' answers are read", async ({ page }) => {
  await mockImages(page)
  // The answers land after the list. Until they do, an image in use reads as
  // Not checked or Built here, answers of their own, so the menu stands while
  // they are read and does not move as they land.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/images/updates*", async (route) => {
    await held
    return route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  const menu = page
    .getByRole("group", { name: "Filters" })
    .getByRole("button", { name: /^Registry/ })
  await expect(rows(page)).toHaveCount(IMAGES.length)
  await settled(page)
  await expect(menu).toBeVisible()
  const before = await menu.boundingBox()
  const answered = page.waitForResponse((response) =>
    response.url().includes("/api/v1/docker/images/updates"),
  )
  release()
  await answered
  await settled(page)
  await expect(menu).toBeVisible()
  expect(await menu.boundingBox()).toEqual(before)
})

test("with every image in use, only the In use chip is drawn", async ({ page }) => {
  const busy = IMAGES.filter(
    (image) => image.containers > 0 || CONTAINERS.some((c) => c.imageId === image.id),
  )
  await mockImages(page, { images: busy })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(busy.length)
  const chips = page.getByRole("group", { name: "Filters" })
  await expect(chips.getByRole("button", { name: /^In use/ })).toContainText(String(busy.length))
  // As the Containers page draws Running always and the rest while there is one.
  await expect(chips.getByRole("button", { name: /^Not in use/ })).toHaveCount(0)
  await expect(chips.getByRole("button", { name: /^Untagged/ })).toHaveCount(0)
})

test("a heading sorts the list, and a second press turns it round", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(rows(page)).toHaveCount(IMAGES.length)

  const created = page.getByRole("columnheader", { name: "Created", exact: true })
  await created.getByRole("button").click()
  await expect(created).toHaveAttribute("aria-sort", "descending")
  await expect(rows(page).first()).toHaveAttribute("data-workspace-name", "acme/api:dev")
  await created.getByRole("button").click()
  await expect(created).toHaveAttribute("aria-sort", "ascending")
  await expect(rows(page).first()).toHaveAttribute("data-workspace-name", "postgres:15")

  // By the registry's answer, what wants doing first leads.
  await page
    .getByRole("columnheader", { name: "Registry", exact: true })
    .getByRole("button")
    .click()
  await expect(rows(page).first()).toHaveAttribute("data-workspace-name", "prom/prometheus:latest")

  // The order is remembered, and the rail beside an image says it.
  await page.reload()
  await expect(rows(page).first()).toHaveAttribute("data-workspace-name", "prom/prometheus:latest")
  const size = page.getByRole("columnheader", { name: "Size", exact: true })
  await size.getByRole("button").click()
  await expect(size).toHaveAttribute("aria-sort", "descending")
  await size.getByRole("button").click()
  await expect(size).toHaveAttribute("aria-sort", "ascending")
})

test("a row's name is the way to the image's page, and the way back finds the list", async ({
  page,
}) => {
  // Three trips to an image's page and two back, each a page of its own.
  test.setTimeout(60_000)
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  const key = "a1".repeat(32)
  const name = row(page, "nginx:1.27-alpine").getByRole("link", {
    name: "nginx:1.27-alpine",
    exact: true,
  })
  await expect(name).toHaveAttribute("href", `/docker/images/${key}`)
  await name.click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${key}$`))
  await expect(
    page.locator("[data-slot=image-identity]").getByText("nginx:1.27-alpine"),
  ).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.goBack()
  await expect(rows(page)).toHaveCount(IMAGES.length)

  // A press on the row's surface opens it too.
  await row(page, "mongo:7").locator("[data-image-size]").click()
  await expect(page).toHaveURL(new RegExp(`/docker/images/${"fa".repeat(32)}$`))
  await page.goBack()

  // Enter on an untagged layer's name reaches it by its id.
  await page.getByRole("link", { name: "untagged cdcdcdcdcdcd" }).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/docker/images/${"cd".repeat(32)}$`))
})

test("Build is behind the menu beside the one command", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await page.getByRole("button", { name: "More image actions" }).click()
  await page.getByRole("menuitem", { name: "Build image…" }).click()
  const dialog = page.getByRole("dialog", { name: "Build an image" })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel("Directory", { exact: true })).toBeFocused()
  await expectPressBoxes(dialog.getByRole("switch"), 24)
  await dialog.getByLabel("Directory", { exact: true }).fill("/srv/app")
  const result = dialog.getByLabel("Name the result")
  await result.fill("invalid tag")
  await expect(result).toHaveAccessibleDescription(/repository and optional tag/)
  await expect(dialog.getByRole("button", { name: "Build", exact: true })).toBeDisabled()
  await result.fill("registry.local:5000/app:v2")
  await expect(dialog.getByRole("button", { name: "Build", exact: true })).toBeEnabled()
  await dialog
    .locator("[data-overlay-footer]")
    .getByRole("button", { name: "Close", exact: true })
    .click()
  await expect(dialog).toBeHidden()
})

for (const width of [1440, 1280, 820, 390]) {
  test(`every row is one height at ${width}px, whatever the image has`, async ({ page }) => {
    await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/images")
    await expect(rows(page)).toHaveCount(IMAGES.length)
    await settled(page)
    // In use and not, checked and not, built here, untagged, with a second tag.
    const boxes = await rows(page).evaluateAll((all) =>
      all.map((r) => {
        const box = r.getBoundingClientRect()
        return { top: box.top, height: box.height }
      }),
    )
    expect(new Set(boxes.map((b) => b.height.toFixed(2))).size).toBe(1)
    boxes.slice(1).forEach((box, i) => {
      expect(Math.abs(box.top - (boxes[i].top + boxes[i].height))).toBeLessThan(0.1)
    })
  })
}

for (const width of [1440, 820, 390]) {
  test(`the list waits in rows of its own height, and the toolbar holds still as it lands at ${width}px`, async ({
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
    await page.route("**/api/v1/docker/cleanup/preview", hold)
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/docker/images")

    const ghosts = page.locator("[data-slot=image-ghosts] > *")
    await expect(ghosts.first()).toBeVisible()
    await expect(reclaim(page)).toBeDisabled()
    await settled(page)
    const toolbar = page.locator("[data-slot=list-toolbar]")
    const before = await toolbar.boundingBox()
    const ghost = await ghosts.first().boundingBox()

    release()
    await expect(rows(page)).toHaveCount(IMAGES.length)
    await expect(reclaim(page)).toHaveText(/Reclaim 3\.2 GB/)
    await settled(page)
    expect(await toolbar.boundingBox()).toEqual(before)
    const first = await rows(page).first().boundingBox()
    expect(Math.abs(first!.height - ghost!.height)).toBeLessThan(0.5)
    expect(Math.abs(first!.y - ghost!.y)).toBeLessThan(0.5)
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
  // Fixed wait for a non-event: the closed socket does not reconnect into a second pull.
  await page.waitForTimeout(2500)
  expect(mocks.pulls).toBe(1)
  await dialog.getByRole("button", { name: "Done" }).click()
  // The pulled image has arrived in the list.
  await expect(row(page, "valkey/valkey:8")).toBeVisible()
  // Fixed wait for a non-event: the list arriving starts no second pull.
  await page.waitForTimeout(1500)
  expect(mocks.pulls).toBe(1)
})

test("a kind with nothing to reclaim steps back in ink, and only its box is off", async ({
  page,
}) => {
  await mockImages(page)
  const categories = CLEANUP.categories.map((kind) =>
    kind.key === "containers" ? { ...kind, items: 0, reclaimable: 0, examples: [] } : kind,
  )
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    route.fulfill({ json: { ...CLEANUP, categories } }),
  )
  await page.goto("/docker/images")
  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  const empty = dialog.getByRole("listitem").filter({ hasText: "Stopped containers" })
  await expect(empty).toContainText("0 items")
  await expect(empty.getByRole("checkbox")).toBeDisabled()
  expect(await fadedText(page)).toEqual([])
})

test("Reclaim names what it gives back, and removes only what was chosen", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  // Every unused image and the build cache, as the one Reclaim always took.
  await expect(reclaim(page)).toHaveText(/^Reclaim 3\.2 GB$/)
  // The rows it would give back say so under their size; one in use does not.
  await expect(row(page, "mongo:7").locator("[data-image-size]")).toContainText("reclaimable")
  await expect(row(page, "nginx:1.27-alpine").locator("[data-image-size]")).not.toContainText(
    "reclaimable",
  )

  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  const kinds = dialog.getByRole("list", { name: "What can be reclaimed" }).getByRole("listitem")
  await expect(kinds).toHaveText([
    /Images no container is using/,
    /Untagged images/,
    /Build cache/,
    /Stopped containers/,
  ])
  // Volumes are the data: not offered here, and said where they are.
  await expect(dialog).not.toContainText("Volumes attached to nothing")
  await expect(dialog.getByRole("link", { name: "Volumes" })).toHaveAttribute(
    "href",
    "/docker/volumes",
  )
  await expect(dialog.getByRole("checkbox", { name: /Stopped containers/ })).not.toBeChecked()
  // Taking the build cache out changes what the press says it gives back.
  await dialog.getByRole("checkbox", { name: /Build cache/ }).click()
  const go = dialog.getByRole("button", { name: /^Reclaim/ })
  await expect(go).toHaveText("Reclaim 1.3 GB")
  await go.click()
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain('POST /docker/cleanup {"categories":["unused-images","dangling-images"]}')
  await expect(dialog).toBeHidden()
  await expect(page.getByText("Reclaimed 1.3 GB")).toBeVisible()
  // Nothing ran the sweep, which also removes networks.
  expect(mocks.calls.some((c) => c.startsWith("POST /docker/prune"))).toBe(false)
})

test("Reclaim says what a choice takes with it, read from what is there now", async ({ page }) => {
  const mocks = await mockImages(page)
  let previews = 0
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/docker/cleanup/preview")) previews++
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await expect(reclaim(page)).toHaveText(/^Reclaim 3\.2 GB$/)

  // The choice is of what is there now, not of what the last poll found.
  const read = previews
  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  await expect.poll(() => previews).toBeGreaterThan(read)

  // The unused images' prune takes the untagged with it: chosen, and not left out alone.
  const unused = dialog.getByRole("checkbox", { name: /Images no container is using/ })
  const untagged = dialog.getByRole("checkbox", { name: /Untagged images/ })
  await expect(untagged).toBeChecked()
  await expect(untagged).toBeDisabled()
  await expect(dialog.getByText("with the unused", { exact: true })).toBeVisible()
  await unused.click()
  await expect(untagged).toBeEnabled()
  await untagged.click()
  await expect(untagged).not.toBeChecked()
  // Chosen again, the unused images take the untagged again, and the figure counts them.
  await unused.click()
  await expect(untagged).toBeChecked()
  const go = dialog.getByRole("button", { name: /^Reclaim/ })
  await expect(go).toHaveText("Reclaim 3.2 GB")

  // The containers go first, so the images they were made from go with the unused: said in
  // the row, so the centred dialog's boxes hold still under the pointer that ticked one.
  const note = dialog.getByText("and their images", { exact: true })
  await expect(note).toHaveCount(0)
  const before = await dialog.boundingBox()
  await dialog.getByRole("checkbox", { name: /Stopped containers/ }).click()
  await expect(note).toBeVisible()
  expect(await dialog.boundingBox()).toEqual(before)
  await unused.click()
  await expect(note).toHaveCount(0)
  expect(await dialog.boundingBox()).toEqual(before)
  await go.click()
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain('POST /docker/cleanup {"categories":["build-cache","containers"]}')
})

for (const width of [1440, 820, 430, 390, 360, 320]) {
  test(`Reclaim names each kind whole at ${width}px`, async ({ page }) => {
    const mocks = await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/images")
    await reclaim(page).click()
    const dialog = page.getByRole("dialog", { name: "Reclaim space" })
    const names = dialog.locator("label[for^='cleanup-'] > span:first-child")
    await expect(names).toHaveCount(4)
    expect(mocks.calls.some((call) => call.startsWith("POST /docker/cleanup"))).toBe(false)
    // The first category is already selected. Its whole name is part of the decision.
    const cut = await names.evaluateAll((all) =>
      all.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent),
    )
    expect(cut).toEqual([])
    const unused = dialog.locator("label[for='cleanup-unused-images'] > span:first-child")
    expect((await unused.boundingBox())!.width).toBeGreaterThanOrEqual(120)
    // Keep the exact count alongside the amount, including on a phone.
    // The reason the untagged cannot be cleared is a tap away under its `?`.
    const drawn = async (text: string) =>
      (await dialog.getByText(text, { exact: true }).boundingBox())!.width > 1
    expect(await drawn("48 items")).toBe(true)
    expect(await drawn("with the unused")).toBe(width >= 640)
    // Where the words are drawn they are read whole: the dialog is one width at every window,
    // and "with the unused images" was cut there.
    if (width >= 640) {
      const words = dialog.getByText("with the unused", { exact: true })
      expect(await words.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await dialog.getByRole("button", { name: "What removing Untagged images costs" }).click()
    await expect(page.getByText("Removing the unused images removes these too.")).toBeVisible()
  })
}

test("an image nobody runs can be removed, and any image can be tagged", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await expect(
    row(page, "postgres:16").getByRole("button", { name: "Remove", exact: true }),
  ).toBeDisabled()
  await row(page, "mongo:7").getByRole("button", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Delete image" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect.poll(() => mocks.calls.join("\n")).toContain("DELETE /docker/images/sha256%3Afafa")
  await expect(row(page, "mongo:7")).toHaveCount(0)

  await row(page, "nginx:1.27-alpine")
    .getByRole("button", { name: "More actions for nginx:1.27-alpine" })
    .click()
  await page.getByRole("menuitem", { name: "Tag…" }).click()
  const dialog = page.getByRole("dialog", { name: "Tag nginx:1.27-alpine" })
  const field = dialog.getByRole("textbox", { name: "New tag" })
  const submit = dialog.getByRole("button", { name: "Tag", exact: true })
  const suggestion = "nginx:1.27-alpine-previous"
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(suggestion)
  await expect(field).toHaveAccessibleDescription(/nothing is copied/)
  expect(
    await field.evaluate((input: HTMLInputElement) =>
      input.value.slice(input.selectionStart!, input.selectionEnd!),
    ),
  ).toBe(suggestion)
  await field.fill("api:bad tag")
  await expect(field).toHaveAttribute("aria-invalid", "true")
  await expect(field).toHaveAccessibleDescription(/repository and optional tag/)
  await expect(submit).toBeDisabled()
  await field.fill(suggestion)
  await submit.click()
  await expect
    .poll(() => mocks.calls.join("\n"))
    .toContain('/tag {"tag":"nginx:1.27-alpine-previous"}')
})

test("chosen images are removed together, leaving out what is in use", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  for (const name of ["nginx:1.27-alpine", "mongo:7", "acme/api:dev", "postgres:15"]) {
    await row(page, name)
      .getByRole("checkbox", { name: `Choose ${name}` })
      .check()
  }
  await expect(bar(page)).toContainText("4 images chosen")
  // acme/api was built here; nginx and acme/api run.
  await expect(bar(page).getByRole("button", { name: "Pull 3 images" })).toBeVisible()
  await expect(bar(page).getByRole("button", { name: "Remove 2 images" })).toBeVisible()
  await expect(bar(page)).toContainText("Pull skips 1 with no registry. Remove skips 2 in use.")

  await bar(page).getByRole("button", { name: "Remove 2 images" }).click()
  const dialog = page.getByRole("dialog", { name: "Remove 2 images" })
  await expect(dialog).toContainText("postgres:15, mongo:7")
  await expect(dialog).toContainText(
    "2 are in use and are left out: nginx:1.27-alpine, acme/api:dev.",
  )
  await dialog.getByRole("button", { name: "Remove 2" }).click()
  await expect.poll(() => mocks.calls.join("\n")).toContain("DELETE /docker/images/sha256%3Afafa")
  await expect.poll(() => mocks.calls.join("\n")).toContain("DELETE /docker/images/sha256%3Ac3c3")
  await expect(page.getByText("2 images removed")).toBeVisible()
  await expect(row(page, "mongo:7")).toHaveCount(0)
  await expect(row(page, "postgres:15")).toHaveCount(0)
  // The run lets go of everything it was started on.
  await expect(bar(page)).toBeHidden()
  expect(mocks.calls.filter((c) => c.startsWith("DELETE")).length).toBe(2)
})

test("an image that is taken into use while its removal is asked about is left out", async ({
  page,
}) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  for (const name of ["mongo:7", "postgres:15"])
    await row(page, name)
      .getByRole("checkbox", { name: `Choose ${name}` })
      .check()
  await bar(page).getByRole("button", { name: "Remove 2 images" }).click()
  const question = page.getByRole("dialog")
  await expect(question).toContainText("postgres:15, mongo:7")
  const runs = async (name: string) =>
    (
      await changeRead(page, "/docker/containers/", (containers) => {
        const { id } = IMAGES.find((image) => image.repoTags?.includes(name))!
        containers.push({
          ...containers[0],
          id: `c-${name}`,
          name: `uses-${name}`,
          state: "exited",
          image: name,
          imageId: id,
        })
      })
    )()
  await runs("mongo:7")
  await nextRound(page)
  await slowly(question).toContainText("One is in use and is left out: mongo:7.")
  const remove = question.getByRole("button", { name: /^Remove/ })
  await expect(remove).toBeEnabled()

  // The replacement image list still says both are free. The stopped container
  // was only in the other list, and even if it is gone now, Mongo was left out.
  const images = await holdRead(
    page,
    "/docker/images/",
    IMAGES.map((image) =>
      image.repoTags.includes("postgres:15") ? { ...image, repoTags: ["postgres:15.1"] } : image,
    ),
  )
  const containers = await holdRead(page, "/docker/containers/", CONTAINERS)
  await changeDocker(page)
  await expect(remove).toBeDisabled()
  await expect(question).toContainText("Waiting for Docker")
  await expect(question).not.toContainText("Remove 2")
  images()
  await expect(row(page, "postgres:15.1")).toHaveCount(1)
  await expect(remove).toBeDisabled()
  await expect(question).not.toContainText("Remove 2")
  containers()
  await expect(question).toContainText("postgres:15.1")
  await question.getByRole("button", { name: "Remove 1", exact: true }).click()
  await expect(question).toBeHidden()
  await expect.poll(() => mocks.calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(1)
  expect(mocks.calls.join("\n")).toContain("DELETE /docker/images/sha256%3Ac3c3")
})

test("a row removal waits for the image list too and cannot delete a missing image", async ({
  page,
}) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await row(page, "mongo:7").getByRole("button", { name: "Remove", exact: true }).click()
  const question = page.getByRole("dialog", { name: "Delete image" })
  const remove = question.getByRole("button", { name: "Delete" })
  await expect(remove).toBeEnabled()

  const images = await holdRead(
    page,
    "/docker/images/",
    IMAGES.filter((image) => !image.repoTags.includes("mongo:7")),
  )
  const containers = await holdRead(page, "/docker/containers/", [])
  await changeDocker(page)
  await expect(remove).toBeDisabled()
  containers()
  await expect(row(page, "nginx:1.27-alpine").locator("[data-image-containers]")).toHaveText(
    "2 containers",
  )
  await expect(remove).toBeDisabled()
  images()
  await expect(row(page, "mongo:7")).toHaveCount(0)
  await expect(question).toContainText("Check the image list again")
  await expect(remove).toBeDisabled()
  expect(mocks.calls.filter((call) => call.startsWith("DELETE"))).toEqual([])
})

test("an image taken into use during overlapping refreshes stays out of a removal", async ({
  page,
}) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  const mongo = row(page, "mongo:7")
  await mongo.getByRole("button", { name: "Remove", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Delete image" })
  const remove = dialog.getByRole("button", { name: "Delete" })
  await expect(remove).toBeEnabled()
  const imageId = IMAGES.find((image) => image.repoTags.includes("mongo:7"))!.id
  const oldImages = await holdRead(page, "/docker/images/", IMAGES)
  const used = await holdRead(page, "/docker/containers/", [
    { ...CONTAINERS[0], id: "user", name: "uses-mongo-now", imageId },
  ])
  await changeDocker(page)
  used()
  await expect(mongo.locator("[data-image-containers]")).toContainText("uses-mongo-now")
  await expect(remove).toBeDisabled()
  const images = await holdRead(page, "/docker/images/", IMAGES)
  const containers = await holdRead(page, "/docker/containers/", CONTAINERS)
  await changeDocker(page)
  oldImages()
  images()
  containers()
  await expect(dialog).toContainText("Check the image list again")
  await expect(remove).toBeDisabled()
  expect(mocks.calls.filter((call) => call.startsWith("DELETE"))).toEqual([])
})

test("a bulk pull waits for the replacement list instead of using a retired tag", async ({
  page,
}) => {
  const mocks = await mockImages(page, { pull: "finish" })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")
  await row(page, "mongo:7").getByRole("checkbox").check()
  const pull = bar(page).getByRole("button", { name: "Pull 1 image" })
  await expect(pull).toBeEnabled()
  const images = await holdRead(
    page,
    "/docker/images/",
    IMAGES.filter((image) => !image.repoTags.includes("mongo:7")),
  )
  await changeDocker(page)
  await expect(pull).toBeDisabled()
  images()
  await expect(bar(page)).toBeHidden()
  expect(mocks.pulls).toBe(0)
})

test("every image with an update is pulled from the bar, one after another", async ({ page }) => {
  const mocks = await mockImages(page, { pull: "finish" })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await page.getByRole("button", { name: "2 updates available, only those images" }).click()
  await expect(rows(page)).toHaveCount(2)
  await page.getByRole("checkbox", { name: "Choose every image shown" }).check()
  await bar(page).getByRole("button", { name: "Pull 2 images" }).click()
  await expect(page.getByText("2 images pulled")).toBeVisible()
  expect(mocks.pulls).toBe(2)
  await expect(bar(page)).toBeHidden()
})

test("Escape lets go of what is chosen before any filter", async ({ page }) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  await page
    .getByRole("group", { name: "Filters" })
    .getByRole("button", { name: /^Not in use/ })
    .click()
  await expect(rows(page)).toHaveCount(3)
  await page.getByRole("checkbox", { name: "Choose every image shown" }).check()
  await expect(bar(page)).toContainText("3 images chosen")
  await page.locator("body").click({ position: { x: 5, y: 5 } })
  await page.keyboard.press("Escape")
  await expect(bar(page)).toBeHidden()
  await expect(rows(page)).toHaveCount(3)
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(IMAGES.length)
})

test("a press inside a row's menu, or the dialog it opened, does not open the row", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/docker/images")

  // Both are portalled out of the row, but React hands their presses up through it.
  await row(page, "nginx:1.27-alpine")
    .getByRole("button", { name: "More actions for nginx:1.27-alpine" })
    .click()
  const menu = page.getByRole("menu")
  await menu.click({ position: { x: 40, y: 2 } })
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

  await expect(rows(page)).toHaveCount(IMAGES.length)
  await expect(page.getByRole("button", { name: "Pull image" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "More image actions" })).toHaveCount(0)
  await expect(reclaim(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
  // Nothing to choose for: no box on any row.
  await expect(page.locator("[data-slot=image-list]").getByRole("checkbox")).toHaveCount(0)
})

test("on a phone each row keeps the name, who runs it, its answer, the size and the menu", async ({
  page,
}) => {
  await mockImages(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/images")

  await expect(page.getByRole("columnheader")).toHaveCount(0)
  const nginx = row(page, "nginx:1.27-alpine")
  await expect(nginx.getByTitle("web, docs")).toContainText("2 running")
  await expect(nginx).toContainText("Update available")
  await expect(nginx).toContainText("48.0 MB")
  await expect(
    nginx.getByRole("button", { name: "More actions for nginx:1.27-alpine" }),
  ).toBeVisible()
  // The row's verbs are words in its menu there, not glyphs crowding its name.
  await expect(nginx.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0)
  await expect(row(page, "mongo:7")).toContainText("reclaimable")
})

for (const width of [390, 768, 1024, 1280, 1720]) {
  test(`the images page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockImages(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/images")
    await expect(rows(page)).toHaveCount(IMAGES.length)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    // No row's verbs sit past the list's edge.
    const past = await page.locator("[data-slot=image-list]").evaluate((list) => {
      const edge = list.getBoundingClientRect().right
      return Math.max(
        0,
        ...[...list.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right - edge),
      )
    })
    expect(past).toBeLessThanOrEqual(13)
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

test("reclaim opens safely, fits enlarged text and returns to its launcher", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.setViewportSize({ width: 320, height: 770 })
  await page.goto("/docker/images")
  await page.addStyleTag({ content: "html {font-size:200% !important}" })
  const start = reclaim(page)
  await start.click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  await expect(dialog).toContainText("Unused images and build cache start selected")
  await expect(dialog.getByRole("checkbox", { name: /Images no container is using/ })).toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: /Stopped containers/ })).not.toBeChecked()
  await expect(dialog.locator('[tabindex="-1"]:focus')).toHaveCount(1)
  await page.keyboard.press("Space")
  await expect(dialog).toBeVisible()
  expect(mocks.calls.some((call) => call.startsWith("POST /docker/cleanup"))).toBe(false)
  const clipped = await dialog
    .locator("li, label span:first-child, [data-overlay-footer], [data-overlay-footer] button")
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent),
    )
  expect(clipped).toEqual([])
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(start).toBeFocused()
})

test("an image cleanup waits for review when the selected images change", async ({ page }) => {
  const mocks = await mockImages(page)
  await page.goto("/docker/images")
  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  const go = dialog.getByRole("button", { name: /^Reclaim/ })
  await expect(go).toBeEnabled()
  const categories = CLEANUP.categories.map((row) =>
    row.key === "unused-images" ? { ...row, items: 4 } : row,
  )
  await page.route("**/api/v1/docker/cleanup/preview", (route) =>
    route.fulfill({ json: { ...CLEANUP, categories } }),
  )
  // No poll in between: this change reaches the page through the check at the press.
  await go.click()
  await expect(dialog).toContainText("The cleanup changed")
  await expect(go).toBeDisabled()
  expect(mocks.calls.filter((call) => call.startsWith("POST /docker/cleanup"))).toEqual([])
  await dialog.getByRole("button", { name: "I have read it" }).click()
  await go.click()
  await expect(dialog).toBeHidden()
  expect(mocks.calls.filter((call) => call.startsWith("POST /docker/cleanup"))).toHaveLength(1)
})

test("a partial reclaim keeps the refused choice and retries only that operation", async ({
  page,
}) => {
  await mockImages(page)
  const attempts: string[][] = []
  await page.route("**/api/v1/docker/cleanup", async (route) => {
    attempts.push(route.request().postDataJSON().categories)
    await route.fulfill({
      json:
        attempts.length === 1
          ? {
              reports: [
                // Untagging a shared layer need not free any space.
                { kind: "images", items: ["old"], spaceReclaimed: 0 },
                { kind: "", error: "cache busy", items: [], spaceReclaimed: 0 },
              ],
              reclaimed: 0,
            }
          : {
              reports: [{ kind: "build cache", items: ["layer"], spaceReclaimed: 10 }],
              reclaimed: 10,
            },
    })
  })
  await page.goto("/docker/images")
  await reclaim(page).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim space" })
  const go = dialog.getByRole("button", { name: /^Reclaim/ })
  await go.click()
  await expect(dialog.getByRole("alert")).toContainText("Build cache · cache busy")
  await expect(page.getByText(/some parts did not run/)).toBeVisible()
  await expect(
    dialog.getByRole("checkbox", { name: /Images no container is using/ }),
  ).not.toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: /Untagged images/ })).not.toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: /Build cache/ })).toBeChecked()
  await go.click()
  await expect(dialog).toBeHidden()
  expect(attempts).toEqual([["unused-images", "dangling-images", "build-cache"], ["build-cache"]])
})
