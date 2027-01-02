import { expect, test, type Page } from "@playwright/test"
import { expectSettingsColumn, expectToolFrame } from "./detail-frame"
import { choosePageView } from "./page-views"
import {
  CONFIG_VOLUMES,
  CONTAINERS,
  VOLUMES,
  mockVolumes,
  mountLike,
  volumeLike,
} from "./docker-volumes-fixture"
import { JOBS, mockJobs } from "./docker-volume-page-fixture"
import {
  FILE_VOLUMES,
  MEDIA,
  mockVolumeFiles,
  PGDATA,
  UPLOADS,
} from "./docker-volume-files-fixture"
import { risen } from "./risen"
import { rowHeights } from "./row-heights"

/**
 * /docker/volumes/[name]: a volume as a page of its own, drawn as the
 * container's page since 0.9.22 (PR #696): no rail of the other volumes and
 * no walk, no picture, the volume's identity line over three views in the
 * address — the Overview (who mounts it, what backs it up, what fills it),
 * then Files and Configuration as workbenches held to the window.
 */

const identity = (page: Page, name: string) => page.getByRole("region", { name: `About ${name}` })
const tab = (page: Page, name: string) => page.getByRole("tab", { name })
const mountedBy = (page: Page) =>
  page.getByRole("list", { name: "Containers mounting this volume" })
const backups = (page: Page) => page.getByRole("list", { name: "Backup jobs covering this volume" })
const attention = (page: Page) => page.locator("[data-slot=volume-attention]")

async function open(page: Page, path: string) {
  await mockVolumes(page)
  await mockJobs(page)
  await mockVolumeFiles(page)
  await page.goto(path)
}

test.use({ viewport: { width: 1440, height: 900 } })

test("it opens on the volume's line and its Overview, with no picture and no rail", async ({
  page,
}) => {
  await open(page, "/docker/volumes/shop_uploads")

  const line = identity(page, "shop_uploads")
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByRole("status", { name: "Volume state: in use" })).toBeVisible()
  await expect(line.getByText("6.1 GB")).toBeVisible()
  await expect(line.getByRole("link", { name: "shop" })).toHaveAttribute(
    "href",
    "/docker/stacks/shop",
  )
  // The fixtures read the clock once per worker, so the hours grow with a long
  // run: three in a fresh worker, more in one that has been up a while, and
  // never fewer than the fixture's three.
  await expect(line.getByText(/^backed up (?:[3-9]|\d{2,})h/)).toBeVisible()
  // Only what is not the expected answer: a local volume on this server's
  // disk says nothing about where it is kept, and its age is Configuration's.
  await expect(line.getByText("on this server")).toHaveCount(0)
  await expect(line.getByText(/^created/)).toHaveCount(0)
  // Backed up already, so nothing earns the brand's face: every verb is behind ⋯.
  await expect(line.locator("[data-variant=default]")).toHaveCount(0)
  await expect(line.getByRole("button", { name: "More actions for shop_uploads" })).toBeVisible()

  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.locator("[data-slot=volume-rail]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next volume" })).toHaveCount(0)

  // Three views, the Overview first, and its address is the bare one.
  await expect(page.getByRole("tablist").getByRole("tab")).toHaveText([
    "Overview",
    "Files",
    "Configuration",
  ])
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true")
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)

  // Who mounts it, one row each, the name the way to the container.
  const rows = mountedBy(page).getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0).getByRole("link", { name: "shop-web-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}`,
  )
  await expect(rows.nth(0)).toContainText("/app/uploads")
  await expect(rows.nth(0)).toContainText("running")
  await expect(rows.nth(0)).not.toContainText("read-only")
  await expect(
    rows.nth(1).getByText("read-only", { exact: true }).filter({ visible: true }),
  ).toBeVisible()

  // What backs it up, the job's name the way to it.
  const job = backups(page).getByRole("listitem")
  await expect(job).toHaveCount(1)
  await expect(job.getByRole("link", { name: "Shop data" })).toHaveAttribute("href", "/backups/3")
  await expect(job).toContainText("Backblaze B2 · acme-backups")
  await expect(job).toContainText("Every day at 03:00")
  await expect(job).toContainText(/\b(?:[3-9]|\d{2,})h/)

  // Nothing to warn about while something mounts it.
  await expect(attention(page)).toHaveCount(0)
})

test("Contents says what fills it, and a press opens Files", async ({ page }) => {
  await open(page, "/docker/volumes/shop_pgdata")

  const contents = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Contents" }) })
  await expect(contents.locator("[data-slot=volume-contents-total]")).toHaveText(
    "2.4 GB in 3,412 files",
  )
  const rows = contents.locator("[data-slot=rank-row]")
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText("base/")
  await expect(rows.nth(0)).toContainText("1.9 GB")
  await expect(rows.nth(3)).toContainText("postgresql.conf")
  await rows.nth(1).getByRole("button").click()
  await expect(tab(page, "Files")).toHaveAttribute("aria-selected", "true")
  await expect(page).toHaveURL(/\?tab=files$/)

  // A volume nothing has written to says so, and another driver's
  // volume cannot be walked from here.
  await page.goto("/docker/volumes/scratch?tab=overview")
  await expect(attention(page)).toBeVisible()
  await expect(page.getByText("Empty volume")).toBeVisible()
  await page.goto("/docker/volumes/jellyfin-media?tab=overview")
  await expect(mountedBy(page)).toBeVisible()
  await expect(page.getByRole("heading", { name: "Contents" })).toHaveCount(0)
})

