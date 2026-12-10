import { expect, test, type Page } from "@playwright/test"
import { CONTAINERS, VOLUMES, mockVolumes } from "./docker-volumes-fixture"
import { risen } from "./risen"

/**
 * /docker/volumes as the list it is since 10 Dec 2026, drawn as the Containers
 * and Stacks pages are: no band over it and no frame round it, its heading held
 * to the top of the sheet, each volume in its holder's colour, Reclaim at the
 * toolbar's end, and volumes chosen and backed up or deleted together. Each
 * row opens the volume's own page (`docker-volume-page.spec.ts`). The fixture
 * is a self-hosting server with sixteen volumes, a stack taken down among them.
 */

const rows = (page: Page) => page.locator("[role=row][data-workspace-item]")
const row = (page: Page, name: string) => page.locator(`[role=row][data-workspace-item="${name}"]`)
const narrowRows = (page: Page) => page.locator("li[data-workspace-item]")
const narrowRow = (page: Page, name: string) => page.locator(`li[data-workspace-item="${name}"]`)
const chips = (page: Page) => page.getByRole("group", { name: "Filters" })
const bar = (page: Page) => page.getByRole("region", { name: "Chosen volumes" })
const identity = (page: Page) => page.locator("[data-slot=host-identity]")

const ANONYMOUS = VOLUMES.find((v) => v.name.length === 64)!.name

/** Opens the page and waits for the volumes to land, past the layout's own Docker check. */
async function open(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto("/docker/volumes")
  const landed = width >= 1280 ? rows(page) : narrowRows(page)
  await expect(landed.first()).toBeVisible({ timeout: 20_000 })
}

/** A press that leaves the page loads the next route's code first. */
const NAVIGATION = { timeout: 15_000 }

test("the page is the list: no band over it, no frame round it", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await expect(rows(page)).toHaveCount(VOLUMES.length)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=volume-band]")).toHaveCount(0)
  await expect(page.locator("[data-slot=panel][data-framed]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.getByRole("table", { name: "Volumes" })).toBeVisible()
  for (const name of ["Volume", "Mounted by", "State", "Size"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toBeVisible()
  }
  // Below 2xl there is no room for when each was made.
  await expect(page.getByRole("columnheader", { name: "Created" })).toBeHidden()

  // It opens on the identity line, laid out as a project's header.
  await expect(identity(page)).toHaveAttribute("data-layout", "project")
  await expect(identity(page)).toContainText("Docker 29.8.0")
  await expect(identity(page)).toContainText("16 volumes")
  await expect(identity(page)).toContainText("31.4 GB stored")
  await expect(identity(page)).toContainText("11 mounted")
  await expect(identity(page)).toContainText("4 of 16 backed up")
  await expect(identity(page)).toContainText("4 unused volumes · 2.9 GB")
  await expect(identity(page).getByRole("button", { name: "Create volume" })).toBeVisible()

  // Largest first.
  await expect(rows(page).first()).toHaveAttribute("data-workspace-item", "minio-data")
})

test("the heading holds to the top of the sheet as the list scrolls", async ({ page }) => {
  await mockVolumes(page)
  await page.setViewportSize({ width: 1440, height: 420 })
  await page.goto("/docker/volumes")
  await expect(rows(page)).toHaveCount(VOLUMES.length, { timeout: 20_000 })

  const sheet = page.locator("[data-workspace-shell-scroll]")
  await sheet.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  const heading = page.getByRole("columnheader", { name: "Volume", exact: true })
  const top = await sheet.evaluate((el) => el.getBoundingClientRect().top)
  const offset = async () => Math.round((await heading.boundingBox())!.y - top)
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(12)
})

/**
 * A stopped container's mount is a reference to the daemon, and its prune
 * keeps that volume; what a reclaim takes is a volume nothing mounts, as a
 * stack taken down leaves.
 */
test("a stopped container's volume is held, and what a stack left is unused", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const n8n = row(page, "n8n_data")
  await expect(n8n.locator("[data-volume-state]")).toContainText("Stopped")
  await expect(n8n.getByText(/Unused/)).toHaveCount(0)
  await expect(
    n8n.getByRole("button", { name: /^Remove — mounted by 1 container$/ }),
  ).toBeDisabled()

  const left = row(page, "nextcloud_db")
  await expect(left.locator("[data-volume-state]")).toContainText("Unused")
  await expect(left.locator("[data-volume-state]")).toContainText("nextcloud is down")
  await expect(left.locator("[data-volume-mounts]")).toHaveText("nothing")
  await expect(row(page, ANONYMOUS).locator("[data-volume-state]")).toContainText(
    "its container was removed",
  )

  // A plugin volume Docker cannot measure, and one it measured and found empty.
  await expect(row(page, "jellyfin-media").getByText("not measurable")).toBeVisible()
  await expect(row(page, "scratch").getByText("empty", { exact: true })).toBeVisible()
})

