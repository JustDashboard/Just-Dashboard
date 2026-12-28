import { expect, test, type Locator, type Page } from "@playwright/test"
import { N8N, mockContainerPage } from "./container-page-fixture"
import { mockContainers } from "./docker-containers-fixture"
import { mockImages } from "./docker-images-fixture"
import { mockNetworks } from "./docker-networks-fixture"
import { mockVolumes } from "./docker-volumes-fixture"
import { expectPressBox } from "./press-box"
import { mockStackDetail } from "./stack-detail-fixture"
import { mockStacks } from "./stacks-fixture"

test.use({ viewport: { width: 1366, height: 1024 }, hasTouch: true })

for (const [route, title, mock] of [
  ["containers", "Container", mockContainers],
  ["images", "Image", mockImages],
  ["stacks", "Stack", mockStacks],
  ["volumes", "Volume", mockVolumes],
] as const) {
  test(`selecting all and sorting ${route} have separate touch targets`, async ({ page }) => {
    await mock(page)
    await page.goto("/docker/" + route)
    const header = page.getByRole("columnheader")
    const choose = header.getByRole("checkbox", { name: /^Choose every/ })
    const sort = header.getByRole("button", { name: title, exact: true })
    await expectPressBox(choose)
    await expectPressBox(sort)
    await sort.tap()
    await expect(choose).not.toBeChecked()
    await expectPressBox(choose)
  })

  test(`enlarged text keeps ${route} names and the order, and clears a bulk choice`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page)
    await page.goto("/docker/" + route)
    const header = page.getByRole("columnheader", { name: title, exact: true })
    const choose = page.getByRole("columnheader").getByRole("checkbox", { name: /^Choose every/ })
    await choose.check()
    await expect(choose).toBeChecked()
    const scale = await page.addStyleTag({ content: "html {font-size:200% !important}" })
    const compact = page.locator("li[data-workspace-item]")
    await expect(compact.first()).toBeVisible()
    await expect(header).toHaveCount(0)
    await expect(page.getByRole("checkbox")).toHaveCount(0)
    const names = compact.locator("[data-workspace-primary]")
    await expect(names.first()).toBeVisible()
    expect(
      await names.evaluateAll((entries) =>
        entries
          .filter((entry) => entry.getBoundingClientRect().width < 20)
          .map((entry) => entry.textContent),
      ),
    ).toEqual([])
    const toolbar = page.locator("[data-slot=list-toolbar]")
    const search = toolbar.getByRole("textbox")
    await search.fill("no-match-for-this-filter")
    await expect(compact).toHaveCount(0)
    await expect(toolbar.getByRole("status", { name: route + " shown" })).toHaveText(
      /^0 of \d+ shown$/,
    )
    await toolbar.getByRole("button", { name: "Clear the search" }).click()
    await expect(search).toBeFocused()
    await expect(compact.first()).toBeVisible()
    expect(
      await toolbar.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1)
    const sort = toolbar.getByRole("button", { name: /^Sort by/ })
    await sort.click()
    await page.getByRole("menuitemradio", { name: title, exact: true }).click()
    await expect(sort).toHaveAccessibleName(`Sort by ${title}, ascending`)
    await sort.click()
    await page.getByRole("menuitemradio", { name: new RegExp("^" + title) }).click()
    await expect(sort).toHaveAccessibleName(`Sort by ${title}, descending`)
    await scale.evaluate((element) => {
      element.parentNode?.removeChild(element)
    })
    await expect(header).toHaveAttribute("aria-sort", "descending")
    await expect(choose).not.toBeChecked()
    await expect(compact).toHaveCount(0)
  })
}

