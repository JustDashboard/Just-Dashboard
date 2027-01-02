import { expectSettingsColumn } from "./detail-frame"
import { expect, test, type Page } from "@playwright/test"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides } from "./network-dns-fixture"
import { mockHost as mockPackages } from "./packages-fixture"
import { choosePageView, openPageViews } from "./page-views"
import { expectPhoneScreen } from "./phone-screen"

const panel = (page: Page) =>
  page.locator('[data-page-views] > [role="tabpanel"][data-state="active"]')
const picker = (page: Page) => page.locator('[data-slot="page-view-picker"]')
const list = (page: Page) => page.locator('[data-slot="page-view-list"]')

async function origin(page: Page) {
  await expect(panel(page)).toBeVisible()
  return panel(page).evaluate((pane) => {
    const p = pane.getBoundingClientRect()
    const header = document
      .querySelector('[data-slot="host-identity"], [data-slot="package-identity"]')!
      .getBoundingClientRect()
    return [header.x, header.y, p.x, p.y].map(Math.round)
  })
}

test("the detail owns one list, a stable body and a single keyboard stop for the views", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockPackages(page)
  await page.goto("/packages/nginx")
  const tabs = list(page)
  await expect(tabs).toHaveAttribute("aria-orientation", "vertical")
  const first = tabs.getByRole("tab", { name: "Overview" })
  await expect(first).toHaveAttribute("aria-selected", "true")
  const before = await origin(page)
  const box = await tabs.boundingBox()
  expect(box?.width).toBe(176)
  expect(Math.abs(before[2] - box!.x - 200)).toBeLessThanOrEqual(1)
  await first.focus()
  await page.keyboard.press("ArrowDown")
  await expect(tabs.getByRole("tab", { name: /^Files/ })).toBeFocused()
  await expect(first).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/tab=files/)
  await expect.poll(() => origin(page)).toEqual(before)
  await page.setViewportSize({ width: 1440, height: 340 })
  const scroller = page.locator("[data-detail-scroll]")
  await expect
    .poll(async () => (await tabs.boundingBox())!.height)
    .toBeLessThanOrEqual((await scroller.boundingBox())!.height + 1)
  await page.keyboard.press("End")
  await expect(tabs.getByRole("tab", { name: "Log" })).toBeFocused()
  await expect(tabs.getByRole("tab", { name: "Log" })).toBeInViewport({ ratio: 0.99 })
  await page.keyboard.press("Home")
  await expect(first).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.keyboard.press("Space")
  await expect(page).toHaveURL(/packages\/nginx$/)
  await expect.poll(() => origin(page)).toEqual(before)
})

