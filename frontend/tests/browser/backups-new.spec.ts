import { expect, test, type Page } from "@playwright/test"
import { risen } from "./risen"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"
import { jobs, mockWorkbench, pickName } from "./workbench-fixture"

/**
 * Making a backup and editing one, each a page of its own since 11 Dec 2026.
 *
 * `/backups/new` asks three questions a screen at a time (what, where, when;
 * §17, with `/deploy/new` as its reference), in `?step=`, with what the
 * answers add up to beside them. It was a dialog of some thirty controls over
 * the list. `/backups/[job]/edit` is the same answers as one settings column
 * under the floating save bar.
 */

test.beforeEach(async ({ page }) => {
  await mockWorkbench(page)
})

const question = (page: Page) => page.getByRole("heading", { level: 1 })
const panel = (page: Page) => page.locator("[data-slot=flow-panel]")
const foot = (page: Page) => page.locator("[data-slot=flow-actions]")
const steps = (page: Page) => page.locator("[data-slot=flow-steps]")
const next = (page: Page) => foot(page).getByRole("button", { name: "Continue", exact: true })
/** Continue, then the next question: a second press before it lands asks the same step again. */
async function onward(page: Page) {
  const asked = await page.getByRole("heading", { level: 1 }).textContent()
  await next(page).click()
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(asked ?? "")
}
const back = (page: Page) => foot(page).getByRole("button", { name: "Back", exact: true })
const create = (page: Page) =>
  foot(page).getByRole("button", { name: "Create backup", exact: true })
const startOver = (page: Page) => page.getByRole("button", { name: "Start over", exact: true })
const summary = (page: Page) => page.getByRole("region", { name: "This backup" })
const pick = (page: Page, name: string) => panel(page).getByRole("button", { name: pickName(name) })
const destination = (page: Page, name: RegExp) =>
  page.getByRole("radiogroup", { name: "Destination" }).getByRole("radio", { name })
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true })
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const posted = (page: Page, path: string) =>
  page.waitForRequest(
    (request) => request.url().endsWith(`/api/v1${path}`) && request.method() === "POST",
  )

const WHAT = "What do you want to back up?"
const WHERE = "Where should the copies go?"
const WHEN = "When should it run?"

const reader = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: ["read"],
  user: { id: 2, username: "viewer", role: "viewer", totpEnabled: true },
}