test("the views are in the address, and the old Mounts and Backups land on the Overview", async ({
  page,
}) => {
  await open(page, "/docker/volumes/shop_uploads?tab=mounts")
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true")
  await expect(mountedBy(page)).toBeVisible()
  await page.goto("/docker/volumes/shop_uploads?tab=backups")
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true")
  await expect(backups(page)).toBeVisible()

  await tab(page, "Configuration").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads\?tab=configuration$/)
  await expect(page.getByText("/var/lib/docker/volumes/shop_uploads/_data")).toBeVisible()
  await page.reload()
  await expect(tab(page, "Configuration")).toHaveAttribute("aria-selected", "true")
  await tab(page, "Files").click()
  await expect(page).toHaveURL(/\?tab=files$/)
  await tab(page, "Overview").click()
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)

  // The view a volume was left on is the one the next opens on from its row.
  await tab(page, "Configuration").click()
  await page.locator("[data-slot=page]").getByRole("link", { name: "Volumes" }).click()
  await page.getByRole("link", { name: "nextcloud_db", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/volumes\/nextcloud_db/)
  await expect(tab(page, "Configuration")).toHaveAttribute("aria-selected", "true")
})

test("there is no walk: Alt+↓ stays on the volume", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")
  await expect(identity(page, "shop_uploads")).toBeVisible()
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(/\/docker\/volumes\/shop_uploads$/)
})

test("a paused job the job list does not name still has its row, and says so", async ({ page }) => {
  await mockVolumes(page)
  // The job list without the paused job: the coverage still names it.
  await mockJobs(
    page,
    JOBS.filter((job) => job.name !== "Object storage"),
  )
  await page.goto("/docker/volumes/minio-data")

  const line = identity(page, "minio-data")
  await expect(line.getByText("backup paused")).toBeVisible()
  // Not protected, so the one command is the step it is short of.
  await expect(line.getByRole("button", { name: "Back up…" })).toHaveAttribute(
    "data-variant",
    "default",
  )
  const job = backups(page).getByRole("listitem")
  await expect(job).toHaveCount(1)
  await expect(job).toContainText("Backup job")
  await expect(job.getByText("paused", { exact: true })).toBeVisible()
})

test("a volume a stack left behind says what a prune does, and can be backed up or removed", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await mockJobs(page)
  await page.goto("/docker/volumes/nextcloud_db")

  const line = identity(page, "nextcloud_db")
  await expect(line.getByRole("status", { name: "Volume state: prune deletes it" })).toBeVisible()
  await expect(line.getByText("not backed up")).toBeVisible()
  await expect(line.getByRole("button", { name: "Back up…" })).toBeVisible()

  // One line, whose it was and what a prune does, the way to the stack after it.
  await expect(attention(page)).toHaveText(
    /nextcloud left this volume behind\. Reclaim deletes it and 1\.9 GB of data\./,
  )
  // Docker's own prune spares a named volume without --all; the page's Prune does not.
  await expect(attention(page)).toHaveAttribute("title", /docker volume prune --all/)
  await expect(attention(page).getByRole("link", { name: "Open nextcloud" })).toHaveAttribute(
    "href",
    "/docker/stacks/nextcloud",
  )
  // Nothing mounts it and no job covers it: neither table is drawn.
  await expect(mountedBy(page)).toHaveCount(0)
  await expect(backups(page)).toHaveCount(0)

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

test("on a phone the warning wraps to the left edge below its icon", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "/docker/volumes/nextcloud_db")
  const line = attention(page)
  await expect(line.getByRole("link", { name: "Open nextcloud" })).toBeVisible()
  await risen(page)
  // The styled name and link can split one line into several fragments.
  // Measure the leading fragment on each line.
  const [mark, words] = await Promise.all([
    line.locator("svg").boundingBox(),
    line
      .getByText(/left this volume behind/)
      .evaluate((sentence) =>
        Array.from(sentence.getClientRects(), ({ x, y, height }) => ({ x, y, height })),
      ),
  ])
  const lines = words.filter((word, i) => i === 0 || word.y > words[i - 1].y + word.height / 2)
  expect(lines.length).toBeGreaterThan(1)
  expect(mark!.x + mark!.width).toBeLessThan(lines[0].x)
  const centre = lines[0].y + lines[0].height / 2
  expect(Math.abs(mark!.y + mark!.height / 2 - centre)).toBeLessThanOrEqual(3)
  for (const part of lines.slice(1)) expect(part.x).toBeCloseTo(mark!.x, 0)
})

