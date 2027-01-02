import { expect, test, type Page } from "@playwright/test"
import { mockWorkbench } from "./workbench-fixture"

test.use({ hasTouch: true, viewport: { width: 844, height: 390 } })

async function openEditor(page: Page, name: string) {
  await page.goto(`/files/editor?path=${encodeURIComponent("/home/ubuntu/Just-Dashboard/" + name)}`)
}

test("the text editor leaves room to type in landscape and keeps Save beside Save as", async ({
  page,
}) => {
  await mockWorkbench(page)
  await openEditor(page, "README.md")
  const code = page.locator(".monaco-editor")
  await expect(code).toContainText("Just Dashboard", { timeout: 20_000 })
  const save = page.getByRole("button", { name: "Save", exact: true })
  const copy = page.getByRole("button", { name: "Save as", exact: true })
  for (const viewport of [
    { width: 844, height: 390 },
    { width: 667, height: 375 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport)
    await expect.poll(() => code.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(100)
    await expect(save).toBeInViewport({ ratio: 1 })
    expect((await copy.boundingBox())!.y).toBe((await save.boundingBox())!.y)
  }
  await page.getByRole("button", { name: "Mode 0644" }).tap()
  const mode = page.getByRole("dialog", { name: "File mode" })
  await expect(mode.getByLabel("Mode", { exact: true })).toHaveValue("0644")
  await page.keyboard.press("Escape")
  await copy.tap()
  const name = page.getByRole("textbox", { name: "New file name" })
  await expect(name).toHaveValue("README.md.bak")
  await expect(name).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole("button", { name: "Write", exact: true })).toBeInViewport({
    ratio: 1,
  })
})

test("a draft survives the switch to single panes when only text grows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkbench(page)
  await openEditor(page, "README.md")
  const code = page.locator(".monaco-editor")
  await expect(code).toContainText("Just Dashboard", { timeout: 20_000 })
  await code.click()
  await page.keyboard.insertText("draft")
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px"
  })
  const panes = page.getByRole("navigation", { name: "File editor" })
  await expect(panes).toBeVisible()
  await expect(page.getByRole("complementary", { name: "File explorer" })).toBeHidden()
  await expect.poll(() => code.evaluate((node) => node.clientHeight)).toBeGreaterThan(180)
  await expect(page.getByRole("button", { name: "Find", exact: true })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeInViewport({ ratio: 1 })
  await page.getByRole("button", { name: "More editor commands" }).click()
  await expect(page.getByRole("menuitem", { name: "Replace", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await panes.getByRole("button", { name: "Files", exact: true }).click()
  await expect(page.locator("[data-workbench-header]").getByText("Unsaved changes")).toBeVisible()
  await panes.getByRole("button", { name: "Editor", exact: true }).click()
  await expect(code).toContainText("draft")
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("font-size")
  })
  await expect(panes).toBeHidden()
  await expect(page.getByRole("complementary", { name: "File explorer" })).toBeVisible()
  await expect(code).toContainText("draft")
})

test("a panned keyboard leaves the code and Save together, then restores navigation", async ({
  page,
}) => {
  await mockWorkbench(page)
  await openEditor(page, "README.md")
  const code = page.locator(".monaco-editor")
  await expect(code).toContainText("Just Dashboard", { timeout: 20_000 })
  await code.click()
  await page.keyboard.insertText("draft")
  const save = page.getByRole("button", { name: "Save", exact: true })
  await expect(save).toBeEnabled()
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperties(viewport, {
      height: { configurable: true, value: 190 },
      offsetTop: { configurable: true, value: 72 },
    })
    viewport.dispatchEvent(new Event("resize"))
  })
  for (const control of [code, save]) {
    await expect
      .poll(() =>
        control.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return box.top >= 72 && box.bottom <= 262
        }),
      )
      .toBe(true)
  }
  await expect.poll(() => code.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(80)
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, "height")
    Reflect.deleteProperty(viewport, "offsetTop")
    viewport.dispatchEvent(new Event("resize"))
  })
  await expect(page.getByRole("navigation", { name: "File editor" })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole("button", { name: "Back to Files" })).toBeInViewport({ ratio: 1 })
  await expect(code).toContainText("draft")
})

test("a landscape image leaves the picture and Save in view while cropping", async ({ page }) => {
  await mockWorkbench(page)
  await page.route("**/api/v1/files/raw**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      headers: { "X-JD-Content-Revision": "1".repeat(64) },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="red"/></svg>',
    }),
  )
  await openEditor(page, "logo.jpg")
  const canvas = page.getByLabel("Image editing canvas")
  const save = page.getByRole("button", { name: "Save over original" })
  await expect(canvas).toBeVisible()
  await expect(canvas).toBeInViewport({ ratio: 0.9 })
  await expect(save).toBeInViewport({ ratio: 1 })
  await page.getByRole("button", { name: "Crop", exact: true }).tap()
  await expect(canvas).toBeInViewport({ ratio: 0.9 })
  await expect(save).toBeDisabled()
  const cancel = page.getByRole("button", { name: "Cancel crop" })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await cancel.tap()
  await expect(canvas).toHaveAttribute("width", "640")
  await expect(page.getByRole("combobox", { name: "Crop aspect ratio" })).toHaveCount(0)
  await page.getByRole("button", { name: "Crop", exact: true }).tap()
  await page.getByRole("button", { name: /^Apply \d/ }).tap()
  await expect(save).toBeEnabled()
  await page.setViewportSize({ width: 360, height: 640 })
  await expect(save).toBeInViewport({ ratio: 1 })
  await page.getByRole("button", { name: /Image export options/ }).tap()
  const options = page.getByRole("dialog", { name: "Export image" })
  await expect(options.getByRole("slider", { name: "Export quality" })).toBeInViewport()
  await options.getByRole("textbox", { name: "Save image as" }).fill("copy.jpg")
  await expect(options.getByRole("button", { name: "Save as" })).toBeEnabled()
})