test("colour says who holds a volume and where it stands", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  // A volume with no product of its own takes its holder's lane hue on its
  // tile, the same hue its holder's name is drawn in.
  const uploads = row(page, "shop_uploads")
  const tile = uploads.locator("[data-slot=volume-tint]")
  await expect(tile).toBeVisible()
  const holder = uploads.getByRole("button", { name: /^shop, only the volumes shop holds$/ })
  const hueOf = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((el) => getComputedStyle(el).color)
  expect(await hueOf(tile)).toBe(await hueOf(holder))
  // Every volume shop holds is named in that one hue.
  expect(
    await hueOf(
      row(page, "shop_pgdata").getByRole("button", { name: /^shop, only the volumes shop holds$/ }),
    ),
  ).toBe(await hueOf(holder))
  // A volume with a product keeps its logo, and one nothing holds the plain tile.
  await expect(row(page, "minio-data").locator("[data-slot=volume-tint]")).toHaveCount(0)
  await expect(row(page, "scratch").locator("[data-slot=volume-tint]")).toHaveCount(0)

  // Each standing has its own colour, on the row and on its chip.
  const dot = (name: string) =>
    row(page, name)
      .locator("[data-volume-standing] > span")
      .evaluate((el) => getComputedStyle(el).backgroundColor)
  const colours = new Set([
    await dot("minio-data"),
    await dot("n8n_data"),
    await dot("nextcloud_db"),
    await dot("nas-backups"),
  ])
  expect(colours.size).toBe(4)
  await expect(chips(page).locator("[data-slot=chip-dot]")).toHaveCount(4)
})

