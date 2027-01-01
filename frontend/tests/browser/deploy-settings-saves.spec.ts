import { expect, test, type Page } from "@playwright/test"
import { expectSaved, json, mockProject, saveBar, saveSettings } from "./deploy-fixture"
import { leave, open } from "./instant-fixture"

/**
 * What a settings form stands on while it is saved and right after. The answer to a save stands
 * until a read that was asked for after it is there, whatever that one says; what was read before it
 * is from before the save, however late it comes (`useSettingDraft`, `useConfiguration`).
 */

const configuration = "**/api/v1/deploy/7/environments/12/configuration"

/** The General page with a source that can be edited, kept by a server that takes one save per revision. */
async function mockSource(page: Page, stored: { ref: string; subdirectory: string }) {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", (route) => json(route, []))
  const server = {
    source: { kind: "git", mode: "git_url", url: "https://github.com/acme/api.git", ...stored },
    revision: 3,
    refused: 0,
    reads: 0,
    /** Waited for before a read, or the answer to a save, leaves the server. */
    read: Promise.resolve(),
    answer: Promise.resolve(),
  }
  const body = () => ({
    revision: server.revision,
    source: { ...server.source },
    build: { method: "recipe", recipe: "node" },
    runtime: { image: "", command: ["bun", "start"], internalPort: 3000, strategy: "blue_green" },
    dependencies: [],
    checks: [],
    domains: [],
    variables: [],
    pending: { pending: false, desiredRevision: server.revision, changes: [] },
  })
  await page.route(configuration, async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const now = body()
    server.reads++
    await server.read
    await json(route, now)
  })
  await page.route("**/api/v1/deploy/7/environments/12/source", async (route) => {
    const { revision, ...sent } = route.request().postDataJSON() as typeof server.source & {
      revision: number
    }
    if (revision !== server.revision) {
      server.refused++
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict", message: "The settings changed." } },
      })
    }
    server.revision++
    // Cleaned as it is stored, which is what the save answers with.
    server.source = { ...sent, subdirectory: sent.subdirectory.replace(/\/+$/, "") }
    const now = body()
    await server.answer
    await json(route, now)
  })
  return server
}

const sourceFields = (page: Page) => {
  const form = page.getByRole("form", { name: "Source" })
  return { branch: form.getByLabel("Branch or tag"), root: form.getByLabel("Root directory") }
}

test("what is typed while a source is saved stays, also where the server cleans what was sent", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  const answer = Promise.withResolvers<void>()
  await page.goto("/deploy/7/settings/general")
  const { branch, root } = sourceFields(page)
  await expect(root).toHaveValue("apps/api")

  server.answer = answer.promise
  await root.fill("apps/web/")
  await saveSettings(page)
  await branch.fill("release/1.0")
  answer.resolve()
  await expect(root).toHaveValue("apps/web")
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toContainText("1 unsaved change")
})

test("a second save goes out with the revision the first was answered with", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")

  // Nothing is read any more from here on: the page has the first save's answer and no more.
  server.read = new Promise(() => {})
  await branch.fill("release/1.0")
  await saveSettings(page)
  await expectSaved(page)
  await branch.fill("release/2.0")
  await saveSettings(page)
  await expect.poll(() => server.source.ref).toBe("release/2.0")
  await expect(saveBar(page)).toHaveCount(0)
  await expect(branch).toHaveValue("release/2.0")
  expect(server.refused).toBe(0)
})

test("a page that is opened while a save runs shows what was saved, not what was there before", async ({
  page,
}) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")

  // The save reaches the server only after the read of the page that is opened then.
  const save = Promise.withResolvers<void>()
  await page.route("**/api/v1/deploy/7/environments/12/source", async (route) => {
    await save.promise
    await route.fallback()
  })
  await branch.fill("release/1.0")
  await saveSettings(page)
  await leave(page)
  const read = Promise.withResolvers<void>()
  const reads = server.reads
  server.read = read.promise
  await open(page, "/deploy/7/settings/general")
  // It has what it is going to say, from before the save.
  await expect.poll(() => server.reads).toBe(reads + 1)

  const saved = page.waitForResponse((response) => response.url().endsWith("/12/source"))
  save.resolve()
  await saved
  read.resolve()
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toHaveCount(0)

  await branch.fill("release/2.0")
  await saveSettings(page)
  await expect.poll(() => server.source.ref).toBe("release/2.0")
  expect(server.refused).toBe(0)
})