test.describe("Docker controls at double text size", () => {
  test.use({ viewport: { width: 320, height: 770 }, isMobile: true })

  async function open(page: Page, path: string) {
    await page.goto("/docker/" + path)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  }

  // The rest of a row may open the same page even when its own link has no width.
  async function reachable(control: Locator) {
    await control.tap({ trial: true })
    await expectPressBox(control)
  }

  for (const [route, title, mock] of [
    ["containers", "jd-e111-web-1", mockContainers],
    ["stacks", "monitoring", mockStacks],
  ] as const) {
    test(`the full name in ${route} and its menu stay separate`, async ({ page }) => {
      await mock(page)
      await open(page, route)
      const row = page.locator(`li[data-workspace-name="${title}"]`)
      const name = row.getByRole("button", { name: title, exact: true })
      await reachable(name)
      // A tappable name can still hide the suffix that distinguishes two rows.
      const clipped = await name.evaluate((el) =>
        Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight),
      )
      expect(clipped).toBeLessThanOrEqual(1)
      await reachable(row.getByRole("button", { name: `More actions for ${title}` }))
    })
  }

  test("an untagged image and the containers made from an image have usable links", async ({
    page,
  }) => {
    await mockImages(page)
    await open(page, "images")
    await reachable(page.getByRole("link", { name: "untagged cdcdcdcdcdcd" }))
    await open(page, "images/" + "a1".repeat(32))
    const users = page.locator("[data-slot=image-containers]")
    await reachable(users.getByRole("link", { name: "Open web" }))
    await reachable(users.getByRole("link", { name: "site", exact: true }).first())
  })

  test("a service name and its menu stay separate", async ({ page }) => {
    await mockStackDetail(page)
    await open(page, "stacks/shop")
    const services = page.getByLabel("Services", { exact: true })
    await reachable(services.getByRole("button", { name: "api", exact: true }))
    const actions = services.getByRole("button", { name: "More actions for api" })
    await reachable(actions)
    await actions.tap()
    await expect(page.getByRole("menu")).toBeVisible()
  })

  test("a stopped container keeps its name in reach on Networks", async ({ page }) => {
    await mockNetworks(page)
    await open(page, "networks")
    await reachable(page.getByRole("button", { name: "monitoring-alertmanager-1", exact: true }))
  })

  test("the host binding opens its explanation and leaves Trace in reach", async ({ page }) => {
    await mockContainerPage(page)
    await open(page, `containers/${N8N}?tab=overview`)
    const ports = page.getByRole("table", { name: "Published ports" })
    const binding = ports.getByRole("button", { name: /127\.0\.0\.1\s*:5678/ })
    await reachable(binding)
    await binding.tap()
    await expect(page.locator("[data-slot=explain-content]")).toBeVisible()
    await page.keyboard.press("Escape")
    // Restoring focus can scroll the explanation trigger back into view.
    await expect(binding).toBeFocused()
    await reachable(ports.getByRole("link", { name: "Trace the path to port 9464/tcp" }))
  })

  test("the volume verdict fits the screen and still filters the list", async ({ page }) => {
    await mockVolumes(page)
    await open(page, "volumes")
    const verdict = page.getByRole("button", {
      name: /^4 prunable volumes\s*, only those volumes$/,
    })
    await expect(verdict).toBeInViewport({ ratio: 1 })
    await expectPressBox(verdict)
    await expect(verdict).toHaveAttribute("aria-pressed", "false")
    await verdict.tap()
    await expect(verdict).toHaveAttribute("aria-pressed", "true")
    await expect(verdict).toHaveCSS("text-decoration-line", "underline")
    await verdict.tap()
    await expect(verdict).toHaveAttribute("aria-pressed", "false")
  })
})

