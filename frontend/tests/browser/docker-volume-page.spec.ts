import { expect, test, type Page } from "@playwright/test"
import { CONFIG_VOLUMES, CONTAINERS, VOLUMES, mockVolumes } from "./docker-volumes-fixture"
import { JOBS, mockJobs } from "./docker-volume-page-fixture"
import { risen } from "./risen"

/**
 * /docker/volumes/[name]: a volume as a page of its own, drawn as the
 * container's page since 0.9.3 (PR #696): no rail of the other volumes and
 * no walk, no picture, the volume's identity line over three views in the
 * address — the Overview (who mounts it, what backs it up, what fills it),
 * then Files and Configuration as workbenches held to the window.
 */

const identity = (page: Page, name: string) => page.getByRole("region", { name: `About ${name}` })
const tab = (page: Page, name: string) => page.getByRole("tab", { name })
const mountedBy = (page: Page) =>
  page.getByRole("table", { name: "Containers mounting this volume" })
const backups = (page: Page) =>
  page.getByRole("table", { name: "Backup jobs covering this volume" })
const attention = (page: Page) => page.locator("[data-slot=volume-attention]")

async function open(page: Page, path: string) {
  await mockVolumes(page)
  await mockJobs(page)
  await page.goto(path)
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
})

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
  await expect(line.getByText(/^backed up 3h/)).toBeVisible()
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
  const rows = mountedBy(page).locator("[data-slot=volume-user]")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0).getByRole("link", { name: "shop-web-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[0].id}`,
  )
  await expect(rows.nth(0)).toContainText("/app/uploads")
  await expect(rows.nth(0)).toContainText("running")
  await expect(rows.nth(0)).not.toContainText("read-only")
  await expect(rows.nth(1).getByText("read-only", { exact: true })).toBeVisible()

  // What backs it up, the job's name the way to it.
  const job = backups(page).locator("[data-slot=volume-backup]")
  await expect(job).toHaveCount(1)
  await expect(job.getByRole("link", { name: "Shop data" })).toHaveAttribute("href", "/backups/3")
  await expect(job).toContainText("Backblaze B2 · acme-backups")
  await expect(job).toContainText("Every day at 03:00")
  await expect(job).toContainText(/3h/)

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

  // A volume nothing has written to has no Contents, and another driver's
  // volume cannot be walked from here.
  await page.goto("/docker/volumes/scratch?tab=overview")
  await expect(attention(page)).toBeVisible()
  await expect(page.getByRole("heading", { name: "Contents" })).toHaveCount(0)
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
  const job = backups(page).locator("[data-slot=volume-backup]")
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
    /nextcloud was taken down and left it\. A prune deletes it and its 1\.9 GB\./,
  )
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
  await expect(page.getByText(/A prune deletes it/)).toHaveCount(0)

  await line.getByRole("button", { name: "More actions for nextcloud_db" }).click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete volume" })
  await expect(dialog).toContainText("Which containers mount it could not be read.")
  await expect(dialog.getByText(/^Nothing mounts it/)).toHaveCount(0)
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
  await expect(mountedBy(page).locator("[data-slot=volume-user]")).toContainText("exited")
})

test("a database's files carry the warning, and a file opens over the page", async ({ page }) => {
  await open(page, "/docker/volumes/shop_pgdata?tab=files")

  await expect(page.getByText(/corrupts it in ways that only show up later/)).toBeVisible()
  const files = page.locator("[data-slot=pane]")
  await expect(files.getByRole("button", { name: "pg_wal" })).toBeVisible()
  await expect(files.getByText("3 folders, 3 files", { exact: false })).toBeVisible()
})