test("a volume whose containers could not be listed says so, and nothing about a prune", async ({
  page,
}) => {
  await mockVolumes(page, {
    volumes: VOLUMES.map((v) => (v.name === "nextcloud_db" ? { ...v, usersUnread: true } : v)),
  })
  await mockJobs(page)
  await page.goto("/docker/volumes/nextcloud_db")

  const line = identity(page, "nextcloud_db")
  await expect(line.getByText("mounts not read")).toBeVisible()
  await expect(line.getByText("prune deletes it")).toHaveCount(0)
  await expect(attention(page)).toHaveText("Which containers mount it could not be read.")
  await expect(page.getByText(/Reclaim deletes it/)).toHaveCount(0)

  await line.getByRole("button", { name: "More actions for nextcloud_db" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete volume" })
  await expect(dialog).toContainText("Which containers mount it could not be read.")
  await expect(dialog.getByText(/^Nothing mounts it/)).toHaveCount(0)
})

test("Back up… hands the volume's directory to a new backup", async ({ page }) => {
  await open(page, "/docker/volumes/nextcloud_db")
  await identity(page, "nextcloud_db").getByRole("button", { name: "Back up…" }).click()
  await expect(page).toHaveURL(/\/backups\/new\?/)
  expect(new URL(page.url()).searchParams.get("source")).toBe(
    "/var/lib/docker/volumes/nextcloud_db/_data",
  )
})

/**
 * A bind volume's files are the folder it binds, there at every moment; its
 * mountpoint is an empty folder until a container starts, and a job of it
 * archived nothing and reported success. Back up… hands a new backup the
 * folder, from the line and from ⋯ alike.
 */
test("Back up… hands a bind volume's folder to a new backup, not its mountpoint", async ({
  page,
}) => {
  const bound = volumeLike("photos_library", {
    size: 2.2 * 1024 ** 3,
    created: 24 * 12,
    mountType: "bind",
    options: { type: "none", o: "bind", device: "/srv/photos" },
    usedBy: [mountLike("jellyfin", "/photos", true)],
  })
  await mockVolumes(page, {
    volumes: [...VOLUMES, bound],
    emptyBy: { photos_library: ["Volume photos_library"] },
  })
  await mockJobs(page)
  await page.goto("/docker/volumes/photos_library")

  const line = identity(page, "photos_library")
  // The job Back up… made of its mountpoint before is why it is not backed
  // up, said where the reader hovers, rather than dropped without a word.
  await expect(line.getByText("not backed up", { exact: true })).toHaveAttribute(
    "title",
    "The backup Volume photos_library takes its mountpoint, an empty folder while no container uses it.",
  )
  await line.getByRole("button", { name: "Back up…" }).click()
  await expect(page).toHaveURL(/\/backups\/new\?/)
  expect(new URL(page.url()).searchParams.get("source")).toBe("/srv/photos")
})

/**
 * A share's files are on this server only while a container uses the volume,
 * and a tmpfs's are memory: a backup here would take an empty folder. Neither
 * is offered Back up…, from the line or from ⋯, and the line says why, the
 * reason on hover, where the command would have been.
 */
test("a share or memory's volume says it is not backed up here, with no Back up…", async ({
  page,
}) => {
  const memory = volumeLike("render_cache", {
    size: -1,
    refCount: -1,
    created: 2,
    mountType: "tmpfs",
    options: { type: "tmpfs", device: "tmpfs", o: "size=256m" },
    usedBy: [mountLike("n8n", "/cache")],
  })
  await mockVolumes(page, { volumes: [...VOLUMES, ...CONFIG_VOLUMES, memory] })
  await mockJobs(page)
  for (const [name, word, why] of [
    ["media-nfs", "not backed up here", /network share.*Back the share up where it is kept/],
    ["nas-backups", "not backed up here", /network share/],
    ["render_cache", "nothing to back up", /memory/],
  ] as const) {
    await page.goto(`/docker/volumes/${name}`)
    const line = identity(page, name)
    await expect(line.getByText(word, { exact: true })).toHaveAttribute("title", why)
    await expect(line.getByText("not backed up", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
    await line.getByRole("button", { name: `More actions for ${name}` }).click()
    await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Back up…" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    // No job covers it, so the Overview has no Backups table to draw.
    await expect(backups(page)).toHaveCount(0)
  }
})

test("a mounted volume keeps Remove in its menu, refused with the reason", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")

  await identity(page, "shop_uploads")
    .getByRole("button", { name: "More actions for shop_uploads" })
    .click()
  const remove = page.getByRole("menuitem", { name: "Remove — mounted by 2 containers" })
  await expect(remove).toBeVisible()
  await expect(remove).toHaveAttribute("aria-disabled", "true")
  await expect(page.getByRole("menuitem", { name: "Open in Files" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
})

test("a container stopping is seen without waiting for the volume to be read again", async ({
  page,
}) => {
  const mocks = await mockVolumes(page)
  await mockJobs(page)
  await page.goto("/docker/volumes/shop_pgdata")

  const line = identity(page, "shop_pgdata")
  await expect(line.getByRole("status", { name: "Volume state: in use" })).toBeVisible()
  mocks.frame(CONTAINERS.map((c) => (c.name === "shop-db-1" ? { ...c, state: "exited" } : c)))
  await expect(line.getByRole("status", { name: "Volume state: stopped" })).toBeVisible()
  await expect(mountedBy(page).getByRole("listitem")).toContainText("exited")
})

/**
 * The page has its shape before the volume is read: the identity line and the
 * views are where they will be, so nothing moves when it lands.
 */
for (const width of [1440, 390]) {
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

    const waiting = page.locator("[data-slot=volume-waiting]")
    await expect(waiting).toBeVisible()
    await risen(page)
    const head = page.locator("[data-slot=host-identity]")
    const before = {
      head: await head.boundingBox(),
      panel: await waiting.locator("[data-slot=page-views-waiting] > div").last().boundingBox(),
    }

    release()
    const line = identity(page, "shop_uploads")
    await expect(line.getByRole("status", { name: "Volume state: in use" })).toBeVisible()
    await risen(page)
    const after = {
      head: await line.boundingBox(),
      panel: await page.getByRole("tabpanel").boundingBox(),
    }
    expect(after.head?.y).toBe(before.head?.y)
    expect(after.head?.height).toBe(before.head?.height)
    expect(after.panel).toEqual(before.panel)
  })
}

test("Files and Configuration expand in Focus", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads?tab=files")
  await expect(page.locator("[data-file-listing]")).toBeVisible()
  await expectToolFrame(page, page.getByRole("tabpanel", { name: "Files" }), { group: true })
  await choosePageView(page, "Configuration")
  const panel = page.getByRole("tabpanel", { name: "Configuration" })
  await expectToolFrame(page, panel)
  const settings = panel.locator("[data-slot=settings-column]")
  await expectSettingsColumn(settings, panel)
})

test("Files holds its own shape while the volume is read", async ({ page }) => {
  await mockVolumes(page)
  await mockJobs(page)
  await mockVolumeFiles(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/volumes/**", async (route) => {
    await held
    return route.fallback()
  })
  await page.goto("/docker/volumes/shop_uploads?tab=files")

  // The workbench is drawn, nothing open, rather than rows of a reading page.
  const files = page.locator("[data-slot=volume-files]")
  await expect(page.locator("[data-slot=volume-waiting]").locator(files)).toBeVisible()
  await risen(page)
  const before = await files.boundingBox()

  release()
  await expect(
    page.locator(`[data-file-listing] [data-entry-path="${UPLOADS}/config.json"]`),
  ).toBeVisible()
  await risen(page)
  const after = await files.boundingBox()
  expect(after?.y).toBe(before?.y)
  expect(after?.x).toBe(before?.x)
  expect(after?.width).toBe(before?.width)
})

test("a reader sees the volume and none of the controls it cannot use", async ({ page }) => {
  await mockVolumes(page, { capabilities: ["read"], noBackups: true })
  await page.goto("/docker/volumes/nextcloud_db")

  const line = identity(page, "nextcloud_db")
  await expect(line.getByRole("status", { name: "Volume state: prune deletes it" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
  // No coverage answer: no backup fact rather than a wrong one, and no table.
  await expect(line.getByText(/backed up/)).toHaveCount(0)
  await expect(backups(page)).toHaveCount(0)

  await line.getByRole("button", { name: "More actions for nextcloud_db" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Remove/ })).toHaveCount(0)
})

test("a volume removed elsewhere while its page is open goes back to the list", async ({
  page,
}) => {
  await open(page, "/docker/volumes/shop_uploads")
  await expect(identity(page, "shop_uploads")).toBeVisible()

  // Removed from a shell or another tab: the next read is a 404, while the
  // page still holds the last answer it had.
  await page.route("**/api/v1/docker/volumes/shop_uploads", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_found", message: "No such volume" } }),
    }),
  )
  await page.keyboard.press("F5")
  await expect(page).toHaveURL(/\/docker\/volumes$/)
})

