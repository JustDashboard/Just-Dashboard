import { expect, test, type Locator } from "@playwright/test"
import {
  json,
  mockNewProject,
  mockProject,
  projectPullRequests,
  previewEnvironment,
  showcaseCredentials,
  showcaseRuntime,
  STEP_QUESTION,
} from "./deploy-fixture"
import { mockSections } from "./deploy-section-fixture"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"

const doubleText = "html { font-size: 200% !important }"

async function center(control: Locator) {
  await control.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }))
}

test.describe("the deployment's compact controls", () => {
  test.use({ hasTouch: true })

  for (const width of [320, 390]) {
    test(`a pull request's name opens the right test beside its own preview at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await mockProject(page)
      await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
        json(route, projectPullRequests(true)),
      )
      await page.goto("/deploy/7")
      await page.getByRole("button", { name: "Deployment actions" }).click()
      await page.getByRole("menuitem", { name: /Test a pull request/ }).click()
      const picker = page.getByRole("dialog", { name: "Test a pull request" })
      const list = picker.getByRole("list", { name: "Open pull requests" })
      const testPull = list.getByRole("button", {
        name: "Test pull request #42 Add checkout retries",
      })
      const preview = list.getByRole("button", { name: "Open preview of #42" })
      await center(testPull)
      await expectPressBox(testPull)
      await expectTextFits(list.getByTitle("Add checkout retries"))
      await center(preview)
      await expectPressBox(preview)
      const nameBox = (await testPull.boundingBox())!
      expect((await preview.boundingBox())!.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height)
      const fork = list.getByRole("button", {
        name: "Test pull request #45 Translate the checkout",
      })
      await center(fork)
      await expectPressBox(fork)
      await fork.tap()
      const review = page.getByRole("dialog", { name: "Test #45" })
      await expect(review).toBeVisible()
      await review.getByRole("button", { name: "Cancel" }).click()
      await expect(fork).toBeFocused()
      await testPull.tap()
      await expect(page.getByRole("dialog", { name: "Test #42" })).toBeVisible()
    })
  }

  test("at twice the text size the repository list has room for an import", async ({ page }) => {
    await mockNewProject(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/deploy/new")
    await page.addStyleTag({ content: doubleText })
    const repo = page.getByRole("button", { name: "Import operator/wesmokefish" })
    await center(repo)
    await expectPressBox(repo)
    await repo.tap()
    await expect(page.getByRole("heading", { level: 1, name: STEP_QUESTION.review })).toBeVisible()
    await expect(page.getByRole("button", { name: "Change the source" })).toContainText(
      "operator/wesmokefish",
    )
  })

  test("clone options leave the first Import clear before a short phone scrolls", async ({
    page,
  }) => {
    await mockNewProject(page)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto("/deploy/new")
    const first = page.getByRole("button", { name: /^Import .+\/.+/ }).first()
    await expect(first).toBeVisible()
    // An action such as click() scrolls a covered control into view and hides the bug.
    const options = page.getByRole("button", { name: /^Clone options/ })
    const target = (await first.boundingBox())!
    expect((await options.boundingBox())!.y).toBeGreaterThanOrEqual(target.y + target.height)
    await center(first)
    await expectPressBox(first)
  })

  test("the credential link has its own touch row below Server default", async ({ page }) => {
    await mockNewProject(page)
    await page.route("**/api/v1/deploy/credentials", (route) => json(route, showcaseCredentials))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/deploy/new")
    await page.getByRole("button", { name: "Use URL", exact: true }).tap()
    await page.getByRole("button", { name: /Branch & authentication/ }).tap()
    const select = page.getByRole("combobox", { name: "Credential" })
    const manage = page.getByRole("link", { name: "Manage credentials…" })
    await expect(select).toContainText("Server default")
    await center(manage)
    await expectPressBox(manage)
    await expectPressBox(select)
    const menu = (await select.boundingBox())!
    expect((await manage.boundingBox())!.y).toBeGreaterThan(menu.y + menu.height)
    await expect(manage).toHaveAttribute("href", "/deploy/credentials")
  })

  test("a failed wrapper keeps the same tile, width controls and an independent site link", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 710 })
    await mockProject(page)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/deploy/7/preview-frame", async (route) => {
      await held
      return route.fulfill({ status: 502, contentType: "application/json", body: "{}" })
    })
    const loading = page.waitForRequest("**/api/v1/deploy/7/preview-frame")
    await page.goto("/deploy/7", { waitUntil: "domcontentloaded" })
    await loading
    const tile = page.getByRole("region", { name: "Website preview" })
    const open = tile.getByRole("link", { name: /Open site/ })
    await expect(tile.getByText("Open site", { exact: true })).toBeVisible()
    await center(tile)
    const before = (await tile.boundingBox())!
    release()
    await expect(tile.getByText("No preview of the site")).toBeVisible()
    await expect(tile.getByRole("radio", { name: "Phone" })).toBeDisabled()
    await expect(open).toHaveAttribute("href", "https://api.example.test/")
    await expect(open).toHaveAttribute("rel", "noopener noreferrer")
    expect((await tile.boundingBox())!.height).toBeCloseTo(before.height, 0)
    expect(
      await tile.getByText("Open site", { exact: true }).evaluate((label) => {
        const rect = label.getBoundingClientRect()
        return document
          .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          ?.closest("a")?.href
      }),
    ).toBe("https://api.example.test/")
  })
})

test("the preview uses one arrow, one frame and keeps the choice after a run", async ({ page }) => {
  await mockProject(page)
  let loads = 0
  await page.route("**/api/v1/deploy/7/preview-frame", (route) => {
    loads++
    return route.fulfill({ contentType: "text/html", body: "<main>Mock deployment</main>" })
  })
  await page.goto("/deploy/7")
  const group = page.getByRole("radiogroup", { name: "Preview width" })
  const phone = group.getByRole("radio", { name: "Phone" })
  const frame = page.locator('iframe[title="Website preview for api-production"]')
  await expect.poll(() => loads).toBe(1)
  await group.getByRole("radio", { name: "Desktop" }).press("ArrowRight")
  await expect(phone).toBeFocused()
  await expect(phone).toBeChecked()
  await expect(group.locator('[role=radio][tabindex="0"]')).toHaveCount(1)
  await expect
    .poll(() => frame.evaluate((node) => (node as HTMLIFrameElement).offsetWidth))
    .toBe(390)
  expect(loads).toBe(1)
  const run = page.locator('a[data-slot="choice-press"][href^="/deploy/7/runs/"]').first()
  await run.click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\//)
  await page.goBack()
  await expect(phone).toBeChecked()
  await expect
    .poll(() => frame.evaluate((node) => (node as HTMLIFrameElement).offsetWidth))
    .toBe(390)
})

test("a historical service keeps focus, names its release and skips stopped containers", async ({
  page,
}) => {
  const [web, db] = showcaseRuntime.services
  await mockProject(page, {
    showcase: true,
    runtime: {
      ...showcaseRuntime,
      services: [
        web,
        { ...db, releaseId: 19, liveRelease: false, service: "worker-with-a-long-service-name" },
        {
          ...db,
          containerId: "paused",
          service: "old",
          state: "exited",
          releaseId: 19,
          liveRelease: false,
        },
      ],
    },
  })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.goto("/deploy/7/runtime")
  const services = page.getByRole("radiogroup", { name: "Usage of service" })
  await services.getByRole("radio", { name: "web" }).press("ArrowRight")
  const selected = services.getByRole("radio", { name: /worker-with-a-long-service-name.*#1/ })
  await expect(selected).toBeChecked()
  await expect(selected).toBeFocused()
  await expect(services.getByRole("radio", { name: /old/ })).toBeDisabled()
  await expectTextFits(selected.getByText("#1", { exact: true }))
  await expect(page.getByText("Release #1", { exact: true }).first()).toBeVisible()
  const hour = page
    .getByRole("radiogroup", { name: "Chart time range" })
    .getByRole("radio", { name: "1h", exact: true })
  await hour.click()
  await expect(hour).toBeChecked()
  await expect(selected).toBeChecked()
  await selected.press("ArrowRight")
  await expect(services.getByRole("radio", { name: "web" })).toBeChecked()
})

test("section controls reflow when the root font changes at a fixed column width", async ({
  page,
}) => {
  await mockSections(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/deploy/drains")
  const list = page.getByRole("list", { name: "Log drains" })
  const row = list.locator("[data-slot=choice-row]").filter({ hasText: "Local Loki" })
  const destination = row.getByText("Local Loki", { exact: true })
  const state = row.getByRole("button", { name: /^Failing/ })
  await expect(state).toBeVisible()
  const box = list.locator("xpath=ancestor::*[@data-slot='panel-body'][1]")
  await box.evaluate((el) => {
    el.style.width = "750px"
    el.style.maxWidth = "none"
  })
  const width = (await box.boundingBox())!.width
  const below = async () =>
    (await state.boundingBox())!.y >=
    (await destination.boundingBox())!.y + (await destination.boundingBox())!.height
  await expect.poll(below).toBe(false)
  const larger = await page.addStyleTag({ content: doubleText })
  await expect.poll(below).toBe(true)
  expect((await box.boundingBox())!.width).toBeCloseTo(width, 0)
  await expectTextFits(destination)
  await larger.evaluate((node) => node.parentNode?.removeChild(node))
  await expect.poll(below).toBe(false)
})

// An icon, delivery state or measurement could be visible while the actual
// Open/Edit link (laid over the name) had no width. Check every row, including
// the pending run and enabled/disabled variants, at the same text scale.
async function expectNames(controls: Locator) {
  await expect(controls.first()).toBeVisible()
  await expect
    .poll(
      () =>
        controls.evaluateAll((buttons) => {
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
          return buttons
            .filter((button) => button.getBoundingClientRect().width < 6 * rem)
            .map((button) => button.getAttribute("aria-label"))
        }),
      { message: `Space for the identity of each ${controls}` },
    )
    .toEqual([])
}

for (const [path, lists] of [
  ["/deploy/7", ["Deployment in progress"]],
  ["/deploy/7/deployments", []],
  ["/deploy/7/runtime", ["Runtime services"]],
  ["/deploy/7/settings/automation", ["Webhooks", "Schedules", "Preview environments"]],
  ["/deploy/7/settings/databases", ["Linked databases"]],
  ["/deploy/7/settings/variables", ["Environment variables"]],
  ["/deploy/drains", ["Log drains"]],
  ["/deploy/notifications", ["Notification channels"]],
  ["/deploy/secret-stores", ["Secret stores"]],
] as const) {
  test(`at twice the text size each row keeps its own target on ${path}`, async ({ page }) => {
    await mockSections(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(path)
    await page.addStyleTag({ content: doubleText })
    if (!lists.length) {
      await expectNames(page.locator('a[data-slot="choice-press"][href^="/deploy/7/runs/"]'))
    }
    for (const name of lists) {
      const section = page.getByRole("list", { name, exact: true })
      await expectNames(section.locator("[data-slot=choice-press]"))
      if (name === "Linked databases") {
        for (const host of ["db-11.jd.internal", "db-12.jd.internal"]) {
          const address = section.getByText(host)
          await center(address)
          await expectTextFits(address)
        }
      }
    }
  })
}

test("credential hosts and account names remain legible at twice the text size", async ({
  page,
}) => {
  await mockSections(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/deploy/credentials")
  await page.addStyleTag({ content: doubleText })
  const list = page.getByRole("list", { name: "Credentials", exact: true })
  for (const { target, username } of showcaseCredentials) {
    const address = list.getByTitle([target, username].filter(Boolean).join(" · "), { exact: true })
    await center(address)
    await expectTextFits(address)
  }
})

test("preview metadata fits below the pull request at twice the text size", async ({ page }) => {
  await mockSections(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/deploy/7/settings/automation/previews/51")
  await page.addStyleTag({ content: doubleText })
  const about = page.getByRole("region", { name: "About pr-42" })
  await expectTextFits(about.getByRole("heading", { name: /Pull request #42/ }))
  await expectTextFits(about.getByText("#52", { exact: true }))
  await expectTextFits(about.getByText(/^[0-9a-f]{12}$/))
})

test.describe("adding a deployment destination", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 760 } })

  test("each channel opens its own delivery fields without sending a test", async ({ page }) => {
    await mockSections(page)
    await page.goto("/deploy/notifications")
    await page.getByRole("button", { name: "Add channel", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "Add channel" })
    const kinds = dialog.getByRole("radiogroup", { name: "Deliver to" })
    await dialog.getByLabel("Name", { exact: true }).fill("Night shift")
    for (const [name, required] of [
      ["Discord", "Discord webhook URL"],
      ["Slack", "Slack incoming webhook URL"],
      ["Microsoft Teams", "Teams Workflows webhook URL"],
      ["Telegram", "Chat id"],
      ["E-mail", "SMTP host"],
      ["ntfy", "Topic"],
      ["Gotify", "Application token"],
      ["Pushover", "User or group key"],
      ["Mattermost", "Mattermost incoming webhook URL"],
      ["Signed webhook", "Endpoint URL"],
    ] as const) {
      const provider = kinds.getByRole("radio", { name, exact: true })
      await center(provider)
      await expectPressBox(provider)
      await expectTextFits(provider.getByText(name, { exact: true }))
      await provider.tap()
      await expect(provider).toBeChecked()
      await expect(dialog.getByLabel(required, { exact: true })).toBeVisible()
      await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Night shift")
      await expect(dialog.getByRole("button", { name: "Add channel", exact: true })).toBeDisabled()
      await expect(dialog.getByRole("button", { name: "Send test" })).toHaveCount(0)
    }
  })

  test("the store name survives a provider switch but incompatible credentials do not", async ({
    page,
  }) => {
    await mockSections(page)
    await page.goto("/deploy/secret-stores")
    await page.getByRole("button", { name: "Add store", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "Add store" })
    const provider = dialog.getByRole("radiogroup", { name: "Store provider" })
    const auth = dialog.getByRole("radiogroup", { name: "Sign in with" })
    const token = dialog.getByLabel("Token", { exact: true })
    const name = dialog.getByLabel("Name", { exact: true })
    await name.fill("night-shift")
    await token.fill("test-value")
    await auth.getByRole("radio", { name: "Token" }).press("ArrowRight")
    await expect(token).toHaveValue("test-value")
    await auth.getByRole("radio", { name: "AppRole" }).press("Space")
    await expect(dialog.getByLabel("Role ID", { exact: true })).toBeVisible()
    await auth.getByRole("radio", { name: "Token" }).tap()
    await expect(token).toHaveValue("")
    await token.fill("another-test-value")
    await provider.getByRole("radio", { name: /Doppler/ }).tap()
    await expect(dialog.getByLabel("Service token", { exact: true })).toHaveValue("")
    await expect(auth).toHaveCount(0)
    await expect(name).toHaveValue("night-shift")
  })
})

test("a long request and its preview remain separate keyboard destinations in the picker", async ({
  page,
}) => {
  await mockProject(page)
  const listing = projectPullRequests(true)
  const long =
    "Show the delivery address, order number and payment terms to the operator before starting retries"
  const first = { ...listing.pulls[0], title: long }
  const unpublished = (number: number, failed: boolean) => ({
    ...previewEnvironment,
    number,
    providerRef: String(number),
    id: number,
    environmentId: number,
    address: undefined,
    liveReleaseId: undefined,
    lastRun: failed ? { ...previewEnvironment.lastRun!, state: "failed" as const } : undefined,
  })
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, {
      ...listing,
      pulls: [
        first,
        listing.pulls[1],
        { ...first, number: 46, title: "Update tax rates", preview: null },
        { ...first, number: 47, title: "Log failures", preview: null },
      ],
      previews: [...listing.previews, unpublished(46, false), unpublished(47, true)],
    }),
  )
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions" }).click()
  await page.getByRole("menuitem", { name: /Test a pull request/ }).click()
  const list = page.getByRole("list", { name: "Open pull requests" })
  await expectTextFits(list.getByTitle(long))
  const row = (number: number) => list.getByRole("listitem").filter({ hasText: "#" + number })
  await expect(row(42)).toContainText("Ready")
  await expect(row(42)).toContainText(first.author!)
  await expect(row(46)).toContainText("Pending")
  await expect(row(47)).toContainText("Failed")
  await expect(list.getByRole("button", { name: /Open preview/ })).toHaveCount(1)
  await page.evaluate(() => {
    window.open = (url) => {
      document.body.dataset.opened = String(url)
      return null
    }
  })
  await row(42).getByRole("button", { name: "Open preview of #42" }).press("Enter")
  await expect(page.locator("body")).toHaveAttribute(
    "data-opened",
    previewEnvironment.address!.url!,
  )
  await expect(list).toBeVisible()
  await list.getByRole("button", { name: "Test pull request #42 " + long }).press("Enter")
  await expect(page.getByRole("dialog", { name: "Test #42" })).toBeVisible()
})

test("a narrow service keeps the memory amount and its limit in whole units", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await mockProject(page, { showcase: true })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.goto("/deploy/7/runtime")
  const list = page.getByRole("list", { name: "Runtime services" })
  const usage = list.getByText("200.3 MB", { exact: true })
  const limit = list.getByText("/ 512.0 MB", { exact: true })
  await page.addStyleTag({ content: "html {font-size: 150% !important}" })
  await center(usage)
  for (const amount of [usage, limit]) {
    await expectTextFits(amount)
    expect(
      await amount.evaluate((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        // React can render the slash and the amount in separate text nodes.
        return new Set(Array.from(range.getClientRects(), (box) => box.top)).size
      }),
    ).toBe(1)
  }
})

test.describe("the deployment console on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 740 } })
  test("the release number and root warning stay visible beside a long shell destination", async ({
    page,
  }) => {
    const old = {
      ...showcaseRuntime.services[0],
      name: "an-older-worker-with-a-long-service-name",
      liveRelease: false,
      releaseId: 19,
    }
    await mockProject(page, { showcase: true, runtime: { ...showcaseRuntime, services: [old] } })
    await page.route("**/api/v1/docker/containers/" + old.containerId, (route) =>
      json(route, { id: old.containerId, user: "root", restartCount: 0 }),
    )
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/exec/, (socket) =>
      socket.send(Buffer.from("fixture $ ")),
    )
    await page.goto("/deploy/7/console?service=" + old.containerId)
    await expectTextFits(page.getByText("Release #1", { exact: true }))
    await expectTextFits(page.getByText("root", { exact: true }))
    await page.getByRole("button", { name: "What this shell reaches" }).tap()
    const detail = page.getByRole("dialog", { name: "What this shell reaches" })
    await expectTextFits(detail.getByText(old.name, { exact: true }))
    await expect(detail).toContainText("release #1")
  })
})