test("three questions, one at a time, and Continue says why it waits", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/backups/new")
  await expect(question(page)).toHaveText(WHAT)
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1)
  await expect(steps(page).getByRole("listitem")).toHaveText(["What", "Where", "When"])
  await expect(steps(page).getByRole("listitem").nth(0)).toHaveAttribute("aria-current", "step")
  await expect(panel(page)).toHaveCount(1)
  // Nothing picked: Continue is held, and the foot says what it waits for.
  await expect(next(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Pick something to back up, or add a folder.")
  await expect(back(page)).toHaveCount(0)
  await expect(startOver(page)).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await pick(page, "Caddy configuration").click()
  await expect(pick(page, "Caddy configuration")).toHaveAttribute("aria-pressed", "true")
  await expect(next(page)).toBeEnabled()
  await expect(foot(page)).not.toContainText("Pick something to back up")
  await expect(foot(page).getByRole("status")).toHaveCount(0)
  await expect(summary(page)).toContainText("Caddy configuration")
  await expect(startOver(page)).toBeVisible()

  await onward(page)
  await expect(page).toHaveURL(/\/backups\/new\?step=where$/)
  await expect(question(page)).toHaveText(WHERE)
  await expect(steps(page).getByRole("listitem").nth(1)).toHaveAttribute("aria-current", "step")
  await expect(destination(page, /^This server/)).toHaveAttribute("aria-checked", "true")
  const folder = page.getByRole("textbox", { name: "Folder", exact: true })
  await expect(folder).toHaveValue("/var/backups/just-dashboard")
  await folder.fill("")
  await expect(next(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Name the folder the backups are kept in.")
  await folder.fill("backups")
  await expect(foot(page)).toContainText("The folder is named from the root, starting with /.")
  await folder.fill("/srv/backups")
  await expect(next(page)).toBeEnabled()

  await onward(page)
  await expect(page).toHaveURL(/\/backups\/new\?step=when$/)
  await expect(question(page)).toHaveText(WHEN)
  await expect(next(page)).toHaveCount(0)
  await expect(create(page)).toBeEnabled()
  const name = field(page, "Name")
  await expect(name).toHaveValue("Caddy configuration")
  await name.fill("")
  await expect(create(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Give the backup a name.")
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("")
  await expect(foot(page)).toContainText("Say how many backups to keep. 0 keeps every one.")
})

test.describe("picking sources on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("Options and the first landscape source are clear of Continue before any scroll", async ({
    page,
  }) => {
    for (const [width, height] of [
      [360, 780],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height })
      await page.goto("/backups/new")
      const sources = page.getByRole("group", { name: "On this server" })
      const first = sources.getByRole("button").first()
      const options = page.getByRole("button", { name: /^Options/ })
      const target = width === 360 ? options : first
      await expect(first).toBeVisible()
      await risen(page)
      await expect(target).toBeInViewport({ ratio: 1 })
      await expect
        .poll(async () => {
          const box = (await target.boundingBox())!
          return box.y + box.height <= (await foot(page).boundingBox())!.y
        })
        .toBe(true)
      await expectPressBox(target)
      await expect(foot(page)).toContainText("0 sources selected")
      await expect(next(page)).toBeDisabled()
      if (width === 360) {
        await options.focus()
        await expectPressBox(options)
      } else {
        await first.tap()
        await expect(foot(page)).toContainText("1 source selected")
        await expectPressBox(next(page))
      }
    }
  })

  test("the keyboard leaves retention and recovery fields clear of Create and keeps the destination", async ({
    page,
  }) => {
    await page.goto("/backups/new")
    await pick(page, "LOL").tap()
    await onward(page)
    await destination(page, /^S3 bucket/).tap()
    await field(page, "Bucket").fill("nightly-copies")
    await onward(page)
    await expect(summary(page)).toContainText("S3 · nightly-copies")
    await expect(summary(page)).toContainText("Encrypted")
    const retention = panel(page).getByRole("spinbutton", { name: "And none older than" })
    await retention.fill("28")
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 375 },
        offsetTop: { configurable: true, value: 48 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    const visible = async (id: string) => {
      const input = page.locator("#" + id)
      await expect(input).toBeFocused()
      await expect
        .poll(async () => {
          const label = (await page.locator(`label[for="${id}"]`).boundingBox())!
          const box = (await input.boundingBox())!
          const actions = (await foot(page).boundingBox())!
          return label.y >= 48 && box.y + box.height <= Math.min(actions.y, 423)
        })
        .toBe(true)
    }
    await visible("job-retention-days")
    await page.getByRole("button", { name: /^Recovery check/ }).tap()
    await page.getByRole("switch", { name: "Application recovery check" }).tap()
    await field(page, "Expected canary output").fill("fixture-only")
    await visible("job-recovery-output")
    await expect(retention).toHaveValue("28")
    await expect(summary(page)).toContainText("S3 · nightly-copies")
    await expect(summary(page)).toContainText("Encrypted")
  })

  test("double-size text keeps the source picker, Options and commands reachable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await page.goto("/backups/new")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const search = field(page, "Find something to back up")
    const folder = field(page, "Or a folder")
    const options = page.getByRole("button", { name: /^Options/ })
    const sources = page.getByRole("group", { name: "On this server" })
    await expect(pick(page, "LOL")).toBeVisible()
    await risen(page)

    // A tap can scroll a covered control into view. Check the untouched page first.
    const clearOfOptions = async () => {
      const box = (await options.boundingBox())!
      return (await foot(page).boundingBox())!.y >= box.y + box.height
    }
    await expect.poll(clearOfOptions).toBe(true)
    expect(
      await sources.evaluate((grid) => {
        const list = grid.parentElement!
        return Math.max(list.scrollWidth - list.clientWidth, list.scrollHeight - list.clientHeight)
      }),
    ).toBeLessThanOrEqual(1)
    await search.tap()
    await search.fill("LOL")
    const database = pick(page, "LOL")
    await database.scrollIntoViewIfNeeded()
    await expectTextFits(database.getByText("postgres · LOL", { exact: true }))
    await database.tap()
    await expect(next(page)).toBeEnabled()
    await expect.poll(clearOfOptions).toBe(true)
    await folder.tap()
    expect((await folder.boundingBox())!.width).toBeCloseTo((await search.boundingBox())!.width, 0)
    await folder.fill("/srv/extra")
    await page.getByRole("button", { name: "Add", exact: true }).tap()
    await expect(foot(page).getByRole("status")).toHaveText("2 sources selected")
    await options.tap()
    await field(page, "Leave out").tap()

    // In landscape a fixed-width search used to leave the filter strip just six pixels.
    await page.setViewportSize({ width: 640, height: 340 })
    const filters = panel(page).locator("[data-chip-strip]")
    await filters.getByRole("button", { name: /^Picked/ }).tap()
    await expect(pick(page, "LOL")).toHaveAttribute("aria-pressed", "true")
    await next(page).tap()
    await expect(question(page)).toHaveText(WHERE)
    await destination(page, /^This server/).tap()
    await next(page).tap()
    await expect(question(page)).toHaveText(WHEN)
    await create(page).tap({ trial: true })
  })

  test("double-size text keeps the source type and covered database readable when editing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await page.goto("/backups/1/edit")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const type = page.getByRole("button", { name: "Source type", exact: true })
    const grid = page.getByRole("group", { name: "On this server" })
    const database = grid.getByRole("button", { name: pickName("LOL") })
    await expect(database).toBeVisible()
    await risen(page)
    await type.scrollIntoViewIfNeeded()
    await expectTextFits(type.getByText("Source type", { exact: true }))
    await type.tap()
    await page.getByRole("menuitemradio", { name: /^Databases/ }).tap()
    await expect(grid.getByRole("button")).toHaveCount(3)
    await database.scrollIntoViewIfNeeded()
    for (const text of ["LOL", "postgres · LOL", "in Databases nightly"]) {
      await expectTextFits(database.getByText(text, { exact: true }))
    }
    await database.tap()
    await expect(database).toHaveAttribute("aria-pressed", "true")
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).tap({ trial: true })
  })

  test("Continue clears the home indicator and floating docks without adding an empty foot", async ({
    page,
    browserName,
  }) => {
    const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null
    await cdp?.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34 } })
    await page.goto("/backups/new")
    if (!cdp) await page.addStyleTag({ content: ":root { --safe-bottom: 34px }" })
    await expect(next(page)).toBeVisible()
    await risen(page)

    const clearance = () =>
      next(page).evaluate((button) => window.innerHeight - button.getBoundingClientRect().bottom)
    await expect.poll(clearance).toBeGreaterThanOrEqual(34)
    await pick(page, "LOL").tap()
    await expect(next(page)).toBeEnabled()
    await expect.poll(clearance).toBeGreaterThanOrEqual(34)

    // An open dock reports the whole distance from the bottom, including
    // the inset. It must lift the command once and leave no gap in the panel.
    await page.evaluate(() => document.documentElement.style.setProperty("--bottom-stack", "96px"))
    await expect.poll(clearance).toBeGreaterThanOrEqual(96)
    await expect.poll(clearance).toBeLessThan(130)
    await page.locator("[data-workspace-shell-scroll]").evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect
      .poll(async () => {
        const box = (await panel(page).boundingBox())!
        const actions = (await foot(page).boundingBox())!
        // The bar comes to rest as far from the group's foot as from its sides.
        return Math.abs(box.y + box.height - (actions.y + actions.height) - (actions.x - box.x))
      })
      .toBeLessThanOrEqual(2)
    await next(page).tap()
    await expect(question(page)).toHaveText(WHERE)
  })

  test("Tab keeps source cards above Continue in portrait and landscape", async ({ page }) => {
    for (const viewport of [
      { width: 320, height: 640 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport)
      await page.goto("/backups/new")
      const cards = page.getByRole("group", { name: "On this server" }).getByRole("button")
      await expect(cards.nth(4)).toBeVisible()
      await risen(page)
      await cards.first().focus()
      for (let i = 1; i <= 4; i++) {
        await page.keyboard.press("Tab")
        const card = cards.nth(i)
        await expect(card).toBeFocused()
        // A card can be in the viewport and still be hidden under the foot.
        await expect
          .poll(async () => {
            const box = (await card.boundingBox())!
            return box.y + box.height <= (await foot(page).boundingBox())!.y
          })
          .toBe(true)
      }
    }
  })

  test("the count stays beside Continue for a database, a folder and a return from Where", async ({
    page,
  }) => {
    await page.goto("/backups/new")
    const count = foot(page).getByRole("status")
    await expect(count).toHaveText("0 sources selected")
    await expect(next(page)).toBeDisabled()
    await expect(next(page)).toBeInViewport({ ratio: 1 })
    await pick(page, "LOL").tap()
    await expect(count).toHaveText("1 source selected")
    await expect(next(page)).toBeEnabled()
    await expect(startOver(page)).toBeVisible()
    await field(page, "Or a folder").fill("/srv/extra")
    await page.getByRole("button", { name: "Add", exact: true }).tap()
    await expect(count).toHaveText("2 sources selected")
    const words = (await count.boundingBox())!
    const button = (await next(page).boundingBox())!
    expect(words.x + words.width).toBeLessThan(button.x)
    expect(words.y).toBeGreaterThanOrEqual(button.y)
    expect(words.y + words.height).toBeLessThanOrEqual(button.y + button.height)
    expect(button.height).toBeGreaterThanOrEqual(44)
    await next(page).tap()
    await expect(question(page)).toHaveText(WHERE)
    await expect(question(page)).toBeInViewport({ ratio: 1 })
    await expect(question(page).locator(":focus")).toHaveCount(1)
    await expect(count).toHaveCount(0)
    await back(page).tap()
    await expect(question(page)).toHaveText(WHAT)
    await expect(question(page)).toBeInViewport({ ratio: 1 })
    await expect(question(page).locator(":focus")).toHaveCount(1)
    await expect(count).toHaveText("2 sources selected")
    await pick(page, "LOL").tap()
    await page.getByRole("button", { name: "Remove /srv/extra" }).tap()
    await expect(count).toHaveText("0 sources selected")
    await expect(next(page)).toBeDisabled()
  })
})