test("an address that names no volume says so, with the way back", async ({ page }) => {
  await open(page, "/docker/volumes/never-made")

  await expect(page.getByText("No volume named never-made on this server")).toBeVisible()
  await expect(page.getByText("No such volume")).toHaveCount(0)
  await page.getByRole("link", { name: "Back to the volumes" }).click()
  await expect(page).toHaveURL(/\/docker\/volumes$/)
})

test("a volume whose driver keeps it elsewhere says so on its line", async ({ page }) => {
  await open(page, "/docker/volumes/jellyfin-media")

  const line = identity(page, "jellyfin-media")
  await expect(line.getByText("not measurable")).toBeVisible()
  await expect(line.getByText("rclone")).toBeVisible()
  // Another driver's volume is not a directory a job can archive, and its
  // line says a backup here does not reach it.
  await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
  await expect(line.getByText("not backed up here", { exact: true })).toHaveAttribute(
    "title",
    /driver keeps its files/,
  )
  await expect(
    mountedBy(page).getByText("read-only", { exact: true }).filter({ visible: true }),
  ).toBeVisible()
})

test("on a phone it is one pane: nothing cut, nothing sideways, rows one height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "/docker/volumes/shop_uploads")

  const line = identity(page, "shop_uploads")
  await expect(line.getByRole("status", { name: "Volume state: in use" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Next volume" })).toHaveCount(0)

  for (const name of ["Files", "Configuration", "Overview"]) {
    await choosePageView(page, name)
    await expect(page.locator("[data-slot=page-view-picker]")).toContainText(name)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow, `${name} overflows`).toBeLessThanOrEqual(1)
  }
  const rows = mountedBy(page).getByRole("listitem")
  await expect(rows).toHaveCount(2)
  const heights = await rowHeights(rows)
  expect(new Set(heights).size, `row heights ${heights.join(", ")}`).toBe(1)
  // Narrow, the path and read-only are the name's second line, read-only whole.
  await expect(rows.nth(1)).toContainText("/app/uploads")
  const readOnly = rows.nth(1).getByText("read-only", { exact: true }).filter({ visible: true })
  await expect(readOnly).toBeVisible()
  expect(await readOnly.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(rows.first()).not.toContainText("read-only")

  // The phone row keeps the last result. Its job opens the full schedule.
  const job = JOBS.find((entry) => entry.id === 3)!
  await page.route("**/api/v1/backups/3", (route) => route.fulfill({ json: job }))
  await page.route("**/api/v1/backups/3/runs", (route) =>
    route.fulfill({ json: { runs: [job.lastRun], running: false } }),
  )
  await page.route("**/api/v1/backups/resources", (route) =>
    route.fulfill({ json: { resources: [] } }),
  )
  await backups(page).getByRole("link", { name: "Shop data" }).click()
  await expect(page).toHaveURL(/\/backups\/3$/)
  const schedule = page.getByText("Every day at 03:00").filter({ visible: true }).first()
  await expect(schedule).toBeVisible()
  expect(await schedule.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

const workbench = (page: Page) => page.locator("[data-slot=volume-configuration]")
const settings = (page: Page) => workbench(page).locator("[data-slot=settings-column]")
const inspectSection = (page: Page) => workbench(page).locator("[data-slot=docker-inspect-section]")
const inspectPanel = (page: Page) => workbench(page).locator("[data-slot=docker-inspect]")
const section = (page: Page, title: string) =>
  settings(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title }) })

async function configuration(page: Page, name: string, options: { capabilities?: string[] } = {}) {
  await mockVolumes(page, { volumes: [...VOLUMES, ...CONFIG_VOLUMES], ...options })
  await mockJobs(page)
  await page.goto(`/docker/volumes/${name}?tab=configuration`)
  await expect(workbench(page)).toBeVisible()
}

test("Configuration reads a compose volume's entry at the file's lines, with Edit on its head", async ({
  page,
}) => {
  await configuration(page, "shop_uploads")

  await expect(workbench(page).getByRole("radiogroup", { name: "Configuration view" })).toHaveCount(
    0,
  )
  const compose = section(page, "Compose")
  const edit = compose.getByRole("link", { name: "Edit shop's compose file" })
  await expect(edit).toHaveAttribute("href", "/docker/stacks/shop?tab=compose")

  await expect(compose.getByText("compose.yaml:23–25")).toBeVisible()
  const entry = compose.getByLabel("The volume's entry in compose.yaml")
  await expect(entry).toContainText("uploads:")
  await expect(entry).toContainText("com.example.webhook.token")
  // A label named for a token is masked until Reveal, and no other line is its.
  await expect(entry).not.toContainText("s3cret-hook")
  await expect(entry).not.toContainText("pgdata")
  await expect(compose.getByText("external")).toHaveCount(0)

  // Storage says only what is not Docker's own answer: no driver, no scope.
  const storage = section(page, "Storage")
  await expect(storage.getByText("/var/lib/docker/volumes/shop_uploads/_data")).toBeVisible()
  await expect(storage.getByText("Driver", { exact: true })).toHaveCount(0)
  await expect(storage.getByText("Scope", { exact: true })).toHaveCount(0)

  // Compose's bookkeeping is one line under the volume's own labels.
  const labels = section(page, "Labels")
  const fold = labels.getByRole("button", { name: /3 from Compose/ })
  await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(labels.getByRole("list", { name: "From Compose" })).toHaveCount(0)
  await fold.click()
  await expect(labels.getByRole("list", { name: "From Compose" })).toContainText(
    "com.docker.compose.project=shop",
  )

  await compose.getByRole("button", { name: "Reveal 1" }).click()
  await expect(entry).toContainText("s3cret-hook")
  await compose.getByRole("button", { name: "Hide" }).click()
  await expect(entry).not.toContainText("s3cret-hook")
})

test("Settings holds still while the compose file that declares it is read", async ({ page }) => {
  await mockVolumes(page, { volumes: [...VOLUMES, ...CONFIG_VOLUMES] })
  await mockJobs(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/v1/docker/stacks/shop/config", async (route) => {
    await held
    return route.fallback()
  })
  await page.goto("/docker/volumes/shop_uploads?tab=configuration")

  // Until the entry is read, nothing that it would push down is drawn.
  await expect(workbench(page).locator("[data-slot=settings-waiting]")).toBeVisible()
  await expect(settings(page)).toHaveCount(0)

  // Then the column is drawn whole, the entry over Storage.
  release()
  await expect(section(page, "Compose")).toBeVisible()
  await expect(section(page, "Storage")).toBeVisible()
  await expect(workbench(page).locator("[data-slot=settings-waiting]")).toHaveCount(0)
})

test("an NFS or SMB volume's options read as words, its password masked", async ({ page }) => {
  await configuration(page, "media-nfs")
  const storage = section(page, "Storage")
  await expect(storage.getByText("NFS share 192.0.2.10:/exports/media")).toBeVisible()
  await expect(storage.getByRole("list", { name: "Driver options" })).toContainText(
    "o=addr=192.0.2.10,rw,nfsvers=4",
  )
  // A standalone volume has nothing to edit: Docker cannot change one once it is made.
  await expect(workbench(page).getByRole("link", { name: /^Edit/ })).toHaveCount(0)
  await expect(section(page, "Compose")).toHaveCount(0)
  await expect(section(page, "Labels")).toHaveCount(0)

  await page.goto("/docker/volumes/nas-backups?tab=configuration")
  const smb = section(page, "Storage")
  await expect(smb.getByText("SMB share //nas.lan/backups")).toBeVisible()
  const options = smb.getByRole("list", { name: "Driver options" })
  await expect(options).toContainText("password=••••••••••••")
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
  await smb.getByRole("button", { name: "Reveal 1" }).click()
  await expect(options).toContainText("password=hunter2")
})

test("a reader gets the password withheld, with nothing to reveal and nothing to edit", async ({
  page,
}) => {
  // Three pages read in turn.
  test.slow()
  await configuration(page, "nas-backups", { capabilities: ["read"] })
  const options = section(page, "Storage").getByRole("list", { name: "Driver options" })
  await expect(options).toContainText("password=••• hidden")
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
  await expect(workbench(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^Options/ })
    .click()
  await expect(inspectPanel(page).getByText(/password=••• hidden/)).toBeVisible()
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
  await expect(workbench(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)

  await page.goto("/docker/volumes/shop_uploads?tab=configuration")
  await expect(section(page, "Compose")).toBeVisible()
  await expect(workbench(page).getByRole("link", { name: /^Edit/ })).toHaveCount(0)
})

test("Inspect is the Engine's document by section, and its filter never finds a masked value", async ({
  page,
}) => {
  await configuration(page, "nas-backups")
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()

  const nav = inspectPanel(page).getByRole("navigation", {
    name: "Sections of the inspect document",
  })
  await expect(nav.getByRole("button")).toHaveText([/^Volume/, /^Options/, /^Everything/])
  await expect(nav.getByRole("button", { name: /^Volume/ })).toHaveAttribute("aria-pressed", "true")
  await expect(
    inspectPanel(page).getByText('"/var/lib/docker/volumes/nas-backups/_data"'),
  ).toBeVisible()

  await nav.getByRole("button", { name: /^Options/ }).click()
  await expect(
    inspectPanel(page).getByText('"addr=10.0.0.5,username=backup,password=••••••••••••,vers=3.0"'),
  ).toBeVisible()

  const filter = inspectPanel(page).getByLabel("Filter the inspect document")
  await filter.fill("hunter2")
  await expect(inspectPanel(page).getByText(/Nothing in Options matches/)).toBeVisible()
  await expect(nav.getByRole("button", { name: /^Everything/ })).toContainText("0")

  // An administrator can reveal it, and then it is found.
  await inspectPanel(page).getByRole("button", { name: "Reveal 1" }).click()
  await expect(inspectPanel(page).getByText(/hunter2/)).toBeVisible()
  await expect(inspectPanel(page).getByText("1 found")).toBeVisible()
})

test("a volume compose did not make, but a stack's file declares, says external in its entry", async ({
  page,
}) => {
  await configuration(page, "shared-backups")
  const compose = section(page, "Compose")
  await expect(compose.locator("[data-slot=tag]")).toHaveText("external")
  await expect(compose.getByText("compose.yaml:27–29")).toBeVisible()
  await expect(compose.getByLabel("The volume's entry in compose.yaml")).toContainText(
    "name: shared-backups",
  )
  // It is edited where it is declared.
  await expect(compose.getByRole("link", { name: "Edit shop's compose file" })).toBeVisible()
  // Its own label, with no bookkeeping to fold.
  const labels = section(page, "Labels")
  await expect(labels.getByRole("list", { name: "Labels" })).toContainText("com.example.team=ops")
  await expect(labels.getByRole("button", { name: /from/ })).toHaveCount(0)
})

test("an anonymous volume is its short name on the line, and whole under Configuration", async ({
  page,
}) => {
  const hash = VOLUMES[8].name
  await configuration(page, hash)

  const line = identity(page, hash)
  await expect(line.getByText(`${hash.slice(0, 12)}…`)).toBeVisible()
  await expect(line.getByRole("status", { name: "Volume state: prune deletes it" })).toBeVisible()
  await expect(section(page, "Storage").getByText(hash, { exact: true })).toBeVisible()
  await expect(section(page, "Labels").getByRole("button", { name: /1 from Docker/ })).toBeVisible()
})

test("on a phone Configuration and Docker inspect fit with no sideways scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await configuration(page, "nas-backups")
  const sideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await expect(section(page, "Storage").getByText("SMB share //nas.lan/backups")).toBeVisible()
  expect(await sideways()).toBeLessThanOrEqual(1)

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  // Narrow: the sections are a picker in the inspector's head, not a rail.
  await expect(
    inspectPanel(page).getByRole("navigation", { name: "Sections of the inspect document" }),
  ).toBeHidden()
  await expect(inspectPanel(page).getByRole("combobox", { name: "Section" })).toBeVisible()
  const filter = inspectPanel(page).getByLabel("Filter the inspect document")
  await expect(filter).toBeVisible()
  const box = await filter.boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  expect(await sideways()).toBeLessThanOrEqual(1)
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
async function openFiles(page: Page, name: string, width = 1680, height = 900) {
  await page.setViewportSize({ width, height })
  await mockVolumes(page, { volumes: FILE_VOLUMES })
  await mockJobs(page)
  const files = await mockVolumeFiles(page)
  await page.goto(`/docker/volumes/${name}?tab=files`)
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
  // So does the details pane, not by the mountpoint's last folder, _data.
  const details = page.locator("[data-files-inspector]")
  await expect(details.getByRole("heading", { level: 2 })).toHaveText("shop_uploads")
  const up = page.getByRole("button", { name: "Go to parent folder" })
  await expect(up).toBeDisabled()

  await row(page, `${UPLOADS}/products`).dblclick()
  await expect(row(page, `${UPLOADS}/products/list.csv`)).toBeVisible()
  await expect(up).toBeEnabled()
  // Alt+↑ climbs to the volume and no further: the page has no walk to take it.
  await row(page, `${UPLOADS}/products/list.csv`).click()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(row(page, `${UPLOADS}/config.json`)).toBeVisible()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(row(page, `${UPLOADS}/config.json`)).toBeVisible()
  expect(new URL(page.url()).pathname).toBe("/docker/volumes/shop_uploads")
  // And so does the parent row.
  await row(page, `${UPLOADS}/products`).dblclick()
  await expect(row(page, `${UPLOADS}/products/list.csv`)).toBeVisible()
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

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`every row of the volume's files is one height, a file's and a folder's, at ${width}px`, async ({
    page,
  }) => {
    await openFiles(page, "shop_uploads", width, height)
    await row(page, `${UPLOADS}/config.json`).waitFor()
    await page.evaluate(() => document.fonts.ready)
    await risen(page)
    const heights = await rowHeights(page.locator("[data-file-listing] tr[data-entry-path]"))
    expect(heights.length).toBeGreaterThan(3)
    expect(new Set(heights).size, `row heights ${heights.join(", ")}`).toBe(1)
  })
}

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
  await expect(links.first().getByText("· read-only")).toHaveCount(0)
  await expect(links.nth(1).getByText("· read-only")).toBeVisible()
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

  // The Files page opens the same folder, not the mountpoint Docker binds it
  // onto, read from the navigation itself as Back up… is.
  const asked: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/files") asked.push(url.searchParams.get("path") ?? "")
  })
  await identity(page, "shop_media")
    .getByRole("button", { name: "More actions for shop_media" })
    .click()
  await page.getByRole("menuitem", { name: "Open in Files" }).click()
  await expect(page).toHaveURL(/\/files/)
  expect(asked).toContain(MEDIA)
  expect(asked.filter((path) => path !== MEDIA)).toEqual([])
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

