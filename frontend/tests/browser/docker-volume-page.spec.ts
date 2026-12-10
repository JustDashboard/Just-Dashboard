import { expect, test, type Page } from "@playwright/test"
import { CONTAINERS, VOLUMES, mockVolumes } from "./docker-volumes-fixture"
import { JOBS, mockJobs } from "./docker-volume-page-fixture"
import {
  FILE_VOLUMES,
  MEDIA,
  mockVolumeFiles,
  PGDATA,
  UPLOADS,
} from "./docker-volume-files-fixture"
import { risen } from "./risen"

/**
 * /docker/volumes/[name]: a volume as a page of its own. It was a sheet over
 * the Volumes table, and this address a redirect to it. The page opens on the
 * volume's identity line, a picture of who mounts it and where it is backed
 * up, and its views in the address (Files, Mounts, Backups, Configuration),
 * with the table as a rail beside it from `xl`.
 */

const identity = (page: Page, name: string) => page.getByRole("region", { name: `About ${name}` })
const picture = (page: Page) => page.locator("[data-slot=wire-flow]")
const rail = (page: Page) => page.locator("[data-slot=volume-rail]")
const railRows = (page: Page) => rail(page).getByRole("listitem").getByRole("link")
const tab = (page: Page, name: string) => page.getByRole("tab", { name })

async function open(page: Page, path: string) {
  await mockVolumes(page)
  await mockJobs(page)
  await mockVolumeFiles(page)
  await page.goto(path)
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
})

test("it opens on the volume: its identity line, its picture and its files", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")

  const line = identity(page, "shop_uploads")
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByRole("button", { name: "in use" })).toBeVisible()
  await expect(line.getByText("6.1 GB")).toBeVisible()
  await expect(line.getByText("on this server")).toBeVisible()
  await expect(line.getByRole("link", { name: "shop" })).toHaveAttribute(
    "href",
    "/docker/stacks/shop",
  )
  await expect(line.getByText(/^created 96d/)).toBeVisible()
  await expect(line.getByRole("button", { name: /^backed up 3h/ })).toBeVisible()
  // One command with the brand's face, the rest behind the menu.
  await expect(line.getByRole("button", { name: "Open in Files" })).toHaveAttribute(
    "data-variant",
    "default",
  )
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // The picture: who mounts it on the left, where it is copied to on the right.
  const mounted = picture(page).getByRole("region", { name: "Mounted by" })
  await expect(mounted.getByRole("link", { name: "Open shop-web-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}`,
  )
  await expect(mounted.getByText("/app/uploads")).toHaveCount(2)
  await expect(mounted.getByText("read-only")).toHaveCount(1)
  const copied = picture(page).getByRole("region", { name: "Backed up by" })
  await expect(copied.getByRole("link", { name: "Open Shop data" })).toHaveAttribute(
    "href",
    "/backups/3",
  )
  await expect(copied.getByText("Backblaze B2")).toBeVisible()
  await expect(copied.getByText(/^backed up 3h/)).toBeVisible()

  // Files is the view it opens on, and the address carries no ?tab= for it.
  await expect(tab(page, "Files")).toHaveAttribute("aria-selected", "true")
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)
  await expect(
    page.locator('[data-file-listing] [data-entry-path$="shop_uploads/_data/config.json"]'),
  ).toBeVisible()
})