test("a link to a later step of an empty draft opens the first", async ({ page }) => {
  await page.goto("/backups/new?step=when")
  await expect(question(page)).toHaveText(WHAT)
  await expect(steps(page).getByRole("listitem").nth(0)).toHaveAttribute("aria-current", "step")
  await expect(next(page)).toBeDisabled()
  await expect(create(page)).toHaveCount(0)
})

test("Back keeps the answers", async ({ page }) => {
  await page.goto("/backups/new")
  await pick(page, "Caddy configuration").click()
  await onward(page)
  await destination(page, /^S3 bucket/).click()
  await field(page, "Bucket").fill("caddy-copies")
  await onward(page)
  await expect(question(page)).toHaveText(WHEN)
  await field(page, "Name").fill("Caddy offsite")

  await back(page).click()
  await expect(page).toHaveURL(/step=where/)
  await expect(question(page)).toHaveText(WHERE)
  await expect(destination(page, /^S3 bucket/)).toHaveAttribute("aria-checked", "true")
  await expect(field(page, "Bucket")).toHaveValue("caddy-copies")
  await back(page).click()
  await expect(question(page)).toHaveText(WHAT)
  await expect(pick(page, "Caddy configuration")).toHaveAttribute("aria-pressed", "true")
  // The browser's own Back is the same step back, and forward keeps them too.
  await onward(page)
  await onward(page)
  await expect(field(page, "Name")).toHaveValue("Caddy offsite")
  await page.goBack()
  await expect(question(page)).toHaveText(WHERE)
  await expect(field(page, "Bucket")).toHaveValue("caddy-copies")
})