test("on a phone the files and the volume are one pane each, under a bar", async ({ page }) => {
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
    await page.goto("/docker/volumes/shop_media?tab=files")
    await row(page, `${MEDIA}/cover.png`).waitFor()
    await shot("files-bind")
    await page.goto("/docker/volumes/nas-backups?tab=files")
    await page.getByText("The SMB share is here only while a container uses it.").waitFor()
    await shot("files-share")
    await page.goto("/docker/volumes/scratch?tab=files")
    await page.getByText("This folder is empty").waitFor()
    await shot("files-empty")
  })
}

async function failOnce(page: Page, path: string) {
  await page.route(
    `**/api/v1/${path}`,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Read interrupted" } },
      }),
    { times: 1 },
  )
}

test("a stale volume stays visible and can be refreshed", async ({ page }) => {
  await open(page, "/docker/volumes/shop_uploads")
  await expect(mountedBy(page)).toBeVisible()
  await failOnce(page, "docker/volumes/shop_uploads")
  await page.keyboard.press("F5")
  await expect(page.getByText("Not updating")).toBeVisible()
  await expect(mountedBy(page)).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("Not updating")).toHaveCount(0)
})

test("a failed Compose read keeps Storage and can be retried", async ({ page }) => {
  await mockVolumes(page)
  await mockJobs(page)
  await failOnce(page, "docker/stacks/shop/config")
  await page.goto("/docker/volumes/shop_uploads?tabs=configuration")
  await expect(page).toHaveURL(/\?tab=configuration$/)
  await expect(section(page, "Storage")).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(section(page, "Compose")).toBeVisible()
})

