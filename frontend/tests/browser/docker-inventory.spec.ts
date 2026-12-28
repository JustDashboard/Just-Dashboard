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
