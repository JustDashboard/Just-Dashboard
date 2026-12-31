import { expect, test, type Page } from "@playwright/test"
import { mockWorkbench } from "./workbench-fixture"
import { OLD_KEY, catalogue, mockImport } from "./backup-import-fixture"

/**
 * Import from a destination: a fresh server reads what a bucket holds that it
 * did not write, grouped by the server and job that took it, imports a job's
 * history, brings the key a sealed archive needs, and restores an imported run
 * in place through the same dialog as its own, which says first what it will
 * have to make on this host.
 */

const importPage = (page: Page) => page.locator('[data-register="flow"]')
/** Import is behind the identity line's menu: New backup is the page's one command. */
async function openImport(page: Page) {
  await page.getByRole("button", { name: "Backup actions" }).click()
  await page.getByRole("menuitem", { name: "Import from a destination…" }).click()
  await expect(page).toHaveURL(/\/backups\/import$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Where are the backups?")
  await expect(importPage(page).locator("[aria-current=step]")).toHaveText("Destination")
  await expect(page.getByRole("dialog")).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  await mockWorkbench(page)
})

test.describe("saved destinations on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a path or bucket and the job identify the choice before Archives and Review", async ({
    page,
  }) => {
    const state = await mockImport(page)
    await page.goto("/backups/import")
    const flow = importPage(page)
    const cards = flow.locator("[data-slot=choice-row]")
    await expect(cards.filter({ hasText: "Nginx configuration" })).toContainText(
      "/var/backups/just-dashboard · Nginx configuration",
    )
    const bucket = cards.filter({ hasText: "Databases nightly" })
    await expect(bucket).toContainText("operator-backups/db · Databases nightly")
    await bucket.tap()
    await expect(flow.locator("[aria-current=step]")).toHaveText("Archives")
    await expect(flow.getByRole("button", { name: /^Import \d+ archive/ })).toHaveCount(0)
    await flow.getByRole("button", { name: "Review all 2" }).tap()
    await expect(flow.locator("[aria-current=step]")).toHaveText("Review")
    await expect(flow.getByRole("button", { name: "Import 2 archives" })).toBeEnabled()
    expect(state.catalogueBodies).toEqual([{ jobId: 2 }])
    expect(state.importBodies).toEqual([])
  })
})

for (const width of [1280, 390]) {
  test(`changing the import destination forgets the archive selection at ${width}px`, async ({
    page,
  }) => {
    const state = await mockImport(page)
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/backups/import")
    const flow = importPage(page)
    await flow.getByRole("button", { name: "Read Backblaze B2 operator-backups/db" }).click()
    await flow.getByRole("button", { name: "Review all 2" }).click()
    await expect(flow.getByRole("button", { name: "Import 2 archives" })).toBeEnabled()
    await flow.getByRole("button", { name: "Back", exact: true }).click()
    await flow.getByRole("button", { name: "Change destination" }).click()
    await flow.getByRole("button", { name: "Read Amazon S3 offsite" }).click()
    await expect(flow.locator("[aria-current=step]")).toHaveText("Archives")
    await expect(flow.getByRole("button", { name: /^Import \d+ archive/ })).toHaveCount(0)
    await expect(flow.getByRole("button", { name: "Review all 2" })).toBeEnabled()
    expect(state.catalogueBodies).toHaveLength(2)
    expect(state.catalogueBodies[1]).not.toEqual(state.catalogueBodies[0])
    expect(state.importBodies).toEqual([])
  })
}