test("a volume reads the raw document only once its inspect address opens", async ({ page }) => {
  const reads: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/volumes/nas-backups/raw")) {
      reads.push(request.url())
    }
  })
  await configuration(page, "nas-backups")
  await expect(section(page, "Storage")).toBeVisible()
  expect(reads).toHaveLength(0)
  await page.evaluate(() => history.pushState(null, "", "?tab=inspect"))
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 1" })).toBeVisible()
  expect(reads).toHaveLength(1)
  await inspectPanel(page).getByRole("button", { name: "Reveal 1" }).click()
  await page.goBack()
  await expect(inspectPanel(page)).toHaveCount(0)
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 1" })).toBeVisible()
})

test("a reveal applies only to the section where it was asked", async ({ page }) => {
  await configuration(page, "nas-backups")
  const storage = section(page, "Storage")
  await storage.getByRole("button", { name: "Reveal 1" }).click()
  await expect(storage.getByText(/hunter2/)).toBeVisible()

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^Options/ })
    .click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 1" })).toBeVisible()
  await expect(inspectPanel(page).getByText(/hunter2/)).toHaveCount(0)
  await inspectPanel(page).getByRole("button", { name: "Reveal 1" }).click()
  await expect(inspectPanel(page).getByText(/hunter2/)).toBeVisible()

  // Closing Docker inspect masks its credentials again when reopened.
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await inspectPanel(page)
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^Options/ })
    .click()
  await expect(inspectPanel(page).getByRole("button", { name: "Reveal 1" })).toBeVisible()
  await expect(inspectPanel(page).getByText(/hunter2/)).toHaveCount(0)
})