test("signing out while a save runs leaves no edit for the next to sign in", async ({ page }) => {
  const server = await mockSource(page, { ref: "main", subdirectory: "apps/api" })
  await page.route("**/api/v1/auth/logout", (route) => json(route, {}))
  const answer = Promise.withResolvers<void>()
  await page.goto("/deploy/7/settings/general")
  const { branch } = sourceFields(page)
  await expect(branch).toHaveValue("main")
  const session = await page.evaluate(() =>
    fetch("/api/v1/auth/session").then((response) => response.json()),
  )
  await page.route("**/api/v1/auth/login", (route) => json(route, session))

  server.answer = answer.promise
  await branch.fill("release/1.0")
  await saveSettings(page)
  await page.getByRole("button", { name: /account menu$/ }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await expect(page).toHaveURL(/\/login/)
  const answered = page.waitForResponse((response) => response.url().endsWith("/12/source"))
  answer.resolve()
  await answered

  await page.getByLabel("Username").fill("admin")
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await open(page, "/deploy/7/settings/general")
  await expect(branch).toHaveValue("release/1.0")
  await expect(saveBar(page)).toHaveCount(0)
})

test("a change somebody else makes right after a save is shown", async ({ page }) => {
  await mockProject(page)
  let undone = false
  await page.route("**/api/v1/deploy/7/environments/12/maintenance", async (route) => {
    const put = route.request().method() === "PUT"
    if (put) undone = true
    // Somebody turns it off again before this page has read it once more.
    if (!put && undone) return json(route, { driver: "nginx", route: true, ready: true, on: false })
    return route.fallback()
  })
  await page.goto("/deploy/7/settings/domains")
  const on = page.getByRole("switch", { name: /Answer with the maintenance page/ })
  await expect(on).not.toBeChecked()
  await on.click()
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().endsWith("/12/maintenance"),
  )
  await saveSettings(page)
  await read
  await expect(on).not.toBeChecked()
  await expect(saveBar(page)).toHaveCount(0)
})

test("Automatic deployment and Promotion are one policy, and one Save writes both", async ({
  page,
}) => {
  await mockProject(page)
  const now = new Date().toISOString()
  const environment = { slug: "production", desiredRevision: 3, liveReleaseId: 20, createdAt: now }
  await page.route("**/api/v1/deploy/7/environments", (route) =>
    json(route, [
      { ...environment, id: 12, name: "Production", kind: "production" },
      { ...environment, id: 13, name: "Staging", slug: "staging", kind: "staging" },
    ]),
  )
  let policy = {
    automatic: true,
    commitStatuses: true,
    promotionOnly: false,
    watchInclude: [] as string[],
    watchExclude: [] as string[],
    revision: 1,
  }
  let refused = 0
  await page.route("**/api/v1/deploy/7/environments/12/git-watch", (route) =>
    json(route, {
      automatic: true,
      branch: "main",
      status: "watching",
      intervalSeconds: 5,
      policy,
    }),
  )
  await page.route("**/api/v1/deploy/7/environments/12/git-policy", (route) => {
    const sent = route.request().postDataJSON() as typeof policy
    if (sent.revision !== policy.revision) {
      refused++
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict", message: "The policy changed." } },
      })
    }
    policy = { ...policy, ...sent, revision: policy.revision + 1 }
    return json(route, policy)
  })
  await page.goto("/deploy/7/settings/general")
  const automatic = page
    .getByRole("form", { name: "Automatic deployment" })
    .getByRole("switch", { name: /Deploy automatically/ })
  const only = page
    .getByRole("form", { name: "Promotion" })
    .getByRole("switch", { name: "Take only promotions from staging" })
  await automatic.click()
  await only.click()
  await expect(saveBar(page)).toContainText("2 unsaved changes")
  await saveSettings(page)
  await expectSaved(page)
  expect(policy).toMatchObject({ automatic: false, promotionOnly: true, revision: 3 })

  // And again at once, before the page has read the policy by itself.
  await automatic.click()
  await saveSettings(page)
  await expect
    .poll(() => policy)
    .toMatchObject({ automatic: true, promotionOnly: true, revision: 4 })
  expect(refused).toBe(0)
})

test("a backup row that is put in is nothing of the one that was taken out", async ({ page }) => {
  await mockProject(page, { normalized: true, showcase: true })
  await page.goto("/deploy/7/settings/databases")
  const rows = page.getByRole("form", { name: "Backups & volumes" })
  const picker = rows.getByRole("combobox", { name: "Backup job" })
  await expect(rows.getByRole("link", { name: /^Open the backup job/ }).first()).toBeVisible()
  await expect(picker).toHaveCount(0)
  await rows
    .getByRole("button", { name: /^More actions for/ })
    .last()
    .click()
  await page.getByRole("menuitem", { name: "Change job" }).click()
  await expect(picker).toBeVisible()
  await rows.getByRole("button", { name: "Remove backup dependency" }).click()
  await expect(picker).toHaveCount(0)

  await rows.getByRole("button", { name: "Add backup", exact: true }).click()
  await picker.click()
  await page.getByRole("option").first().click()
  // Chosen, so it is the job's card.
  await expect(picker).toHaveCount(0)
  await expect(rows.getByRole("link", { name: /^Open the backup job/ }).last()).toBeVisible()
})