test("Start over lets every answer go", async ({ page }) => {
  await page.goto("/backups/new")
  await pick(page, "Caddy configuration").click()
  await field(page, "Or a folder").fill("/srv/extra")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await expect(page.getByRole("list", { name: "Folders" })).toContainText("/srv/extra")
  await onward(page)
  await destination(page, /^S3 bucket/).click()
  await field(page, "Bucket").fill("caddy-copies")

  await startOver(page).click()
  await expect(page).toHaveURL(/\/backups\/new$/)
  await expect(question(page)).toHaveText(WHAT)
  await expect(pick(page, "Caddy configuration")).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByRole("list", { name: "Folders" })).toHaveCount(0)
  await expect(startOver(page)).toHaveCount(0)
  await expect(summary(page)).toContainText("Nothing picked yet")
  await pick(page, "Caddy configuration").click()
  await onward(page)
  await expect(destination(page, /^This server/)).toHaveAttribute("aria-checked", "true")
})

test("a link that names a thing arrives with it picked and named", async ({ page }) => {
  await page.goto("/backups/new?resource=volume%3Atrilium-data")
  await expect(pick(page, "trilium-data")).toHaveAttribute("aria-pressed", "true")
  await expect(summary(page)).toContainText("trilium-data")
  await expect(startOver(page)).toBeVisible()
  await onward(page)
  await onward(page)
  await expect(field(page, "Name")).toHaveValue("trilium-data")
  // A link for another thing starts from that thing, not from what was left.
  await page.goto("/backups/new?resource=proxy%3Acaddy")
  await expect(pick(page, "Caddy configuration")).toHaveAttribute("aria-pressed", "true")
  await expect(pick(page, "trilium-data")).toHaveAttribute("aria-pressed", "false")
})

test("a folder that is exactly a volume's arrives with the volume picked", async ({ page }) => {
  // A volume's menu and a deployment's storage name the folder; the volume
  // itself is what brings its name and the containers to hold still.
  await page.goto(
    `/backups/new?source=${encodeURIComponent("/var/lib/docker/volumes/trilium-data/_data")}`,
  )
  await expect(pick(page, "trilium-data")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("list", { name: "Folders" })).toHaveCount(0)
  // A folder that is no one thing's is the folder.
  await page.goto(`/backups/new?source=${encodeURIComponent("/srv/extra")}`)
  await expect(page.getByRole("list", { name: "Folders" })).toContainText("/srv/extra")
  await expect(pick(page, "trilium-data")).toHaveAttribute("aria-pressed", "false")
})