test("a fresh server reads a destination's catalogue, grouped by server and job, and imports a job's history", async ({
  page,
}) => {
  const state = await mockImport(page)
  await page.goto("/backups")
  await openImport(page)
  const flow = importPage(page)
  await expect(flow).toBeVisible()
  // This server's own destinations are the choices, a bucket's prefix apart.
  await expect(
    flow.getByRole("button", { name: "Read Backblaze B2 operator-backups/db" }),
  ).toBeVisible()
  await expect(flow.getByRole("button", { name: "Read Amazon S3 offsite" })).toBeVisible()
  await flow.getByRole("button", { name: "Read Backblaze B2 operator-backups/db" }).click()

  const view = flow.getByTestId("backup-catalogue")
  await expect(view).toContainText(
    "4 archives this server did not write · 12 archives of this server's own left out",
  )
  const old = view.getByRole("region", { name: "old-vps" })
  await expect(old).toContainText("App files")
  await expect(old).toContainText("2 archives · 785.8 MB")
  await expect(old).toContainText("1 path · 1 volume")
  await expect(old.getByRole("button", { name: /^Review the archive of/ })).toHaveCount(2)
  await expect(old).toContainText("Postgres nightly")
  await expect(old).toContainText("2 database dumps")
  await expect(old).toContainText("needs its key")
  await expect(old).toContainText(`sealed to ${OLD_KEY.slice(0, 12)}`)
  await expect(
    view.getByRole("region", { name: "Written before archives carried their manifest" }),
  ).toContainText("no manifest")
  await expect(view).toContainText("Sealed to 1 key this server does not hold")
  expect(state.catalogueBodies).toEqual([{ jobId: 2 }])

  await expect(flow.locator("[aria-current=step]")).toHaveText("Archives")
  await old.getByRole("button", { name: "Review all 2" }).click()
  await expect(flow.locator("[aria-current=step]")).toHaveText("Review")
  await expect(flow.getByRole("switch")).not.toBeChecked()
  await expect(flow).toContainText("Restore reads from the destination.")
  await expect(flow).toContainText("2 archives selected")
  expect(state.importBodies).toHaveLength(0)
  await flow.getByRole("button", { name: "Import 2 archives", exact: true }).click()
  await expect(page.getByText("Imported 2 archives into App files (old-vps)")).toBeVisible()
  expect(state.importBodies).toEqual([
    { jobId: 2, keys: catalogue().origins[0].jobs[0].archives.map((item) => item.key) },
  ])
  await expect(flow.getByRole("link", { name: "View imported runs" })).toHaveAttribute(
    "href",
    "/backups/9?run=902",
  )
  expect(state.restoreBodies).toHaveLength(0)
  await flow.getByRole("button", { name: "Read again" }).click()
  // The catalogue is read again and says what is here now.
  await expect(old.getByText("imported", { exact: true }).first()).toBeVisible()
  await expect(old).toContainText("imported here")

  await flow.getByRole("link", { name: "Backups", exact: true }).click()
  const card = page.locator("[data-slot=choice-row]").filter({ hasText: "App files (old-vps)" })
  await expect(card).toContainText("imported from old-vps · job App files")
  // There is nothing to run or edit on a record of another server's archives.
  await card.getByRole("button", { name: "More actions for App files (old-vps)" }).click()
  await expect(page.getByRole("menuitem", { name: "Remove imported job" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Run now" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Edit" })).toHaveCount(0)
})

test("a sealed archive names the key it needs, and imports once that key is brought", async ({
  page,
}) => {
  const state = await mockImport(page)
  await page.goto("/backups")
  await openImport(page)
  const flow = importPage(page)
  await flow.getByRole("button", { name: "Read Backblaze B2 operator-backups/db" }).click()
  const view = flow.getByTestId("backup-catalogue")
  await view.getByRole("button", { name: "Import a key…" }).click()
  await expect(view).toContainText(OLD_KEY)
  await view
    .getByRole("textbox", { name: "Key file" })
    .fill(`# public key: ${OLD_KEY}\nAGE-SECRET-KEY-1FIXTURE\n`)
  await view.getByRole("button", { name: "Import key" }).click()
  await expect(page.getByText("Imported to open the archives sealed to it")).toBeVisible()
  expect(state.keyBodies).toEqual([{ key: `# public key: ${OLD_KEY}\nAGE-SECRET-KEY-1FIXTURE\n` }])
  // Read again with the key here: the sealed one can be imported now.
  const postgres = view.getByRole("region", { name: "old-vps" })
  await expect(postgres).not.toContainText("needs its key")
  await expect(postgres).toContainText("sealed · a key here opens it")
  await expect(view).not.toContainText("this server does not hold")
  expect(state.catalogueBodies).toHaveLength(2)
})