test("the chips, the verdict, the holder menu and a row's holder narrow the list", async ({
  page,
}) => {
  // Many steps, and a second route's code to load: room for a loaded machine.
  test.setTimeout(60_000)
  await mockVolumes(page)
  await open(page)

  await expect(chips(page).getByRole("button", { name: /^In use/ })).toContainText("10")
  await expect(chips(page).getByRole("button", { name: /^Stopped/ })).toContainText("1")
  await expect(chips(page).getByRole("button", { name: /^Unused/ })).toContainText("4")
  await expect(chips(page).getByRole("button", { name: /^Not backed up/ })).toContainText("12")

  // The verdict is the Unused chip: exactly what a reclaim deletes, so the
  // CIFS volume nothing mounts, which it keeps, is not among them.
  // Named by what it says, as Containers' verdict is (axe: label-content-name-mismatch).
  const verdict = identity(page).getByRole("button", { name: "4 unused volumes · 2.9 GB" })
  await verdict.click()
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  await expect(rows(page)).toHaveCount(4)
  await expect(row(page, "nas-backups")).toHaveCount(0)
  await expect(chips(page).getByRole("button", { name: /^Unused/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("4 of 16 shown")).toBeVisible()
  // A chip is a toggle: pressed again, it lets go.
  await chips(page)
    .getByRole("button", { name: /^Unused/ })
    .click()
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  await chips(page)
    .getByRole("button", { name: /^Not backed up/ })
    .click()
  await expect(rows(page)).toHaveCount(12)
  await expect(row(page, "minio-data").getByText("backup paused")).toBeVisible()
  await chips(page).getByRole("button", { name: "Clear every filter" }).click()
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  // The holder menu: each holder by kind, with how many it holds.
  await chips(page).getByRole("button", { name: "Holder: every holder" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("group", { name: "Stacks" })).toContainText("shop")
  await expect(menu.getByRole("menuitemradio", { name: /^nextcloud/ })).toContainText("down")
  await menu.getByRole("menuitemradio", { name: /^shop/ }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(chips(page).getByRole("button", { name: "Holder: shop" })).toBeVisible()

  // Escape lets go of the holder, then a chip.
  await page.getByLabel("Find volumes").focus()
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  // A row's holder narrows to it too, and pressed again lets go.
  const grafana = row(page, "monitoring_grafana").getByRole("button", {
    name: "monitoring, only the volumes monitoring holds",
  })
  await grafana.click()
  await expect(rows(page)).toHaveCount(2)
  await row(page, "monitoring_grafana")
    .getByRole("button", { name: "monitoring, only the volumes monitoring holds" })
    .click()
  await expect(rows(page)).toHaveCount(VOLUMES.length)

  // A search finds a volume by the container that mounts it, or the path.
  await page.getByLabel("Find volumes").fill("/prometheus")
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toHaveAttribute("data-workspace-item", "monitoring_prometheus")
})

/**
 * The prune, kept and named for what it gives back: at the toolbar's end with
 * the bytes on it, a dialog that says whose data it was, and afterwards what
 * Docker did.
 */
test("Reclaim names the bytes, says whose each volume was, and deletes what nothing mounts", async ({
  page,
}) => {
  // Many steps, and a second read of the list before the dialog: room for a loaded machine.
  test.setTimeout(60_000)
  const mocks = await mockVolumes(page)
  await open(page)

  await page.getByRole("button", { name: "Reclaim 2.9 GB" }).click()
  const dialog = page.getByRole("dialog", { name: "Reclaim 2.9 GB" })
  await expect(dialog.getByText("Deletes 4 volumes and the 2.9 GB in them")).toBeVisible()
  const listed = dialog.locator("[data-slot=reclaim-volume]")
  await expect(listed).toHaveCount(4)
  for (const name of ["nextcloud_db", "nextcloud_html", "scratch"]) {
    await expect(listed.filter({ hasText: name })).toHaveCount(1)
  }
  await expect(listed.filter({ hasText: "n8n_data" })).toHaveCount(0)
  // The stack that left two of them heads them, the largest first.
  await expect(dialog.getByText("left 2 volumes when it was taken down")).toBeVisible()
  await expect(listed.first()).toContainText("nextcloud_db")

  await dialog.getByRole("button", { name: "Delete 4 volumes" }).click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/volumes/prune")
  await expect(page.getByText("Deleted 4 volumes, reclaimed 2.9 GB")).toBeVisible()
  await expect(rows(page)).toHaveCount(VOLUMES.length - 4)
  await expect(identity(page)).toContainText("Nothing unused")
  // Nothing left to give back: the button goes, rather than standing greyed.
  await expect(page.getByRole("button", { name: /^Reclaim/ })).toHaveCount(0)
})

/**
 * Docker decides as the prune runs. A volume it deleted that the dialog did not
 * name — unmounted after the list was read — is said, not left to be found.
 */
test("a reclaim that deleted more than it named says which", async ({ page }) => {
  await mockVolumes(page, { pruned: ["nextcloud_db", "nextcloud_html", "scratch", "n8n_data"] })
  await open(page)

  await page.getByRole("button", { name: "Reclaim 2.9 GB" }).click()
  await page
    .getByRole("dialog", { name: "Reclaim 2.9 GB" })
    .getByRole("button", { name: "Delete 4 volumes" })
    .click()
  await expect(page.getByText(/^Deleted 4 volumes/)).toBeVisible()
  await expect(page.getByText(/Not on the list.*n8n_data/)).toBeVisible()
  // And the one it named that Docker kept, mounted again by then.
  await expect(
    page.getByText(/Kept because a container mounted it by then: 3f9ad2c8/),
  ).toBeVisible()
})

test("chosen volumes are deleted together, leaving out what a container mounts", async ({
  page,
}) => {
  // Many steps, and a second route's code to load: room for a loaded machine.
  test.setTimeout(60_000)
  const mocks = await mockVolumes(page)
  await open(page)

  for (const name of ["scratch", "nextcloud_html", "n8n_data"]) {
    await row(page, name)
      .getByRole("checkbox", { name: `Choose ${name}` })
      .check()
  }
  await expect(bar(page)).toContainText("3 volumes chosen")
  // A stopped container's mount is still a mount: Docker would refuse it.
  await expect(bar(page)).toContainText("Delete leaves out the 1 a container mounts")
  await expect(row(page, "scratch")).toHaveAttribute("data-chosen", "true")

  await bar(page).getByRole("button", { name: "Delete 2 volumes" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete 2 volumes" })
  await expect(dialog.getByText("scratch")).toBeVisible()
  await expect(dialog.getByText("nextcloud_html")).toBeVisible()
  await expect(dialog.getByText("n8n_data")).toHaveCount(0)
  await dialog.getByRole("button", { name: "Delete 2" }).click()

  await expect.poll(() => mocks.calls).toContain("DELETE /docker/volumes/scratch")
  await expect.poll(() => mocks.calls).toContain("DELETE /docker/volumes/nextcloud_html")
  expect(mocks.calls).not.toContain("DELETE /docker/volumes/n8n_data")
  await expect(page.getByText("Deleted 2 volumes")).toBeVisible()
  await expect(row(page, "scratch")).toHaveCount(0)
  await expect(row(page, "nextcloud_html")).toHaveCount(0)
  // What went through is let go of, and the bar with it.
  await expect(bar(page)).toHaveCount(0)
})

test("chosen volumes are backed up together, in one job's form", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  // A paused job's volume and an uncovered one are each worth a job; one a
  // running job covers, and a share another machine holds, are not.
  for (const name of ["minio-data", "nextcloud_db", "shop_pgdata", "nas-backups"]) {
    await row(page, name)
      .getByRole("checkbox", { name: `Choose ${name}` })
      .check()
  }
  await expect(bar(page)).toContainText(
    "Back up leaves out the 2 already backed up or on another filesystem",
  )

  // The Backups page takes the sources into its form and out of its address,
  // so what it was sent is read from the navigation itself.
  const asked: string[][] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/backups") asked.push(url.searchParams.getAll("source"))
  })
  await bar(page).getByRole("button", { name: "Back up 2 volumes" }).click()
  await expect(page).toHaveURL(/\/backups/, NAVIGATION)
  expect(asked).toContainEqual([
    "/var/lib/docker/volumes/minio-data/_data",
    "/var/lib/docker/volumes/nextcloud_db/_data",
  ])
})

test("the box in the heading chooses every volume shown, and Escape lets go", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  await chips(page)
    .getByRole("button", { name: /^Unused/ })
    .click()
  await expect(rows(page)).toHaveCount(4)
  await page.getByRole("checkbox", { name: "Choose every volume shown" }).check()
  await expect(bar(page)).toContainText("4 volumes chosen")
  await expect(bar(page).getByRole("button", { name: "Delete 4 volumes" })).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(bar(page)).toHaveCount(0)
  // The chip is let go of only by the next Escape.
  await expect(rows(page)).toHaveCount(4)
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(VOLUMES.length)
})

for (const width of [1440, 390]) {
  test(`the list waits at its own size, and nothing moves when it lands, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockVolumes(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/docker/volumes/", async (route) => {
      await held
      return route.fallback()
    })
    await page.goto("/docker/volumes")

    const ghost = page.locator("[data-slot=volume-ghosts] > *").first()
    await expect(ghost).toBeVisible({ timeout: 20_000 })
    await expect(identity(page)).not.toContainText("stored")
    await page.evaluate(() => document.fonts.ready)
    await risen(page)
    const before = {
      identity: await identity(page).boundingBox(),
      ghost: await ghost.boundingBox(),
    }

    release()
    const first = (width >= 1280 ? rows(page) : narrowRows(page)).first()
    await expect(first).toBeVisible()
    await expect(identity(page)).toContainText("4 of 16 backed up")
    await risen(page)
    const after = await first.boundingBox()
    expect(after!.y).toBe(before.ghost!.y)
    expect(after!.height).toBe(before.ghost!.height)
    expect((await identity(page).boundingBox())!.height).toBe(before.identity!.height)
  })
}

test("with no volumes the page says so and offers to make one", async ({ page }) => {
  await mockVolumes(page, { volumes: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/volumes")

  await expect(page.getByText("No volumes on this server", { exact: true })).toBeVisible({
    timeout: 20_000,
  })
  await expect(
    page.locator("[data-slot=empty-state]").getByRole("button", { name: "Create volume" }),
  ).toBeVisible()
  await expect(page.getByRole("table", { name: "Volumes" })).toHaveCount(0)
})

test("every column heading orders the list", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const size = page.getByRole("columnheader", { name: "Size", exact: true })
  await expect(size).toHaveAttribute("aria-sort", "descending")
  await page.getByRole("button", { name: "Volume", exact: true }).click()
  await expect(page.getByRole("columnheader", { name: "Volume", exact: true })).toHaveAttribute(
    "aria-sort",
    "ascending",
  )
  // The anonymous volume's hash sorts first, then the rest by name.
  await expect(rows(page).nth(1)).toHaveAttribute("data-workspace-item", "jellyfin-config")
  await page.getByRole("button", { name: "Mounted by", exact: true }).click()
  await expect(rows(page).first()).toHaveAttribute("data-workspace-item", "shop_uploads")
  await page.getByRole("button", { name: "State", exact: true }).click()
  await expect(page.getByRole("columnheader", { name: "State", exact: true })).toHaveAttribute(
    "aria-sort",
    "ascending",
  )
})

test("the containers mounting a volume are named, with their path and access", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const uploads = row(page, "shop_uploads")
  await expect(uploads.getByRole("link", { name: "shop-web-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}`,
  )
  await expect(uploads.getByRole("link", { name: "shop-worker-1" })).toBeVisible()
  await expect(uploads.getByText("/app/uploads")).toHaveCount(2)
  await expect(uploads.getByText("ro", { exact: true })).toBeVisible()
  await expect(uploads.getByText(/^backed up 3h \d+m ago$/)).toBeVisible()
})

test("a container stopping is seen without waiting for the list", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  const pg = row(page, "shop_pgdata").locator("[data-volume-state]")
  await expect(pg).toContainText("In use")
  mocks.frame(CONTAINERS.map((c) => (c.name === "shop-db-1" ? { ...c, state: "exited" } : c)))
  await expect(pg).toContainText("Stopped")
})