test("the draft survives a reload of the step, and its keys are never written down", async ({
  page,
}) => {
  const stored = () =>
    page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }))
  await page.goto("/backups/new")
  await pick(page, "Caddy configuration").click()
  await onward(page)
  await destination(page, /^S3 bucket/).click()
  await field(page, "Bucket").fill("caddy-copies")
  await field(page, "Access key ID").fill("fixture-kept-access")
  await page.getByLabel("Secret access key", { exact: true }).fill("fixture-kept-secret")
  await expect.poll(stored).toContain("caddy-copies")
  const written = await stored()
  expect(written).not.toContain("fixture-kept-access")
  expect(written).not.toContain("fixture-kept-secret")

  await page.reload()
  await expect(question(page)).toHaveText(WHERE)
  await expect(field(page, "Bucket")).toHaveValue("caddy-copies")
  // The keys lived in the page's memory, so a reload asks for them again.
  await expect(field(page, "Access key ID")).toHaveValue("")
  await expect(page.getByLabel("Secret access key", { exact: true })).toHaveValue("")
  // Amazon's S3 would take a blank pair as "sign in as the server's role", so
  // the step waits for the keys rather than let Create save without them.
  await expect(next(page)).toBeDisabled()
  await expect(foot(page)).toContainText("Keys are not kept through a reload.")
  await field(page, "Access key ID").fill("fixture-kept-access")
  await page.getByLabel("Secret access key", { exact: true }).fill("fixture-kept-secret")
  await expect(next(page)).toBeEnabled()
  expect(await stored()).not.toContain("fixture-kept-secret")

  await startOver(page).click()
  await expect(question(page)).toHaveText(WHAT)
  await expect.poll(stored).not.toContain("caddy-copies")
})

test("the summary says what the answers add up to, a step at a time", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/backups/new")
  const beside = summary(page)
  await expect(beside).toContainText("Nothing picked yet")
  await pick(page, "LOL").click()
  await field(page, "Or a folder").fill("/srv/extra")
  await field(page, "Or a folder").press("Enter")
  await expect(beside).toContainText("LOL")
  await expect(beside).toContainText("/srv/extra")
  await expect(beside).toContainText("The database is dumped, not copied as files.")
  // A step not reached says nothing rather than a default nobody chose.
  await expect(beside).not.toContainText("Goes to")
  await expect(beside).not.toContainText("Runs")
  // On a wide screen it stands beside the steps, not under them.
  const panelBox = (await panel(page).boundingBox())!
  const besideBox = (await beside.boundingBox())!
  expect(besideBox.x).toBeGreaterThan(panelBox.x + panelBox.width - 1)

  await onward(page)
  await expect(beside).toContainText("Goes to")
  await expect(beside).toContainText("/var/backups/just-dashboard")
  await expect(beside).toContainText("Not encrypted")
  await destination(page, /^S3 bucket/).click()
  await field(page, "Bucket").fill("db-copies")
  await expect(beside).toContainText("S3 · db-copies")
  await expect(beside).toContainText("Encrypted")
  await onward(page)
  await expect(beside).toContainText("Runs")
  await expect(beside).toContainText("Keeps last 7 archives")

  // At double size the summary used to leave just 44px for the entire question.
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const full = (await panel(page).boundingBox())!
  expect((await beside.boundingBox())!.y).toBeGreaterThanOrEqual(full.y + full.height)
  await create(page).click({ trial: true })
})

test("Create sends the answers, takes the first backup and lands on the job", async ({ page }) => {
  await page.goto("/backups/new")
  await pick(page, "Caddy configuration").click()
  await onward(page)
  await destination(page, /^S3 bucket/).click()
  await field(page, "Bucket").fill("caddy-copies")
  await field(page, "Folder in the bucket").fill("caddy/")
  await field(page, "Region").fill("eu-west-1")
  await field(page, "Access key ID").fill("fixture-access")
  await page.getByLabel("Secret access key", { exact: true }).fill("fixture-secret")
  // Test tries the place as typed, before anything is saved.
  const tried = posted(page, "/backups/test")
  await page.getByRole("button", { name: "Test", exact: true }).click()
  expect((await tried).postDataJSON()).toMatchObject({
    targetKind: "s3",
    target: { bucket: "caddy-copies", prefix: "caddy/", region: "eu-west-1", endpoint: "" },
    secrets: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret" },
  })
  await expect(page.getByText("Reachable and writable", { exact: true })).toBeVisible()
  await onward(page)
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("5")
  await field(page, "Name").fill("Caddy offsite")
  await expect(page.getByRole("switch", { name: "Take the first backup now" })).toBeChecked()

  const made = posted(page, "/backups/")
  const started = posted(page, "/backups/4/run")
  await create(page).click()
  expect((await made).postDataJSON()).toEqual({
    name: "Caddy offsite",
    sources: ["/etc/caddy"],
    excludes: [],
    targetKind: "s3",
    target: { bucket: "caddy-copies", region: "eu-west-1", endpoint: "", prefix: "caddy/" },
    schedule: "0 3 * * *",
    retention: 5,
    retentionDays: 0,
    enabled: true,
    sqlitePaths: [],
    databaseDumps: [],
    pauseContainers: [],
    encrypt: true,
    recovery: null,
    secrets: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret" },
  })
  await started
  await expect(page).toHaveURL(/\/backups\/4$/)
  await expect(page.getByRole("heading", { name: "Caddy offsite" })).toBeAttached()
  // The keys went to the server once and were never kept in the tab.
  const storage = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  )
  expect(storage).not.toContain("fixture-secret")
})