test("the views are in the address, and each says what the sheet said", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")

  await tab(page, "Mounts").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads\?tab=mounts$/)
  const mounts = page.getByRole("list", { name: "Containers mounting this volume" })
  const rows = mounts.locator("[data-slot=choice-row]")
  await expect(rows).toHaveCount(2)
  await expect(mounts.getByRole("link", { name: "Open shop-worker-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[1].id}`,
  )
  await expect(rows.nth(0)).toContainText("read-write")
  await expect(rows.nth(1)).toContainText("read-only")
  await expect(rows.nth(1)).toContainText("/app/uploads")
  await expect(rows.nth(1)).toContainText("running")
  // One height, with and without what only some rows carry.
  const heights = await rows.evaluateAll((all) =>
    all.map((r) => Math.round(r.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)

  // A reload, or a link, opens on the same view.
  await page.reload()
  await expect(tab(page, "Mounts")).toHaveAttribute("aria-selected", "true")
  await expect(mounts.locator("[data-slot=choice-row]")).toHaveCount(2)

  await tab(page, "Backups").click()
  await expect(page).toHaveURL(/\?tab=backups$/)
  const jobs = page.getByRole("list", { name: "Backup jobs covering this volume" })
  await expect(jobs.getByRole("link", { name: "Open Shop data" })).toHaveAttribute(
    "href",
    "/backups/3",
  )
  await expect(jobs).toContainText("Backblaze B2 · acme-backups")
  await expect(jobs).toContainText("Every day at 03:00")
  await expect(jobs.getByText(/^backed up 3h/)).toBeVisible()

  await tab(page, "Configuration").click()
  await expect(page).toHaveURL(/\?tab=configuration$/)
  await expect(page.getByText("com.docker.compose.project")).toBeVisible()
  await expect(page.getByText("/var/lib/docker/volumes/shop_uploads/_data")).toBeVisible()

  await tab(page, "Files").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)

  // The view a volume was left on is the one the next opens on from its row,
  // and the address says which, so a link copied from it opens the same view.
  await tab(page, "Configuration").click()
  await page.locator("[data-slot=page]").getByRole("link", { name: "Volumes" }).click()
  await page.getByRole("link", { name: "nextcloud_db", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/volumes\/nextcloud_db\?tab=configuration$/)
  await expect(tab(page, "Configuration")).toHaveAttribute("aria-selected", "true")
})

test("a paused job the job list does not name still has its line, and says so", async ({
  page,
}) => {
  await mockVolumes(page)
  // The job list without the paused job: the coverage still names it.
  await mockJobs(
    page,
    JOBS.filter((job) => job.name !== "Object storage"),
  )
  await page.goto("/docker/volumes/minio-data?tab=backups")

  const line = identity(page, "minio-data")
  await expect(line.getByRole("button", { name: "backup paused" })).toBeVisible()
  // Not protected, so the one command is the step it is short of.
  await expect(line.getByRole("button", { name: "Back up…" })).toHaveAttribute(
    "data-variant",
    "default",
  )
  const jobs = page.getByRole("list", { name: "Backup jobs covering this volume" })
  await expect(jobs.locator("[data-slot=choice-row]")).toHaveCount(1)
  await expect(jobs.getByText("paused", { exact: true })).toBeVisible()
  // The picture opens the first view, Files (PGH-17), and says it there too.
  await page.getByRole("tab", { name: "Files" }).click()
  await expect(
    picture(page).getByRole("region", { name: "Backed up by" }).getByText("paused"),
  ).toBeVisible()
})

test("a volume a stack left behind says what a prune does, and can be backed up or removed", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await mockJobs(page)
  await page.goto("/docker/volumes/nextcloud_db")

  const line = identity(page, "nextcloud_db")
  const state = line.getByRole("button", { name: "prune deletes it" })
  await expect(state).toBeVisible()
  await expect(line.getByRole("button", { name: "not backed up" })).toBeVisible()

  // The picture has a ring where a container would be, and one where a job would.
  const mounted = picture(page).getByRole("region", { name: "Mounted by" })
  await expect(mounted.getByText("Nothing mounts it")).toBeVisible()
  await expect(mounted.getByRole("link", { name: "Open nextcloud" })).toHaveAttribute(
    "href",
    "/docker/stacks/nextcloud",
  )
  const copied = picture(page).getByRole("region", { name: "Backed up by" })
  await expect(copied.getByText("No job covers it")).toBeVisible()
  await expect(copied.getByRole("button", { name: "Back up…" })).toBeVisible()

  // The state is the way to why.
  await state.click()
  await expect(page).toHaveURL(/\?tab=mounts$/)
  await expect(page.getByText("Nothing mounts this volume")).toBeVisible()
  await expect(page.getByText(/was taken down and left it behind/)).toBeVisible()
  await expect(page.getByText(/would delete it and the 1\.9 GB in it/)).toBeVisible()
  await expect(
    page.getByRole("link", { name: "Open nextcloud to deploy it again" }),
  ).toHaveAttribute("href", "/docker/stacks/nextcloud")

  await tab(page, "Backups").click()
  await expect(page.getByText("No backup job covers this volume")).toBeVisible()

  // Remove is in the menu, enabled because nothing mounts it; it deletes the
  // volume and goes back to the ones that are left.
  await line.getByRole("button", { name: "More actions for nextcloud_db" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  await page
    .getByRole("dialog", { name: "Delete volume" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect.poll(() => mocks.calls).toContain("DELETE /docker/volumes/nextcloud_db")
  await expect(page).toHaveURL(/\/docker\/volumes$/)
  await expect(page.getByRole("row", { name: /nextcloud_db/ })).toHaveCount(0)
})

test("Back up… hands the volume's directory to the Backups form", async ({ page }) => {
  await open(page, "/docker/volumes/nextcloud_db")

  // The Backups page takes the source into its form and out of its address,
  // so what it was sent is read from the navigation itself.
  const asked: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/backups") asked.push(url.searchParams.get("source") ?? "")
  })
  await identity(page, "nextcloud_db").getByRole("button", { name: "Back up…" }).click()
  await expect(page).toHaveURL(/\/backups/)
  expect(asked).toContain("/var/lib/docker/volumes/nextcloud_db/_data")
})

test("a mounted volume keeps Remove in its menu, refused with the reason", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")

  await identity(page, "shop_uploads")
    .getByRole("button", { name: "More actions for shop_uploads" })
    .click()
  const remove = page.getByRole("menuitem", { name: "Remove — mounted by 2 containers" })
  await expect(remove).toBeVisible()
  await expect(remove).toHaveAttribute("aria-disabled", "true")
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
})

test("a container stopping is seen without waiting for the volume to be read again", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await mockJobs(page)
  await page.goto("/docker/volumes/shop_pgdata?tab=mounts")

  const line = identity(page, "shop_pgdata")
  await expect(line.getByRole("button", { name: "in use" })).toBeVisible()
  // Postgres' own files under a running container get the warning on Files.
  mocks.frame(CONTAINERS.map((c) => (c.name === "shop-db-1" ? { ...c, state: "exited" } : c)))
  await expect(line.getByRole("button", { name: "stopped" })).toBeVisible()
  await expect(
    page.getByRole("list", { name: "Containers mounting this volume" }).getByText("exited"),
  ).toBeVisible()
})

/**
 * The rail is the table: its search, its filters and its order, so a volume
 * opened from a narrowed table is beside the others it was narrowed to.
 */
test("the rail is the table as it was left, and Alt+↓ walks it with the view kept", async ({
  page,
}) => {
  await open(page, "/docker/volumes")

  await page.getByRole("button", { name: "Only the volumes shop holds" }).first().click()
  await page.getByRole("link", { name: "shop_uploads", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)

  await expect(railRows(page)).toHaveCount(3)
  await expect(rail(page)).toContainText("3 of 16 · shop")
  await expect(rail(page).getByRole("link", { name: "shop_uploads" })).toHaveAttribute(
    "aria-current",
    "page",
  )

  await tab(page, "Mounts").click()
  await page.keyboard.press("Alt+ArrowDown")
  // Largest first, as the table was ordered: uploads, pgdata, redis.
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_pgdata\?tab=mounts$/)
  await expect(tab(page, "Mounts")).toHaveAttribute("aria-selected", "true")
  await expect(rail(page).getByRole("link", { name: "shop_pgdata" })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await page.getByRole("button", { name: "Previous volume" }).click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads\?tab=mounts$/)
  await expect(page.getByRole("button", { name: "Previous volume" })).toBeDisabled()

  // Its filter can be let go from here, and its search narrows it.
  await rail(page).getByRole("button", { name: "Clear filters" }).click()
  await expect(railRows(page)).toHaveCount(VOLUMES.length)
  await expect(rail(page)).toContainText("16 volumes · largest first")
  await rail(page).getByLabel("Search the volumes").fill("nextcloud")
  await expect(railRows(page)).toHaveCount(3)
  // The volume on screen stays first when the list no longer holds it.
  await expect(railRows(page).first()).toHaveAttribute("aria-label", "shop_uploads")
  await rail(page).getByRole("link", { name: "nextcloud_html" }).click()
  await expect(page).toHaveURL(/\/docker\/volumes\/nextcloud_html\?tab=mounts$/)
})

/**
 * The page has its shape before the volume is read: the identity line, the
 * picture and the views are where they will be, so nothing moves when it lands.
 */
for (const width of [1280, 390]) {
  test(`the page holds still while the volume is read at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockVolumes(page)
    await mockJobs(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/docker/volumes/**", async (route) => {
      await held
      return route.fallback()
    })
    await page.goto("/docker/volumes/shop_uploads")

    const line = identity(page, "shop_uploads")
    await expect(line).toContainText("Reading shop_uploads…")
    const tabs = page.getByRole("tablist")
    await expect(tabs).toBeVisible()
    await risen(page)
    const before = {
      line: await line.boundingBox(),
      picture: await picture(page).boundingBox(),
      tabs: await tabs.boundingBox(),
    }

    release()
    await expect(line.getByRole("button", { name: "in use" })).toBeVisible()
    await expect(
      picture(page).getByRole("region", { name: "Backed up by" }).getByRole("link"),
    ).toHaveCount(1)
    await risen(page)
    expect(await line.boundingBox()).toEqual(before.line)
    expect(await picture(page).boundingBox()).toEqual(before.picture)
    expect(await tabs.boundingBox()).toEqual(before.tabs)
  })
}

test("the picture is one height whatever a volume has on either side", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")
  await expect(picture(page).getByRole("link", { name: "Open shop-web-1" })).toBeVisible()
  // Measured once the fonts are in: on a loaded runner the first frame can be
  // laid out before them, and the picture then sits a fraction of a pixel
  // from where it rests (233 against 233.21 on CI).
  await page.evaluate(() => document.fonts.ready)
  await risen(page)
  const two = await picture(page).boundingBox()

  // One container and a paused job, then nothing on either side.
  for (const name of ["minio-data", "scratch"]) {
    await rail(page).getByRole("link", { name }).click()
    await expect(identity(page, name)).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await risen(page)
    expect((await picture(page).boundingBox())?.height).toBe(two?.height)
    expect((await picture(page).boundingBox())?.y).toBe(two?.y)
  }
})

test("a reader sees the volume and none of the controls it cannot use", async ({ page }) => {
  await mockVolumes(page, { capabilities: ["read"], noBackups: true })
  await page.goto("/docker/volumes/nextcloud_db")

  const line = identity(page, "nextcloud_db")
  await expect(line.getByRole("button", { name: "prune deletes it" })).toBeVisible()
  await expect(line.getByRole("button", { name: "Open in Files" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
  // No coverage answer: no backup fact rather than a wrong one, and the
  // picture says it could not be read.
  await expect(line.getByText(/backed up/)).toHaveCount(0)
  await expect(
    picture(page).getByRole("region", { name: "Backed up by" }).getByText("Coverage not readable"),
  ).toBeVisible()

  await line.getByRole("button", { name: "More actions for nextcloud_db" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Remove/ })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await tab(page, "Backups").click()
  await expect(page.getByText("Backup coverage is not readable with this account.")).toBeVisible()
})

test("an address that names no volume says so, with the way back", async ({ page }) => {
  await open(page, "/docker/volumes/never-made")

  await expect(page.getByText("No volume named never-made on this server")).toBeVisible()
  await expect(page.getByText("No such volume")).toHaveCount(0)
  // The rail still lists what there is.
  await expect(railRows(page)).toHaveCount(VOLUMES.length)
  await page.getByRole("link", { name: "Back to the volumes" }).click()
  await expect(page).toHaveURL(/\/docker\/volumes$/)
})

test("a volume whose driver keeps it elsewhere says where its figures are from", async ({
  page,
}) => {
  await open(page, "/docker/volumes/jellyfin-media")

  const line = identity(page, "jellyfin-media")
  await expect(line.getByText("not measurable")).toBeVisible()
  await expect(line.getByText("rclone")).toBeVisible()
  // Another driver's volume is not a directory a job can archive.
  await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
  await expect(
    picture(page).getByRole("region", { name: "Mounted by" }).getByText("read-only"),
  ).toBeVisible()
})

test("an anonymous volume is its short name on the line, and whole under Configuration", async ({
  page,
}) => {
  const hash = VOLUMES[8].name
  await open(page, `/docker/volumes/${hash}?tab=configuration`)

  const line = identity(page, hash)
  await expect(line.getByText(`${hash.slice(0, 12)}…`)).toBeVisible()
  await expect(line.getByRole("button", { name: "prune deletes it" })).toBeVisible()
  await expect(page.getByRole("tabpanel").getByText(hash, { exact: true })).toBeVisible()
  await expect(page.getByText("com.docker.volume.anonymous")).toBeVisible()
})

test("on a phone it is one pane: no rail, nothing cut, the picture as marks", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "/docker/volumes/shop_uploads")

  const line = identity(page, "shop_uploads")
  await expect(line.getByRole("button", { name: "in use" })).toBeVisible()
  await expect(line.getByRole("button", { name: "Open in Files" })).toBeVisible()
  await expect(rail(page)).toBeHidden()
  // The way to the next volume is the two arrows beside the way back.
  await expect(page.getByRole("button", { name: "Next volume" })).toBeEnabled()
  // The marks are links still, named for a screen reader.
  await expect(picture(page).getByRole("link", { name: "Open shop-web-1" })).toBeVisible()
  await expect(picture(page).getByRole("link", { name: "Open Shop data" })).toBeVisible()

  for (const name of ["Mounts", "Backups", "Configuration", "Files"]) {
    await tab(page, name).click()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow, `${name} overflows`).toBeLessThanOrEqual(1)
  }
  await tab(page, "Mounts").click()
  const rows = page
    .getByRole("list", { name: "Containers mounting this volume" })
    .locator("[data-slot=choice-row]")
  const heights = await rows.evaluateAll((all) =>
    all.map((r) => Math.round(r.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)
  await expect(rows.nth(1).getByText("ro", { exact: true })).toBeVisible()
})

/**
 * Files is the Files manager held inside the volume's data: the same rows,
 * drag and drop, Trash with Undo, viewer and editor, kept from climbing out
 * of the volume, with the volume and the containers that mount it beside it.
 */
const row = (page: Page, path: string) =>
  page.locator(`[data-file-listing] [data-entry-path="${path}"]`)
const places = (page: Page) => page.getByRole("navigation", { name: "Volume", exact: true })

// Each test waits for its view's first paint, as the Storage tab's specs do:
// it reads the volume, then the folder, and only then draws the rows.
async function openFiles(page: Page, name: string, width = 1440, height = 900) {
  await page.setViewportSize({ width, height })
  await mockVolumes(page, { volumes: FILE_VOLUMES })
  await mockJobs(page)
  const files = await mockVolumeFiles(page)
  await page.goto(`/docker/volumes/${name}`)
  return files
}

test("Files opens the volume's data in the manager, which stops at the volume", async ({
  page,
}) => {
  await openFiles(page, "shop_uploads")
  await row(page, `${UPLOADS}/config.json`).waitFor()
  // The crumbs start at the volume, by its name; there is no path to type.
  const strip = page.locator("[data-files-workspace] [data-slot=pane-header]").first()
  await expect(strip.getByRole("button", { name: "shop_uploads", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Type a path" })).toHaveCount(0)
  const up = page.getByRole("button", { name: "Go to parent folder" })
  await expect(up).toBeDisabled()

  await row(page, `${UPLOADS}/products`).dblclick()
  await expect(row(page, `${UPLOADS}/products/list.csv`)).toBeVisible()
  await expect(up).toBeEnabled()
  // The parent row climbs to the volume and no further. (Alt+↑ is that row's
  // key; until the page's shell drops its rail walk, Alt+↑ is the walk's.)
  await page.getByRole("button", { name: "Parent folder", exact: true }).click()
  await expect(row(page, `${UPLOADS}/config.json`)).toBeVisible()
  await expect(up).toBeDisabled()
  await expect(page.getByRole("button", { name: "Parent folder", exact: true })).toHaveCount(0)
  // Back walks the view's own trail.
  await page.getByRole("button", { name: "Back to previous folder" }).click()
  await expect(row(page, `${UPLOADS}/products/list.csv`)).toBeVisible()

  // Neither the address nor the Files page's remembered folder is written.
  const url = new URL(page.url())
  expect(url.pathname).toBe("/docker/volumes/shop_uploads")
  expect(url.searchParams.get("path")).toBeNull()
  const kept = await page.evaluate(() =>
    [sessionStorage, localStorage].flatMap((area) =>
      Array.from({ length: area.length }, (_, i) => area.key(i)!),
    ),
  )
  for (const own of ["files.path", "files.history", "files.recent"]) {
    expect(kept.filter((key) => key.startsWith(own))).toEqual([])
  }
})

test("a file opens in the editor and a picture in the viewer, over the page", async ({ page }) => {
  await openFiles(page, "shop_uploads")
  await row(page, `${UPLOADS}/notes.md`).waitFor()
  await row(page, `${UPLOADS}/notes.md`).dblclick()
  const editor = page.getByRole("dialog")
  await expect(editor).toContainText("notes.md")
  await editor.getByRole("button", { name: "Close", exact: true }).click()
  await expect(editor).toHaveCount(0)

  await row(page, `${UPLOADS}/banner.png`).dblclick()
  await expect(page.getByRole("dialog").locator("img").first()).toBeVisible()
})

test("delete goes to the Trash with Undo, and a file dropped in uploads into the volume", async ({
  page,
}) => {
  const { calls } = await openFiles(page, "shop_uploads")
  await row(page, `${UPLOADS}/export.log`).waitFor()
  await row(page, `${UPLOADS}/export.log`).locator("[data-file-name]").click()
  await page.keyboard.press("Delete")
  await page.getByRole("dialog").getByRole("button", { name: "Move to Trash" }).click()
  await expect(row(page, `${UPLOADS}/export.log`)).toHaveCount(0)
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(row(page, `${UPLOADS}/export.log`)).toBeVisible()
  expect(calls.filter((c) => c.path === "/files/trash/restore")).toHaveLength(1)

  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(["{}"], "restore.json", { type: "application/json" }))
    return data
  })
  const listing = page.locator("[data-file-listing]")
  await listing.dispatchEvent("dragenter", { dataTransfer: transfer })
  await expect(page.getByText("Drop to upload to shop_uploads")).toBeVisible()
  await listing.dispatchEvent("drop", { dataTransfer: transfer })
  await expect
    .poll(() => calls.find((c) => c.path === "/files/upload")?.query.get("path"))
    .toBe(UPLOADS)
})

test("a running database's volume says so in one line, the reason on hover", async ({ page }) => {
  await openFiles(page, "shop_pgdata")
  await row(page, `${PGDATA}/pg_wal`).waitFor()
  const line = page.getByText("A running database's files")
  await expect(line).toBeVisible()
  await expect(page.getByText(/corrupts it in ways that only show up later/)).toBeHidden()
})

test("a database's volume nothing runs says nothing of a running database", async ({ page }) => {
  await openFiles(page, "nextcloud_db")
  await page.getByText("This folder is empty").waitFor()
  await expect(page.getByText("A running database's files")).toHaveCount(0)
})

test("beside the files: the volume, then each container that mounts it, a link to its Storage", async ({
  page,
}) => {
  await openFiles(page, "shop_uploads")
  await row(page, `${UPLOADS}/config.json`).waitFor()
  const current = places(page).locator("[aria-current=location]")
  await expect(current).toContainText("shop_uploads")
  await expect(current).toContainText("6.1 GB")
  const mounted = places(page).getByRole("region", { name: "Mounted by" })
  const links = mounted.getByRole("link")
  await expect(links).toHaveCount(2)
  await expect(links.first()).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}?tab=mounts`,
  )
  await expect(links.first()).toContainText("shop-web-1")
  await expect(links.first()).toContainText("/app/uploads")
  await expect(links.first().getByText("· ro")).toHaveCount(0)
  await expect(links.nth(1).getByText("· ro")).toBeVisible()
  const heights = await places(page)
    .locator("li > *")
    .evaluateAll((all) => all.map((r) => Math.round(r.getBoundingClientRect().height)))
  expect(new Set(heights).size, `row heights ${heights.join(", ")}`).toBe(1)
  await links.first().click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${CONTAINERS[0].id}\\?tab=mounts$`), {
    timeout: 20_000,
  })
})

test("an empty volume nothing mounts is an empty folder, with no Mounted by", async ({ page }) => {
  await openFiles(page, "scratch")
  await page.getByText("This folder is empty").waitFor()
  await expect(places(page).locator("[aria-current=location]")).toContainText("empty")
  await expect(places(page).getByRole("region", { name: "Mounted by" })).toHaveCount(0)
})

test("a bind volume opens the folder it binds, and says so on hover", async ({ page }) => {
  await openFiles(page, "shop_media")
  await row(page, `${MEDIA}/cover.png`).waitFor()
  const current = places(page).locator("[aria-current=location]")
  await expect(current).toContainText(MEDIA)
  await current.hover()
  await expect(page.getByRole("tooltip")).toContainText("binds this folder onto the volume")
  // Its one container reads it and cannot write: this server still can.
  await expect(page.getByText("Read-only inside the container")).toBeVisible()
  await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible()
})

test("a share nothing running uses is one sentence, the reason on hover", async ({ page }) => {
  await openFiles(page, "nas-backups")
  await page.getByText("The SMB share is here only while a container uses it.").waitFor()
  await expect(page.locator("[data-entry-path]")).toHaveCount(0)
  await page.getByRole("button", { name: "Why nothing is listed" }).hover()
  await expect(page.getByText(/Until then that folder is empty/).first()).toBeVisible()
})

test("a plugin's volume nothing running uses says who keeps it", async ({ page }) => {
  await openFiles(page, "media-archive")
  await page
    .getByText("rclone keeps this volume: its files are here only while a container uses it.")
    .waitFor()
  await expect(places(page).getByRole("region", { name: "Mounted by" })).toBeVisible()
})

test("a plugin's volume a running container uses lists what the plugin mounts", async ({
  page,
}) => {
  await openFiles(page, "jellyfin-media")
  await row(page, "/var/lib/docker/volumes/jellyfin-media/_data/movies").waitFor()
})

test("a volume's folder outside the folders the dashboard may open says so", async ({ page }) => {
  await openFiles(page, "shop_archive")
  await page.getByText("Outside the folders this dashboard may open").waitFor()
  await expect(page.locator("[data-entry-path]")).toHaveCount(0)
})

test("the view fills the box the page gives it and draws no frame of its own", async ({ page }) => {
  await openFiles(page, "shop_uploads")
  await row(page, `${UPLOADS}/config.json`).waitFor()
  const fit = await page.locator("[data-slot=volume-files]").evaluate((root) => {
    const own = root.getBoundingClientRect()
    const box = root.parentElement!.getBoundingClientRect()
    const style = getComputedStyle(root)
    return {
      gaps: [
        own.top - box.top,
        box.bottom - own.bottom,
        own.left - box.left,
        box.right - own.right,
      ],
      frame: [style.borderTopWidth, style.borderRadius, style.paddingTop],
    }
  })
  for (const gap of fit.gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(0.5)
  expect(fit.frame).toEqual(["0px", "0px", "0px"])
})

test("on a phone the files and the volume are one pane each, the bar at the foot", async ({
  page,
}) => {
  await openFiles(page, "shop_uploads", 390, 844)
  await row(page, `${UPLOADS}/config.json`).waitFor()
  const bar = page.getByRole("navigation", { name: "Files" })
  await expect(bar.getByRole("button", { name: "Volume" })).toBeVisible()
  await expect(bar.getByRole("button", { name: "Folder" })).toBeVisible()
  await expect(places(page)).toBeHidden()

  await bar.getByRole("button", { name: "Volume" }).click()
  await expect(places(page)).toBeVisible()
  await expect(row(page, `${UPLOADS}/config.json`)).toBeHidden()
  await expect(places(page).getByRole("link").first()).toBeVisible()
  await places(page).locator("[aria-current=location]").click()
  await expect(row(page, `${UPLOADS}/config.json`)).toBeVisible()
  const wide = await page.evaluate(() => {
    const root = document.scrollingElement!
    return root.scrollWidth - root.clientWidth
  })
  expect(wide).toBeLessThanOrEqual(0)
})

// Screenshots for review, only when asked for: JD_VOLUME_FILES_SHOTS=<folder>.
const shots = process.env.JD_VOLUME_FILES_SHOTS
for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`screenshots of the Files view at ${width}px`, async ({ page }) => {
    test.skip(!shots, "screenshots only when JD_VOLUME_FILES_SHOTS names a folder")
    // Five pages, each drawn whole before its picture.
    test.slow()
    await openFiles(page, "shop_pgdata", width, height)
    await row(page, `${PGDATA}/pg_wal`).waitFor()
    const shot = async (name: string) => {
      await page.evaluate(() => document.fonts.ready)
      await page.locator("[data-slot=volume-files]").scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${shots}/${name}-${width}.png` })
    }
    if (width >= 1024)
      await row(page, `${PGDATA}/postgresql.conf`).locator("[data-file-name]").click()
    await shot("files-database")
    if (width < 1024) {
      await page
        .getByRole("navigation", { name: "Files" })
        .getByRole("button", { name: "Volume" })
        .click()
      await shot("files-side")
    }
    await page.goto("/docker/volumes/shop_media")
    await row(page, `${MEDIA}/cover.png`).waitFor()
    await shot("files-bind")
    await page.goto("/docker/volumes/nas-backups")
    await page.getByText("The SMB share is here only while a container uses it.").waitFor()
    await shot("files-share")
    await page.goto("/docker/volumes/scratch")
    await page.getByText("This folder is empty").waitFor()
    await shot("files-empty")
  })
}