test("a row opens the volume's page, and the address that opened its sheet lands there", async ({
  page,
}) => {
  // Many steps, and a second route's code to load: room for a loaded machine.
  test.setTimeout(60_000)
  await mockVolumes(page)
  await open(page)

  await expect(
    row(page, "shop_uploads").getByRole("link", { name: "shop_uploads", exact: true }),
  ).toHaveAttribute("href", "/docker/volumes/shop_uploads")
  // The whole row is the target, not only the name.
  await row(page, "nextcloud_db").getByText("1.9 GB").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/nextcloud_db$/, NAVIGATION)
  await expect(page.getByRole("region", { name: "About nextcloud_db" })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await page.goto("/docker/volumes?volume=shop_uploads")
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/, NAVIGATION)
  await expect(page.getByRole("region", { name: "About shop_uploads" })).toBeVisible()
})

/**
 * A row was as tall as what it held: three lines for a volume three containers
 * mount, one for a volume with nothing under its name. Every row is one height,
 * so the row under it is where it was whatever lands.
 */
for (const width of [1280, 390]) {
  test(`every row is one height at ${width}px, whatever it holds`, async ({ page }) => {
    const shared = {
      ...VOLUMES[1],
      name: "shared_media",
      labels: {},
      usedBy: ["/media", "/srv/media", "/library", "/mnt/media"].map((destination, i) => ({
        id: CONTAINERS[i].id,
        name: CONTAINERS[i].name,
        state: CONTAINERS[i].state,
        destination,
        readOnly: i > 0,
        stack: CONTAINERS[i].composeStack,
      })),
    }
    // No coverage answer either, so some rows have a backup line and none do here.
    await mockVolumes(page, { volumes: [shared, ...VOLUMES], noBackups: width === 390 })
    await open(page, width)
    const all = width >= 1280 ? rows(page) : narrowRows(page)
    await expect(all).toHaveCount(VOLUMES.length + 1)
    await risen(page)

    const boxes = await all.evaluateAll((list) =>
      list.map((r) => {
        const box = r.getBoundingClientRect()
        return { top: box.top, height: box.height }
      }),
    )
    expect(new Set(boxes.map((box) => Math.round(box.height))).size).toBe(1)
    // And so each row starts where the one above it ends.
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].top - boxes[i - 1].top - boxes[0].height)).toBeLessThan(0.5)
    }

    if (width === 1280) {
      // Four containers in two lines: the first by name, the rest counted,
      // and the count is the way to all of them.
      const four = row(page, "shared_media")
      await expect(four.getByRole("link", { name: "shop-web-1" })).toBeVisible()
      await expect(four.getByRole("link", { name: "+3 more containers" })).toHaveAttribute(
        "href",
        "/docker/volumes/shared_media?tab=mounts",
      )
    }
  })
}

