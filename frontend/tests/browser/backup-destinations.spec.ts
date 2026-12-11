import { expect, test, type Page } from "@playwright/test"
import { jobs, mockWorkbench } from "./workbench-fixture"

/**
 * The two destinations beyond a disk and an S3 bucket: an SFTP server, signed
 * in to with a password or a key and pinned to the host key it first showed,
 * and any storage service rclone speaks, given as the remote's pasted
 * configuration. Credentials go out once and are never read back.
 */

const FINGERPRINT = "SHA256:Zk3HqW0p7m4b4V2y9r8M5t1aQe6uJx0LcNdPgHs2fYw"

const sftpJob = {
  ...jobs[0],
  id: 9,
  revision: 3,
  name: "Offsite to the NAS",
  targetKind: "sftp",
  target: {
    host: "nas.example.test",
    port: 2222,
    username: "backup",
    path: "/volume1/backups",
    hostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample",
    hostKeyFingerprint: FINGERPRINT,
  },
  hasCredentials: true,
  encrypt: true,
}

const rcloneJob = {
  ...jobs[0],
  id: 10,
  revision: 1,
  name: "Drive copy",
  targetKind: "rclone",
  target: { path: "backups/this-server", remoteType: "drive" },
  hasCredentials: true,
  encrypt: true,
}

async function withRemoteJobs(page: Page) {
  await mockWorkbench(page)
  await page.route("**/api/v1/backups/", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([...jobs, sftpJob, rcloneJob]),
    })
  })
  for (const job of [sftpJob, rcloneJob]) {
    // A save is answered with the job as it was, which is all these tests read back.
    await page.route(`**/api/v1/backups/${job.id}`, (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(job) }),
    )
  }
}

const panel = (page: Page) => page.locator("[data-slot=flow-panel]")
const foot = (page: Page) => page.locator("[data-slot=flow-actions]")
const next = (page: Page) => foot(page).getByRole("button", { name: "Continue", exact: true })
/** Continue, then the next question: a second press before it lands asks the same step again. */
async function onward(page: Page) {
  const asked = await page.getByRole("heading", { level: 1 }).textContent()
  await next(page).click()
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(asked ?? "")
}
const create = (page: Page) =>
  foot(page).getByRole("button", { name: "Create backup", exact: true })