test("Files retries a failed listing and the volume button returns to its root", async ({
  page,
}) => {
  await mockVolumes(page)
  await mockJobs(page)
  await mockVolumeFiles(page)
  await failOnce(page, "files/list?*")
  await page.goto("/docker/volumes/shop_uploads?tabs=files")
  await expect(page).toHaveURL(/\?tab=files$/)
  await page.getByRole("button", { name: "Try again" }).click()
  await row(page, `${UPLOADS}/products`).dblclick()
  await expect(row(page, `${UPLOADS}/products/list.csv`)).toBeVisible()
  await places(page)
    .getByRole("button", { name: /shop_uploads/ })
    .press("Enter")
  await expect(row(page, `${UPLOADS}/config.json`)).toBeVisible()
})

test("a ranked file opens selected inside the volume", async ({ page }) => {
  await page.setViewportSize({ width: 1720, height: 1000 })
  await open(page, "/docker/volumes/shop_uploads")
  await page.getByRole("button", { name: "Show config.json in Files" }).click()
  await expect(
    page.locator("[data-files-inspector]").getByRole("heading", { level: 2 }),
  ).toHaveText("config.json")
  await expect(page).toHaveURL(/\?tab=files$/)
})

test("a driver with no local path offers no file or path actions", async ({ page }) => {
  await mockVolumes(page, {
    volumes: VOLUMES.map((v) => (v.name === "jellyfin-media" ? { ...v, mountpoint: "" } : v)),
  })
  await page.goto("/docker/volumes/jellyfin-media?tab=files")
  await expect(mountedBy(page)).toBeVisible()
  await expect(tab(page, "Files")).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for jellyfin-media" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Copy path|Open in Files/ })).toHaveCount(0)
})