test("both network frames switch before the network or container name collapses", async ({
  page,
}) => {
  await mockNetworks(page)
  await page.goto("/docker/networks")
  await expect(page.getByRole("table")).toHaveCount(2)
  await page.addStyleTag({ content: "html {font-size:200% !important}" })
  await expect(page.getByRole("table")).toHaveCount(0)
  for (const name of ["Networks", "Containers"]) {
    const list = page.getByRole("list", { name, exact: true })
    await expect(list).toBeVisible()
    const control = list.locator("[data-workspace-primary]").first()
    await expect(control).toBeVisible()
    expect((await control.boundingBox())!.width).toBeGreaterThan(24)
  }
  const create = page.getByRole("button", { name: "Create network", exact: true })
  await create.click()
  await expect(page.locator("#network-name")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(create).toBeFocused()
})

test("stack service names and their state stay readable at desktop width with enlarged text", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.goto("/docker/stacks/shop")
  const services = page.getByLabel("Services", { exact: true })
  await expect(services.getByRole("columnheader", { name: "Service", exact: true })).toBeVisible()
  await page.addStyleTag({ content: "html {font-size:200% !important}" })
  await expect(services.getByRole("table")).toHaveCount(0)
  const name = services.getByRole("button", { name: "worker", exact: true })
  await expect(name).toBeVisible()
  expect((await name.boundingBox())!.width).toBeGreaterThan(44)
  await expect(services.getByText(/exit 1/i).first()).toBeVisible()
  await expect(services.getByRole("button", { name: "More actions for worker" })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expectPageFits(page)
})

// These views run out to the page edge. At double text size the gutter is
// still 20px, and a second 20px must not scroll off the phone on either side.
async function expectPageFits(page: Page) {
  const sheet = page.locator("[data-slot=page]")
  await expect.poll(() => sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
}

test.describe("Adjacent Docker controls on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true })

  test("Run as stays clear of Terminal actions and Fullscreen", async ({ page }) => {
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${N8N}?tab=shell`)
    const shell = page.locator("[data-slot=shell-workbench]")
    for (const name of ["node", "root"]) {
      await expectPressBox(shell.getByRole("radio", { name, exact: true }))
    }
    for (const name of ["Terminal actions", "Fullscreen"]) {
      await expectPressBox(shell.getByRole("button", { name, exact: true }))
    }
  })

  test("User and Ports open only their own image definitions", async ({ page }) => {
    await mockImages(page)
    await page.goto("/docker/images/" + "a1".repeat(32) + "?tab=configuration")
    const settings = page.locator("[data-slot=detail-list]").first()
    for (const name of ["User", "Ports"]) {
      const button = settings.getByRole("button", { name, exact: true })
      await button.scrollIntoViewIfNeeded()
      await expectPressBox(button)
      await button.tap()
      await expect(page.locator("[data-slot=explain-content]")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(button).toBeFocused()
    }
    await page.addStyleTag({ content: "html {font-size:200% !important}" })
    await expectPageFits(page)
  })

  test("Back and Deploy stay in reach beside the restarting service in landscape", async ({
    page,
  }) => {
    await mockStackDetail(page)
    await page.setViewportSize({ width: 844, height: 390 })
    await page.goto("/docker/stacks/shop")
    const identity = page.locator("[data-slot=host-identity]")
    const deploy = identity.getByRole("button", { name: "Deploy", exact: true })
    const back = page.locator('[data-slot=page-context] a[href="/docker/stacks"]')
    await expectPressBox(back)
    await expectPressBox(deploy)
    const worker = page.locator('[data-workspace-item="worker"]')
    await expect(worker.getByText("Restarting")).toBeInViewport()
    await worker.getByRole("button", { name: "More actions for worker" }).tap()
    const menu = page.getByRole("menu")
    await expect(menu.getByRole("menuitem", { name: "Logs", exact: true })).toBeVisible()
    await expect(menu.getByRole("menuitem", { name: /^(Start|Restart|Shell)$/ })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await back.tap()
    await expect(page).toHaveURL(/\/docker\/stacks$/)
  })

  test("Validate has its own touch cell beside the Compose menu", async ({ page }) => {
    await mockStackDetail(page)
    await page.goto("/docker/stacks/shop?tab=compose")
    for (const name of ["Validate", "More for the compose file"]) {
      const button = page
        .locator('[data-compose-section="file"]')
        .getByRole("button", { name, exact: true })
      await button.scrollIntoViewIfNeeded()
      await expectPressBox(button)
    }
    await page.addStyleTag({ content: "html {font-size:200% !important}" })
    await expectPageFits(page)
  })
})