test("a destination typed in is read with its keys, and a copy can be kept here", async ({
  page,
}) => {
  const state = await mockImport(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/backups")
  await openImport(page)
  const flow = importPage(page)
  await flow.getByRole("button", { name: "Read another destination" }).click()
  const read = flow.getByRole("button", { name: "Read destination" })
  await expect(read).toBeDisabled()
  await flow.getByLabel("Bucket").fill("old-server-backups")
  await flow.getByLabel("Prefix").fill("nightly")
  await flow.getByLabel("Endpoint").fill("https://minio.example.com")
  await flow.getByLabel("Access key ID").fill("AKIAOLD")
  await flow.getByLabel("Secret access key").fill("old-secret")
  await read.click()
  await expect(flow.getByTestId("backup-catalogue")).toBeVisible()
  await expect(flow.locator("[aria-current=step]")).toHaveText("Archives")
  expect(state.catalogueBodies).toEqual([
    {
      targetKind: "s3",
      target: {
        bucket: "old-server-backups",
        region: "",
        endpoint: "https://minio.example.com",
        prefix: "nightly",
      },
      secrets: { accessKeyId: "AKIAOLD", secretAccessKey: "old-secret" },
    },
  ])
  const one = flow.getByRole("button", { name: /^Review the archive of / }).first()
  await one.click()
  await expect(flow.locator("[aria-current=step]")).toHaveText("Review")
  const keep = flow.getByRole("switch", { name: "Keep a copy of each archive on this server" })
  await keep.click()
  const folder = flow.getByLabel("Copy into")
  await folder.fill("")
  const submit = flow.getByRole("button", { name: "Import 1 archive", exact: true })
  await expect(submit).toBeDisabled()
  await folder.fill("/srv/imported")
  await flow.getByRole("button", { name: "Back", exact: true }).click()
  await one.click()
  await expect(folder).toHaveValue("/srv/imported")
  await expect(keep).toBeChecked()
  await expect(flow).toContainText("Restore tries a verified local copy first.")
  expect(state.importBodies).toHaveLength(0)
  expect(page.url()).not.toContain("old-secret")
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toMatch(
    /old-secret|AKIAOLD/,
  )
  const switchBox = await keep.boundingBox()
  const submitBox = await submit.boundingBox()
  expect(switchBox!.y).toBeLessThan(submitBox!.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await submit.click()
  await expect(flow.getByText("Imported 1 archive into App files (old-vps)")).toBeVisible()
  expect(state.importBodies[0]).toMatchObject({
    targetKind: "s3",
    keys: [catalogue().origins[0].jobs[0].archives[0].key],
    copyTo: "/srv/imported",
  })
})

test("a local import cannot keep copies in the folder it just read", async ({ page }) => {
  const state = await mockImport(page)
  await page.goto("/backups/import")
  const flow = importPage(page)
  await flow.getByRole("button", { name: "Read another destination" }).click()
  await flow.getByRole("combobox", { name: "Destination" }).click()
  await page.getByRole("option", { name: "A directory on this server" }).click()
  await flow.getByLabel("Directory", { exact: true }).fill("/var/backups/just-dashboard/imported")
  await flow.getByRole("button", { name: "Read destination" }).click()
  await flow.getByRole("button", { name: "Review all 2" }).click()
  const submit = flow.getByRole("button", { name: "Import 2 archives" })
  await expect(submit).toBeEnabled()
  await flow.getByRole("switch", { name: "Keep a copy of each archive on this server" }).click()
  await expect(flow.getByRole("alert")).toContainText("Choose a different folder")
  await expect(submit).toBeDisabled()
  await flow.getByLabel("Copy into").fill("/srv/copies")
  await expect(flow.getByRole("alert")).toHaveCount(0)
  await expect(submit).toBeEnabled()
  expect(state.importBodies).toEqual([])
})

test("the SFTP key seen during the read is pinned for import and a refusal keeps the review", async ({
  page,
}) => {
  await mockImport(page)
  const flow = importPage(page)
  const sent: unknown[] = []
  await page.route("**/api/v1/backups/catalogue", (route) =>
    route.fulfill({
      json: { ...catalogue(), hostKey: "ssh-ed25519 fixture", hostKeyFingerprint: "SHA256:known" },
    }),
  )
  await page.route("**/api/v1/backups/import", (route) => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({
      status: 409,
      json: { error: { code: "sftp_key_changed", message: "The SFTP key changed." } },
    })
  })
  await page.goto("/backups/import")
  await flow.getByRole("button", { name: "Read another destination" }).click()
  await flow.getByRole("combobox", { name: "Destination" }).click()
  await page.getByRole("option", { name: "An SFTP server" }).click()
  await flow.getByLabel("Server", { exact: true }).fill("example.test")
  await flow.getByLabel("Account", { exact: true }).fill("backup")
  await flow.getByLabel("Password", { exact: true }).fill("sftp-secret")
  await expect(flow.getByRole("button", { name: "Read destination" })).toBeDisabled()
  await flow.getByLabel("Directory", { exact: true }).fill("/srv/archive")
  await flow.getByRole("button", { name: "Read destination" }).click()
  await expect(flow).toContainText("SHA256:known")
  await flow.getByRole("button", { name: "Review all 2" }).click()
  await expect(flow).toContainText("SHA256:known")
  const command = flow.getByRole("button", { name: "Import 2 archives" })
  await command.click()
  await expect(flow).toContainText("The SFTP key changed.")
  await expect(command).toBeEnabled()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    targetKind: "sftp",
    target: { hostKey: "ssh-ed25519 fixture", path: "/srv/archive" },
  })
  await page.reload()
  await expect(flow.locator("[aria-current=step]")).toHaveText("Destination")
  expect(sent).toHaveLength(1)
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain(
    "sftp-secret",
  )
})