test("a backup made without its first run sends no run", async ({ page }) => {
  const runs: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/run$/.test(request.url())) runs.push(request.url())
  })
  await page.goto("/backups/new?resource=proxy%3Acaddy")
  await onward(page)
  await onward(page)
  await page.getByRole("switch", { name: "Take the first backup now" }).click()
  await create(page).click()
  await expect(page).toHaveURL(/\/backups\/4$/)
  expect(runs).toEqual([])
})

test("a place another job writes to is one press, with its keys, and Test asks that job", async ({
  page,
}) => {
  await page.goto("/backups/new?resource=proxy%3Acaddy")
  await onward(page)
  const radios = page.getByRole("radiogroup", { name: "Destination" }).getByRole("radio")
  // The places already in use off this server come first.
  await expect(radios.nth(0)).toContainText("where Databases nightly goes")
  await expect(radios.nth(1)).toContainText("where n8n data goes")
  await expect(radios.nth(2)).toContainText("This server")
  await radios.nth(0).click()
  await expect(radios.nth(0)).toHaveAttribute("aria-checked", "true")
  await expect(
    page.getByText("Written to the same place as Databases nightly, with the keys saved for it."),
  ).toBeVisible()
  await expect(field(page, "Bucket")).toHaveCount(0)
  await expect(summary(page)).toContainText("The same place as Databases nightly")
  const tried = posted(page, "/backups/2/test")
  await page.getByRole("button", { name: "Test", exact: true }).click()
  await tried
  await expect(page.getByText("Reachable and writable", { exact: true })).toBeVisible()
  await onward(page)
  const made = posted(page, "/backups/")
  await create(page).click()
  const body = (await made).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({ targetKind: "b2", destinationFrom: 2, encrypt: true })
  expect(body.secrets).toBeUndefined()
})

test("a refusal is said in the foot and the draft is kept", async ({ page }) => {
  await page.route("**/api/v1/backups/", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "invalid_backup_job", message: "The folder /srv/nope is not allowed" },
          }),
        })
      : route.fallback(),
  )
  await page.goto("/backups/new?resource=proxy%3Acaddy")
  await onward(page)
  await field(page, "Folder").fill("/srv/nope")
  await onward(page)
  await field(page, "Name").fill("Kept draft")
  await create(page).click()
  await expect(foot(page).getByRole("alert")).toHaveText("The folder /srv/nope is not allowed")
  await expect(page).toHaveURL(/step=when/)
  await expect(field(page, "Name")).toHaveValue("Kept draft")
  await expect(create(page)).toBeEnabled()
  await back(page).click()
  await expect(foot(page).getByRole("alert")).toHaveCount(0)
  await expect(field(page, "Folder")).toHaveValue("/srv/nope")
})

test("a read-only account is told a backup needs an admin, and is shown no form", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(reader) }),
  )
  await page.goto("/backups/new")
  await expect(page.getByText("A new backup needs an administrator")).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole("textbox")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Back up / })).toHaveCount(0)

  await page.goto("/backups/1/edit")
  await expect(page.getByText("A backup's settings need an administrator")).toBeVisible()
  await expect(page.getByRole("textbox")).toHaveCount(0)
  await expect(page.getByRole("switch")).toHaveCount(0)
  await expect(saveBar(page)).toHaveCount(0)
})

test("the edit page is the job's three answers, saved through the save bar", async ({ page }) => {
  await page.goto("/backups/1/edit")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit Nginx configuration")
  for (const section of ["What it backs up", "Where the copies go", "When it runs"]) {
    await expect(page.getByRole("heading", { name: section, exact: true })).toBeVisible()
  }
  // The job's folder is the thing on the server it is, picked.
  await expect(page.getByRole("button", { name: pickName("Nginx configuration") })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(saveBar(page)).toHaveCount(0)
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("9")
  await expect(saveBar(page)).toBeVisible()
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/backups/1") && request.method() === "PUT",
  )
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
  const body = (await saved).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({
    expectedRevision: 1,
    name: "Nginx configuration",
    sources: ["/etc/nginx"],
    targetKind: "local",
    target: { path: "/var/backups/just-dashboard" },
    schedule: "0 3 * * *",
    retention: 9,
  })
  expect(body.secrets).toBeUndefined()
  await expect(page).toHaveURL(/\/backups\/1$/)
})

test("a job that cannot be read says so on its edit page", async ({ page }) => {
  await page.route("**/api/v1/backups/1", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_found", message: "No such backup job" } }),
    }),
  )
  await page.goto("/backups/1/edit")
  await expect(page.getByText("No such backup job")).toBeVisible()
  await expect(page.getByRole("textbox")).toHaveCount(0)
})