const field = (page: Page, name: string) => panel(page).getByRole("textbox", { name, exact: true })
const kind = (page: Page, name: RegExp) =>
  page.getByRole("radiogroup", { name: "Destination" }).getByRole("radio", { name })
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const editJob = async (page: Page, id: number) => {
  await page.goto(`/backups/${id}`)
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: /^More actions for/ })
    .click()
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/backups/${id}/edit$`))
}

/** A new backup of /etc/nginx, on its way to the destination step. */
async function newBackupOfNginx(page: Page) {
  await page.goto("/backups/new")
  await field(page, "Or a folder").fill("/etc/nginx")
  await panel(page).getByRole("button", { name: "Add", exact: true }).click()
  await onward(page)
}

test("an SFTP destination asks for the server, the account and a way in, and keeps the password out of the page", async ({
  page,
}) => {
  await withRemoteJobs(page)
  const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFreshFromTheTest"
  await page.route("**/api/v1/backups/test", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, hostKey: HOST_KEY, hostKeyFingerprint: FINGERPRINT }),
    }),
  )
  await newBackupOfNginx(page)
  await kind(page, /^SFTP server/).click()

  await field(page, "Server").fill("nas.example.test")
  await field(page, "Port").fill("2222")
  await field(page, "Account").fill("backup")
  await field(page, "Folder").fill("/volume1/backups")
  // Nothing to sign in with yet: a new server has no saved credentials to
  // fall back on.
  await expect(next(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Give a password or a private key.")
  await panel(page).getByLabel("Password", { exact: true }).fill("fixture-sftp-password")
  await expect(next(page)).toBeEnabled()
  await expect(panel(page).getByText(/pinned the first time it is reached/)).toBeVisible()
  // Leaving the server is encrypted by default.
  await expect(
    panel(page).getByRole("switch", { name: "Encrypt with this server's backup key" }),
  ).toBeChecked()
  // Test shows the key the server answered with, and that is the key saved.
  const tried = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/test") && request.method() === "POST",
  )
  await panel(page).getByRole("button", { name: "Test", exact: true }).click()
  expect((await tried).postDataJSON()).toMatchObject({
    targetKind: "sftp",
    target: { host: "nas.example.test", port: 2222, username: "backup", path: "/volume1/backups" },
    secrets: { password: "fixture-sftp-password" },
  })
  await expect(panel(page)).toContainText(`Reachable and writable · host key ${FINGERPRINT}`)
  // What the step adds up to names the place, never the way in.
  const summary = page.getByRole("region", { name: "This backup" })
  await expect(summary).toContainText("SFTP · backup@nas.example.test:/volume1/backups")
  expect(await page.locator("body").innerText()).not.toContain("fixture-sftp-password")

  await onward(page)
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Offsite configuration")
  const created = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/") && request.method() === "POST",
  )
  await create(page).click()
  expect((await created).postDataJSON()).toMatchObject({
    name: "Offsite configuration",
    sources: ["/etc/nginx"],
    targetKind: "sftp",
    target: {
      host: "nas.example.test",
      port: 2222,
      username: "backup",
      path: "/volume1/backups",
      hostKey: HOST_KEY,
    },
    secrets: { password: "fixture-sftp-password", privateKey: "" },
    encrypt: true,
  })
  const storage = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  )
  expect(storage).not.toContain("fixture-sftp-password")
})

test("a pinned SFTP job names its server and fingerprint, can be pinned again, and Test says a new pin", async ({
  page,
}) => {
  await withRemoteJobs(page)
  await page.route("**/api/v1/backups/9/test", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, hostKeyFingerprint: FINGERPRINT, hostKeyPinned: true }),
    }),
  )
  await page.goto("/backups/9")
  await expect(
    page.getByText("SFTP · backup@nas.example.test:2222:/volume1/backups").first(),
  ).toBeVisible()

  await editJob(page, 9)
  await expect(page.getByText(FINGERPRINT)).toBeVisible()
  // Saved credentials stand behind empty fields.
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "placeholder",
    "unchanged",
  )
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("")
  await page.getByRole("switch", { name: "Pin the server again" }).click()
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/9") && request.method() === "PUT",
  )
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
  const body = (await saved).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({ forgetHostKey: true, expectedRevision: 3, targetKind: "sftp" })
  expect(body.secrets).toBeUndefined()
  await expect(page).toHaveURL(/\/backups\/9$/)

  await page
    .getByRole("button", { name: /actions/i })
    .first()
    .click()
  await page.getByRole("menuitem", { name: "Test destination" }).click()
  await expect(page.getByText(`Pinned the server's host key ${FINGERPRINT}`)).toBeVisible()
})

test("an rclone destination takes a pasted remote and is named for its service", async ({
  page,
}) => {
  // A new backup made from start to finish, then a saved one edited: four page loads.
  test.slow()
  await withRemoteJobs(page)
  await page.goto("/backups")
  await expect(page.getByText("Google Drive · backups/this-server").first()).toBeVisible()

  await newBackupOfNginx(page)
  await kind(page, /^Cloud drive/).click()
  await expect(next(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Paste the remote's configuration.")
  const config =
    '[onedrive]\ntype = onedrive\ndrive_type = personal\ntoken = {"access_token":"fixture-token"}'
  await field(page, "Remote configuration").fill(config)
  await field(page, "Folder").fill("backups/this-server")
  await expect(page.getByRole("region", { name: "This backup" })).toContainText(
    "Cloud drive · backups/this-server",
  )
  expect(await page.locator("body").innerText()).not.toContain("fixture-token")
  await onward(page)
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("OneDrive copy")
  const created = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/") && request.method() === "POST",
  )
  await create(page).click()
  expect((await created).postDataJSON()).toMatchObject({
    targetKind: "rclone",
    target: { path: "backups/this-server" },
    secrets: { rcloneConfig: config },
  })

  // Editing keeps the saved remote unless a new one is pasted.
  await editJob(page, 10)
  await expect(page.getByText(/Saved for Google Drive/)).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Remote configuration" })).toHaveValue("")
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("8")
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/10") && request.method() === "PUT",
  )
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
  const body = (await saved).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({ targetKind: "rclone", retention: 8, expectedRevision: 1 })
  expect(body.secrets).toBeUndefined()
})