test("a size is a figure in its column, with no bar under it", async ({ page }) => {
  await mockVolumes(page)
  await open(page)

  const minio = row(page, "minio-data")
  await expect(minio.getByText("14.2 GB")).toBeVisible()
  await expect(page.locator("[data-slot=volume-list] [class*=meter-track]")).toHaveCount(0)
})

test("removing a volume nothing mounts deletes it and its row leaves", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  await row(page, "scratch").getByRole("button", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect.poll(() => mocks.calls).toContain("DELETE /docker/volumes/scratch")
  await expect(row(page, "scratch")).toHaveCount(0)
})

test("a volume Docker refuses to remove says why and stays", async ({ page }) => {
  await mockVolumes(page, { refuse: ["scratch"] })
  await open(page)

  await row(page, "scratch").getByRole("button", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByText("Delete volume failed")).toBeVisible()
  await expect(page.getByText(/volume is in use/)).toBeVisible()
  // The confirmation stays open on a refusal; once it is closed the row is still there.
  await page.keyboard.press("Escape")
  await expect(row(page, "scratch")).toHaveCount(1)
})

test("a new volume rises into the list", async ({ page }) => {
  const mocks = await mockVolumes(page)
  await open(page)

  await page.getByRole("button", { name: "Create volume" }).first().click()
  await page.getByLabel("Name").fill("photos")
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click()
  await expect.poll(() => mocks.calls).toContain("POST /docker/volumes/")
  await expect(row(page, "photos")).toHaveClass(/animate-rise/)
})