for (const path of ["backups/resources", "files/usage?*"]) {
  test(`Overview retries ${path} without losing the mount list`, async ({ page }) => {
    await mockVolumes(page)
    await mockJobs(page)
    await failOnce(page, path)
    await page.goto("/docker/volumes/shop_uploads")
    await expect(mountedBy(page)).toBeVisible()
    const retry = page.getByRole("button", { name: "Try again" })
    await retry.click()
    await expect(retry).toHaveCount(0)
    await expect(backups(page)).toBeVisible()
    await expect(page.locator("[data-slot=volume-contents-total]")).toBeVisible()
  })
}

for (const touch of [false, true]) {
  test.describe(`Volume Files links on ${touch ? "a phone" : "desktop"}`, () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch,
      isMobile: touch,
    })

    test.beforeEach(async ({ page }) => {
      await mockVolumes(page, { volumes: FILE_VOLUMES })
      await mockJobs(page)
      await mockVolumeFiles(page)
    })

    const root = UPLOADS
    const file = `${root}/config.json`
    const folder = `${root}/products`
    const address = (path: string, child: string) =>
      `/docker/volumes/shop_uploads?tab=files&${new URLSearchParams({ path, entry: child })}`

    // Check requests as well as the final view so a fallback cannot hide a wrong first read.
    function watchListings(page: Page) {
      const listed = new Set<string | null>()
      page.on("request", (request) => {
        const url = new URL(request.url())
        if (url.pathname === "/api/v1/files/list") listed.add(url.searchParams.get("path"))
      })
      return listed
    }

    for (const [label, target] of [
      ["another volume", address(PGDATA, `${PGDATA}/postgresql.conf`)],
      ["a nested folder", address(folder, `${folder}/list.csv`)],
    ]) {
      test(`a URL naming ${label} lists only the volume root`, async ({ page }) => {
        const listed = watchListings(page)
        await page.goto(target)
        await expect.poll(() => [...listed]).toEqual([root])
        await expect(row(page, file)).toBeVisible()
        await expect(page).toHaveURL(target)
        expect([...listed]).toEqual([root])
      })
    }

    test("volume Contents selects the file in its own folder", async ({ page }) => {
      const listed = watchListings(page)
      const item = row(page, file)
      // A real child of the current root must still wait for an explicit choice.
      const here = address(root, file)
      await page.goto(here)
      await expect.poll(() => [...listed]).toEqual([root])
      await expect(item).toHaveAttribute("tabindex", "-1")
      await expect(page).toHaveURL(here)
      expect([...listed]).toEqual([root])
      const requested = address(root, `${root}/notes.md`)
      await page.goto(requested.replace("tab=files", "tab=overview"))
      const reveal = page
        .locator("[data-slot=rank-row]")
        .filter({ hasText: "config.json" })
        .getByRole("button")
      if (touch) await reveal.tap()
      else await reveal.click()
      await expect(item).toHaveAttribute("tabindex", "0")
      const open = row(page, folder).locator("[data-file-name]")
      if (touch) await open.tap()
      else await open.dblclick()
      await expect(row(page, `${folder}/list.csv`)).toBeVisible()
      expect([...listed]).toEqual([root, folder])
      await expect(page).toHaveURL(requested)
    })
  })
}