for (const width of [320, 390, 1440]) {
  test(`source filters leave the saved selection intact at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/backups/1/edit")
    const search = field(page, "Find something to back up")
    const filters = page.locator("[data-chip-strip]").filter({ hasText: "Picked" })
    const type = filters.getByRole("button", { name: /^Source type/ })
    const grid = page.getByRole("group", { name: "On this server" })
    const choices = grid.getByRole("button", { name: /^Back up / })
    const nginx = grid.getByRole("button", { name: pickName("Nginx configuration") })
    await expect(nginx).toHaveAttribute("aria-pressed", "true")
    await type.click()
    await page.getByRole("menuitemradio", { name: /^Compose stacks/ }).click()
    await expect(type).toHaveAccessibleName("Source type: Compose stacks")
    await expect(choices).toHaveCount(2)
    await expect(nginx).toHaveCount(0)
    await risen(page)
    expect(await filters.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (width === 1440) {
      const fieldBox = (await search.boundingBox())!
      const typeBox = (await type.boundingBox())!
      expect(typeBox.y + typeBox.height / 2).toBeCloseTo(fieldBox.y + fieldBox.height / 2, 0)
    }
    await search.fill("epgjauto")
    await expect(grid.getByRole("button", { name: pickName("epgjauto") })).toBeVisible()
    await expect(choices).toHaveCount(1)
    await search.press("Escape")
    await expect(search).toHaveValue("")
    await expect(choices).toHaveCount(2)
    await filters.getByRole("button", { name: /^Picked/ }).click()
    await expect(nginx).toHaveAttribute("aria-pressed", "true")
    await expect(choices).toHaveCount(1)
    await filters.getByRole("button", { name: /^All/ }).click()
    await expect(grid.getByRole("button", { name: pickName("epgjauto") })).toBeVisible()
    await expect(nginx).toHaveAttribute("aria-pressed", "true")
    await expect(saveBar(page)).toHaveCount(0)
  })
}

for (const width of [390, 1440]) {
  test(`saved values stay distinct from the draft through Discard and Save at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/backups/1/edit")
    const identity = page.getByRole("region", { name: "About Nginx configuration" })
    await expect(identity).toContainText("Scheduled")
    await expect(identity.getByText("Every day at 03:00")).toBeVisible()
    const section = (name: string) =>
      page.locator("[data-slot=setting]", { has: page.getByRole("heading", { name }) })
    const where = section("Where the copies go")
    const when = section("When it runs")
    const folder = field(page, "Folder")
    const time = when.getByLabel("At", { exact: true })
    await folder.fill("/srv/other")
    await expect(where).toContainText("Saved · /var/backups/just-dashboard")
    await expect(where).toContainText("Unsaved changes")
    await expect(when).not.toContainText("Unsaved changes")
    await time.fill("06:15")
    await expect(when).toContainText("Saved · Every day at 03:00 · Keeps last 7 archives")
    await expect(when).toContainText("Every day at 06:15")
    await expect(identity.getByText("Every day at 03:00")).toBeVisible()
    await expect(identity).not.toContainText("06:15")
    if (width === 1440)
      await expect(identity.getByText("/var/backups/just-dashboard")).toBeVisible()
    await expect(when).toContainText("Unsaved changes")
    await expect(section("What it backs up")).not.toContainText("Unsaved changes")
    await expect(saveBar(page)).toHaveCount(1)
    await saveBar(page).getByRole("button", { name: "Discard", exact: true }).click()
    await expect(time).toHaveValue("03:00")
    await expect(folder).toHaveValue("/var/backups/just-dashboard")
    await expect(saveBar(page)).toHaveCount(0)
    await time.fill("06:15")
    await expect(when).toContainText("Saved · Every day at 03:00")
    const saved = page.waitForRequest(
      (request) => request.url().endsWith("/api/v1/backups/1") && request.method() === "PUT",
    )
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click()
    expect((await saved).postDataJSON()).toMatchObject({
      expectedRevision: 1,
      schedule: "15 6 * * *",
      target: { path: "/var/backups/just-dashboard" },
    })
    await expect(page).toHaveURL(/\/backups\/1$/)
  })
}

test("the dashboard's own containers are not offered to pause", async ({ page }) => {
  await page.goto("/backups/new")
  await page.getByRole("button", { name: /^Options/ }).click()
  await expect(page.getByRole("checkbox", { name: "Pause n8n", exact: true })).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "Pause epgjauto-db-1" })).toBeVisible()
  await expect(page.getByRole("checkbox", { name: /^Pause just-dashboard-/ })).toHaveCount(0)
})