/**
 * The page has its shape before the volume is read: the identity line and the
 * views are where they will be, so nothing moves when it lands.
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

    const waiting = page.locator("[data-slot=volume-waiting]")
    await expect(waiting).toBeVisible()
    await risen(page)
    const head = page.locator("[data-slot=host-identity]")
    const before = {
      head: await head.boundingBox(),
      strip: await waiting.locator("> div").first().boundingBox(),
    }

    release()
    const line = identity(page, "shop_uploads")
    await expect(line.getByRole("status", { name: "Volume state: in use" })).toBeVisible()
    await risen(page)
    const after = {
      head: await line.boundingBox(),
      strip: await page.getByRole("tablist").boundingBox(),
    }
    expect(after.head?.y).toBe(before.head?.y)
    expect(after.head?.height).toBe(before.head?.height)
    expect(after.strip?.y).toBe(before.strip?.y)
  })
}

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
  // Another driver's volume is not a directory a job can archive.
  await expect(page.getByRole("button", { name: "Back up…" })).toHaveCount(0)
  await expect(mountedBy(page).getByText("read-only", { exact: true })).toBeVisible()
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
    await tab(page, name).click()
    await expect(tab(page, name)).toHaveAttribute("aria-selected", "true")
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow, `${name} overflows`).toBeLessThanOrEqual(1)
  }
  const rows = mountedBy(page).locator("[data-slot=volume-user]")
  await expect(rows).toHaveCount(2)
  const heights = await rows.evaluateAll((all) =>
    all.map((r) => Math.round(r.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)
  // Narrow, the path and read-only are the name's second line, read-only whole.
  await expect(rows.nth(1)).toContainText("/app/uploads")
  const readOnly = rows.nth(1).getByText("read-only", { exact: true }).last()
  await expect(readOnly).toBeVisible()
  expect(await readOnly.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

const workbench = (page: Page) => page.locator("[data-slot=volume-configuration]")
const strip = (page: Page) => workbench(page).locator("[data-slot=pane-header]").first()
const settings = (page: Page) => workbench(page).locator("[data-slot=settings-column]")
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

test("Configuration is one workbench: a compose volume's entry at the file's lines, and Edit", async ({
  page,
}) => {
  await configuration(page, "shop_uploads")

  // The strip: the view, Reveal for what is masked, and the one verb.
  await expect(strip(page).getByRole("radio", { name: "Settings" })).toBeChecked()
  const edit = strip(page).getByRole("link", { name: "Edit shop's compose file" })
  await expect(edit).toHaveAttribute("href", "/docker/stacks/shop?tab=compose")

  const compose = section(page, "Compose")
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

  await strip(page).getByRole("button", { name: "Reveal 1" }).click()
  await expect(entry).toContainText("s3cret-hook")
  await strip(page).getByRole("button", { name: "Hide" }).click()
  await expect(entry).not.toContainText("s3cret-hook")
})

test("an NFS or SMB volume's options read as words, its password masked", async ({ page }) => {
  await configuration(page, "media-nfs")
  const storage = section(page, "Storage")
  await expect(storage.getByText("NFS share 192.0.2.10:/exports/media")).toBeVisible()
  await expect(storage.getByRole("list", { name: "Driver options" })).toContainText(
    "o=addr=192.0.2.10,rw,nfsvers=4",
  )
  // A standalone volume has nothing to edit: Docker cannot change one once it is made.
  await expect(strip(page).getByRole("link", { name: /^Edit/ })).toHaveCount(0)
  await expect(section(page, "Compose")).toHaveCount(0)
  await expect(section(page, "Labels")).toHaveCount(0)

  await page.goto("/docker/volumes/nas-backups?tab=configuration")
  const smb = section(page, "Storage")
  await expect(smb.getByText("SMB share //nas.lan/backups")).toBeVisible()
  const options = smb.getByRole("list", { name: "Driver options" })
  await expect(options).toContainText("password=••••••••••••")
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
  await strip(page).getByRole("button", { name: "Reveal 1" }).click()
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
  await expect(strip(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)

  await strip(page).getByRole("radio", { name: "Inspect" }).click()
  await workbench(page)
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^Options/ })
    .click()
  await expect(workbench(page).getByText(/password=••• hidden/)).toBeVisible()
  await expect(page.getByText(/hunter2/)).toHaveCount(0)
  await expect(strip(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)

  await page.goto("/docker/volumes/shop_uploads?tab=configuration")
  await expect(section(page, "Compose")).toBeVisible()
  await expect(strip(page).getByRole("link", { name: /^Edit/ })).toHaveCount(0)
})

test("Inspect is the Engine's document by section, and its filter never finds a masked value", async ({
  page,
}) => {
  await configuration(page, "nas-backups")
  await strip(page).getByRole("radio", { name: "Inspect" }).click()

  const nav = workbench(page).getByRole("navigation", { name: "Sections of the inspect document" })
  await expect(nav.getByRole("button")).toHaveText([/^Volume/, /^Options/, /^Everything/])
  await expect(nav.getByRole("button", { name: /^Volume/ })).toHaveAttribute("aria-pressed", "true")
  await expect(
    workbench(page).getByText('"/var/lib/docker/volumes/nas-backups/_data"'),
  ).toBeVisible()

  await nav.getByRole("button", { name: /^Options/ }).click()
  await expect(
    workbench(page).getByText('"addr=10.0.0.5,username=backup,password=••••••••••••,vers=3.0"'),
  ).toBeVisible()

  const filter = strip(page).getByLabel("Filter the inspect document")
  await filter.fill("hunter2")
  await expect(workbench(page).getByText(/Nothing in Options matches/)).toBeVisible()
  await expect(nav.getByRole("button", { name: /^Everything/ })).toContainText("0")

  // An administrator can reveal it, and then it is found.
  await strip(page).getByRole("button", { name: "Reveal 1" }).click()
  await expect(workbench(page).getByText(/hunter2/)).toBeVisible()
  await expect(workbench(page).getByText("1 found")).toBeVisible()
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
  await expect(strip(page).getByRole("link", { name: "Edit shop's compose file" })).toBeVisible()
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

test("on a phone the Configuration strip wraps and nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await configuration(page, "nas-backups")
  const sideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await expect(section(page, "Storage").getByText("SMB share //nas.lan/backups")).toBeVisible()
  expect(await sideways()).toBeLessThanOrEqual(1)

  await strip(page).getByRole("radio", { name: "Inspect" }).click()
  // One pane: the sections are a picker in the section's head, not a rail.
  await expect(
    workbench(page).getByRole("navigation", { name: "Sections of the inspect document" }),
  ).toBeHidden()
  await expect(workbench(page).getByRole("combobox", { name: "Section" })).toBeVisible()
  const filter = strip(page).getByLabel("Filter the inspect document")
  await expect(filter).toBeVisible()
  const box = await filter.boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  expect(await sideways()).toBeLessThanOrEqual(1)
})