test("a viewer cannot open the import flow directly", async ({ page }) => {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: { id: 2, username: "viewer", role: "viewer", totpEnabled: true },
      },
    }),
  )
  await page.goto("/backups/import")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Import backups")
  await expect(importPage(page).locator("[data-slot=flow-panel]")).toHaveCount(0)
})

test("an imported run restores in place through the same dialog, which says what it makes first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  const state = await mockImport(page)
  await page.goto("/backups/9")
  await expect(page.locator("[data-slot=host-identity]")).toContainText(
    "imported from old-vps · job App files",
  )
  const inspector = page.getByRole("region", { name: "Run 902" })
  await expect(inspector).toContainText("run 41 of App files on old-vps")
  await expect(inspector).toContainText("the destination, on every restore")
  await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0)

  await inspector.getByRole("button", { name: "More actions for run 902" }).click()
  await page.getByRole("menuitem", { name: "Restore files…" }).click()
  const dialog = page.getByRole("dialog", { name: "Restore files from run 902" })
  await dialog.getByRole("combobox", { name: "Where" }).click()
  await page.getByRole("option", { name: "Back where the files came from" }).click()
  const plan = dialog.getByRole("list", { name: "Where each source goes" })
  await expect(plan).toContainText("source-0001 → volume app_data")
  await expect(plan).toContainText("the volume is made through Docker with the labels it had")
  await expect(plan).toContainText("source-0002 → /srv/app")
  await expect(plan).toContainText("made with the directories above it")
  await dialog.getByRole("button", { name: "Continue" }).click()

  const confirm = page.getByRole("dialog", { name: "Put the files back where they came from" })
  await expect(confirm).toContainText("Makes on this server first")
  await expect(confirm).toContainText("volume app_data")
  await expect(confirm).not.toContainText("Overwrites")
  await confirm.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText("Restored 1204 entries")).toBeVisible()
  expect(state.restoreBodies).toEqual([{ inPlace: true, paths: [] }])
})

/**
 * A volume of the recorded name that keeps its files on a share here has no
 * folder to write into: the plan refuses that source in the server's words,
 * and the dialog offers no Continue, rather than falling back to the
 * recorded mountpoint and leaving the refusal to after the confirmation.
 */
test("a volume with no folder here is refused against its source, before any confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  const state = await mockImport(page)
  const refused =
    "volume app_data keeps its files on a network share, not in a folder here; restore the archive into a directory instead"
  await page.route(
    (url) => url.pathname === "/api/v1/backups/runs/902/restore-plan",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          targets: [
            {
              archivePath: "source-0001",
              path: "/var/lib/docker/volumes/app_data/_data",
              target: "/var/lib/docker/volumes/app_data/_data",
              kind: "volume",
              volume: "app_data",
              exists: false,
              refused,
            },
          ],
        }),
      }),
  )
  await page.goto("/backups/9")
  const inspector = page.getByRole("region", { name: "Run 902" })
  await inspector.getByRole("button", { name: "More actions for run 902" }).click()
  await page.getByRole("menuitem", { name: "Restore files…" }).click()
  const dialog = page.getByRole("dialog", { name: "Restore files from run 902" })
  await dialog.getByRole("combobox", { name: "Where" }).click()
  await page.getByRole("option", { name: "Back where the files came from" }).click()
  const plan = dialog.getByRole("list", { name: "Where each source goes" })
  await expect(plan).toContainText(refused)
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled()
  expect(state.restoreBodies).toEqual([])
})