test("Enter pressed twice makes one volume", async ({ page }) => {
  const mocks = await mockVolumes(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/volumes/", async (route) => {
    if (route.request().method() === "POST") await held
    return route.fallback()
  })
  await open(page)

  await page.getByRole("button", { name: "Create volume" }).first().click()
  await page.getByLabel("Name").fill("photos")
  await page.getByLabel("Name").press("Enter")
  await page.getByLabel("Name").press("Enter")
  release()
  await expect(row(page, "photos")).toBeVisible()
  expect(mocks.calls.filter((call) => call === "POST /docker/volumes/")).toHaveLength(1)
})

test("a reader sees the readings and none of the controls", async ({ page }) => {
  await mockVolumes(page, { capabilities: ["read"], noBackups: true })
  await open(page)

  await expect(rows(page)).toHaveCount(VOLUMES.length)
  await expect(page.getByRole("button", { name: "Create volume" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Reclaim/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0)
  // Nothing they could act on is offered to be chosen.
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  // No coverage answer, so no backup chip or fact rather than a wrong one.
  await expect(chips(page).getByRole("button", { name: /^Not backed up/ })).toHaveCount(0)
  await expect(page.getByText(/backed up/)).toHaveCount(0)
})

test("on a phone each row keeps its name, standing, backup and size, none of it cut", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page, 390)

  await expect(page.getByRole("columnheader", { name: "Mounted by" })).toHaveCount(0)
  const left = narrowRow(page, "nextcloud_db")
  await expect(left.getByText("unused", { exact: true })).toBeVisible()
  await expect(left.getByText("no backup")).toBeVisible()
  await expect(left.getByText("1.9 GB")).toBeVisible()
  await expect(
    narrowRow(page, "shop_uploads").getByText("backed up", { exact: true }),
  ).toBeVisible()
  await expect(narrowRow(page, "minio-data").getByText("backup paused")).toBeVisible()
  // The line under each name holds its words whole.
  const cut = await page
    .locator("[data-slot=volume-facts]")
    .evaluateAll((lines) => lines.filter((line) => line.scrollWidth > line.clientWidth).length)
  expect(cut).toBe(0)
  // The row's menu is still there, and the row is the way to the volume.
  await expect(left.getByRole("button", { name: "More actions for nextcloud_db" })).toBeVisible()
  await expect(left.getByRole("link", { name: "nextcloud_db", exact: true })).toHaveAttribute(
    "href",
    "/docker/volumes/nextcloud_db",
  )
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)

  // The toolbar's line has no room for Reclaim: it is behind the page's menu.
  await expect(page.locator("[data-slot=reclaim]")).toBeHidden()
  await identity(page).getByRole("button", { name: "More actions for the volumes" }).click()
  await page.getByRole("menuitem", { name: "Reclaim 2.9 GB" }).click()
  await expect(page.getByRole("dialog", { name: "Reclaim 2.9 GB" })).toBeVisible()
})

test("a volume another filesystem backs is not mounted, and a reclaim keeps it", async ({
  page,
}) => {
  await mockVolumes(page)
  await open(page)

  const nas = row(page, "nas-backups")
  await expect(nas.getByText("cifs mount")).toBeVisible()
  await expect(nas.getByText("not measurable")).toBeVisible()
  await expect(nas.locator("[data-volume-state]")).toContainText("Not mounted")
  await expect(nas.locator("[data-volume-standing]")).toHaveAttribute("title", /leaves it alone/)
  // And its password is nowhere on the page: the list never carries it.
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
})