/** Elements drawn past the window's right edge that nothing clips. */
function overflowing(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const clips = (el: Element) => {
      for (let up = el.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up)
        if (style.overflowX !== "visible" && up.getBoundingClientRect().right <= width + 1)
          return true
      }
      return false
    }
    const bad: string[] = []
    for (const el of document.querySelectorAll("[data-slot=page] *")) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      if (box.right > width + 1 && !clips(el)) bad.push(el.outerHTML.slice(0, 140))
    }
    return bad
  })
}

const sideways = (page: Page) =>
  page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
      .map((el) => el.parentElement ?? el)
      .some((el) => el.scrollWidth > el.clientWidth + 1),
  )

test("at 390px neither page scrolls sideways and nothing runs off the edge", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/backups/new?resource=proxy%3Acaddy")
  await page.getByRole("button", { name: /^Options/ }).click()
  await risen(page)
  expect(await sideways(page), "What scrolls sideways").toBe(false)
  expect(await overflowing(page), "off the edge on What").toEqual([])

  await onward(page)
  await destination(page, /^SFTP server/).click()
  await risen(page)
  expect(await sideways(page), "Where scrolls sideways").toBe(false)
  expect(await overflowing(page), "off the edge on Where").toEqual([])
  await destination(page, /^This server/).click()

  await onward(page)
  await page.getByRole("button", { name: /^Recovery check/ }).click()
  await page.getByRole("switch", { name: "Application recovery check" }).click()
  await risen(page)
  expect(await sideways(page), "When scrolls sideways").toBe(false)
  expect(await overflowing(page), "off the edge on When").toEqual([])
  // On a phone the summary stands under the steps, the width of the column.
  const panelBox = (await panel(page).boundingBox())!
  const besideBox = (await summary(page).boundingBox())!
  expect(besideBox.y).toBeGreaterThan(panelBox.y + panelBox.height - 1)

  await page.goto("/backups/2/edit")
  await expect(field(page, "Bucket")).toHaveValue("operator-backups")
  await page.getByRole("spinbutton", { name: "Keep the last", exact: true }).fill("3")
  await expect(saveBar(page)).toBeVisible()
  await risen(page)
  expect(await sideways(page), "the edit page scrolls sideways").toBe(false)
  expect(await overflowing(page), "off the edge on the edit page").toEqual([])
})

test("the pick cards and the destinations are worked by keyboard", async ({ page }) => {
  await page.goto("/backups/new")
  await page.getByRole("textbox", { name: "Find something to back up" }).focus()
  const focusedName = () =>
    page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "")
  // Tab walks from the search, past the chips, to the first card.
  let presses = 0
  while (!(await focusedName()).startsWith("Back up ") && presses < 25) {
    await page.keyboard.press("Tab")
    presses++
  }
  const first = await focusedName()
  expect(first, "a pick card takes the keyboard").toMatch(/^Back up /)
  await page.keyboard.press("Space")
  await expect(page.getByRole("button", { name: first, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.keyboard.press("Tab")
  const second = await focusedName()
  expect(second).toMatch(/^Back up /)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("button", { name: second, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.keyboard.press("Space")
  await expect(page.getByRole("button", { name: second, exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  )
  await next(page).focus()
  await page.keyboard.press("Enter")
  await expect(question(page)).toHaveText(WHERE)

  // The destinations are one tab stop, the picked one, and the arrows move the pick.
  const here = destination(page, /^This server/)
  await page.getByRole("heading", { level: 1 }).click()
  presses = 0
  while (!(await here.evaluate((el) => el === document.activeElement)) && presses < 25) {
    await page.keyboard.press("Tab")
    presses++
  }
  await expect(here).toBeFocused()
  await page.keyboard.press("ArrowRight")
  const bucket = destination(page, /^S3 bucket/)
  await expect(bucket).toBeFocused()
  await expect(bucket).toHaveAttribute("aria-checked", "true")
  await expect(field(page, "Bucket")).toBeVisible()
  await page.keyboard.press("ArrowLeft")
  await expect(here).toHaveAttribute("aria-checked", "true")
  await expect(field(page, "Folder")).toBeVisible()
})

test("a new backup and an edit, for the pull request @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "JD_SHOTS names where the screenshots go")
  const shot = (name: string) => page.screenshot({ path: `${process.env.JD_SHOTS}/${name}` })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    await page.goto("/backups/new?resource=proxy%3Acaddy")
    await pick(page, "LOL").click()
    await risen(page)
    await shot(`backup-new-what-${width}.png`)
    await onward(page)
    await risen(page)
    await shot(`backup-new-where-${width}.png`)
    await onward(page)
    await risen(page)
    await shot(`backup-new-when-${width}.png`)
    await startOver(page).click()
    await page.goto(`/backups/${jobs[1].id}/edit`)
    await expect(field(page, "Bucket")).toHaveValue("operator-backups")
    await risen(page)
    await shot(`backup-edit-${width}.png`)
  }
})