test("DNS centres settings within the resolver panel and restores picker focus on Escape", async ({
  page,
}) => {
  await mockNetwork(page, [], { overrides })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/network/dns")
  await expect(list(page)).toBeVisible()
  const before = await origin(page)
  await choosePageView(page, "Settings")
  await expect(page).toHaveURL(/tab=settings/)
  await expect.poll(() => origin(page)).toEqual(before)
  const form = panel(page).locator(".settings-column")
  await expectSettingsColumn(form, panel(page))
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(picker(page)).toContainText("Settings")
  await expectSettingsColumn(form, panel(page))
  await expect(list(page)).toHaveCount(0)
  await openPageViews(page)
  const screen = page.getByRole("dialog").filter({ has: list(page) })
  await expectPhoneScreen(screen, "task", 390, 844)
  await expect(picker(page)).toHaveAttribute("aria-controls", (await screen.getAttribute("id"))!)
  await expect(list(page).getByRole("tab", { name: "Settings" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(picker(page)).toBeFocused()
  await openPageViews(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(picker(page)).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(picker(page)).toHaveAttribute("aria-expanded", "false")
  await expect(picker(page)).toContainText("Settings")
  await openPageViews(page)
  await list(page)
    .getByRole("tab", { name: "Resolver" })
    .evaluate((tab: HTMLElement) => tab.click())
  await expect(page).toHaveURL(/network\/dns$/)
  await expect(picker(page)).toContainText("Resolver")
  await expect(picker(page)).toBeFocused()
  const sheet = page.locator("[data-workspace-shell-scroll]")
  await expect
    .poll(() => sheet.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
})

test("container Focus and the compact picker preserve the active panel and query", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=env`)
  await expect(list(page).getByRole("tab", { name: /Environment/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  const original = await panel(page).elementHandle()
  const before = await panel(page).boundingBox()
  await page.getByRole("button", { name: "Focus", exact: true }).click()
  await expect(picker(page)).toContainText("Environment")
  expect((await panel(page).boundingBox())!.width).toBeGreaterThan(before!.width)
  await page.getByRole("button", { name: "Exit focus", exact: true }).click()
  await expect(list(page)).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(picker(page)).toBeVisible()
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true)
  await expect(page).toHaveURL(/tab=env/)
  await choosePageView(page, "Logs")
  await expect(page).toHaveURL(/tab=logs/)
  await expect(page.getByRole("tab", { name: "Output" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Events" })).toBeVisible()
})

test("the local list appears once as the shell sidebar returns on a wider screen", async ({
  page,
}) => {
  await mockPackages(page)
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.goto("/packages/nginx")
  await expect(panel(page)).toBeVisible()
  const pane = await panel(page).elementHandle()
  for (const width of [1200, 1279, 1280, 1360, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(width < 1360 ? picker(page) : list(page)).toBeVisible()
    await expect(width < 1360 ? list(page) : picker(page)).toHaveCount(0)
    expect(await pane!.evaluate((node) => node.isConnected)).toBe(true)
  }
})

test("the package list and picker keep active panel references valid", async ({ page }) => {
  await mockPackages(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/packages")
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    if (width === 390) await openPageViews(page)
    const tabs = list(page).getByRole("tab")
    await expect(tabs).toHaveCount(4)
    const active = list(page).getByRole("tab", { selected: true })
    await expect(active).toHaveAttribute("aria-controls", (await panel(page).getAttribute("id"))!)
    expect(
      await tabs.evaluateAll((nodes) =>
        nodes.flatMap((tab) => {
          const id = tab.getAttribute("aria-controls")
          return id && !document.getElementById(id) ? [tab.textContent] : []
        }),
      ),
    ).toEqual([])
    if (width === 1440) await choosePageView(page, /^Updates/)
  }
})

test("resizing transfers keyboard focus only when the chooser held it", async ({ page }) => {
  await mockPackages(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/packages")
  const installed = list(page).getByRole("tab", { name: /^Installed/ })
  await installed.focus()
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect(picker(page)).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(installed).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(list(page).getByRole("tab", { name: /^Updates/ })).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(installed).toBeFocused()
  await expect(installed).toHaveAttribute("aria-selected", "true")

  await panel(page).focus()
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect(picker(page)).toBeVisible()
  await expect(panel(page)).toBeFocused()
  await picker(page).focus()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(installed).toBeFocused()
})

test("a page and its detail keep the same heading and frame on a wide display", async ({
  page,
}) => {
  await mockPackages(page)
  await page.setViewportSize({ width: 2200, height: 1000 })
  for (const path of ["/packages", "/packages/nginx"]) {
    await page.goto(path)
    await expect(list(page)).toBeVisible()
    const frame = page.locator("[data-slot=page]")
    await expect
      .poll(() =>
        frame.evaluate((el) => {
          const sheet = el.closest("[data-workspace-shell-scroll]")!.getBoundingClientRect()
          const heading = el.querySelector(
            "[data-slot=package-identity], [data-slot=host-identity]",
          )!
          const content = el.querySelector("[data-page-views]")!
          const title = heading.getBoundingClientRect()
          const views = content.getBoundingClientRect()
          const scroll = content.closest<HTMLElement>("[data-detail-scroll]")
          const scrollbar = scroll ? scroll.offsetWidth - scroll.clientWidth : 0
          return [
            title.left - (sheet.left + (sheet.width - 1640) / 2),
            views.width + scrollbar,
            views.left - title.left,
            views.top - title.bottom,
          ].map(Math.round)
        }),
      )
      .toEqual([32, 1576, 0, 24])
  }
})
